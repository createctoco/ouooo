import productSlugMap from '~/data/product-slug-map.json';
import {
  DEFAULT_LOCALE,
  LOCALES,
  PUBLISHED_LOCALES,
  getLocaleSiteUrl,
  type AlternateLanguageLink,
  type SupportedLocale,
} from '~/i18n/config';

export type ProductSlugEntry = {
  en?: string;
  local?: string;
  missing?: string[];
  slugs?: Record<string, string>;
};

const slugMap = productSlugMap as Record<string, ProductSlugEntry>;

export function getProductSlugForLocale(
  entry: ProductSlugEntry | undefined,
  locale: SupportedLocale
): string | undefined {
  if (!entry) return undefined;
  if (locale === DEFAULT_LOCALE) return entry.en;
  if (entry.missing?.includes(locale)) return undefined;
  return entry.slugs?.[locale] || entry.local;
}

export function getProductAlternates(
  productId: string,
  currentLocale: SupportedLocale,
  currentSlug: string
): { alternates: AlternateLanguageLink[]; alternateUrls: Partial<Record<SupportedLocale, string>> } {
  const entry = slugMap[String(productId)];
  const alternateUrls: Partial<Record<SupportedLocale, string>> = {};
  const alternates: AlternateLanguageLink[] = [];

  for (const locale of PUBLISHED_LOCALES) {
    let slug = getProductSlugForLocale(entry, locale);
    if (locale === currentLocale) slug = currentSlug || slug;
    if (!slug) continue;
    const href = `${getLocaleSiteUrl(locale)}/products/${slug}`;
    alternateUrls[locale] = href;
    alternates.push({ hrefLang: LOCALES[locale].hreflang, href });
  }

  // If the map is stale or a product is brand new, keep the current page valid
  // instead of emitting broken alternates to locales that may not have it.
  if (!alternateUrls[currentLocale]) {
    const href = `${getLocaleSiteUrl(currentLocale)}/products/${currentSlug}`;
    alternateUrls[currentLocale] = href;
    alternates.push({ hrefLang: LOCALES[currentLocale].hreflang, href });
  }

  if (entry?.en) {
    alternates.push({
      hrefLang: 'x-default',
      href: `${getLocaleSiteUrl(DEFAULT_LOCALE)}/products/${entry.en}`,
    });
  } else if (currentLocale === DEFAULT_LOCALE) {
    alternates.push({
      hrefLang: 'x-default',
      href: `${getLocaleSiteUrl(DEFAULT_LOCALE)}/products/${currentSlug}`,
    });
  }

  return { alternates, alternateUrls };
}
