import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Entity, ProjectUpdate } from '@scenewright/shared';
import { errorMessage } from '../api/client';
import { getActiveProject, getProject, listEntities, listFlowCharacters, listScenes, listVideos, patchEntity, patchProject, setActiveProject, uploadImage } from '../api/resources';
import { useResource } from '../api/use-resource';
import PipelineView from '../components/pipeline/pipeline-view';
import EditableText from '../components/projects/editable-text';
import CharacterFromImages from '../components/projects/character-from-images';
import VoicePicker from '../components/projects/voice-picker';
import ImageUploadButton from '../components/projects/image-upload-button';
import { STATUS_COLORS } from '../components/status-colors';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Progress } from '../components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { projectStatusLabel, stageLowerLabel, stateLabel, statusLabel, type StageKey } from '../i18n/labels';
import { useTranslation } from '../i18n/use-translation';
import { entityImageUrl } from '../lib/media';
import { SCENE_STAGES, count, entityStatus, percent, videoOrientation, videoStageBreakdown, videoState, type StageCount } from '../lib/stage-stats';

type Tab = 'overview' | 'entities' | 'videos' | 'pipeline';
const TABS: readonly Tab[] = ['overview', 'entities', 'videos', 'pipeline'];
const STAGE_KEYS: readonly StageKey[] = ['refs', 'image', 'video', 'upscale'];
/** Entity types that get a Flow character (the server's rule); places and props keep a reference image only. */
const CHARACTER_TYPES = new Set(['character', 'creature']);

interface Props {
  projectId: string;
  onBack: () => void;
}

