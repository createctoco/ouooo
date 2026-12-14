import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const productId = String(process.env.OUOOO_PRODUCT_ID || '').trim();
const productSlug = String(process.env.OUOOO_PRODUCT_SLUG || '').trim();
const imageUrls = [
  ...new Set(
    String(process.env.OUOOO_PRODUCT_IMAGE_URLS || '')
      .split(/[\n,]+/)
      .map((value) => value.trim())
      .filter(Boolean)
  ),
];
const variantImageUrls = [
  ...new Set(
    String(process.env.OUOOO_PRODUCT_VARIANT_IMAGE_URLS || '')
      .split(/[\n,]+/)
      .map((value) => value.trim())
      .filter(Boolean)
  ),
];
const workDir = resolve(root, '.d1/image-repair');
const quote = (value) => `'${String(value ?? '').replaceAll("'", "''")}'`;

if ((!productId && !productSlug) || !imageUrls.length) {
  throw new Error('Provide OUOOO_PRODUCT_ID or OUOOO_PRODUCT_SLUG, plus OUOOO_PRODUCT_IMAGE_URLS.');
}

function run(args, { inherit = false } = {}) {
  const call =
    process.platform !== 'win32' || !npx.endsWith('.cmd')
      ? { command: npx, args }
      : {
          command: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
          args: ['/d', '/s', '/c', npx, ...args],
        };
  const result = spawnSync(call.command, call.args, {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
    shell: false,
    stdio: inherit ? 'inherit' : 'pipe',
    maxBuffer: 100 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `Command failed: ${args.join(' ')}\n${result.stderr || result.stdout || result.error || ''}`.trim()
    );
  }
  return result;
}

function query(sql) {
  const result = run(['wrangler', 'd1', 'execute', 'ouooo-catalog', '--remote', '--json', '--command', sql]);
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const start = output.indexOf('[');
  const end = output.lastIndexOf(']');
  if (start < 0 || end < 0) throw new Error(`Unexpected wrangler output: ${output.slice(0, 300)}`);
  return JSON.parse(output.slice(start, end + 1))?.[0]?.results || [];
}

const selector = productId ? `product_id=${quote(productId)}` : `slug=${quote(productSlug)}`;
const rows = query(`SELECT locale, product_id, content_json FROM products WHERE ${selector} ORDER BY locale;`);
if (!rows.length) throw new Error(`No product found for ${selector}`);

mkdirSync(workDir, { recursive: true });
const productIds = new Set();
for (const row of rows) {
  const locale = String(row.locale);
  const productId = String(row.product_id);
  productIds.add(productId);
  const product = JSON.parse(String(row.content_json));
  const oldGallery = Array.isArray(product.gallery) ? product.gallery : [];
  const gallery = imageUrls.map((url, index) => ({
    ...(oldGallery[index] || {}),
    url,
    alt: oldGallery[index]?.alt || product.imageAlt || product.title || '',
  }));
  const oldVariants = Array.isArray(product.variantImages) ? product.variantImages : [];
  const variantImages = variantImageUrls.length
    ? variantImageUrls.map((url, index) => {
        const previous = oldVariants[index] || {};
        const label = previous.label || `Variant ${index + 1}`;
        return {
          ...previous,
          url,
          alt: previous.alt || `${product.title || product.imageAlt || ''} - ${label}`.trim(),
          label,
          sku: previous.sku || '',
        };
      })
    : oldVariants;
  const structuredData = structuredClone(product.structuredData || {});
  if (structuredData.product) structuredData.product.image = [...imageUrls];
  const updatedProduct = {
    ...product,
    imageUrl: gallery[0].url,
    gallery,
    variantImages,
    structuredData,
  };
  const file = resolve(workDir, `repair-${locale}.sql`);
  writeFileSync(
    file,
    `UPDATE products SET content_json=${quote(
      JSON.stringify(updatedProduct)
    )} WHERE product_id=${quote(productId)} AND locale=${quote(locale)};\n`,
    'utf8'
  );
  run(['wrangler', 'd1', 'execute', 'ouooo-catalog', '--remote', '--file', file], { inherit: true });
  process.stdout.write(`${locale}: updated ${productId} with ${gallery.length} image URL(s).\n`);
}

const verification = query(
  `SELECT locale, json_extract(content_json, '$.imageUrl') AS image_url,
          json_array_length(content_json, '$.gallery') AS gallery_count,
          json_array_length(content_json, '$.variantImages') AS variant_count
   FROM products WHERE ${selector} ORDER BY locale;`
);
for (const row of verification) {
  if (
    String(row.image_url) !== imageUrls[0] ||
    Number(row.gallery_count) !== imageUrls.length ||
    (variantImageUrls.length && Number(row.variant_count) !== variantImageUrls.length)
  ) {
    throw new Error(
      `Verification failed for ${row.locale}: image=${row.image_url}, gallery=${row.gallery_count}, variants=${row.variant_count}`
    );
  }
}
process.stdout.write(
  `Updated and verified ${rows.length} locale row(s) for product ID(s): ${[...productIds].join(',')}\n`
);
