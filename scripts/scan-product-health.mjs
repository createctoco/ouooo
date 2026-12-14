import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const englishCatalog = JSON.parse(readFileSync(resolve(root, 'src/data/site-catalog.json'), 'utf8'));
const catalogs = [
  { locale: 'en', products: englishCatalog.products || [] },
  ...readdirSync(resolve(root, 'src/data/i18n')).flatMap((locale) => {
    if (locale === 'en') return [];
    const file = resolve(root, `src/data/i18n/${locale}/site-catalog.json`);
    try {
      return [{ locale, products: JSON.parse(readFileSync(file, 'utf8')).products || [] }];
    } catch {
      return [];
    }
  }),
];

const imageOccurrences = new Map();
const productsWithoutImages = [];
for (const { locale, products } of catalogs) {
  for (const product of products) {
    const urls = [
      product.imageUrl,
      ...(product.gallery || []).map((image) => image?.url),
      ...(product.variantImages || []).map((image) => image?.url),
    ]
      .map((value) => String(value || '').trim())
      .filter(Boolean);
    if (!urls.length) {
      productsWithoutImages.push({
        locale,
        productId: String(product.productId || ''),
        slug: String(product.slug || ''),
      });
      continue;
    }
    for (const url of new Set(urls)) {
      if (!imageOccurrences.has(url)) imageOccurrences.set(url, []);
      imageOccurrences.get(url).push({
        locale,
        productId: String(product.productId || ''),
        slug: String(product.slug || ''),
      });
    }
  }
}

const imageUrls = [...imageOccurrences.keys()];
const englishProducts = englishCatalog.products || [];

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await worker(items[index], index);
      }
    })
  );
  return results;
}

async function request(url, method, headers = {}) {
  return fetch(url, {
    method,
    redirect: 'follow',
    headers: {
      'user-agent': 'Mozilla/5.0 (compatible; OUOOO-Link-Health/1.0)',
      ...headers,
    },
    signal: AbortSignal.timeout(20000),
  });
}

async function checkImage(url) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      let response = await request(url, 'HEAD', { accept: 'image/*,*/*;q=0.8' });
      if (response.status === 403 || response.status === 405) {
        response = await request(url, 'GET', {
          accept: 'image/*,*/*;q=0.8',
          range: 'bytes=0-0',
        });
      }
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      const imageTypeOk =
        !contentType || contentType.startsWith('image/') || contentType.startsWith('application/octet-stream');
      if (response.ok && imageTypeOk) return { ok: true, status: response.status };
      if (attempt === 1 && (response.status === 429 || response.status >= 500)) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000));
        continue;
      }
      return { ok: false, status: response.status, contentType };
    } catch (error) {
      if (attempt < 2) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000));
        continue;
      }
      return {
        ok: false,
        status: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { ok: false, status: 0, error: 'unknown image check failure' };
}

async function checkPage(slug) {
  const url = `https://ouooo.com/products/${slug}`;
  try {
    let response = await request(url, 'HEAD');
    if (response.status === 403 || response.status === 405) response = await request(url, 'GET');
    if (response.status === 200) return { ok: true, status: 200 };
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      return { ok: true, unverifiable: true, status: response.status };
    }
    return { ok: false, status: response.status };
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

console.log(
  `Scanning ${catalogs.length} catalogs, ${catalogs.reduce((sum, catalog) => sum + catalog.products.length, 0)} product rows, ` +
    `${englishProducts.length} English product pages, and ${imageUrls.length} unique image URLs...`
);

const [imageChecks, pageChecks] = await Promise.all([
  mapLimit(imageUrls, 12, async (url) => ({ url, ...(await checkImage(url)) })),
  mapLimit(englishProducts, 16, async (product) => ({
    slug: String(product.slug || ''),
    productId: String(product.productId || ''),
    ...(await checkPage(String(product.slug || ''))),
  })),
]);

const failedImages = imageChecks
  .filter((result) => !result.ok)
  .map((result) => ({
    url: result.url,
    status: result.status,
    contentType: result.contentType || '',
    error: result.error || '',
    occurrences: imageOccurrences.get(result.url) || [],
  }));
const failedPages = pageChecks.filter((result) => !result.ok);
const unverifiablePages = pageChecks.filter((result) => result.unverifiable);
const affectedProducts = new Map();
for (const failure of failedImages) {
  for (const occurrence of failure.occurrences) {
    const key = `${occurrence.locale}:${occurrence.productId}:${occurrence.slug}`;
    if (!affectedProducts.has(key)) {
      affectedProducts.set(key, {
        ...occurrence,
        failedImages: [],
      });
    }
    affectedProducts.get(key).failedImages.push({
      url: failure.url,
      status: failure.status,
      error: failure.error,
    });
  }
}

const report = {
  checkedAt: new Date().toISOString(),
  catalogs: catalogs.length,
  productRows: catalogs.reduce((sum, catalog) => sum + catalog.products.length, 0),
  englishProductPages: englishProducts.length,
  uniqueImageUrls: imageUrls.length,
  failedImageCount: failedImages.length,
  affectedProductCount: affectedProducts.size,
  productsWithoutImages,
  failedPages,
  unverifiablePageCount: unverifiablePages.length,
  failedImages,
  affectedProducts: [...affectedProducts.values()],
};

writeFileSync(resolve(root, 'product-health-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(
  `Result: failedImages=${report.failedImageCount}, affectedProducts=${report.affectedProductCount}, ` +
    `productsWithoutImages=${productsWithoutImages.length}, failedPages=${failedPages.length}, ` +
    `unverifiablePages=${report.unverifiablePageCount}`
);
for (const product of report.affectedProducts.slice(0, 100)) {
  console.log(
    `IMAGE_FAIL ${product.locale} ${product.productId} ${product.slug} -> ` +
      product.failedImages
        .slice(0, 3)
        .map((image) => `${image.status || image.error} ${image.url}`)
        .join(' | ')
  );
}
for (const page of failedPages.slice(0, 100)) {
  console.log(`PAGE_FAIL ${page.status} ${page.productId} ${page.slug} ${page.error || ''}`);
}
