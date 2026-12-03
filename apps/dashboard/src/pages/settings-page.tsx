import { useCallback, useEffect, useState } from 'react';
import { Globe, RefreshCw } from 'lucide-react';
import type { CliProvider, CliRole, RoleEntry } from '@scenewright/shared';
import { errorMessage } from '../api/client';
import { getCliRoles, listProviderModels, patchCliRole, type CliRolesResponse, type ProviderModel } from '../api/resources';
import { Button } from '../components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { LANGS, LANG_LABELS, type Lang } from '../i18n/translations';
import { useTranslation } from '../i18n/use-translation';

const DEFAULT_OPTION = '__default__';
const CUSTOM_OPTION = '__custom__';
const CONTROL_CLASS = 'text-xs px-2 py-1.5 rounded outline-none w-full';
const CONTROL_STYLE = { background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' };

function same(a: RoleEntry, b: RoleEntry | undefined): boolean {
  return !!b && a.provider === b.provider && a.model === b.model && a.effort === b.effort;
}

export default function SettingsPage() {
  const { lang, setLang, t } = useTranslation();
  const [data, setData] = useState<CliRolesResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<CliRole, RoleEntry>>>({});
  const [models, setModels] = useState<Partial<Record<CliProvider, ProviderModel[]>>>({});
  const [modelsLoading, setModelsLoading] = useState<Partial<Record<CliProvider, boolean>>>({});
  const [custom, setCustom] = useState<Partial<Record<CliRole, boolean>>>({});
  const [saving, setSaving] = useState<Partial<Record<CliRole, boolean>>>({});
  const [saveState, setSaveState] = useState<Partial<Record<CliRole, { ok: boolean; text: string }>>>({});

  const loadModels = useCallback(async (provider: CliProvider, force: boolean) => {
    if (provider === 'manual') return;
    setModelsLoading((prev) => ({ ...prev, [provider]: true }));
    try {
      const res = await listProviderModels(provider, force);
      setModels((prev) => ({ ...prev, [provider]: res.models }));
    } catch {
      // An unreachable catalog is not fatal: the role still accepts a custom slug.
      setModels((prev) => ({ ...prev, [provider]: [] }));
    } finally {
      setModelsLoading((prev) => ({ ...prev, [provider]: false }));
    }
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await getCliRoles();
      setData(res);
      setDrafts({ ...res.roles });
      setCustom({});
      setSaveState({});
      for (const provider of new Set(Object.values(res.roles).map((r) => r.provider))) void loadModels(provider, false);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [loadModels]);

  useEffect(() => {
    void load();
  }, [load]);

  function updateDraft(role: CliRole, patch: Partial<RoleEntry>) {
    setDrafts((prev) => {
      const current = prev[role];
      return current ? { ...prev, [role]: { ...current, ...patch } } : prev;
    });
    setSaveState((prev) => ({ ...prev, [role]: undefined }));
  }

  function changeProvider(role: CliRole, provider: CliProvider) {
    // A model slug from one CLI means nothing to another, and effort ladders differ.
    const efforts = data?.providers.find((p) => p.provider === provider)?.efforts ?? [];
    const effort = drafts[role]?.effort;
    updateDraft(role, { provider, model: null, effort: effort && efforts.includes(effort) ? effort : null });
    setCustom((prev) => ({ ...prev, [role]: false }));
    if (!models[provider]) void loadModels(provider, false);
  }

  async function save(role: CliRole) {
    const draft = drafts[role];
    if (!draft) return;
    const model = draft.model?.trim() ? draft.model.trim() : null;
    setSaving((prev) => ({ ...prev, [role]: true }));
    try {
      const res = await patchCliRole(role, { ...draft, model });
      setData((prev) => (prev ? { ...prev, roles: res.roles } : prev));
      setDrafts((prev) => ({ ...prev, [role]: res.roles[role] }));
      setSaveState((prev) => ({ ...prev, [role]: { ok: true, text: t('settings.saved') } }));
    } catch (err) {
      setSaveState((prev) => ({ ...prev, [role]: { ok: false, text: errorMessage(err) } }));
    } finally {
      setSaving((prev) => ({ ...prev, [role]: false }));
    }
  }

  const languageCard = (
    <Card className="py-4">
      <CardHeader>
        <CardTitle className="text-xs tracking-widest uppercase flex items-center gap-1.5">
          <Globe size={13} style={{ color: 'var(--accent)' }} />
          {t('settings.language.title')}
        </CardTitle>
        <CardDescription className="text-[11px]">{t('settings.language.desc')}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="max-w-xs">
          <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} className={CONTROL_CLASS} style={CONTROL_STYLE} aria-label={t('app.language')}>
            {LANGS.map((l) => <option key={l} value={l}>{LANG_LABELS[l]}</option>)}
          </select>
        </div>
      </CardContent>
    </Card>
  );

  if (!data) {
    return (
      <div className="flex flex-col gap-4">
        {languageCard}
        {loadError ? (
          <div className="flex flex-col items-start gap-2.5">
            <span className="text-xs" style={{ color: 'var(--red)' }}>{t('settings.loadFailed')} {loadError}</span>
            <Button variant="outline" size="sm" onClick={() => void load()}>{t('settings.retry')}</Button>
          </div>
        ) : (
          <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('settings.loading')}</div>
        )}
      </div>
    );
  }

  const roles = Object.keys(data.roles) as CliRole[];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-lg font-semibold">{t('settings.title')}</h1>
        <span className="text-[11px]" style={{ color: 'var(--muted)' }}>{t('settings.desc')}</span>
      </div>
      {languageCard}

      <Card className="py-4">
        <CardHeader><CardTitle className="text-xs tracking-widest uppercase">{t('settings.providers.title')}</CardTitle></CardHeader>
        <CardContent>
          <div className="flex flex-col gap-1.5">
            {data.providers.map((p) => (
              <div key={p.provider} className="flex items-center gap-3 text-[11px]">
                <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: p.installed ? 'var(--green)' : 'var(--red)' }} />
                <span style={{ width: 90 }}>{p.binary ?? p.provider}</span>
                <span style={{ color: 'var(--muted)' }}>
                  {p.binary === null ? t('settings.providers.noBinary') : p.installed ? t('settings.providers.installed') : t('settings.providers.missing')}
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {roles.length === 0 && <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('settings.empty')}</div>}
      {roles.map((role) => {
        const draft = drafts[role];
        if (!draft) return null;
        const meta = data.known_roles[role];
        const info = data.providers.find((p) => p.provider === draft.provider);
        const list = models[draft.provider] ?? [];
        const busyModels = modelsLoading[draft.provider] ?? false;
        const isCustom = custom[role] ?? false;
        const known = draft.model !== null && list.some((m) => m.id === draft.model);
        const manual = draft.provider === 'manual';
        const dirty = !same(draft, data.roles[role]);
        const state = saveState[role];

        return (
          <Card key={role} className="py-4">
            <CardHeader>
              <CardTitle className="text-xs tracking-widest uppercase">{meta.label}</CardTitle>
              <CardDescription className="text-[11px]">{meta.description}</CardDescription>
              <CardAction>
                <span className="text-[9px] tracking-widest" style={{ color: dirty ? 'var(--yellow)' : 'var(--muted)' }}>{dirty ? t('settings.unsaved') : t('settings.inSync')}</span>
              </CardAction>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3.5 items-start" style={{ gridTemplateColumns: '1fr 1.6fr 1fr' }}>
                <div className="flex flex-col gap-1">
                  <span className="text-[9px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('settings.field.agent')}</span>
                  <select value={draft.provider} onChange={(e) => changeProvider(role, e.target.value as CliProvider)} className={CONTROL_CLASS} style={CONTROL_STYLE} aria-label={`${meta.label} ${t('settings.field.agent')}`}>
                    {data.providers.map((p) => (
                      <option key={p.provider} value={p.provider} disabled={!p.installed}>
                        {p.installed ? (p.binary ?? p.provider) : `${p.binary ?? p.provider} · ${t('settings.notInstalled')}`}
                      </option>
                    ))}
                  </select>
                  {info && !info.installed && info.binary && <span className="text-[10px]" style={{ color: 'var(--red)' }}>{t('settings.installHint', { binary: info.binary })}</span>}
                  {manual && <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{t('settings.manualHint')}</span>}
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-[9px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('settings.field.model')}</span>
                  <div className="flex items-center gap-1.5">
                    {isCustom ? (
                      <input value={draft.model ?? ''} onChange={(e) => updateDraft(role, { model: e.target.value === '' ? null : e.target.value })} placeholder={t('settings.modelCustomPlaceholder')} className={CONTROL_CLASS} style={CONTROL_STYLE} />
                    ) : (
                      <select
                        value={draft.model ?? DEFAULT_OPTION}
                        disabled={manual}
                        onChange={(e) => {
                          if (e.target.value === CUSTOM_OPTION) {
                            setCustom((prev) => ({ ...prev, [role]: true }));
                            updateDraft(role, { model: null });
                          } else updateDraft(role, { model: e.target.value === DEFAULT_OPTION ? null : e.target.value });
                        }}
                        className={CONTROL_CLASS}
                        style={CONTROL_STYLE}
                      >
                        <option value={DEFAULT_OPTION}>{t('settings.optionDefault')}</option>
                        {list.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                        {draft.model !== null && !known && <option value={draft.model}>{draft.model}</option>}
                        <option value={CUSTOM_OPTION}>{t('settings.optionCustom')}</option>
                      </select>
                    )}
                    <Button variant="outline" size="icon-xs" aria-label={t('settings.refreshModels')} title={t('settings.refreshModels')} disabled={busyModels || manual} onClick={() => void loadModels(draft.provider, true)}>
                      <RefreshCw className={busyModels ? 'animate-spin' : undefined} />
                    </Button>
                  </div>
                  {!manual && (
                    <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{busyModels ? t('settings.modelsLoading') : list.length === 0 ? t('settings.modelsEmpty') : ''}</span>
                  )}
                  {isCustom && (
                    <button type="button" className="text-[10px] text-left bg-transparent border-0 p-0" style={{ color: 'var(--accent)' }} onClick={() => { setCustom((prev) => ({ ...prev, [role]: false })); updateDraft(role, { model: null }); }}>
                      {t('settings.modelBackToList')}
                    </button>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-[9px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('settings.field.effort')}</span>
                  <select value={draft.effort ?? DEFAULT_OPTION} disabled={manual} onChange={(e) => updateDraft(role, { effort: e.target.value === DEFAULT_OPTION ? null : e.target.value })} className={CONTROL_CLASS} style={CONTROL_STYLE}>
                    <option value={DEFAULT_OPTION}>{t('settings.optionDefault')}</option>
                    {(info?.efforts ?? []).map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-3 pt-3.5">
                <Button size="sm" disabled={!dirty || (saving[role] ?? false)} onClick={() => void save(role)}>{saving[role] ? t('settings.saving') : t('settings.save')}</Button>
                {state && <span className="text-[10px]" style={{ color: state.ok ? 'var(--green)' : 'var(--red)' }}>{state.text}</span>}
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
