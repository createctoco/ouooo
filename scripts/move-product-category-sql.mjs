import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
let productId = String(process.env.OUOOO_PRODUCT_ID || '').trim();
const productSlug = String(process.env.OUOOO_PRODUCT_SLUG || '').trim();
const targetSlug = String(process.env.OUOOO_TARGET_CATEGORY_SLUG || '').trim();
const targetId = String(process.env.OUOOO_TARGET_CATEGORY_ID || '').trim();
const workDir = resolve(root, '.d1/category-move');
const quote = (value) => `'${String(value ?? '').replaceAll("'", "''")}'`;

if ((!productId && !productSlug) || !targetSlug || !targetId) {
  throw new Error(
    'Provide OUOOO_PRODUCT_ID or OUOOO_PRODUCT_SLUG, plus OUOOO_TARGET_CATEGORY_SLUG and OUOOO_TARGET_CATEGORY_ID.'
  );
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

function executeFile(locale) {
  const file = resolve(workDir, `move-${locale}.sql`);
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
if (!productId) {
  const matches = query(
    `SELECT product_id FROM products WHERE slug=${quote(productSlug)} ORDER BY locale='en' DESC LIMIT 1;`
  );
  productId = String(matches[0]?.product_id || '').trim();
  if (!productId) throw new Error(`No product found for slug: ${productSlug}`);
  process.stdout.write(`Resolved ${productSlug} to product ID ${productId}.\n`);
}
const categoryNames = new Map(
  query(
    `SELECT locale, MIN(category_name) AS name FROM product_categories WHERE category_slug=${quote(
      targetSlug
    )} GROUP BY locale;`
  ).map((row) => [String(row.locale), String(row.name || targetSlug)])
);
const locales = query('SELECT DISTINCT locale FROM products ORDER BY locale;').map((row) => String(row.locale));

let updatedLocales = 0;
for (const locale of locales) {
  const rows = query(`SELECT content_json FROM products WHERE locale=${quote(locale)};`);
  const products = rows.map((row) => JSON.parse(String(row.content_json)));
  const index = products.findIndex((product) => String(product.productId || product.sourceId) === productId);
  if (index < 0) {
    process.stdout.write(`${locale}: product not published, skipped.\n`);
    continue;
  }

  const category = {
    id: targetId,
    name: categoryNames.get(locale) || targetSlug,
    slug: targetSlug,
  };
  products[index] = { ...products[index], categories: [category] };
  const indexPayload = indexPayloadOf(products);
  const statements = [
    `UPDATE products SET content_json=${quote(
      JSON.stringify(products[index])
    )} WHERE product_id=${quote(productId)} AND locale=${quote(locale)};`,
    `DELETE FROM product_categories WHERE product_id=${quote(productId)} AND locale=${quote(locale)};`,
    `INSERT INTO product_categories (product_id, locale, category_slug, category_name) VALUES (${quote(
      productId
    )}, ${quote(locale)}, ${quote(targetSlug)}, ${quote(category.name)});`,
    `DELETE FROM catalog_index WHERE locale=${quote(locale)};`,
  ];
  for (let offset = 0, chunk = 0; offset < indexPayload.length; offset += 32000, chunk += 1) {
    statements.push(
      `INSERT INTO catalog_index (locale, chunk, payload) VALUES (${quote(locale)}, ${chunk}, ${quote(
        indexPayload.slice(offset, offset + 32000)
      )});`
    );
  }
  writeFileSync(resolve(workDir, `move-${locale}.sql`), `${statements.join('\n')}\n`, 'utf8');
  executeFile(locale);
  updatedLocales += 1;
  process.stdout.write(`${locale}: moved to ${targetSlug} (${category.name}).\n`);
}

const verification = query(
  `SELECT locale, json_extract(content_json, '$.categories[0].slug') AS slug,
          json_extract(content_json, '$.categories[0].name') AS name
   FROM products WHERE product_id=${quote(productId)} ORDER BY locale;`
);
for (const row of verification) {
  if (String(row.slug) !== targetSlug) {
    throw new Error(`Verification failed for ${row.locale}: category=${row.slug}`);
  }
}
const categoryVerification = query(
  `SELECT locale, category_slug, category_name FROM product_categories
   WHERE product_id=${quote(productId)} ORDER BY locale;`
);
for (const row of categoryVerification) {
  if (String(row.category_slug) !== targetSlug) {
    throw new Error(`Category-row verification failed for ${row.locale}: category=${row.category_slug}`);
  }
}
if (categoryVerification.length !== verification.length) {
  throw new Error(
    `Category-row count ${categoryVerification.length} does not match product count ${verification.length}.`
  );
}
process.stdout.write(`Updated ${updatedLocales}/${locales.length} locales and verified ${verification.length} rows.\n`);
