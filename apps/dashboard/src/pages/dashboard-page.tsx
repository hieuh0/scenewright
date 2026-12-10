import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, CheckCircle2, FolderOpen, Loader2, RotateCcw, XCircle } from 'lucide-react';
import type { Project, Scene, Video } from '@scenewright/shared';
import { errorMessage } from '../api/client';
import { retryJob, type QueueJob } from '../api/queue';
import { useQueue } from '../api/queue-context';
import { listProjects, listScenes, listVideos } from '../api/resources';
import { useResource } from '../api/use-resource';
import QueueBanner from '../components/queue/queue-banner';
import QueueControls from '../components/queue/queue-controls';
import QueueSummary from '../components/queue/queue-summary';
import { Button } from '../components/ui/button';
import type { Translate } from '../i18n/context';
import { stageTitleLabel } from '../i18n/labels';
import type { TranslationKey } from '../i18n/translations';
import { useTranslation } from '../i18n/use-translation';
import { relativeTime } from '../lib/format-time';
import { byNewest, groupCounts, jobGroup, jobTarget } from '../lib/jobs';
import { SCENE_STAGES, sceneStageStatus, videoOrientation, videoStageBreakdown, type StageCount } from '../lib/stage-stats';
import { cn } from '../lib/utils';

interface VideoRow {
  project: Project;
  video: Video;
  scenes: Scene[];
}

type RowState = 'rendering' | 'failed' | 'waiting' | 'done';

const POLL_MS = 15_000;
const DAY_MS = 24 * 3600 * 1000;
const ATTENTION_LIMIT = 6;
const STATE_ORDER: Record<RowState, number> = { failed: 0, rendering: 1, waiting: 2, done: 3 };
const STATE_STYLE: Record<RowState, { color: string; bg: string; key: TranslationKey }> = {
  rendering: { color: 'var(--yellow)', bg: 'var(--yellow-soft)', key: 'dashboard.state.rendering' },
  failed: { color: 'var(--red-text)', bg: 'var(--red-soft)', key: 'dashboard.state.failed' },
  waiting: { color: 'var(--muted)', bg: 'var(--card-hover)', key: 'dashboard.state.waiting' },
  done: { color: 'var(--green)', bg: 'var(--green-soft)', key: 'dashboard.state.done' },
};
// Shared by the header row and each video row so the stage columns line up.
const ROW_GRID = 'md:grid md:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))_112px] md:items-center md:gap-5';

async function loadActiveVideos(): Promise<{ rows: VideoRow[]; projectCount: number }> {
  const projects = await listProjects('ACTIVE');
  const perProject = await Promise.all(projects.map(async (project) => ({ project, videos: await listVideos(project.id) })));
  const pairs = perProject.flatMap(({ project, videos }) => videos.map((video) => ({ project, video })));
  const scenes = await Promise.all(pairs.map(({ video }) => listScenes(video.id)));
  return { rows: pairs.map((pair, i) => ({ ...pair, scenes: scenes[i] ?? [] })), projectCount: projects.length };
}

function rowState(breakdown: Record<string, StageCount>, sceneCount: number): RowState {
  const stages = SCENE_STAGES.map((s) => breakdown[s] as StageCount);
  if (sceneCount > 0 && stages.every((s) => s.done === sceneCount)) return 'done';
  if (stages.some((s) => s.processing > 0)) return 'rendering';
  if (stages.some((s) => s.failed > 0)) return 'failed';
  return 'waiting';
}

function StatTile({ label, value, note, tone, icon: Icon, to }: { label: string; value: string | number; note: string; tone: string; icon: typeof CheckCircle2; to?: string }) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--muted)' }}>
        <Icon size={16} strokeWidth={1.75} style={{ color: tone }} />
        <span className="leading-snug">{label}</span>
      </div>
      <span className="num text-[28px] leading-none font-semibold tracking-tight">{value}</span>
      <span className="text-xs leading-snug" style={{ color: 'var(--muted)' }}>{note}</span>
    </>
  );
  const className = 'rounded-xl p-4 flex flex-col gap-2.5 min-w-0 transition-colors duration-150';
  const style = { background: 'var(--card)', border: '1px solid var(--border)' };
  return to ? (
    <Link to={to} className={cn(className, 'hover:bg-[var(--card-hover)] hover:border-[var(--border-strong)]')} style={style}>{body}</Link>
  ) : (
    <div className={className} style={style}>{body}</div>
  );
}

