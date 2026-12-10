import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { Orientation, ReviewFeedback, ReviewMode, ReviewRating, Scene } from '@scenewright/shared';
import { errorMessage } from '../../api/client';
import { putReviewFeedback, reviewScene } from '../../api/resources';
import { chainLabel } from '../../i18n/labels';
import { useTranslation } from '../../i18n/use-translation';
import { sceneClipUrl, sceneMediaUrl } from '../../lib/media';
import { CARD_H, CARD_W, computeLayout, fitView } from '../../lib/review-layout';
import { RATINGS, feedbackStats, markDone, setAiReview, setNotes, toggleRating } from '../../lib/review-feedback';
import { Button } from '../ui/button';
import AiReviewPanel from './ai-review-panel';
import FeedbackSummary from './feedback-summary';

interface ReviewBoardProps {
  videoId: string;
  videoTitle: string;
  scenes: Scene[];
  orientation: Orientation;
  initialFeedback: ReviewFeedback;
  initialSceneId?: string | null;
}

const RATING_COLORS: Record<ReviewRating, string> = { good: 'var(--green)', redo: 'var(--red)', skip: 'var(--yellow)' };
const SAVE_DELAY_MS = 400;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

/**
 * The scene review board, ported from Flow Kit's tools/review_board.html:
 * chains laid out on a pannable canvas, a detail panel with the clip, a
 * good / redo / skip rating with notes and history, and the AI review. The
 * feedback is stored on the server per video, so agents can read it back.
 */
