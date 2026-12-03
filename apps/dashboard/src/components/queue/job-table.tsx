import { useState } from 'react';
import { errorMessage } from '../../api/client';
import { cancelJob, retryJob, type QueueJob } from '../../api/queue';
import { useQueue } from '../../api/queue-context';
import type { Translate } from '../../i18n/context';
import { useTranslation } from '../../i18n/use-translation';
import { byNewest, jobGroup, jobTarget, type JobGroup } from '../../lib/jobs';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';

const GROUP_COLOR: Record<JobGroup, string> = {
  waiting: 'var(--muted)',
  running: 'var(--yellow)',
  succeeded: 'var(--green)',
  failed: 'var(--red)',
  cancelled: 'var(--muted)',
};

const COLUMNS = '150px 140px 90px 140px 1fr 90px';

function targetLabel(t: Translate, job: QueueJob): string {
  const target = jobTarget(job);
  if (target.sceneId) return `${t('logs.targetScene', { id: target.sceneId.slice(0, 8) })}${target.slot ? ` · ${target.slot}` : ''}`;
  if (target.entityId) return t('jobs.targetEntity', { id: target.entityId.slice(0, 8) });
  if (target.projectId) return `${target.purpose ?? ''} ${t('jobs.targetProject', { id: target.projectId.slice(0, 8) })}`.trim();
  return job.id.slice(0, 8);
}

function detail(t: Translate, job: QueueJob): string {
  if (job.error_message) return job.error_code ? `${job.error_code}: ${job.error_message}` : job.error_message;
  if (jobGroup(job.status) === 'running') return [t('jobs.progress', { n: job.progress }), job.progress_message].filter(Boolean).join(' · ');
  if (job.retry_of) return t('jobs.retryOf', { id: job.retry_of.slice(0, 8) });
  return job.prompt.slice(0, 120);
}

/** Job log with search, kind and severity filters, and the user's cancel and retry actions. */
export default function JobTable() {
  const { t } = useTranslation();
  const { jobs, error, reload } = useQueue();
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [sevFilter, setSevFilter] = useState<'all' | 'info' | 'error'>('all');
  const [frozen, setFrozen] = useState<QueueJob[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!jobs) {
    return error
      ? <div className="text-xs" style={{ color: 'var(--red)' }}>{t('queue.loadFailed', { error })}</div>
      : <div className="text-xs" style={{ color: 'var(--muted)' }}>…</div>;
  }

  async function act(job: QueueJob, action: (id: string) => Promise<QueueJob>) {
    setBusyId(job.id);
    setActionError(null);
    try {
      await action(job.id);
      await reload();
    } catch (err) {
      setActionError(t('jobs.actionFailed', { error: errorMessage(err) }));
    } finally {
      setBusyId(null);
    }
  }

  const all = [...(frozen ?? jobs)].sort(byNewest);
  const kinds = Array.from(new Set(all.map((j) => j.kind))).sort();
  const q = query.trim().toLowerCase();
  const rows = all.filter((job) => {
    const isError = jobGroup(job.status) === 'failed';
    if (kindFilter !== 'all' && job.kind !== kindFilter) return false;
    if (sevFilter === 'error' && !isError) return false;
    if (sevFilter === 'info' && isError) return false;
    if (q && !`${job.kind} ${job.status} ${job.driver} ${targetLabel(t, job)} ${job.prompt}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const control = { background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' };

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center gap-2 flex-wrap">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('jobs.searchPlaceholder')} className="text-xs px-2.5 py-1.5 rounded outline-none" style={{ width: 280, ...control }} />
        <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} className="text-xs px-2 py-1.5 rounded outline-none" style={control} aria-label={t('logs.allTypes')}>
          <option value="all">{t('logs.allTypes')}</option>
          {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        <div className="flex gap-1">
          {(['all', 'info', 'error'] as const).map((s) => (
            <Button key={s} variant={sevFilter === s ? 'default' : 'outline'} size="sm" onClick={() => setSevFilter(s)}>
              {s === 'all' ? t('logs.sev.any') : s === 'info' ? t('logs.sev.info') : t('logs.sev.error')}
            </Button>
          ))}
        </div>
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => setFrozen((f) => (f ? null : jobs))}>
          {frozen ? t('logs.resume') : t('logs.pause')}
        </Button>
      </div>
      {actionError && <div className="text-[11px]" style={{ color: 'var(--red)' }}>{actionError}</div>}

      <Card className="py-0 overflow-hidden">
        <div className="grid gap-3.5 px-4 py-2.5 text-[9px] tracking-widest" style={{ gridTemplateColumns: COLUMNS, borderBottom: '1px solid var(--border)', color: 'var(--muted)' }}>
          <span>{t('logs.table.time')}</span>
          <span>{t('logs.table.type')}</span>
          <span>{t('logs.table.status')}</span>
          <span>{t('logs.table.target')}</span>
          <span>{t('logs.table.detail')}</span>
          <span />
        </div>
        <CardContent className="py-0 max-h-[60vh] overflow-auto">
          {rows.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--muted)' }}>{t('jobs.empty')}</div>
          ) : (
            rows.map((job) => {
              const group = jobGroup(job.status);
              const text = detail(t, job);
              return (
                <div key={job.id} data-testid="job-row" className="grid gap-3.5 py-2 text-[11px] items-center" style={{ gridTemplateColumns: COLUMNS, borderBottom: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--muted)' }}>{new Date(job.updated_at).toLocaleString()}</span>
                  <span style={{ color: 'var(--accent)' }}>{job.kind} · {job.driver}</span>
                  <span style={{ color: GROUP_COLOR[group] }}>{job.status}</span>
                  <span style={{ color: 'var(--muted)' }}>{targetLabel(t, job)}</span>
                  <span className="truncate" style={{ color: 'var(--muted)' }} title={text}>{text}</span>
                  <span className="flex justify-end">
                    {group === 'waiting' && (
                      <Button variant="ghost" size="xs" disabled={busyId === job.id} onClick={() => void act(job, cancelJob)}>{t('jobs.cancel')}</Button>
                    )}
                    {(group === 'failed' || group === 'cancelled') && (
                      <Button variant="outline" size="xs" disabled={busyId === job.id} onClick={() => void act(job, (id) => retryJob(id))}>{t('jobs.retry')}</Button>
                    )}
                  </span>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <div className="flex items-center gap-3.5 text-[10px]" style={{ color: 'var(--muted)' }}>
        <span>{t('jobs.footerCount', { n: rows.length, m: all.length })}</span>
        <span>· {frozen ? t('logs.tailPaused') : t('logs.live')}</span>
      </div>
    </div>
  );
}
