import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { FlowVoiceSchema, VOICE_PREVIEW_TEXT_MAX, type Entity, type FlowVoiceGender, type FlowVoiceListing } from '@scenewright/shared';
import { apiUrl, errorMessage } from '../../api/client';
import { getJob } from '../../api/queue';
import { listFlowVoices, patchEntity, previewFlowVoice } from '../../api/resources';
import { useTranslation } from '../../i18n/use-translation';
import { Button } from '../ui/button';

type Voice = FlowVoiceListing['voices'][number];
type Filter = 'all' | FlowVoiceGender;
const FILTERS: readonly Filter[] = ['all', 'female', 'male', 'ungendered'];

/** How often a running preview job is checked, and for how long. */
const POLL_MS = 3000;
const POLL_LIMIT_MS = 5 * 60 * 1000;

interface Props {
  projectId: string;
  entity: Entity;
  /** The entity already has a Flow character: a new pick applies to the next character made for it. */
  hasFlowCharacter: boolean;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}

/**
 * Pick the Flow voice of a character: browse Flow's voices by gender, play
 * Flow's stock sample of each, have Flow speak the character's own line in the
 * chosen voice, then save it as the entity's `flow_voice` and `voice_style`.
 */
export default function VoicePicker({ projectId, entity, hasFlowCharacter, onSaved, onError }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<FlowVoiceListing | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [chosen, setChosen] = useState<string | null>(entity.flow_voice);
  const [line, setLine] = useState('');
  const [style, setStyle] = useState(entity.voice_style ?? '');
  const [previewing, setPreviewing] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open || listing) return;
    const controller = new AbortController();
    listFlowVoices(controller.signal).then(setListing, (err: unknown) => {
      if (!controller.signal.aborted) onError(errorMessage(err));
    });
    return () => controller.abort();
  }, [open, listing, onError]);

  // Bring the chosen voice into view once the list shows.
  useEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [listing]);

  function play(url: string) {
    const el = audio.current;
    if (!el) return;
    el.src = url;
    el.play().catch((err: unknown) => setStatus(t('voice.playFailed', { error: errorMessage(err) })));
  }

  async function preview() {
    if (!chosen || !line.trim()) return;
    setPreviewing(true);
    setStatus(t('voice.preview.asking'));
    try {
      const outcome = await previewFlowVoice(projectId, { voice: chosen, text: line.trim(), ...(style.trim() ? { style: style.trim() } : {}) });
      if (outcome.status === 'queued') {
        setStatus(t('voice.preview.queued', { voice: outcome.voice }));
        const started = Date.now();
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          if (!alive.current) return;
          const job = await getJob(outcome.job.id);
          if (job.status === 'SUCCEEDED') break;
          if (job.status === 'FAILED' || job.status === 'CANCELLED') throw new Error(job.error_message ?? job.status);
          if (Date.now() - started > POLL_LIMIT_MS) throw new Error(t('voice.preview.tooLong'));
        }
      }
      if (!alive.current) return;
      setStatus(t('voice.preview.ready', { voice: outcome.voice }));
      play(apiUrl(outcome.url));
    } catch (err) {
      if (alive.current) setStatus(t('voice.preview.failed', { error: errorMessage(err) }));
    } finally {
      if (alive.current) setPreviewing(false);
    }
  }

  async function save() {
    const voice = FlowVoiceSchema.safeParse(chosen);
    if (!voice.success) {
      onError(t('voice.unsupported', { voice: chosen ?? '' }));
      return;
    }
    setSaving(true);
    try {
      await patchEntity(entity.id, { flow_voice: voice.data, voice_style: style.trim() === '' ? null : style.trim() });
      setOpen(false);
      onSaved(t(hasFlowCharacter ? 'voice.savedForNext' : 'voice.saved', { name: entity.name, voice: voice.data }));
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const current = entity.flow_voice ? t('voice.current', { voice: entity.flow_voice }) : t('voice.none');
  if (!open) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{current}</span>
        <Button variant="outline" size="sm" className="w-full" onClick={() => setOpen(true)}>
          {t(entity.flow_voice ? 'voice.change' : 'voice.choose')}
        </Button>
      </div>
    );
  }

  const voices = (listing?.voices ?? []).filter((voice) => filter === 'all' || voice.gender === filter);
  const row = (voice: Voice) => {
    const selected = voice.name === chosen;
    return (
      <li key={voice.name} className="flex items-center gap-1.5 rounded px-1.5 py-1" style={{ background: selected ? 'var(--card)' : 'transparent', border: `1px solid ${selected ? 'var(--accent)' : 'transparent'}` }}>
        <button type="button" className="flex-1 min-w-0 text-left" aria-pressed={selected} title={voice.description} onClick={() => setChosen(voice.name)}>
          <span className="block text-[11px] font-semibold">{voice.name}</span>
          <span className="block text-[10px] truncate" style={{ color: 'var(--muted)' }}>{voice.description}</span>
        </button>
        <Button variant="ghost" size="sm" aria-label={t('voice.playSample', { voice: voice.name })} title={t('voice.playSample', { voice: voice.name })} onClick={() => play(voice.sample_url)}>
          <Play />
        </Button>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-1.5 rounded-md p-2" style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}>
      <audio ref={audio} hidden />
      <div className="flex flex-wrap gap-1" role="group" aria-label={t('voice.filter')}>
        {FILTERS.map((f) => (
          <Button key={f} variant={filter === f ? 'secondary' : 'ghost'} size="sm" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {t(`voice.gender.${f}`)}
          </Button>
        ))}
      </div>
      {listing ? (
        <ul ref={list} className="flex flex-col gap-0.5 overflow-y-auto" style={{ maxHeight: 220 }} aria-label={t('voice.list')}>
          {voices.map(row)}
        </ul>
      ) : (
        <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{t('voice.loading')}</span>
      )}
      {listing?.source === 'builtin' && <span className="text-[9px]" style={{ color: 'var(--muted)' }}>{t('voice.builtin')}</span>}
      <label className="flex flex-col gap-0.5 text-[10px]" style={{ color: 'var(--muted)' }}>
        {t('voice.line', { n: line.length, max: VOICE_PREVIEW_TEXT_MAX })}
        <textarea
          className="rounded px-1.5 py-1 text-[11px]"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)' }}
          rows={2}
          maxLength={VOICE_PREVIEW_TEXT_MAX}
          placeholder={t('voice.linePlaceholder', { name: entity.name })}
          value={line}
          onChange={(event) => setLine(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-0.5 text-[10px]" style={{ color: 'var(--muted)' }}>
        {t('voice.style')}
        <input
          className="rounded px-1.5 py-1 text-[11px]"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)' }}
          maxLength={500}
          placeholder={t('voice.stylePlaceholder')}
          value={style}
          onChange={(event) => setStyle(event.target.value)}
        />
      </label>
      <Button variant="outline" size="sm" className="w-full" disabled={!chosen || !line.trim() || previewing} title={t('voice.preview.hint')} onClick={() => void preview()}>
        {t('voice.preview.run', { voice: chosen ?? '…' })}
      </Button>
      {status && (
        <span className="text-[10px]" role="status" style={{ color: 'var(--muted)' }}>
          {status}
        </span>
      )}
      <div className="flex flex-col gap-1.5 pt-1">
        <Button variant="default" size="sm" className="w-full" disabled={!chosen || saving} onClick={() => void save()}>
          {t('voice.save', { voice: chosen ?? '…' })}
        </Button>
        <Button variant="ghost" size="sm" className="w-full" disabled={saving} onClick={() => setOpen(false)}>
          {t('voice.cancel')}
        </Button>
      </div>
    </div>
  );
}
