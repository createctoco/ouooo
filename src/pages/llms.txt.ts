import type { APIRoute } from 'astro';

import { BUILD_LOCALE, BUILD_SITE_URL, LOCALES, SUPPORTED_LOCALES } from '~/i18n/config';

export const prerender = false;

const languageLines = SUPPORTED_LOCALES.map((locale) => {
  const { label, host } = LOCALES[locale];
  const current = locale === BUILD_LOCALE ? ' (this site)' : '';
  return `- [${label}](https://${host}/): ${host}${current}`;
});

export const GET: APIRoute = async () => {
  const language = LOCALES[BUILD_LOCALE].label;
  const lines: string[] = [];
  lines.push('# OUOOO');
  lines.push('');
  lines.push(
    '> A curated B2B sourcing catalog for wholesale rosaries, devotional jewelry, and custom religious gifts.'
  );
  lines.push('');
  lines.push(
    `OUOOO (${BUILD_SITE_URL}) is a wholesale product catalog and inquiry site for international buyers. ` +
      `The catalog is published in ${SUPPORTED_LOCALES.length} languages across dedicated regional sites, including ${language}.`
  );
  lines.push(
    'It lists verified products with materials, variants, pricing, and devotional context for international buyers.'
  );
  lines.push('');
  lines.push('## Languages');
  lines.push(...languageLines);
  lines.push('');
  lines.push('## Key sections');
  lines.push('- [Products](/products): the full wholesale product catalog, most recently updated first');
  lines.push('- [Collections](/collections): browse products by category');
  lines.push('- [Sourcing guides](/guides): bead materials, sizing, and market guidance');
  lines.push('- [About](/about): about OUOOO');
  lines.push('- [Contact](/contact): send a wholesale inquiry');
  lines.push('- [Sitemap](/sitemap.xml): every page on this regional site');
  lines.push('');
  lines.push('## Product catalog');
  lines.push(
    `- [llms-products.txt](${BUILD_SITE_URL}/llms-products.txt): the complete product list for ${language}, ` +
      'one line per product with title, URL, and summary'
  );
  lines.push('');
  lines.push('## Content usage');
  lines.push('- Search engines and AI search, citation, and user-initiated agents may index and cite this catalog.');
  lines.push(
    '- Model training and fine-tuning are not permitted. See [robots.txt](/robots.txt) for crawler directives.'
  );
  lines.push('');
  const body = lines.join('\n');
  return new Response(body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, s-maxage=86400, stale-while-revalidate=86400',
    },
  });
};
