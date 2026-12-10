import { useCallback, useState } from 'react';
import type { MediaStatus, ReviewFeedback } from '@scenewright/shared';
import { getProject, getReviewFeedback, getVideo, listEntities, listScenes } from '../../api/resources';
import { useResource } from '../../api/use-resource';
import { useTranslation } from '../../i18n/use-translation';
import type { TranslationKey } from '../../i18n/translations';
import { orientationLabel, stateLabel, statusLabel, type StageKey } from '../../i18n/labels';
import { entityImageUrl } from '../../lib/media';
import { count, entityStatus, sceneStageStatus, videoOrientation, videoState, type SceneStage } from '../../lib/stage-stats';
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from '../ui/avatar';
import { Button } from '../ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { STATUS_COLORS } from '../status-colors';
import SceneCard from './scene-card';
import SceneDetailSheet from './scene-detail-sheet';
import StageNode from './stage-node';

interface PipelineViewProps {
  projectId: string;
  videoId: string;
}

const STAGE_META: { key: StageKey; idx: string; nameKey: TranslationKey; subtitleKey: TranslationKey }[] = [
  { key: 'refs', idx: '01', nameKey: 'pipeline.railName.refs', subtitleKey: 'pipeline.railSubtitle.refs' },
  { key: 'image', idx: '02', nameKey: 'pipeline.railName.image', subtitleKey: 'pipeline.railSubtitle.image' },
  { key: 'video', idx: '03', nameKey: 'pipeline.railName.video', subtitleKey: 'pipeline.railSubtitle.video' },
  { key: 'upscale', idx: '04', nameKey: 'pipeline.railName.upscale', subtitleKey: 'pipeline.railSubtitle.upscale' },
];

const FAILED_FIRST: Record<MediaStatus, number> = { FAILED: 0, PROCESSING: 1, PENDING: 2, COMPLETED: 3 };
const POLL_MS = 10_000;

