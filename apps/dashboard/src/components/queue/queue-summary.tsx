import { useQueue } from '../../api/queue-context';
import { useTranslation } from '../../i18n/use-translation';
import { groupCounts, type JobGroup } from '../../lib/jobs';

const GROUPS: { group: JobGroup; color: string }[] = [
  { group: 'waiting', color: 'var(--muted)' },
  { group: 'running', color: 'var(--yellow)' },
  { group: 'succeeded', color: 'var(--green)' },
  { group: 'failed', color: 'var(--red)' },
  { group: 'cancelled', color: 'var(--subtle)' },
];

/** Running or paused, the extension link, the work in hand, the jobs rendering in Flow and job counts per group. */
export default function QueueSummary() {
  const { t, lang } = useTranslation();
  const { status, error } = useQueue();

  if (!status) {
    return error
      ? <div className="text-[13px]" style={{ color: 'var(--red-text)' }}>{t('queue.loadFailed', { error })}</div>
      : <div className="h-16 rounded-lg animate-pulse" style={{ background: 'var(--card-hover)' }} />;
  }

  const paused = status.pause.paused;
  const counts = groupCounts(status.counts);

  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {GROUPS.map(({ group, color }) => (
          <div key={group} className="rounded-lg px-3 py-2.5 flex flex-col gap-0.5" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
            <dt className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--muted)' }}>
              <span aria-hidden className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
              {t(`queue.count.${group}`)}
            </dt>
            <dd className="num text-lg font-semibold leading-tight">{counts[group]}</dd>
          </div>
        ))}
      </dl>
      <div className="flex items-center gap-x-5 gap-y-1.5 flex-wrap text-xs" style={{ color: 'var(--muted)' }}>
        <span className="flex items-center gap-1.5" style={{ color: paused ? 'var(--red-text)' : 'var(--green)' }}>
          <span aria-hidden className="w-2 h-2 rounded-full" style={{ background: paused ? 'var(--red)' : 'var(--green)' }} />
          {paused ? t('queue.paused.title') : t('queue.running')}
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="w-2 h-2 rounded-full" style={{ background: status.extension_connected ? 'var(--green)' : 'var(--red)' }} />
          {status.extension_connected ? t('app.extensionConnected') : t('app.extensionDisconnected')}
        </span>
        {status.extension_conflict && (
          <span role="alert" style={{ color: 'var(--red-text)' }}>
            {t('app.extensionConflict', { connected: status.extension_conflict.connected_id, refused: status.extension_conflict.refused_id })}
          </span>
        )}
        {status.active && <span>{t('queue.active', { kind: status.active.kind, id: status.active.id.slice(0, 8) })}{status.active.reconcile ? ` · ${t('queue.reconciling')}` : ''}</span>}
        {status.next_dispatch_at && <span>{t('queue.nextDispatch', { time: new Date(status.next_dispatch_at).toLocaleTimeString(lang) })}</span>}
      </div>
      {status.in_flight.length > 0 && (
        <div className="flex items-center gap-3 flex-wrap text-xs" style={{ color: 'var(--muted)' }}>
          <span>{t('queue.inFlight', { count: status.in_flight.length, max: status.config.max_in_flight })}</span>
          {status.in_flight.map((job) => (
            <span key={job.job_id} className="font-code num px-1.5 rounded" title={t('queue.inFlightSince', { time: new Date(job.submitted_at).toLocaleTimeString(lang) })} style={{ color: 'var(--yellow)', background: 'var(--yellow-soft)' }}>
              {job.job_id.slice(0, 8)} {job.percent === null ? '…' : `${job.percent}%`}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