/** One stage of one video: done/total, and a bar split into done, rendering and failed scenes. */
function StageMeter({ t, stage, count }: { t: Translate; stage: (typeof SCENE_STAGES)[number]; count: StageCount }) {
  const total = Math.max(count.total, 1);
  const complete = count.total > 0 && count.done === count.total;
  return (
    <div className="flex flex-col gap-1.5 min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="md:hidden" style={{ color: 'var(--muted)' }}>{stageTitleLabel(t, stage)}</span>
        <span className="num ml-auto md:ml-0" style={{ color: complete ? 'var(--green)' : count.done > 0 ? 'var(--text)' : 'var(--subtle)' }}>
          {count.done}/{count.total}
        </span>
        {count.failed > 0 && <span className="num hidden lg:inline whitespace-nowrap" style={{ color: 'var(--red-text)' }}>{t('dashboard.stage.failed', { n: count.failed })}</span>}
      </div>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full" style={{ background: 'var(--sunken)' }} aria-hidden>
        <span style={{ width: `${(count.done / total) * 100}%`, background: complete ? 'var(--green)' : 'var(--accent)' }} />
        <span style={{ width: `${(count.processing / total) * 100}%`, background: 'var(--yellow)' }} />
        <span style={{ width: `${(count.failed / total) * 100}%`, background: 'var(--red)' }} />
      </div>
    </div>
  );
}