export default function PipelineView({ projectId, videoId }: PipelineViewProps) {
  const { t } = useTranslation();
  const [activeStage, setActiveStage] = useState<StageKey>('image');
  const [sortFailedFirst, setSortFailedFirst] = useState(false);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const loader = useCallback(async () => {
    const [project, video, entities, scenes, feedback] = await Promise.all([
      getProject(projectId),
      getVideo(videoId),
      listEntities(projectId),
      listScenes(videoId),
      // AI verdicts are a nice-to-have on the cards; the pipeline works without them.
      getReviewFeedback(videoId).catch((): ReviewFeedback => ({})),
    ]);
    return { project, video, entities, scenes: [...scenes].sort((a, b) => a.display_order - b.display_order), feedback };
  }, [projectId, videoId]);
  const { data, error } = useResource(loader, POLL_MS);

  if (error && !data) return <div className="text-xs" style={{ color: 'var(--red)' }}>{t('common.loadFailed', { error })}</div>;
  if (!data) return <div className="text-xs" style={{ color: 'var(--muted)' }}>…</div>;

  const { project, video, entities, scenes, feedback } = data;
  const orientation = videoOrientation(video, scenes);
  const state = videoState(scenes, orientation);
  const breakdown: Record<StageKey, ReturnType<typeof count>> = {
    refs: count(entities.map(entityStatus)),
    image: count(scenes.map((s) => sceneStageStatus(s, 'image', orientation))),
    video: count(scenes.map((s) => sceneStageStatus(s, 'video', orientation))),
    upscale: count(scenes.map((s) => sceneStageStatus(s, 'upscale', orientation))),
  };

  const sceneStage: SceneStage = activeStage === 'refs' ? 'image' : activeStage;
  const gridScenes = sortFailedFirst && activeStage !== 'refs'
    ? [...scenes].sort((a, b) => FAILED_FIRST[sceneStageStatus(a, sceneStage, orientation)] - FAILED_FIRST[sceneStageStatus(b, sceneStage, orientation)])
    : scenes;
  const activeMeta = STAGE_META.find((m) => m.key === activeStage) ?? STAGE_META[1]!;
  const sheetMeta = STAGE_META.find((m) => m.key === sceneStage) ?? STAGE_META[1]!;
  const selectedScene = scenes.find((s) => s.id === selectedSceneId) ?? null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-6 pb-4" style={{ borderBottom: '1px solid var(--border)' }}>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2.5 text-[10px] tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
            <span style={{ color: 'var(--accent)' }}>{t('app.breadcrumbRoot')}</span>
            <span>/</span>
            <span>{project.name}</span>
            <span>/</span>
            <span style={{ color: 'var(--text)' }}>{video.title}</span>
          </div>
          <div className="flex items-baseline gap-3.5">
            <h1 className="m-0 text-xl font-semibold tracking-tight" style={{ color: 'var(--text)' }}>{t('pipeline.heading')}</h1>
            <span className="text-[11px]" style={{ color: 'var(--muted)' }}>{t('pipeline.sceneCount', { n: scenes.length })}</span>
            <span className="text-[11px]" style={{ color: 'var(--muted)' }}>· {orientationLabel(t, orientation)}</span>
          </div>
        </div>

        <div className="flex items-center gap-4">
          {entities.length > 0 && (
            <div className="flex flex-col gap-1.5 items-end">
              <span className="text-[9px] tracking-widest uppercase" style={{ color: 'var(--muted)' }}>{t('pipeline.castEntities')}</span>
              <AvatarGroup>
                {entities.map((e) => {
                  const img = entityImageUrl(e);
                  return (
                    <Tooltip key={e.id}>
                      <TooltipTrigger asChild>
                        <Avatar>
                          {img && <AvatarImage src={img} alt={e.name} />}
                          <AvatarFallback>{e.name.slice(0, 2).toUpperCase()}</AvatarFallback>
                        </Avatar>
                      </TooltipTrigger>
                      <TooltipContent>
                        <div className="flex flex-col gap-1 max-w-[240px]">
                          <span className="text-[11px] tracking-wide">{e.name} · {e.entity_type}</span>
                          {e.description && <span className="text-[11px] opacity-75 leading-snug">{e.description}</span>}
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </AvatarGroup>
            </div>
          )}
          <div className="w-px h-8" style={{ background: 'var(--border)' }} />
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: state === 'RUNNING' ? 'var(--yellow)' : 'var(--muted)', animation: state === 'RUNNING' ? 'pulse 1.6s ease-in-out infinite' : 'none' }} />
            <span className="text-[11px]" style={{ color: state === 'RUNNING' ? 'var(--yellow)' : 'var(--muted)' }}>{stateLabel(t, state)}</span>
          </div>
        </div>
      </div>

      <div className="flex items-stretch gap-2.5">
        {STAGE_META.map((m) => (
          <StageNode key={m.key} idx={m.idx} name={t(m.nameKey)} subtitle={t(m.subtitleKey)} {...breakdown[m.key]} isActive={activeStage === m.key} onClick={() => setActiveStage(m.key)} />
        ))}
      </div>

      {activeStage === 'refs' ? (
        <div>
          <div className="text-xs mb-2.5 font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>{t('pipeline.refsHeading', { n: entities.length })}</div>
          <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
            {entities.map((e) => {
              const st = entityStatus(e);
              const img = entityImageUrl(e);
              return (
                <div key={e.id} className="flex flex-col gap-1.5 p-2.5 rounded-md text-xs" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
                  <div className="w-full rounded overflow-hidden flex items-center justify-center" style={{ aspectRatio: '3/4', background: 'var(--surface)', maxHeight: '100px' }}>
                    {img ? <img src={img} alt={e.name} className="w-full h-full object-cover" /> : <span style={{ color: 'var(--muted)', fontSize: '10px' }}>{t('pipeline.noImage')}</span>}
                  </div>
                  <div className="font-semibold truncate" style={{ color: 'var(--text)' }}>{e.name}</div>
                  <div style={{ color: 'var(--muted)', fontSize: '10px' }}>{e.entity_type}</div>
                  <div className="flex items-center gap-1.5" style={{ fontSize: '10px' }}>
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_COLORS[st] }} />
                    <span style={{ color: 'var(--muted)' }}>{statusLabel(t, st)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4">
            <h2 className="m-0 text-xs tracking-widest uppercase" style={{ color: 'var(--text)' }}>
              {t('pipeline.stageHeading', { idx: activeMeta.idx, name: t(activeMeta.nameKey) })}
            </h2>
            <div className="flex items-center gap-2">
              <span className="text-[10px] tracking-wide uppercase" style={{ color: 'var(--muted)' }}>{t('pipeline.sort')}</span>
              <Button variant="outline" size="sm" onClick={() => setSortFailedFirst((v) => !v)}>
                {sortFailedFirst ? t('pipeline.sortFailuresFirst') : t('pipeline.sortSceneOrder')}
              </Button>
            </div>
          </div>
          <div className="grid gap-3.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(268px, 1fr))' }}>
            {gridScenes.map((scene) => (
              <SceneCard
                key={scene.id}
                scene={scene}
                stage={sceneStage}
                orientation={orientation}
                verdict={sceneStage === 'video' ? feedback[scene.id]?.ai_review?.verdict : undefined}
                onClick={() => {
                  setSelectedSceneId(scene.id);
                  setSheetOpen(true);
                }}
              />
            ))}
          </div>
        </>
      )}

      <SceneDetailSheet
        key={selectedSceneId}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        scene={selectedScene}
        stage={sceneStage}
        stageName={t(sheetMeta.nameKey)}
        orientation={orientation}
        entities={entities}
        projectId={projectId}
        reviewHref={`/review?project=${encodeURIComponent(projectId)}&video=${encodeURIComponent(videoId)}${selectedScene ? `&scene=${encodeURIComponent(selectedScene.id)}` : ''}`}
      />
    </div>
  );
}
