import { cn } from '../lib/utils';
import { LANGS, LANG_LABELS, LANG_SHORT } from '../i18n/translations';
import { useTranslation } from '../i18n/use-translation';

/** EN | VI segmented switch. `full` spells the language names out. */
export default function LanguageSwitch({ full = false, className }: { full?: boolean; className?: string }) {
  const { lang, setLang, t } = useTranslation();
  return (
    <div role="radiogroup" aria-label={t('app.language')} className={cn('inline-flex items-center gap-0.5 rounded-lg p-0.5', className)} style={{ background: 'var(--sunken)', border: '1px solid var(--border)' }}>
      {LANGS.map((l) => {
        const active = l === lang;
        return (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={active}
            title={LANG_LABELS[l]}
            onClick={() => setLang(l)}
            className={cn(
              'rounded-md px-2.5 text-xs font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]',
              full ? 'h-9 px-3.5' : 'h-9 sm:h-7',
              active ? 'shadow-sm' : 'hover:text-[var(--text)]',
            )}
            style={active ? { background: 'var(--card-hover)', color: 'var(--text)' } : { color: 'var(--muted)' }}
          >
            {full ? LANG_LABELS[l] : LANG_SHORT[l]}
          </button>
        );
      })}
    </div>
  );
}
