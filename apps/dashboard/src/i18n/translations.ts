import type { Dictionary } from './dictionary';
import { en } from './en';
import { vi } from './locales/vi';

export type { TranslationKey } from './en';

export const LANGS = ['en', 'vi'] as const;
export type Lang = (typeof LANGS)[number];

export const LANG_LABELS: Record<Lang, string> = {
  en: 'English',
  vi: 'Tiếng Việt',
};

/** Two-letter code shown on the compact language switch. */
export const LANG_SHORT: Record<Lang, string> = { en: 'EN', vi: 'VI' };

export const translations: Record<Lang, Dictionary> = { en, vi };
