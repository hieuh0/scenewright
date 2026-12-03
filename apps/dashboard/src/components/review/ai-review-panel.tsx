import type { SceneReview } from '@scenewright/shared';
import type { ReviewMode } from '../../api/resources';
import { dimensionLabel } from '../../i18n/labels';
import { useTranslation } from '../../i18n/use-translation';
import { Button } from '../ui/button';
import { SEVERITY_COLORS, VERDICT_COLORS, scoreColor } from '../status-colors';

interface AiReviewPanelProps {
  review: SceneReview | undefined;
  running: ReviewMode | null;
  error: string | null;
  canRun: boolean;
  onRun: (mode: ReviewMode) => void;
}

const LABEL = 'text-[10px] tracking-widest mb-2';

/** Run the configured AI reviewer on one scene and show its scored answer. */
export default function AiReviewPanel({ review, running, error, canRun, onRun }: AiReviewPanelProps) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('review.ai.title')}</span>
        <Button variant="outline" size="xs" disabled={!canRun || running !== null} onClick={() => onRun('light')}>{t('sceneSheet.runLight')}</Button>
        <Button size="xs" disabled={!canRun || running !== null} onClick={() => onRun('deep')}>{t('sceneSheet.runDeep')}</Button>
      </div>

      {error && running === null && <div className="text-[11px]" style={{ color: 'var(--red)' }}>{t('review.ai.failed', { error })}</div>}

      {running !== null && (
        <div className="rounded-md p-3" style={{ border: '1px solid var(--yellow)', background: 'rgba(245,158,11,.06)' }}>
          <div className="flex items-center gap-2.5 text-[11px] tracking-wide" style={{ color: 'var(--yellow)' }}>
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--yellow)', animation: 'pulse 1.2s ease-in-out infinite' }} />
            {t('sceneSheet.analyzing', { mode: running === 'deep' ? t('sceneSheet.modeDeep') : t('sceneSheet.modeLight') })}
          </div>
          <div className="mt-2 text-[10px]" style={{ color: 'var(--muted)' }}>{t('review.ai.analyzingBody')}</div>
        </div>
      )}

      {review && running === null && (
        <div className="flex flex-col gap-3" data-testid="ai-review">
          <div className="rounded-md p-3 flex items-center justify-between gap-5" style={{ border: '1px solid var(--border)', borderLeft: `3px solid ${VERDICT_COLORS[review.verdict] ?? 'var(--muted)'}`, background: 'var(--surface)' }}>
            <div className="flex flex-col gap-1">
              <span className="text-[10px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('sceneSheet.verdict')}</span>
              <span className="text-lg tracking-wide uppercase" style={{ color: VERDICT_COLORS[review.verdict] ?? 'var(--text)' }}>{review.verdict}</span>
            </div>
            <div className="flex flex-col gap-1 items-end">
              <span className="text-[10px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('sceneSheet.overall')}</span>
              <span className="text-lg" style={{ color: VERDICT_COLORS[review.verdict] ?? 'var(--text)' }}>{review.overall_score.toFixed(1)}</span>
            </div>
          </div>
          <span className="text-[10px]" style={{ color: 'var(--muted)' }}>
            {t('review.ai.lastRun', { provider: review.provider, fps: review.fps_used, frames: review.frames_analyzed })}
          </span>

          <div>
            <div className={LABEL} style={{ color: 'var(--muted)' }}>{t('sceneSheet.dimensionScores')}</div>
            <div className="rounded-md px-3 py-1" style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}>
              {Object.entries(review.dimensions).map(([key, score]) => (
                <div key={key} className="grid items-center gap-3 py-1.5" style={{ gridTemplateColumns: '150px 1fr 36px' }}>
                  <span className="text-[11px]">{dimensionLabel(t, key)}</span>
                  <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                    <div className="h-full rounded-full" style={{ width: `${score * 10}%`, background: scoreColor(score) }} />
                  </div>
                  <span className="text-xs text-right" style={{ color: scoreColor(score) }}>{score.toFixed(1)}</span>
                </div>
              ))}
            </div>
          </div>

          {review.errors.length > 0 && (
            <div>
              <div className={LABEL} style={{ color: 'var(--muted)' }}>{t('sceneSheet.detectedErrors', { n: review.errors.length })}</div>
              <div className="flex flex-col gap-1.5">
                {review.errors.map((e, i) => (
                  <div key={i} className="rounded-md p-2 flex gap-3 items-start" style={{ border: '1px solid var(--border)', borderLeft: `3px solid ${SEVERITY_COLORS[e.severity] ?? 'var(--muted)'}`, background: 'var(--surface)' }}>
                    <span className="text-[9px] tracking-widest flex-shrink-0" style={{ color: SEVERITY_COLORS[e.severity] ?? 'var(--muted)' }}>{e.severity}</span>
                    <span className="text-[11px] flex-shrink-0" style={{ color: 'var(--muted)', width: 80 }}>{e.time_range}</span>
                    <span className="text-[11px] leading-relaxed">{e.description}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {review.usable_segments.length > 0 && (
            <div>
              <div className={LABEL} style={{ color: 'var(--muted)' }}>{t('sceneSheet.usableSegments')}</div>
              <div className="flex flex-wrap gap-2">
                {review.usable_segments.map((s, i) => (
                  <span key={i} className="text-[11px] px-2 py-0.5 rounded" style={{ color: 'var(--green)', border: '1px solid var(--border)' }}>{s.time_range} · {s.score.toFixed(1)}</span>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className={LABEL} style={{ color: 'var(--muted)' }}>{t('sceneSheet.fixGuide')}</div>
            <pre className="m-0 p-3 rounded-md text-xs leading-relaxed whitespace-pre-wrap" style={{ background: 'var(--surface)', border: '1px solid var(--border)', fontFamily: 'inherit' }}>{review.fix_guide}</pre>
          </div>
        </div>
      )}

      {!review && running === null && (
        <div className="rounded-md p-4 text-center text-[11px]" style={{ border: '1px dashed var(--border)', color: 'var(--muted)' }}>{t('sceneSheet.noReview')}</div>
      )}
    </div>
  );
}
