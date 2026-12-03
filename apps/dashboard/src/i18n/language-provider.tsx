import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { LanguageContext, type Translate } from './context';
import { LANGS, translations, type Lang } from './translations';

const STORAGE_KEY = 'sw-lang';

function isLang(value: string): value is Lang {
  return (LANGS as readonly string[]).includes(value);
}

function detectDefaultLang(): Lang {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && isLang(stored)) return stored;
  } catch {
    // localStorage unavailable: fall through to the browser language.
  }
  const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return isLang(nav) ? nav : 'en';
}

export function LanguageProvider({ children, initialLang }: { children: ReactNode; initialLang?: Lang }) {
  const [lang, setLangState] = useState<Lang>(() => initialLang ?? detectDefaultLang());

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // localStorage unavailable: the choice just won't persist across reloads.
    }
  }, []);

  const t = useCallback<Translate>(
    (key, params) => {
      // Unknown keys (e.g. a dimension the server added later) render as the key itself.
      const template: string = translations[lang][key] ?? translations.en[key] ?? key;
      if (!params) return template;
      return Object.entries(params).reduce((str, [name, value]) => str.replaceAll(`{${name}}`, String(value)), template);
    },
    [lang],
  );

  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}
