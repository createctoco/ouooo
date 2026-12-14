import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const requestedSlugs = [
  ...new Set(
    String(process.env.OUOOO_DELETE_PRODUCT_SLUGS || '')
      .split(/[\n,]+/)
      .map((value) => value.trim())
      .filter(Boolean)
  ),
];
const workDir = resolve(root, '.d1/product-delete');
const quote = (value) => `'${String(value ?? '').replaceAll("'", "''")}'`;

if (!requestedSlugs.length) throw new Error('OUOOO_DELETE_PRODUCT_SLUGS is required.');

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

function executeFile(locale) {
  const file = resolve(workDir, `delete-${locale}.sql`);
  run(['wrangler', 'd1', 'execute', 'ouooo-catalog', '--remote', '--file', file], { inherit: true });
}

const updatedAtOf = (product) =>
  String(
    product.localization?.translations?.en?.updatedAt || product.localization?.sourceHash || new Date().toISOString()
  );
const indexPayloadOf = (products) => {
  const ordered = [...products].sort((left, right) => {
    const leftUpdated = updatedAtOf(left);
    const rightUpdated = updatedAtOf(right);
    if (leftUpdated !== rightUpdated) return leftUpdated < rightUpdated ? 1 : -1;
    return String(left.productId) < String(right.productId) ? 1 : -1;
  });
  const order = ordered.map((product) => ({
    id: String(product.productId),
    slug: String(product.slug),
    updatedAt: updatedAtOf(product),
  }));
  const briefs = ordered.map((product) => ({
    id: String(product.productId),
    slug: String(product.slug),
    title: String(product.title || ''),
    summary: String(product.summary || ''),
    keywords: [
      product.sku,
      product.eyebrow,
      ...(product.categories || []).flatMap((category) => [category.name, category.slug]),
      ...(product.features || []),
      ...(product.applications || []),
    ]
      .filter(Boolean)
      .join(' '),
  }));
  const categories = {};
  const collectionMap = new Map();
  for (const product of ordered) {
    const currentProductId = String(product.productId);
    const categorySlugs = [];
    const content = JSON.stringify(product);
    for (const category of product.categories || []) {
      if (!category?.slug) continue;
      const slug = String(category.slug);
      categorySlugs.push(slug);
      const entry = collectionMap.get(slug) || {
        slug,
        name: String(category.name || slug),
        count: 0,
        featuredProductId: currentProductId,
        featuredContent: content,
      };
      entry.count += 1;
      if (content < entry.featuredContent) {
        entry.featuredContent = content;
        entry.featuredProductId = currentProductId;
      }
      collectionMap.set(slug, entry);
    }
    categories[currentProductId] = categorySlugs;
  }
  const collections = [...collectionMap.values()]
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : left.slug < right.slug ? -1 : 1))
    .map(({ slug, name, count, featuredProductId }) => ({ slug, name, count, featuredProductId }));
  return JSON.stringify({
    productCount: ordered.length,
    order,
    collections,
    briefs,
    sitemap: {
      products: ordered.map((product) => String(product.slug)),
      collections: collections.map((entry) => entry.slug),
    },
    categories,
  });
};

mkdirSync(workDir, { recursive: true });
const matchingRows = query(
  `SELECT product_id, locale, slug, json_extract(content_json, '$.title') AS title
   FROM products WHERE slug IN (${requestedSlugs.map(quote).join(',')})
   ORDER BY locale, product_id;`
);
const matchedSlugs = new Set(matchingRows.map((row) => String(row.slug)));
const missingSlugs = requestedSlugs.filter((slug) => !matchedSlugs.has(slug));
if (missingSlugs.length) throw new Error(`Products not found: ${missingSlugs.join(', ')}`);

const productIds = [...new Set(matchingRows.map((row) => String(row.product_id)))];
if (!productIds.length) throw new Error('No matching product IDs found.');
for (const row of matchingRows) {
  process.stdout.write(`Matched ${row.locale}: ${row.product_id} | ${row.slug} | ${row.title}\n`);
}

const locales = query('SELECT DISTINCT locale FROM products ORDER BY locale;').map((row) => String(row.locale));
const idSql = productIds.map(quote).join(',');
let updatedLocales = 0;
for (const locale of locales) {
  const rows = query(`SELECT content_json FROM products WHERE locale=${quote(locale)};`);
  const products = rows.map((row) => JSON.parse(String(row.content_json)));
  const remaining = products.filter((product) => !productIds.includes(String(product.productId || product.sourceId)));
  if (remaining.length === products.length) {
    process.stdout.write(`${locale}: products not present, skipped.\n`);
    continue;
  }

  const indexPayload = indexPayloadOf(remaining);
  const statements = [
    `DELETE FROM product_categories WHERE locale=${quote(locale)} AND product_id IN (${idSql});`,
    `DELETE FROM products WHERE locale=${quote(locale)} AND product_id IN (${idSql});`,
    `DELETE FROM catalog_index WHERE locale=${quote(locale)};`,
  ];
  for (let offset = 0, chunk = 0; offset < indexPayload.length; offset += 32000, chunk += 1) {
    statements.push(
      `INSERT INTO catalog_index (locale, chunk, payload) VALUES (${quote(locale)}, ${chunk}, ${quote(
        indexPayload.slice(offset, offset + 32000)
      )});`
    );
  }
  writeFileSync(resolve(workDir, `delete-${locale}.sql`), `${statements.join('\n')}\n`, 'utf8');
  executeFile(locale);
  updatedLocales += 1;
  process.stdout.write(`${locale}: deleted ${products.length - remaining.length} product(s).\n`);
}

const productVerification = query(`SELECT COUNT(*) AS count FROM products WHERE product_id IN (${idSql});`);
const categoryVerification = query(`SELECT COUNT(*) AS count FROM product_categories WHERE product_id IN (${idSql});`);
if (Number(productVerification[0]?.count || 0) !== 0) {
  throw new Error(`Product verification failed: ${productVerification[0]?.count} rows remain.`);
}
if (Number(categoryVerification[0]?.count || 0) !== 0) {
  throw new Error(`Category verification failed: ${categoryVerification[0]?.count} rows remain.`);
}
process.stdout.write(
  `Deleted and verified ${productIds.length} product ID(s) across ${updatedLocales}/${locales.length} locales.\n`
);
process.stdout.write(`Deleted product IDs: ${productIds.join(',')}\n`);
