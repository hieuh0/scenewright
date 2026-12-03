import { useState } from 'react';
import type { Scene } from '@scenewright/shared';
import type { ReviewFeedback } from '../../api/resources';
import { useTranslation } from '../../i18n/use-translation';
import { clipboardText, exportRows, feedbackStats } from '../../lib/review-feedback';
import { Button } from '../ui/button';

interface FeedbackSummaryProps {
  scenes: Scene[];
  feedback: ReviewFeedback;
  videoTitle: string;
  onClose: () => void;
}

function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** Flow Kit's "Feedback done" dialog: counts, redo and skip notes, pending scenes, resolved history, export. */
export default function FeedbackSummary({ scenes, feedback, videoTitle, onClose }: FeedbackSummaryProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const stats = feedbackStats(scenes, feedback);
  const ordered = [...scenes].sort((a, b) => a.display_order - b.display_order);
  const withRating = (rating: 'redo' | 'skip') => ordered.filter((s) => feedback[s.id]?.rating === rating);
  const pending = ordered.filter((s) => !feedback[s.id]?.rating);
  const resolved = ordered.filter((s) => (feedback[s.id]?.history?.length ?? 0) > 0);

  async function copy() {
    try {
      await navigator.clipboard.writeText(clipboardText(scenes, feedback));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const noteTable = (rating: 'redo' | 'skip', color: string, titleKey: 'review.summary.redo' | 'review.summary.skip') => {
    const rows = withRating(rating);
    if (rows.length === 0) return null;
    return (
      <div>
        <h3 className="text-xs mt-3 mb-1" style={{ color }}>{t(titleKey, { n: rows.length })}</h3>
        <table className="w-full text-[11px]">
          <thead>
            <tr style={{ color: 'var(--muted)' }}><th className="text-left w-16">{t('review.summary.scene')}</th><th className="text-left">{t('review.summary.notes')}</th></tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}><td>{s.display_order + 1}</td><td>{feedback[s.id]?.text || t('common.dash')}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.7)' }} onClick={onClose}>
      <div role="dialog" aria-label={t('review.summary.title')} className="rounded-lg p-5 flex flex-col gap-2 overflow-y-auto" style={{ width: 'min(640px, 92vw)', maxHeight: '85vh', background: 'var(--surface)', border: '1px solid var(--border)' }} onClick={(e) => e.stopPropagation()}>
        <h2 className="m-0 text-sm font-semibold">{t('review.summary.title')}</h2>
        <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
          {t('review.summary.counts', { total: stats.total, good: stats.good, redo: stats.redo, skip: stats.skip, pending: stats.pending })}
        </p>
        {noteTable('redo', 'var(--red)', 'review.summary.redo')}
        {noteTable('skip', 'var(--yellow)', 'review.summary.skip')}
        {pending.length > 0 && (
          <div>
            <h3 className="text-xs mt-3 mb-1" style={{ color: 'var(--muted)' }}>{t('review.summary.pending', { n: pending.length })}</h3>
            <p className="text-[11px]" style={{ color: 'var(--muted)' }}>{t('review.summary.pendingScenes', { list: pending.map((s) => s.display_order + 1).join(', ') })}</p>
          </div>
        )}
        {resolved.length > 0 && (
          <div>
            <h3 className="text-xs mt-3 mb-1" style={{ color: 'var(--accent)' }}>{t('review.summary.resolved', { n: resolved.length })}</h3>
            <table className="w-full text-[11px]">
              <thead>
                <tr style={{ color: 'var(--muted)' }}>
                  <th className="text-left w-16">{t('review.summary.scene')}</th>
                  <th className="text-left w-16">{t('review.summary.rounds')}</th>
                  <th className="text-left">{t('review.summary.last')}</th>
                </tr>
              </thead>
              <tbody>
                {resolved.map((s) => {
                  const history = feedback[s.id]?.history ?? [];
                  const last = history[history.length - 1];
                  return (
                    <tr key={s.id}>
                      <td>{s.display_order + 1}</td>
                      <td>{history.length}</td>
                      <td>{last ? `${last.rating.toUpperCase()} — ${new Date(last.resolved_at).toLocaleString()}` : t('common.dash')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex gap-2 mt-4">
          <Button size="sm" onClick={() => download(`review-feedback-${videoTitle.replace(/[^\w-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.json`, exportRows(scenes, feedback))}>
            {t('review.export')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void copy()}>{copied ? t('review.copied') : t('review.copy')}</Button>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={onClose}>{t('common.close')}</Button>
        </div>
      </div>
    </div>
  );
}
