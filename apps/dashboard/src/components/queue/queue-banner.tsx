import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { resumeQueue } from '../../api/queue';
import { useQueue } from '../../api/queue-context';
import { pauseReasonLabel } from '../../i18n/labels';
import { useTranslation } from '../../i18n/use-translation';
import { Button } from '../ui/button';

/**
 * The paused-queue warning. Flow showed an "unusual activity", captcha or
 * extension notice (or the user paused) and the server stopped submitting.
 * Only the user lifts the pause, after looking at the Flow tab, so Resume is a
 * plain explicit button that sends the server's required `{ confirm: true }`.
 */
export default function QueueBanner() {
  const { t } = useTranslation();
  const { status, reload } = useQueue();
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  if (!status?.pause.paused) return null;
  const { reason, detail, at, job_id: jobId, batch_id: batchId } = status.pause;

  async function onResume() {
    setResuming(true);
    setResumeError(null);
    try {
      await resumeQueue();
      await reload();
    } catch (err) {
      setResumeError(errorMessage(err));
    } finally {
      setResuming(false);
    }
  }

  return (
    <div role="alert" className="rounded-md p-4 flex items-start gap-4" style={{ border: '1px solid var(--red)', borderLeftWidth: 4, background: 'rgba(239,68,68,.10)' }}>
      <AlertTriangle size={20} style={{ color: 'var(--red)', flexShrink: 0, marginTop: 2 }} />
      <div className="flex flex-col gap-1.5 flex-1 min-w-0">
        <div className="flex items-baseline gap-3">
          <span className="text-sm font-bold tracking-widest" style={{ color: 'var(--red)' }}>{t('queue.paused.title')}</span>
          {at && <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{t('queue.paused.since', { time: new Date(at).toLocaleString() })}</span>}
        </div>
        <span className="text-[11px]" style={{ color: 'var(--text)' }}>
          {reason === 'user' ? t('queue.paused.byUser') : t('queue.paused.body')}
        </span>
        <div className="flex gap-2 text-[11px] flex-wrap">
          <span className="tracking-widest" style={{ color: 'var(--muted)' }}>{t('queue.paused.reason')}</span>
          <span data-testid="queue-pause-reason" style={{ color: '#fca5a5' }}>
            {reason ? pauseReasonLabel(t, reason) : t('queue.paused.noReason')}
            {detail ? ` · ${detail}` : ''}
          </span>
          {(jobId ?? batchId) && <span style={{ color: 'var(--muted)' }}>· {jobId ? `job ${jobId.slice(0, 8)}` : `batch ${batchId?.slice(0, 8) ?? ''}`}</span>}
        </div>
        {resumeError && <span className="text-[11px]" style={{ color: 'var(--red)' }}>{t('queue.resumeFailed', { error: resumeError })}</span>}
      </div>
      <Button size="sm" disabled={resuming} onClick={() => void onResume()}>
        {resuming ? t('queue.resuming') : t('queue.resume')}
      </Button>
    </div>
  );
}
