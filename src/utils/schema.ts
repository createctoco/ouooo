import { BUILD_LOCALE_CONFIG, BUILD_SITE_URL } from '~/i18n/config';

export const MAIN_SITE_URL = 'https://ouooo.com';
export const ORGANIZATION_ID = `${MAIN_SITE_URL}/#organization`;
export const ORGANIZATION_LOGO_URL = `${MAIN_SITE_URL}/logo.svg`;
export const DEFAULT_OG_IMAGE_PATH = '/og/ouooo-og.jpg';
export const DEFAULT_OG_IMAGE_URL = `${MAIN_SITE_URL}${DEFAULT_OG_IMAGE_PATH}`;

export type SchemaNode = Record<string, unknown>;

export function organizationSchema(): SchemaNode {
  return {
    '@type': 'Organization',
    '@id': ORGANIZATION_ID,
    name: 'OUOOO',
    legalName: 'Mecrt (Yiwu) International Trade Co., Ltd',
    url: MAIN_SITE_URL,
    logo: ORGANIZATION_LOGO_URL,
    foundingDate: '2015',
    sameAs: ['https://rosarysupply.com', 'https://ctoco.com'],
    contactPoint: [
      {
        '@type': 'ContactPoint',
        contactType: 'sales',
        email: 'intl@ouooo.com',
        availableLanguage: ['English', 'Chinese'],
      },
    ],
  };
}

export function websiteSchema(siteUrl = BUILD_SITE_URL, inLanguage = BUILD_LOCALE_CONFIG.hreflang): SchemaNode {
  return {
    '@type': 'WebSite',
    '@id': `${siteUrl}/#website`,
    url: siteUrl,
    name: 'OUOOO',
    inLanguage,
    publisher: { '@id': ORGANIZATION_ID },
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${siteUrl}/products?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

export function webPageSchema({
  url,
  name,
  description,
  type = 'WebPage',
  id,
  breadcrumbId,
  locale = BUILD_LOCALE_CONFIG.hreflang,
}: {
  url: string;
  name: string;
  description?: string;
  type?: string;
  id?: string;
  breadcrumbId?: string;
  locale?: string;
}): SchemaNode {
  return {
    '@type': type,
    '@id': id || `${url}#webpage`,
    url,
    name,
    ...(description ? { description } : {}),
    inLanguage: locale,
    isPartOf: { '@id': `${BUILD_SITE_URL}/#website` },
    publisher: { '@id': ORGANIZATION_ID },
    ...(breadcrumbId ? { breadcrumb: { '@id': breadcrumbId } } : {}),
  };
}

export function breadcrumbSchema(items: Array<{ name: string; url: string }>, id: string): SchemaNode {
  return {
    '@type': 'BreadcrumbList',
    '@id': id,
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function itemListSchema(
  items: Array<{ name?: string; url: string }>,
  id: string,
  numberOfItems?: number
): SchemaNode {
  return {
    '@type': 'ItemList',
    '@id': id,
    numberOfItems: numberOfItems ?? items.length,
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      url: item.url,
      ...(item.name ? { name: item.name } : {}),
    })),
  };
}

export function absoluteUrl(path: string, base = BUILD_SITE_URL): string {
  return new URL(path, base).toString();
}
