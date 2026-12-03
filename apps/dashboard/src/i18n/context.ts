import { createContext } from 'react';
import type { Lang, TranslationKey } from './translations';

export type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

export interface LanguageContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: Translate;
}

export const LanguageContext = createContext<LanguageContextValue | null>(null);
