import { useNavigate } from 'react-router-dom';
import type { Project, Scene, Video } from '@scenewright/shared';
import { listProjects, listScenes, listVideos } from '../api/resources';
import { useQueue } from '../api/queue-context';
import { useResource } from '../api/use-resource';
import QueueBanner from '../components/queue/queue-banner';
import QueueSummary from '../components/queue/queue-summary';
import { Badge } from '../components/ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Progress } from '../components/ui/progress';
import { stateLabel } from '../i18n/labels';
import type { TranslationKey } from '../i18n/translations';
import { useTranslation } from '../i18n/use-translation';
import { byNewest, groupCounts, jobGroup, jobTarget } from '../lib/jobs';
import { SCENE_STAGES, percent, sceneStageStatus, videoOrientation, videoStageBreakdown, videoState } from '../lib/stage-stats';

interface VideoRow {
  project: Project;
  video: Video;
  scenes: Scene[];
}

const POLL_MS = 15_000;
const DAY_MS = 24 * 3600 * 1000;

async function loadActiveVideos(): Promise<{ rows: VideoRow[]; projectCount: number }> {
  const projects = await listProjects('ACTIVE');
  const perProject = await Promise.all(projects.map(async (project) => ({ project, videos: await listVideos(project.id) })));
  const pairs = perProject.flatMap(({ project, videos }) => videos.map((video) => ({ project, video })));
  const scenes = await Promise.all(pairs.map(({ video }) => listScenes(video.id)));
  return { rows: pairs.map((pair, i) => ({ ...pair, scenes: scenes[i] ?? [] })), projectCount: projects.length };
}

