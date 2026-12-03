import type { Dictionary } from './dictionary';
import { en } from './en';
import { hi } from './locales/hi';
import { id } from './locales/id';
import { ja } from './locales/ja';
import { ko } from './locales/ko';
import { tr } from './locales/tr';
import { vi } from './locales/vi';
import { zh } from './locales/zh';

export type { TranslationKey } from './en';

export const LANGS = ['en', 'vi', 'tr', 'hi', 'id', 'zh', 'ko', 'ja'] as const;
export type Lang = (typeof LANGS)[number];

export const LANG_LABELS: Record<Lang, string> = {
  en: 'English',
  vi: 'Tiếng Việt',
  tr: 'Türkçe',
  hi: 'हिन्दी',
  id: 'Bahasa Indonesia',
  zh: '中文',
  ko: '한국어',
  ja: '日本語',
};

export const translations: Record<Lang, Dictionary> = { en, vi, tr, hi, id, zh, ko, ja };
