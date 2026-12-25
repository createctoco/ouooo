import type { APIRoute } from 'astro';

import { BUILD_LOCALE, BUILD_SITE_URL, LOCALES } from '~/i18n/config';
import { listProductsBrief } from '~/server/catalog';

export const prerender = false;

const oneLine = (value: string, maximum = 220) => {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maximum ? text.slice(0, maximum).replace(/\s+\S*$/, '') + '...' : text;
};

export const GET: APIRoute = async () => {
  const language = LOCALES[BUILD_LOCALE].label;
  const products = await listProductsBrief(BUILD_LOCALE);
  const lines: string[] = [];
  lines.push('# OUOOO — Product catalog');
  lines.push('');
  lines.push(
    `> Complete product list for ${BUILD_SITE_URL} (${language}). ` +
      `Overview and language links: ${BUILD_SITE_URL}/llms.txt`
  );
  lines.push('');
  lines.push(`## Products (${products.length})`);
  for (const product of products) {
    lines.push(`- [${product.title}](${BUILD_SITE_URL}/products/${product.slug}): ${oneLine(product.summary)}`);
  }
  lines.push('');
  const body = lines.join('\n');
  return new Response(body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, s-maxage=86400, stale-while-revalidate=86400',
    },
  });
};