export default function DashboardPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data, error } = useResource(loadActiveVideos, POLL_MS);
  const { status, jobs } = useQueue();

  if (error && !data) return <div className="text-xs" style={{ color: 'var(--red)' }}>{t('common.loadFailed', { error })}</div>;
  if (!data) return <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('dashboard.loading')}</div>;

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

  const kpis: { id: string; labelKey: TranslationKey; value: number | string; color: string; note: string }[] = [
    { id: 'inflight', labelKey: 'dashboard.kpi.scenesInFlight', value: scenesInFlight, color: 'var(--yellow)', note: t('dashboard.kpi.note.scenesInFlight', { n: rows.length }) },
    { id: 'today', labelKey: 'dashboard.kpi.completedToday', value: jobs ? completedToday : dash, color: 'var(--green)', note: t('dashboard.kpi.note.completedTodayJobs', { n: totalJobs }) },
    { id: 'failed', labelKey: 'dashboard.kpi.failed24h', value: jobs ? failed24h : dash, color: 'var(--red)', note: t('dashboard.kpi.note.failed24h', { n: counts?.failed ?? 0 }) },
    { id: 'projects', labelKey: 'dashboard.kpi.activeProjects', value: projectCount, color: 'var(--text)', note: t('dashboard.kpi.note.activeProjects', { n: rows.length }) },
  ];

  const sceneIndex = new Map(rows.flatMap((row) => row.scenes.map((s) => [s.id, { row, scene: s }] as const)));
  const attention = jobList
    .filter((j) => jobGroup(j.status) === 'failed')
    .sort(byNewest)
    .slice(0, 6)
    .map((j) => {
      const target = jobTarget(j);
      const hit = target.sceneId ? sceneIndex.get(target.sceneId) : undefined;
      const label = hit ? `${hit.row.video.title} · scene ${hit.scene.display_order + 1}` : `${j.kind} ${j.id.slice(0, 8)}`;
      return { job: j, label, projectId: hit?.row.project.id ?? target.projectId };
    });

  return (
    <div className="flex flex-col gap-5">
      <QueueBanner />
      <div className="grid grid-cols-4 gap-3.5">
        {kpis.map((k) => (
          <Card key={k.id} className="py-4 gap-2">
            <CardHeader>
              <CardDescription className="text-[10px] tracking-widest">{t(k.labelKey)}</CardDescription>
              <CardTitle><span className="text-2xl tracking-tight" style={{ color: k.color }}>{k.value}</span></CardTitle>
            </CardHeader>
            <CardContent><span className="text-[10px]" style={{ color: 'var(--muted)' }}>{k.note}</span></CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 items-start" style={{ gridTemplateColumns: '1.55fr 1fr' }}>
        <Card className="py-4">
          <CardHeader>
            <CardTitle className="text-xs tracking-widest uppercase">{t('dashboard.throughput.title')}</CardTitle>
            <CardDescription className="text-[11px]">{t('dashboard.throughput.desc')}</CardDescription>
          </CardHeader>
          <CardContent>
            {rows.length === 0 ? (
              <div className="text-xs py-6 text-center" style={{ color: 'var(--muted)' }}>{t('dashboard.throughput.empty')}</div>
            ) : (
              <div className="flex flex-col gap-3">
                {rows.map(({ project, video, scenes }) => {
                  const o = videoOrientation(video, scenes);
                  const breakdown = videoStageBreakdown(scenes, o);
                  const state = videoState(scenes, o);
                  return (
                    <div key={video.id} className="flex items-center gap-3.5 cursor-pointer" onClick={() => void navigate(`/projects/${project.id}?tab=videos`)}>
                      <div className="flex flex-col min-w-0" style={{ width: 160 }}>
                        <span className="text-[11px] truncate">{video.title}</span>
                        <span className="text-[9px] tracking-wide truncate" style={{ color: 'var(--muted)' }}>{project.name}</span>
                      </div>
                      {SCENE_STAGES.map((stage) => {
                        const pct = percent(breakdown[stage].done, scenes.length);
                        return (
                          <div key={stage} className="flex flex-col gap-1" style={{ width: 76 }}>
                            <span className="text-[10px]" style={{ color: pct === 100 ? 'var(--green)' : pct === 0 ? 'var(--muted)' : 'var(--yellow)' }}>{pct}%</span>
                            <Progress value={pct} className="h-1" />
                          </div>
                        );
                      })}
                      <Badge variant={state === 'COMPLETED' ? 'secondary' : state === 'RUNNING' ? 'default' : 'outline'} className="ml-auto">{stateLabel(t, state)}</Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="py-4">
          <CardHeader>
            <CardTitle className="text-xs tracking-widest uppercase">{t('dashboard.attention.title')}</CardTitle>
            <CardDescription className="text-[11px]">{t('dashboard.attention.descJobs')}</CardDescription>
            <CardAction><span className="text-[11px]" style={{ color: 'var(--red)' }}>{attention.length}</span></CardAction>
          </CardHeader>
          <CardContent>
            {attention.length === 0 ? (
              <div className="text-xs py-6 text-center" style={{ color: 'var(--muted)' }}>{t('dashboard.attention.empty')}</div>
            ) : (
              <div className="flex flex-col gap-2">
                {attention.map((a) => (
                  <div
                    key={a.job.id}
                    className="rounded-md p-2.5 flex flex-col gap-1 cursor-pointer"
                    style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '2px solid var(--red)' }}
                    onClick={() => void navigate(a.projectId ? `/projects/${a.projectId}?tab=pipeline` : '/queue')}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] tracking-wide">{a.label}</span>
                      <span className="text-[9px] tracking-widest" style={{ color: 'var(--red)' }}>{a.job.error_code ?? a.job.kind}</span>
                      <span className="ml-auto text-[9px]" style={{ color: 'var(--muted)' }}>{new Date(a.job.updated_at).toLocaleTimeString()}</span>
                    </div>
                    {a.job.error_message && <span className="text-[10px] leading-snug" style={{ color: 'var(--muted)' }}>{a.job.error_message.slice(0, 140)}</span>}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="py-4">
        <CardHeader>
          <CardTitle className="text-xs tracking-widest uppercase">{t('queue.title')}</CardTitle>
          <CardAction>
            <span className="text-[10px] tracking-wide cursor-pointer" style={{ color: 'var(--accent)' }} onClick={() => void navigate('/queue')}>{t('queue.openQueue')}</span>
          </CardAction>
        </CardHeader>
        <CardContent><QueueSummary /></CardContent>
      </Card>
    </div>
  );
}
