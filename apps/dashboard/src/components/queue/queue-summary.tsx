import { useQueue } from '../../api/queue-context';
import { useTranslation } from '../../i18n/use-translation';
import { groupCounts } from '../../lib/jobs';

/** Running or paused, the extension link, the work in hand, the jobs rendering in Flow and job counts per group. */
export default function QueueSummary() {
  const { t } = useTranslation();
  const { status, error } = useQueue();

  if (!status) {
    return error
      ? <div className="text-xs" style={{ color: 'var(--red)' }}>{t('queue.loadFailed', { error })}</div>
      : <div className="text-xs" style={{ color: 'var(--muted)' }}>…</div>;
  }

  const paused = status.pause.paused;
  const counts = groupCounts(status.counts);
  const items: [string, number, string][] = [
    [t('queue.count.waiting'), counts.waiting, 'var(--muted)'],
    [t('queue.count.running'), counts.running, 'var(--yellow)'],
    [t('queue.count.succeeded'), counts.succeeded, 'var(--green)'],
    [t('queue.count.failed'), counts.failed, 'var(--red)'],
    [t('queue.count.cancelled'), counts.cancelled, 'var(--muted)'],
  ];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-5 flex-wrap text-[11px]">
        <span className="flex items-center gap-1.5" style={{ color: paused ? 'var(--red)' : 'var(--green)' }}>
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: paused ? 'var(--red)' : 'var(--green)' }} />
          {paused ? t('queue.paused.title') : t('queue.running')}
        </span>
        {items.map(([label, n, color]) => (
          <span key={label} className="flex items-baseline gap-1.5">
            <span className="text-base" style={{ color }}>{n}</span>
            <span style={{ color: 'var(--muted)' }}>{label}</span>
          </span>
        ))}
      </div>
      <div className="flex items-center gap-4 flex-wrap text-[10px]" style={{ color: 'var(--muted)' }}>
        <span className="flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: status.extension_connected ? 'var(--green)' : 'var(--red)' }} />
          {status.extension_connected ? t('app.extensionConnected') : t('app.extensionDisconnected')}
        </span>
        {status.active && <span>{t('queue.active', { kind: status.active.kind, id: status.active.id.slice(0, 8) })}{status.active.reconcile ? ` · ${t('queue.reconciling')}` : ''}</span>}
        {status.next_dispatch_at && <span>{t('queue.nextDispatch', { time: new Date(status.next_dispatch_at).toLocaleTimeString() })}</span>}
      </div>
      {status.in_flight.length > 0 && (
        <div className="flex items-center gap-3 flex-wrap text-[10px]" style={{ color: 'var(--muted)' }}>
          <span>{t('queue.inFlight', { count: status.in_flight.length, max: status.config.max_in_flight })}</span>
          {status.in_flight.map((job) => (
            <span key={job.job_id} title={t('queue.inFlightSince', { time: new Date(job.submitted_at).toLocaleTimeString() })} style={{ color: 'var(--yellow)' }}>
              {job.job_id.slice(0, 8)} {job.percent === null ? '…' : `${job.percent}%`}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
