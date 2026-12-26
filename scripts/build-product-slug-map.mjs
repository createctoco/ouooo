import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import localeData from '../src/i18n/locales.json' with { type: 'json' };

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputFile = resolve(root, process.env.OUOOO_SLUG_MAP_OUTPUT || 'src/data/product-slug-map.json');
const locales = Object.keys(localeData.locales);
const defaultLocale = localeData.defaultLocale;

async function readCatalog(locale) {
  const file =
    locale === defaultLocale
      ? resolve(root, 'src/data/site-catalog.json')
      : resolve(root, 'src/data/i18n', locale, 'site-catalog.json');
  const catalog = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(catalog.products)) throw new Error(`Invalid catalog: ${file}`);
  return catalog.products;
}

const byLocale = new Map();
const allIds = new Set();
for (const locale of locales) {
  const products = await readCatalog(locale);
  const map = new Map();
  for (const product of products) {
    const productId = String(product.productId || '').trim();
    const slug = String(product.slug || '').trim();
    if (!productId || !slug) continue;
    if (map.has(productId) && map.get(productId) !== slug) {
      throw new Error(`Slug collision in ${locale} for product ${productId}.`);
    }
    map.set(productId, slug);
    allIds.add(productId);
  }
  byLocale.set(locale, map);
}

const products = {};
for (const productId of [...allIds].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
  const entry = {};
  const englishSlug = byLocale.get(defaultLocale)?.get(productId);
  if (englishSlug) entry.en = englishSlug;

  const localized = [];
  const missing = [];
  for (const locale of locales) {
    if (locale === defaultLocale) continue;
    const slug = byLocale.get(locale)?.get(productId);
    if (slug) localized.push([locale, slug]);
    else missing.push(locale);
  }

  if (localized.length) {
    const counts = new Map();
    for (const [, slug] of localized) counts.set(slug, (counts.get(slug) || 0) + 1);
    let localSlug = localized[0][1];
    let bestCount = 0;
    for (const [, slug] of localized) {
      const count = counts.get(slug) || 0;
      if (count > bestCount) {
        bestCount = count;
        localSlug = slug;
      }
    }
    entry.local = localSlug;
    const overrides = {};
    for (const [locale, slug] of localized) {
      if (slug !== localSlug) overrides[locale] = slug;
    }
    if (Object.keys(overrides).length) entry.slugs = overrides;
  }

  if (missing.length) entry.missing = missing;
  if (Object.keys(entry).length) products[productId] = entry;
}

await writeFile(outputFile, `${JSON.stringify(products, null, 2)}\n`, 'utf8');
process.stdout.write(
  `[OUOOO] Product slug map written: ${Object.keys(products).length} products, ${locales.length} locales -> ${outputFile}\n`
);