export default function ProjectDetailPage({ projectId, onBack }: Props) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: Tab = TABS.find((x) => x === rawTab) ?? 'overview';
  const [pipelineVideoId, setPipelineVideoId] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loader = useCallback(async () => {
    const [project, entities, videos, active, flowCharacters] = await Promise.all([
      getProject(projectId),
      listEntities(projectId),
      listVideos(projectId),
      getActiveProject(),
      listFlowCharacters(projectId),
    ]);
    const scenes = await Promise.all(videos.map((v) => listScenes(v.id)));
    return {
      project,
      entities,
      videos,
      scenesByVideo: Object.fromEntries(videos.map((v, i) => [v.id, scenes[i] ?? []])),
      activeId: active.project_id,
      flowCharacterByEntity: new Map(flowCharacters.map((fc) => [fc.character_id, fc])),
    };
  }, [projectId]);
  const { data, error, reload } = useResource(loader);

  function setTab(next: Tab) {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('tab', next);
      return params;
    });
  }

  /** Run a change, then reload; returns false (and shows the error) when it failed. */
  async function save(action: () => Promise<unknown>): Promise<boolean> {
    setSaveError(null);
    setNotice(null);
    try {
      await action();
      await reload();
      return true;
    } catch (err) {
      setSaveError(errorMessage(err));
      return false;
    }
  }

  /** Upload a picture to Flow as an entity's reference image. */
  async function uploadFor(entity: Entity, file: File) {
    if (!(await save(() => uploadImage(projectId, file, { entity_id: entity.id })))) return;
    setNotice(t('projectDetail.upload.queued', { name: entity.name, file: file.name }));
  }

  // Stable, so the voice picker loads its list once per opening.
  const showError = useCallback((message: string) => {
    setNotice(null);
    setSaveError(message);
  }, []);

  const wrongType = (file: File) => {
    setNotice(null);
    setSaveError(t('upload.wrongType', { file: file.name }));
  };

  if (error && !data) return <div className="text-xs" style={{ color: 'var(--red)' }}>{t('common.loadFailed', { error })}</div>;
  if (!data) return <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('projectDetail.loading')}</div>;

  const { project, entities, videos, scenesByVideo, activeId, flowCharacterByEntity } = data;
  const allScenes = videos.flatMap((v) => scenesByVideo[v.id] ?? []);
  const rollup: Record<StageKey, StageCount> = { refs: count(entities.map(entityStatus)), image: count([]), video: count([]), upscale: count([]) };
  for (const v of videos) {
    const scenes = scenesByVideo[v.id] ?? [];
    const b = videoStageBreakdown(scenes, videoOrientation(v, scenes));
    for (const stage of SCENE_STAGES) {
      const r = rollup[stage];
      rollup[stage] = { done: r.done + b[stage].done, processing: r.processing + b[stage].processing, failed: r.failed + b[stage].failed, pending: r.pending + b[stage].pending, total: r.total + b[stage].total };
    }
  }
  const selectedVideoId = videos.some((v) => v.id === pipelineVideoId) ? pipelineVideoId : (videos[0]?.id ?? '');
  const fields: { label: string; value: string; field: keyof ProjectUpdate & ('name' | 'description' | 'story'); multiline: boolean }[] = [
    { label: t('projectDetail.field.name'), value: project.name, field: 'name', multiline: false },
    { label: t('projectDetail.field.description'), value: project.description ?? '', field: 'description', multiline: true },
    { label: t('projectDetail.field.story'), value: project.story ?? '', field: 'story', multiline: true },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline gap-3">
            <h1 className="m-0 text-lg font-semibold" style={{ color: 'var(--text)' }}>{project.name}</h1>
            <Badge variant="outline">{project.material}</Badge>
            <Badge variant="outline">{projectStatusLabel(t, project.status)}</Badge>
          </div>
          <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
            {t('projectDetail.header', { id: project.id, date: new Date(project.created_at).toLocaleString(), videos: videos.length, scenes: allScenes.length })}
          </span>
          {saveError && <span className="text-[11px]" style={{ color: 'var(--red)' }}>{t('projectDetail.saveFailed', { error: saveError })}</span>}
          {notice && <span className="text-[11px]" style={{ color: 'var(--green)' }}>{notice}</span>}
        </div>
        <div className="flex items-center gap-2">
          {activeId === project.id ? (
            <Badge>{t('projectDetail.isActive')}</Badge>
          ) : (
            <Button variant="outline" size="sm" onClick={() => void save(() => setActiveProject(project.id))}>{t('projectDetail.setActive')}</Button>
          )}
          <Button variant="ghost" size="sm" onClick={onBack}>{t('projectDetail.back')}</Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="overview">{t('projectDetail.tab.overview')}</TabsTrigger>
          <TabsTrigger value="entities">{t('projectDetail.tab.entities', { n: entities.length })}</TabsTrigger>
          <TabsTrigger value="videos">{t('projectDetail.tab.videos', { n: videos.length })}</TabsTrigger>
          <TabsTrigger value="pipeline">{t('projectDetail.tab.pipeline')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="pt-4">
          <div className="grid gap-4" style={{ gridTemplateColumns: '1.4fr 1fr' }}>
            <Card className="py-4">
              <CardHeader><CardTitle className="text-xs tracking-widest uppercase">{t('projectDetail.card.projectFields')}</CardTitle></CardHeader>
              <CardContent>
                <div className="flex flex-col gap-3.5">
                  {fields.map((f) => (
                    <div key={f.field} className="flex flex-col gap-1">
                      <span className="text-[9px] tracking-widest" style={{ color: 'var(--muted)' }}>{f.label}</span>
                      <div className="rounded-md px-2.5 py-2 text-xs" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
                        <EditableText
                          value={f.value}
                          multiline={f.multiline}
                          className="text-xs"
                          onSave={(v) => void save(() => patchProject(project.id, f.field === 'name' ? { name: v } : { [f.field]: v === '' ? null : v }))}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
            <div className="flex flex-col gap-4">
              <Card className="py-4">
                <CardHeader><CardTitle className="text-xs tracking-widest uppercase">{t('projectDetail.card.narrator')}</CardTitle></CardHeader>
                <CardContent>
                  <div className="flex flex-col gap-1.5 text-[11px]">
                    <div className="flex justify-between"><span style={{ color: 'var(--muted)' }}>{t('projectDetail.narrator.enabled')}</span><span>{project.narrator_voice ? t('projectDetail.true') : t('projectDetail.false')}</span></div>
                    <div className="flex justify-between"><span style={{ color: 'var(--muted)' }}>{t('projectDetail.narrator.voice')}</span><span>{project.narrator_voice ?? t('projectDetail.noNarration')}</span></div>
                    <div className="flex justify-between"><span style={{ color: 'var(--muted)' }}>{t('projectDetail.narrator.refAudio')}</span><span>{project.narrator_ref_audio ?? t('common.dash')}</span></div>
                  </div>
                </CardContent>
              </Card>
              <Card className="py-4">
                <CardHeader><CardTitle className="text-xs tracking-widest uppercase">{t('projectDetail.card.stageRollup')}</CardTitle></CardHeader>
                <CardContent>
                  <div className="flex flex-col gap-2.5">
                    {STAGE_KEYS.map((key) => {
                      const c = rollup[key];
                      return (
                        <div key={key} className="grid items-center gap-2.5" style={{ gridTemplateColumns: '60px 1fr 50px' }}>
                          <span className="text-[10px] tracking-wide uppercase">{stageLowerLabel(t, key)}</span>
                          <Progress value={percent(c.done, c.total)} className="h-1" />
                          <span className="text-[10px] text-right" style={{ color: 'var(--muted)' }}>{c.done}/{c.total}</span>
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="entities" className="pt-4">
          {entities.length === 0 ? (
            <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('projectDetail.noCharacters')}</div>
          ) : (
            <div className="grid gap-3.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
              {entities.map((e) => {
                const st = entityStatus(e);
                const img = entityImageUrl(e);
                const flowCharacter = flowCharacterByEntity.get(e.id);
                return (
                  <Card key={e.id} className="py-0 gap-0 overflow-hidden h-full">
                    <div className="relative flex items-center justify-center" style={{ aspectRatio: '1/1', background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
                      {img ? <img src={img} alt={e.name} className="w-full h-full object-cover" /> : <span className="text-[10px] tracking-wide" style={{ color: 'var(--muted)' }}>{t('projectDetail.character.noReference')}</span>}
                      <span className="absolute top-2 left-2 flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[9px] tracking-wide" style={{ background: 'rgba(10,10,20,0.8)', color: STATUS_COLORS[st] }}>
                        <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_COLORS[st] }} />
                        {statusLabel(t, st)}
                      </span>
                    </div>
                    <div className="p-3 flex flex-col gap-1.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold">{e.name}</span>
                        <Badge variant="outline">{e.entity_type}</Badge>
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
                        <EditableText value={e.description ?? ''} multiline className="text-[11px]" onSave={(v) => void save(() => patchEntity(e.id, { description: v === '' ? null : v }))} />
                      </div>
                      {flowCharacter && (
                        <span className="text-[10px]" style={{ color: 'var(--green)' }}>{t('projectDetail.character.flowCharacter', { name: flowCharacter.name })}</span>
                      )}
                      <div className="flex flex-col gap-1.5 pt-1">
                        <ImageUploadButton className="w-full" onFile={(file) => uploadFor(e, file)} onWrongType={wrongType} title={t('projectDetail.upload.referenceHint')}>
                          {t('projectDetail.upload.reference')}
                        </ImageUploadButton>
                        {CHARACTER_TYPES.has(e.entity_type) && (
                          <VoicePicker
                            projectId={project.id}
                            entity={e}
                            hasFlowCharacter={flowCharacter !== undefined}
                            onSaved={(message) => {
                              void reload();
                              setSaveError(null);
                              setNotice(message);
                            }}
                            onError={showError}
                          />
                        )}
                        {CHARACTER_TYPES.has(e.entity_type) && !flowCharacter && (
                          <CharacterFromImages
                            projectId={project.id}
                            entity={e}
                            onQueued={(message) => {
                              void reload();
                              setSaveError(null);
                              setNotice(message);
                            }}
                            onError={(message) => {
                              setNotice(null);
                              setSaveError(message);
                            }}
                          />
                        )}
                      </div>
                      <span className="text-[9px] tracking-wide" style={{ color: 'var(--muted)' }}>{t('projectDetail.character.updated', { date: new Date(e.updated_at).toLocaleString() })}</span>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="videos" className="pt-4">
          {videos.length === 0 ? (
            <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('projectDetail.noVideos')}</div>
          ) : (
            <Card className="py-4">
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('projectDetail.table.video')}</TableHead>
                      <TableHead>{t('projectDetail.table.scenes')}</TableHead>
                      <TableHead>{t('projectDetail.table.progress')}</TableHead>
                      <TableHead>{t('projectDetail.table.state')}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {videos.map((v) => {
                      const scenes = scenesByVideo[v.id] ?? [];
                      const o = videoOrientation(v, scenes);
                      const b = videoStageBreakdown(scenes, o);
                      const done = SCENE_STAGES.reduce((sum, s) => sum + b[s].done, 0);
                      const pct = percent(done, scenes.length * SCENE_STAGES.length);
                      const state = videoState(scenes, o);
                      return (
                        <TableRow key={v.id}>
                          <TableCell>
                            <div className="text-xs">{v.title}</div>
                            <div className="text-[9px]" style={{ color: 'var(--muted)' }}>{v.id.slice(0, 8)}</div>
                          </TableCell>
                          <TableCell className="text-xs" style={{ color: 'var(--muted)' }}>{scenes.length}</TableCell>
                          <TableCell>
                            <div className="flex flex-col gap-1" style={{ width: 120 }}>
                              <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{pct}%</span>
                              <Progress value={pct} className="h-1" />
                            </div>
                          </TableCell>
                          <TableCell><Badge variant={state === 'COMPLETED' ? 'secondary' : state === 'RUNNING' ? 'default' : 'outline'}>{stateLabel(t, state)}</Badge></TableCell>
                          <TableCell>
                            <span className="flex gap-3 text-[10px]">
                              <span className="cursor-pointer" style={{ color: 'var(--accent)' }} onClick={() => { setPipelineVideoId(v.id); setTab('pipeline'); }}>{t('projectDetail.pipelineLink')}</span>
                              <Link to={`/review?project=${encodeURIComponent(project.id)}&video=${encodeURIComponent(v.id)}`} style={{ color: 'var(--accent)' }}>{t('projectDetail.reviewLink')}</Link>
                            </span>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="pipeline" className="pt-4">
          {videos.length === 0 ? (
            <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('projectDetail.pipeline.noVideos')}</div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <span className="text-[9px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('projectDetail.pipeline.videoLabel')}</span>
                {videos.map((v) => (
                  <Button key={v.id} variant={v.id === selectedVideoId ? 'default' : 'outline'} size="sm" onClick={() => setPipelineVideoId(v.id)}>{v.title}</Button>
                ))}
              </div>
              {selectedVideoId && <PipelineView projectId={project.id} videoId={selectedVideoId} />}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