function VideosPanel({ rows }: { rows: VideoRow[] }) {
  const { t } = useTranslation();
  const sorted = rows
    .map((row) => {
      const o = videoOrientation(row.video, row.scenes);
      const breakdown = videoStageBreakdown(row.scenes, o);
      return { ...row, breakdown, state: rowState(breakdown, row.scenes.length) };
    })
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);

  return (
    <section className="rounded-xl flex flex-col min-w-0" style={{ background: 'var(--card)', border: '1px solid var(--border)' }} aria-labelledby="videos-title">
      <header className="flex items-start gap-3 px-5 pt-4 pb-3">
        <div className="flex flex-col gap-0.5 min-w-0">
          <h2 id="videos-title" className="text-[15px] font-semibold">{t('dashboard.videos.title')}</h2>
          <p className="text-[13px]" style={{ color: 'var(--muted)' }}>{t('dashboard.videos.desc')}</p>
        </div>
        <span className="num ml-auto text-xs px-2 py-0.5 rounded-md" style={{ background: 'var(--card-hover)', color: 'var(--muted)' }}>{rows.length}</span>
      </header>

      {sorted.length === 0 ? (
        <div className="flex flex-col items-center gap-3 px-5 py-12 text-center">
          <FolderOpen size={28} strokeWidth={1.5} style={{ color: 'var(--subtle)' }} />
          <p className="text-sm" style={{ color: 'var(--muted)' }}>{t('dashboard.videos.empty')}</p>
          <Button asChild variant="outline" size="sm"><Link to="/projects">{t('dashboard.videos.emptyAction')}</Link></Button>
        </div>
      ) : (
        <div role="table" aria-labelledby="videos-title" className="flex flex-col">
          <div role="row" className={cn('hidden px-5 py-2 text-xs border-y', ROW_GRID)} style={{ color: 'var(--muted)', borderColor: 'var(--border)', background: 'var(--surface)' }}>
            <span role="columnheader">{t('dashboard.videos.col.video')}</span>
            {SCENE_STAGES.map((stage) => <span key={stage} role="columnheader">{stageTitleLabel(t, stage)}</span>)}
            <span role="columnheader">{t('dashboard.videos.col.state')}</span>
          </div>
          <div className="flex flex-col divide-y" style={{ borderColor: 'var(--border)' }}>
            {sorted.map(({ project, video, scenes, breakdown, state }) => {
              const s = STATE_STYLE[state];
              return (
                <Link
                  role="row"
                  key={video.id}
                  to={`/projects/${project.id}?tab=pipeline`}
                  className={cn('flex flex-col gap-3 px-5 py-3 transition-colors duration-150 hover:bg-[var(--card-hover)] outline-none focus-visible:bg-[var(--card-hover)]', ROW_GRID)}
                  style={{ borderColor: 'var(--border)' }}
                >
                  <span role="cell" className="flex items-center gap-3 min-w-0">
                    <span className="flex flex-col min-w-0 flex-1">
                      <span className="text-sm font-medium truncate" title={video.title}>{video.title}</span>
                      <span className="text-xs truncate" style={{ color: 'var(--muted)' }}>
                        {project.name} · {t(scenes.length === 1 ? 'dashboard.videos.scene' : 'dashboard.videos.scenes', { n: scenes.length })}
                      </span>
                    </span>
                    <span className="md:hidden text-xs font-medium px-2 py-0.5 rounded-md whitespace-nowrap" style={{ color: s.color, background: s.bg }}>{t(s.key)}</span>
                  </span>
                  <span className="grid grid-cols-3 gap-4 md:contents">
                    {SCENE_STAGES.map((stage) => (
                      <span role="cell" key={stage} className="min-w-0">
                        <StageMeter t={t} stage={stage} count={breakdown[stage]} />
                      </span>
                    ))}
                  </span>
                  <span role="cell" className="hidden md:flex">
                    <span className="text-xs font-medium px-2 py-0.5 rounded-md whitespace-nowrap" style={{ color: s.color, background: s.bg }}>{t(s.key)}</span>
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function AttentionItem({ job, label, projectId }: { job: QueueJob; label: string; projectId: string | null }) {
  const { t, lang } = useTranslation();
  const { reload } = useQueue();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function onRetry() {
    setBusy(true);
    setFailure(null);
    try {
      await retryJob(job.id);
      await reload();
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex gap-3 px-5 py-3">
      <XCircle size={16} strokeWidth={1.75} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--red)' }} />
      <div className="flex flex-col gap-1 min-w-0 flex-1">
        <div className="flex items-baseline gap-2 min-w-0">
          <Link to={projectId ? `/projects/${projectId}?tab=pipeline` : '/queue'} className="text-sm font-medium truncate hover:underline underline-offset-2">{label}</Link>
          <time className="ml-auto text-xs whitespace-nowrap" dateTime={job.updated_at} title={new Date(job.updated_at).toLocaleString(lang)} style={{ color: 'var(--muted)' }}>
            {relativeTime(job.updated_at, lang)}
          </time>
        </div>
        <span className="font-code text-[11px] w-fit px-1.5 rounded" style={{ background: 'var(--red-soft)', color: 'var(--red-text)' }}>{job.error_code ?? job.kind}</span>
        {job.error_message && <p className="text-[13px] leading-snug line-clamp-2" style={{ color: 'var(--muted)' }} title={job.error_message}>{job.error_message}</p>}
        {failure && <p className="text-xs" style={{ color: 'var(--red-text)' }}>{t('jobs.actionFailed', { error: failure })}</p>}
      </div>
      <Button variant="ghost" size="icon-sm" className="flex-shrink-0 self-start" disabled={busy} onClick={() => void onRetry()} aria-label={t('dashboard.attention.retry', { label })} title={t('jobs.retry')}>
        {busy ? <Loader2 className="animate-spin" /> : <RotateCcw />}
      </Button>
    </li>
  );
}

function AttentionPanel({ rows }: { rows: VideoRow[] }) {
  const { t } = useTranslation();
  const { jobs } = useQueue();
  const sceneIndex = new Map(rows.flatMap((row) => row.scenes.map((s) => [s.id, { row, scene: s }] as const)));
  const failed = (jobs ?? []).filter((j) => jobGroup(j.status) === 'failed').sort(byNewest);
  const items = failed.slice(0, ATTENTION_LIMIT).map((job) => {
    const target = jobTarget(job);
    const hit = target.sceneId ? sceneIndex.get(target.sceneId) : undefined;
    const label = hit ? t('dashboard.attention.sceneLabel', { video: hit.row.video.title, n: hit.scene.display_order + 1 }) : `${job.kind} · ${job.id.slice(0, 8)}`;
    return { job, label, projectId: hit?.row.project.id ?? target.projectId };
  });

  return (
    <section className="rounded-xl flex flex-col min-w-0" style={{ background: 'var(--card)', border: '1px solid var(--border)' }} aria-labelledby="attention-title">
      <header className="flex items-start gap-3 px-5 pt-4 pb-3 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="flex flex-col gap-0.5 min-w-0">
          <h2 id="attention-title" className="text-[15px] font-semibold">{t('dashboard.attention.title')}</h2>
          <p className="text-[13px]" style={{ color: 'var(--muted)' }}>{t('dashboard.attention.desc')}</p>
        </div>
        {failed.length > 0 && (
          <span className="num ml-auto text-xs font-medium px-2 py-0.5 rounded-md" style={{ background: 'var(--red-soft)', color: 'var(--red-text)' }}>{failed.length}</span>
        )}
      </header>
      {jobs === null ? (
        <p className="px-5 py-8 text-sm text-center" style={{ color: 'var(--muted)' }}>{t('dashboard.loading')}</p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
          <CheckCircle2 size={28} strokeWidth={1.5} style={{ color: 'var(--green)' }} />
          <p className="text-sm" style={{ color: 'var(--muted)' }}>{t('dashboard.attention.empty')}</p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y" style={{ borderColor: 'var(--border)' }}>
          {items.map((a) => <AttentionItem key={a.job.id} {...a} />)}
        </ul>
      )}
      {failed.length > ATTENTION_LIMIT && (
        <Link to="/queue" className="mt-auto flex items-center gap-1.5 px-5 py-3 text-[13px] border-t hover:underline underline-offset-2" style={{ color: 'var(--accent)', borderColor: 'var(--border)' }}>
          {t('dashboard.attention.viewAll', { n: failed.length })}
          <ArrowRight size={14} />
        </Link>
      )}
    </section>
  );
}

export default function DashboardPage() {
  const { t } = useTranslation();
  const { data, error } = useResource(loadActiveVideos, POLL_MS);
  const { status, jobs } = useQueue();

  if (error && !data) {
    return (
      <div role="alert" className="rounded-xl p-5 flex items-start gap-3" style={{ background: 'var(--red-soft)', border: '1px solid var(--red)' }}>
        <AlertTriangle size={18} style={{ color: 'var(--red)' }} className="mt-0.5" />
        <p className="text-sm">{t('common.loadFailed', { error })}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex flex-col gap-6" aria-busy="true" aria-label={t('dashboard.loading')}>
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-[116px] rounded-xl animate-pulse" style={{ background: 'var(--card)' }} />)}
        </div>
        <div className="h-80 rounded-xl animate-pulse" style={{ background: 'var(--card)' }} />
      </div>
    );
  }

  const { rows, projectCount } = data;
  const scenesInFlight = rows.reduce((sum, row) => {
    const o = videoOrientation(row.video, row.scenes);
    return sum + row.scenes.filter((s) => SCENE_STAGES.some((stage) => sceneStageStatus(s, stage, o) === 'PROCESSING')).length;
  }, 0);

  const now = Date.now();
  const today = new Date().toDateString();
  const jobList = jobs ?? [];
  const counts = status ? groupCounts(status.counts) : null;
  const totalJobs = status ? Object.values(status.counts).reduce((a, b) => a + b, 0) : 0;
  const completedToday = jobList.filter((j) => j.status === 'SUCCEEDED' && new Date(j.updated_at).toDateString() === today).length;
  const failed24h = jobList.filter((j) => j.status === 'FAILED' && now - new Date(j.updated_at).getTime() <= DAY_MS).length;
  const dash = t('common.dash');

  return (
    <div className="flex flex-col gap-6">
      <QueueBanner />

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <StatTile icon={Loader2} tone="var(--yellow)" label={t('dashboard.kpi.scenesInFlight')} value={scenesInFlight} note={t('dashboard.kpi.note.scenesInFlight', { n: rows.length })} />
        <StatTile icon={CheckCircle2} tone="var(--green)" label={t('dashboard.kpi.completedToday')} value={jobs ? completedToday : dash} note={t('dashboard.kpi.note.completedTodayJobs', { n: totalJobs })} />
        <StatTile icon={XCircle} tone={failed24h > 0 ? 'var(--red)' : 'var(--subtle)'} label={t('dashboard.kpi.failed24h')} value={jobs ? failed24h : dash} note={t('dashboard.kpi.note.failed24h', { n: counts?.failed ?? 0 })} to="/queue" />
        <StatTile icon={FolderOpen} tone="var(--accent)" label={t('dashboard.kpi.activeProjects')} value={projectCount} note={t('dashboard.kpi.note.activeProjects', { n: rows.length })} to="/projects" />
      </div>

      <div className="grid gap-6 items-start xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <VideosPanel rows={rows} />
        <AttentionPanel rows={rows} />
      </div>

      <section className="rounded-xl flex flex-col" style={{ background: 'var(--card)', border: '1px solid var(--border)' }} aria-labelledby="queue-title">
        <header className="flex flex-wrap items-center gap-3 px-5 pt-4 pb-3">
          <div className="flex flex-col gap-0.5 min-w-0">
            <h2 id="queue-title" className="text-[15px] font-semibold">{t('queue.title')}</h2>
            <p className="text-[13px]" style={{ color: 'var(--muted)' }}>{t('queue.desc')}</p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <QueueControls />
            <Button asChild variant="outline" size="sm">
              <Link to="/queue">{t('queue.openQueue')}<ArrowRight /></Link>
            </Button>
          </div>
        </header>
        <div className="px-5 pb-4"><QueueSummary /></div>
      </section>
    </div>
  );
}
