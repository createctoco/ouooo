import { createHmac, randomBytes } from 'node:crypto';

// Read-only diagnostic for the Mecrt catalogue bridge. Mirrors the signing
// used by scripts/catalog-client.mjs and reports what each page returns, so a
// partial source response can be distinguished from a genuine catalogue.
const baseUrl = (process.env.MECRT_CATALOG_URL || '').replace(/\/$/, '');
const secret = process.env.MECRT_CATALOG_BRIDGE_SECRET || '';
const route = '/wp-json/mecrt-catalog/v1/products';
const requestedIdentifier = String(process.env.MECRT_PRODUCT_IDENTIFIER || '').trim();
const requestedSlug = String(process.env.MECRT_FIND_SLUG || '').trim();

if (!baseUrl || secret.length < 32) {
  console.error('MECRT_CATALOG_URL and a 32+ character MECRT_CATALOG_BRIDGE_SECRET are required.');
  process.exit(1);
}

async function call(page, pageSize, modifiedAfter) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(24).toString('hex');
  const payload = `${page}\n${pageSize}\n${modifiedAfter}`;
  const signature = createHmac('sha256', secret)
    .update(`POST\n${route}\n${timestamp}\n${nonce}\n${payload}`)
    .digest('hex');
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-mecrt-timestamp': timestamp,
      'x-mecrt-nonce': nonce,
      'x-mecrt-signature': signature,
    },
    body: JSON.stringify({ page, page_size: pageSize, modified_after: modifiedAfter }),
  });
  const raw = await response.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    // non-JSON response
  }
  return { status: response.status, data, raw };
}

async function callProduct(identifier) {
  const productRoute = '/wp-json/mecrt-catalog/v1/product';
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(24).toString('hex');
  const payload = `source_id\n${identifier}`;
  const signature = createHmac('sha256', secret)
    .update(`POST\n${productRoute}\n${timestamp}\n${nonce}\n${payload}`)
    .digest('hex');
  const response = await fetch(`${baseUrl}${productRoute}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-mecrt-timestamp': timestamp,
      'x-mecrt-nonce': nonce,
      'x-mecrt-signature': signature,
    },
    body: JSON.stringify({ identifier, identifier_type: 'source_id' }),
  });
  const raw = await response.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    // non-JSON response
  }
  return { status: response.status, data, raw };
}

function collectLinks(value, path = '', output = []) {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) output.push({ path, value });
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectLinks(item, `${path}[${index}]`, output));
    return output;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      collectLinks(item, path ? `${path}.${key}` : key, output);
    }
  }
  return output;
}

function summarise(label, result) {
  if (!result.data) {
    console.log(`${label}: HTTP ${result.status} — non-JSON response: ${result.raw.slice(0, 300)}`);
    return;
  }
  const d = result.data;
  const bag = d.data && typeof d.data === 'object' ? d.data : d;
  console.log(
    `${label}: HTTP ${result.status} | success=${d.success} | total=${bag.total ?? d.total ?? '?'} | source_total=${bag.source_total ?? '?'} | total_pages=${bag.total_pages ?? '?'} | products=${Array.isArray(bag.products) ? bag.products.length : '?'} | deleted=${Array.isArray(bag.deleted_source_ids) ? bag.deleted_source_ids.length : '?'}`
  );
  const first = Array.isArray(bag.products) ? bag.products[0] : null;
  if (first) {
    console.log(`  first product keys: ${Object.keys(first).slice(0, 10).join(', ')}`);
    console.log(
      `  first ids: wp_id=${first.wp_id} source_id=${first.source_id} source_plain_id=${first.source_plain_id} sku=${first.sku} slug=${first.slug}`
    );
  }
  if (!d.success || result.status !== 200 || bag.message) {
    console.log(`  message: ${String(d.message || bag.message || '').slice(0, 300)}`);
  }
}

if (requestedSlug) {
  let page = 1;
  let totalPages = 1;
  let total = 0;
  const matches = [];
  do {
    const result = await call(page, 100, '');
    const d = result.data;
    const bag = d?.data && typeof d.data === 'object' ? d.data : d;
    if (page === 1) {
      total = Number(bag?.total || 0);
      totalPages = Math.max(1, Number(bag?.total_pages || 1));
    }
    for (const product of bag?.products || []) {
      if (
        String(product.slug || '') === requestedSlug ||
        String(product.source_id || '') === requestedSlug ||
        String(product.wp_id || '') === requestedSlug
      ) {
        matches.push(product);
      }
    }
    page += 1;
  } while (page <= totalPages);
  console.log(`Bridge search ${requestedSlug}: total=${total}, matches=${matches.length}`);
  for (const product of matches) {
    console.log(
      `  match: wp_id=${product.wp_id} source_id=${product.source_id} sku=${product.sku} slug=${product.slug}`
    );
  }
  process.exit(matches.length ? 0 : 1);
}

if (requestedIdentifier) {
  const result = await callProduct(requestedIdentifier);
  const product = result.data?.product || result.data?.data?.product || null;
  console.log(`Product ${requestedIdentifier}: HTTP ${result.status} | success=${result.data?.success ?? false}`);
  if (!product) {
    console.log(`  message: ${String(result.data?.message || result.raw.slice(0, 300))}`);
    process.exit(1);
  }
  console.log(`  keys: ${Object.keys(product).join(', ')}`);
  for (const { path, value } of collectLinks(product)) {
    console.log(`  ${path}=${value}`);
  }
  process.exit(0);
}

console.log(`Probing ${baseUrl}${route}\n`);
for (const [page, size] of [
  [1, 10],
  [1, 100],
  [2, 100],
  [3, 100],
  [10, 100],
]) {
  try {
    const result = await call(page, size, '');
    summarise(`page=${page} size=${size}`, result);
  } catch (error) {
    console.log(`page=${page} size=${size}: ERROR ${error instanceof Error ? error.message : String(error)}`);
  }
}