export default function ReviewBoard({ videoId, videoTitle, scenes, orientation, initialFeedback, initialSceneId }: ReviewBoardProps) {
  const { t } = useTranslation();
  const ordered = useMemo(() => [...scenes].sort((a, b) => a.display_order - b.display_order), [scenes]);
  const layout = useMemo(() => computeLayout(ordered), [ordered]);
  const byId = useMemo(() => new Map(ordered.map((s) => [s.id, s])), [ordered]);

  const [feedback, setFeedback] = useState<ReviewFeedback>(initialFeedback);
  const [selectedId, setSelectedId] = useState<string | null>(initialSceneId && byId.has(initialSceneId) ? initialSceneId : null);
  const [view, setView] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'idle' });
  const [aiRunning, setAiRunning] = useState<{ sceneId: string; mode: ReviewMode } | null>(null);
  const [aiError, setAiError] = useState<{ sceneId: string; message: string } | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pending = useRef<ReviewFeedback | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pan = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const toSave = pending.current;
    if (!toSave) return;
    pending.current = null;
    setSaveState({ kind: 'saving' });
    try {
      await putReviewFeedback(videoId, toSave);
      setSaveState({ kind: 'saved' });
    } catch (err) {
      setSaveState({ kind: 'error', message: errorMessage(err) });
    }
  }, [videoId]);

  // Save on leave, so a quick rating right before navigating away is not lost.
  useEffect(() => () => void flush(), [flush]);

  const update = useCallback(
    (change: (current: ReviewFeedback) => ReviewFeedback) => {
      setFeedback((current) => {
        const next = change(current);
        if (next !== current) {
          pending.current = next;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
        }
        return next;
      });
    },
    [flush],
  );

  const zoomFit = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) setView(fitView(layout, rect));
  }, [layout]);

  useEffect(() => {
    zoomFit();
  }, [zoomFit]);

  // Wheel zoom toward the cursor; registered by hand because React's wheel listener is passive.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      setView((v) => {
        const zoom = clampZoom(v.zoom * (e.deltaY > 0 ? 0.9 : 1.1));
        return { zoom, panX: mx - (mx - v.panX) * (zoom / v.zoom), panY: my - (my - v.panY) * (zoom / v.zoom) };
      });
    };
    wrap.addEventListener('wheel', onWheel, { passive: false });
    return () => wrap.removeEventListener('wheel', onWheel);
  }, []);

  const step = useCallback(
    (delta: number) => {
      setSelectedId((id) => {
        const idx = ordered.findIndex((s) => s.id === id);
        if (idx < 0) return ordered[0]?.id ?? null;
        return ordered[Math.max(0, Math.min(ordered.length - 1, idx + delta))]?.id ?? id;
      });
      setShowHistory(false);
    },
    [ordered],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
      switch (e.key) {
        case 'ArrowLeft':
          step(-1);
          e.preventDefault();
          break;
        case 'ArrowRight':
          step(1);
          e.preventDefault();
          break;
        case ' ': {
          e.preventDefault();
          const video = videoRef.current;
          if (video?.src) {
            if (video.paused) void video.play();
            else video.pause();
          }
          break;
        }
        case '1':
        case '2':
        case '3': {
          const rating = RATINGS[Number(e.key) - 1];
          if (selectedId && rating) update((f) => toggleRating(f, selectedId, rating));
          break;
        }
        case '+':
        case '=':
          setView((v) => ({ ...v, zoom: clampZoom(v.zoom * 1.2) }));
          break;
        case '-':
          setView((v) => ({ ...v, zoom: clampZoom(v.zoom / 1.2) }));
          break;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [step, selectedId, update]);

  function onMouseDown(e: ReactMouseEvent) {
    if ((e.target as HTMLElement).closest('[data-scene-card]')) return;
    pan.current = { x: e.clientX, y: e.clientY, panX: view.panX, panY: view.panY };
    e.preventDefault();
  }

  function onMouseMove(e: ReactMouseEvent) {
    const start = pan.current;
    if (!start) return;
    setView((v) => ({ ...v, panX: start.panX + (e.clientX - start.x), panY: start.panY + (e.clientY - start.y) }));
  }

  async function runAi(mode: ReviewMode) {
    if (!selectedId) return;
    const sceneId = selectedId;
    setAiRunning({ sceneId, mode });
    setAiError(null);
    try {
      const review = await reviewScene(sceneId, mode, orientation);
      update((f) => setAiReview(f, sceneId, review));
    } catch (err) {
      setAiError({ sceneId, message: errorMessage(err) });
    } finally {
      setAiRunning(null);
    }
  }

  const stats = feedbackStats(ordered, feedback);
  const selected = selectedId ? byId.get(selectedId) ?? null : null;
  const selectedFb = selected ? feedback[selected.id] ?? {} : {};
  const clip = selected ? sceneClipUrl(selected, orientation) : null;
  const parent = selected?.parent_scene_id ? byId.get(selected.parent_scene_id) : undefined;
  const history = selectedFb.history ?? [];

  const statBadges: [string, string][] = [
    [RATING_COLORS.good, t('review.stats.good', { n: stats.good })],
    [RATING_COLORS.redo, t('review.stats.redo', { n: stats.redo })],
    [RATING_COLORS.skip, t('review.stats.skip', { n: stats.skip })],
    ['var(--muted)', t('review.stats.pending', { n: stats.pending })],
  ];

  return (
    <div className="flex flex-col gap-3" style={{ height: 'calc(100vh - 150px)' }}>
      <div className="flex items-center gap-3 flex-wrap text-[13px]">
        <div className="flex items-center gap-2" data-testid="review-stats">
          {statBadges.map(([color, label]) => (
            <span key={label} className="flex items-center gap-1.5 px-2 py-0.5 rounded" style={{ border: '1px solid var(--border)' }}>
              <span className="w-2 h-2 rounded-full" style={{ background: color }} />
              {label}
            </span>
          ))}
          <span className="px-2 py-0.5 rounded" style={{ border: '1px solid var(--border)' }}>{t('review.stats.total', { n: stats.total })}</span>
        </div>
        <span className="text-xs" style={{ color: saveState.kind === 'error' ? 'var(--red)' : 'var(--muted)' }}>
          {saveState.kind === 'saving' ? t('review.saving') : saveState.kind === 'saved' ? t('review.saved') : saveState.kind === 'error' ? t('review.saveFailed', { error: saveState.message }) : ''}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Button variant="outline" size="xs" onClick={() => setView((v) => ({ ...v, zoom: clampZoom(v.zoom / 1.2) }))} aria-label={t('review.zoomOut')}>−</Button>
          <Button variant="outline" size="xs" onClick={() => setView((v) => ({ ...v, zoom: clampZoom(v.zoom * 1.2) }))} aria-label={t('review.zoomIn')}>+</Button>
          <Button variant="outline" size="xs" onClick={zoomFit}>{t('review.zoomFit')}</Button>
          <Button variant="outline" size="xs" onClick={() => setView({ zoom: 1, panX: 0, panY: 0 })}>{t('review.zoomReset')}</Button>
          <Button size="xs" onClick={() => setShowSummary(true)}>{t('review.feedbackDone')}</Button>
        </span>
      </div>

      <div className="flex gap-3 flex-1 min-h-0">
        <div
          ref={wrapRef}
          className="relative flex-1 min-w-0 overflow-hidden rounded-md cursor-grab"
          style={{ background: 'var(--sunken)', border: '1px solid var(--border)' }}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={() => (pan.current = null)}
          onMouseLeave={() => (pan.current = null)}
        >
          <div className="absolute left-0 top-0" style={{ transform: `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`, transformOrigin: '0 0', width: layout.width, height: layout.height }}>
            <svg className="absolute left-0 top-0 pointer-events-none" width={layout.width} height={layout.height}>
              <defs>
                <marker id="review-arrow" markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto">
                  <polygon points="0 0, 8 3, 0 6" fill="rgba(91,127,255,0.4)" />
                </marker>
              </defs>
              {ordered.map((s) => {
                const from = s.parent_scene_id ? layout.positions[s.parent_scene_id] : undefined;
                const to = layout.positions[s.id];
                if (!from || !to) return null;
                const x1 = from.x + CARD_W;
                const y1 = from.y + CARD_H / 2;
                const x2 = to.x;
                const y2 = to.y + CARD_H / 2;
                const c1 = x1 + (x2 - x1) * 0.4;
                const c2 = x2 - (x2 - x1) * 0.4;
                return <path key={s.id} d={`M${x1},${y1} C${c1},${y1} ${c2},${y2} ${x2},${y2}`} fill="none" stroke="rgba(91,127,255,0.33)" strokeWidth={2} markerEnd="url(#review-arrow)" />;
              })}
            </svg>
            {ordered.map((s) => {
              const pos = layout.positions[s.id];
              if (!pos) return null;
              const fb = feedback[s.id];
              const rating = fb?.rating;
              const thumb = sceneMediaUrl(s, orientation, 'image');
              const isSelected = s.id === selectedId;
              return (
                <div
                  key={s.id}
                  data-scene-card
                  data-testid={`scene-card-${s.display_order + 1}`}
                  className="absolute rounded-lg overflow-hidden cursor-pointer flex flex-col"
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: CARD_W,
                    height: CARD_H,
                    background: 'var(--card)',
                    border: `2px solid ${isSelected ? 'var(--accent)' : rating ? RATING_COLORS[rating] : 'var(--border-strong)'}`,
                  }}
                  onClick={() => {
                    setSelectedId(s.id);
                    setShowHistory(false);
                  }}
                >
                  <div className="flex-1 min-h-0 flex items-center justify-center" style={{ background: 'var(--sunken)' }}>
                    {thumb ? <img src={thumb} alt={t('review.sceneN', { n: s.display_order + 1 })} className="w-full h-full object-cover" loading="lazy" /> : <span className="text-xs" style={{ color: 'var(--muted)' }}>{t('gallery.noImage')}</span>}
                  </div>
                  <div className="flex items-center gap-2 px-2 py-1.5 text-[13px]">
                    <span className="font-bold px-1.5 rounded" style={{ background: s.chain_type === 'CONTINUATION' ? 'var(--accent)' : 'var(--border-strong)' }}>{s.display_order + 1}</span>
                    <span className="text-[11px] font-mono" style={{ color: 'var(--muted)' }}>{s.id.slice(0, 8)}</span>
                    <span className="truncate flex-1" style={{ color: 'var(--muted)' }} title={s.prompt ?? ''}>{(s.video_prompt ?? s.prompt ?? '').slice(0, 60)}</span>
                    {rating && <span className="w-2 h-2 rounded-full flex-shrink-0" data-testid="rating-dot" style={{ background: RATING_COLORS[rating] }} />}
                    {fb?.ai_review && <span className="text-[11px] uppercase" style={{ color: 'var(--muted)' }}>{fb.ai_review.verdict}</span>}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="absolute bottom-2 left-3 text-xs" style={{ color: 'var(--muted)' }}>{t('review.keys')}</div>
        </div>

        <aside className="flex flex-col gap-3 overflow-y-auto p-3 rounded-md" style={{ width: 400, flexShrink: 0, background: 'var(--surface)', border: '1px solid var(--border)' }}>
          {!selected ? (
            <div className="text-xs m-auto" style={{ color: 'var(--muted)' }}>{t('review.selectScene')}</div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <h3 className="m-0 text-sm font-semibold">{t('review.sceneN', { n: selected.display_order + 1 })}</h3>
                <span className="text-[11px] tracking-wide px-1.5 py-0.5 rounded" style={{ background: selected.chain_type === 'CONTINUATION' ? 'var(--accent)' : 'var(--card)' }}>{chainLabel(t, selected.chain_type)}</span>
                <span className="ml-auto flex gap-1">
                  <Button variant="ghost" size="xs" onClick={() => step(-1)} aria-label={t('videoPlayer.prev')}>←</Button>
                  <Button variant="ghost" size="xs" onClick={() => step(1)} aria-label={t('videoPlayer.next')}>→</Button>
                </span>
              </div>

              <div className="rounded-md overflow-hidden flex items-center justify-center" style={{ background: '#000', aspectRatio: orientation === 'VERTICAL' ? '9/16' : '16/9', maxHeight: 360 }}>
                {clip ? <video ref={videoRef} key={clip} src={clip} controls className="w-full h-full object-contain" /> : <span className="text-[13px]" style={{ color: 'var(--muted)' }}>{t('review.noClip')}</span>}
              </div>

              <div className="flex gap-2">
                {RATINGS.map((rating, i) => {
                  const active = selectedFb.rating === rating;
                  return (
                    <button
                      key={rating}
                      type="button"
                      aria-pressed={active}
                      className="flex-1 text-xs py-1.5 rounded font-semibold"
                      style={{ border: `1px solid ${RATING_COLORS[rating]}`, background: active ? RATING_COLORS[rating] : 'transparent', color: active ? 'var(--on-accent)' : RATING_COLORS[rating] }}
                      onClick={() => update((f) => toggleRating(f, selected.id, rating))}
                    >
                      {i + 1} · {t(`review.rating.${rating}`)}
                    </button>
                  );
                })}
              </div>
              <textarea
                value={selectedFb.text ?? ''}
                onChange={(e) => {
                  const text = e.target.value;
                  update((f) => setNotes(f, selected.id, text));
                }}
                placeholder={t('review.notesPlaceholder')}
                rows={3}
                className="w-full rounded px-2 py-1.5 text-xs resize-y outline-none"
                style={{ background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border)' }}
              />
              <div className="flex items-center gap-2">
                {selectedFb.rating && <Button size="xs" onClick={() => update((f) => markDone(f, selected.id))}>{t('review.markDone')}</Button>}
                {history.length > 0 && (
                  <button type="button" className="text-[13px] ml-auto" style={{ color: 'var(--accent)' }} onClick={() => setShowHistory((v) => !v)}>
                    {t('review.history', { n: history.length })}
                  </button>
                )}
              </div>
              {showHistory && (
                <div className="flex flex-col gap-1.5">
                  {[...history].reverse().map((h, i) => (
                    <div key={h.resolved_at + String(i)} className="rounded p-2 text-[13px]" style={{ borderLeft: `3px solid ${RATING_COLORS[h.rating]}`, background: 'var(--card)' }}>
                      <div style={{ color: 'var(--muted)' }}>#{history.length - i} · {h.rating.toUpperCase()} · {new Date(h.resolved_at).toLocaleString()}</div>
                      {h.text && <div>{h.text}</div>}
                    </div>
                  ))}
                </div>
              )}

              {(
                [
                  ['review.characters', selected.character_names?.join(', ')],
                  ['review.prompt', selected.prompt],
                  ['review.videoPrompt', selected.video_prompt],
                  ['review.transitionPrompt', selected.transition_prompt],
                  ['review.parentScene', parent ? t('review.sceneN', { n: parent.display_order + 1 }) : selected.parent_scene_id],
                ] as const
              ).map(([key, value]) =>
                value ? (
                  <div key={key}>
                    <div className="text-xs tracking-wide mb-1" style={{ color: 'var(--muted)' }}>{t(key)}</div>
                    <div className="text-[13px] whitespace-pre-wrap">{value}</div>
                  </div>
                ) : null,
              )}

              <AiReviewPanel
                review={selectedFb.ai_review}
                running={aiRunning?.sceneId === selected.id ? aiRunning.mode : null}
                error={aiError?.sceneId === selected.id ? aiError.message : null}
                canRun={clip !== null && aiRunning === null}
                onRun={(mode) => void runAi(mode)}
              />
            </>
          )}
        </aside>
      </div>

      {showSummary && <FeedbackSummary scenes={ordered} feedback={feedback} videoTitle={videoTitle} onClose={() => setShowSummary(false)} />}
    </div>
  );
}
