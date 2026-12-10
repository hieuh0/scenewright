import { useState } from 'react';
import type { Entity, Orientation, Scene } from '@scenewright/shared';
import { Link } from 'react-router-dom';
import { errorMessage } from '../../api/client';
import { uploadImage } from '../../api/resources';
import ImageUploadButton from '../projects/image-upload-button';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ui/accordion';
import { Button } from '../ui/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet';
import { Table, TableBody, TableCell, TableRow } from '../ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { useTranslation } from '../../i18n/use-translation';
import { stageLowerLabel, statusLabel } from '../../i18n/labels';
import { entityImageUrl, sceneMediaUrl, sceneSlotRef } from '../../lib/media';
import { SCENE_STAGES, sceneStageStatus, type SceneStage } from '../../lib/stage-stats';
import { STATUS_COLORS } from '../status-colors';

interface SceneDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scene: Scene | null;
  stage: SceneStage;
  stageName: string;
  orientation: Orientation;
  entities: Entity[];
  projectId: string;
  reviewHref: string;
}

function mediaId(scene: Scene, orientation: Orientation, stage: SceneStage): string | null {
  return orientation === 'VERTICAL' ? scene[`vertical_${stage}_media_id`] : scene[`horizontal_${stage}_media_id`];
}

export default function SceneDetailSheet({ open, onOpenChange, scene, stage, stageName, orientation, entities, projectId, reviewHref }: SceneDetailSheetProps) {
  const { t } = useTranslation();
  const [upload, setUpload] = useState<{ ok: boolean; text: string } | null>(null);
  if (!scene) return null;
  const sceneId = scene.id;

  /** The picture becomes this scene's image in the shown orientation: the first frame of its video. */
  async function uploadSceneImage(file: File) {
    setUpload(null);
    try {
      await uploadImage(projectId, file, { scene_id: sceneId, orientation });
      setUpload({ ok: true, text: t('sceneSheet.upload.queued', { file: file.name }) });
    } catch (err) {
      setUpload({ ok: false, text: t('sceneSheet.upload.failed', { error: errorMessage(err) }) });
    }
  }

  const status = sceneStageStatus(scene, stage, orientation);
  const prompt = stage === 'video' ? scene.video_prompt : stage === 'image' ? (scene.image_prompt ?? scene.prompt) : null;
  const outputUrl = sceneMediaUrl(scene, orientation, stage);
  const cast = scene.character_names ?? [];
  const refs = entities.filter((e) => cast.includes(e.name) || cast.includes(e.slug));
  const dash = t('common.dash');

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex flex-col p-0 gap-0" style={{ width: 'min(1100px, 92vw)', maxWidth: 'none' }}>
        <div className="px-6 pt-5 pb-3.5" style={{ borderBottom: '1px solid var(--border)' }}>
          <SheetHeader className="p-0 gap-2">
            <SheetTitle>{t('sceneSheet.sceneTitle', { n: scene.display_order + 1 })}</SheetTitle>
            <SheetDescription>{t('sceneSheet.subtitle', { stage: stageName.toLowerCase(), id: scene.id })}</SheetDescription>
          </SheetHeader>
          <div className="flex items-center gap-2.5 mt-3">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[10px] tracking-widest border" style={{ borderColor: 'var(--border)', color: STATUS_COLORS[status] }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_COLORS[status] }} />
              {statusLabel(t, status)}
            </span>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
          <Tabs defaultValue="output">
            <TabsList>
              <TabsTrigger value="output">{t('sceneSheet.tab.output')}</TabsTrigger>
              <TabsTrigger value="stages">{t('sceneSheet.tab.stages')}</TabsTrigger>
            </TabsList>

            <TabsContent value="output">
              <div className="flex flex-col gap-5 pt-4">
                <div>
                  <div className="text-[10px] tracking-widest mb-2" style={{ color: 'var(--muted)' }}>{t('sceneSheet.prompt')}</div>
                  {prompt ? (
                    <pre className="m-0 p-3.5 rounded-md text-xs leading-relaxed whitespace-pre-wrap" style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', fontFamily: 'inherit' }}>
                      {prompt}
                    </pre>
                  ) : (
                    <div className="text-xs" style={{ color: 'var(--muted)' }}>
                      {stage === 'upscale' ? t('sceneSheet.noPromptUpscaleFlow') : t('sceneSheet.noPromptSet')}
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-[10px] tracking-widest mb-2" style={{ color: 'var(--muted)' }}>{t('sceneSheet.output')}</div>
                  <div className="relative flex items-center justify-center overflow-hidden rounded-lg" style={{ aspectRatio: '16/9', background: 'var(--surface)', border: '1px solid var(--border)' }}>
                    {outputUrl ? (
                      stage === 'image' ? (
                        <img src={outputUrl} alt={t('sceneSheet.output')} className="w-full h-full object-contain" />
                      ) : (
                        <video src={outputUrl} controls className="w-full h-full object-contain" />
                      )
                    ) : (
                      <span className="text-[11px] tracking-widest" style={{ color: 'var(--muted)' }}>
                        {status === 'FAILED' ? t('sceneSheet.noOutputFailed') : t('sceneSheet.notGenerated')}
                      </span>
                    )}
                  </div>
                </div>

                {refs.length > 0 && (
                  <div>
                    <div className="text-[10px] tracking-widest mb-2" style={{ color: 'var(--muted)' }}>{t('sceneSheet.referenceMediaUsed', { n: refs.length })}</div>
                    <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
                      {refs.map((r) => {
                        const img = entityImageUrl(r);
                        return (
                          <div key={r.id} className="rounded-md overflow-hidden" style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}>
                            <div className="flex items-center justify-center" style={{ aspectRatio: '1/1', background: 'var(--bg)' }}>
                              {img ? (
                                <img src={img} alt={r.name} className="w-full h-full object-cover" />
                              ) : (
                                <span className="text-[9px] tracking-widest" style={{ color: 'var(--muted)' }}>{t('sceneSheet.noRef')}</span>
                              )}
                            </div>
                            <div className="px-2.5 py-2 flex flex-col gap-0.5">
                              <span className="text-[11px]">{r.name}</span>
                              <span className="text-[9px] tracking-wide uppercase" style={{ color: 'var(--muted)' }}>{r.entity_type}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <div className="text-[10px] tracking-widest mb-2" style={{ color: 'var(--muted)' }}>{t('sceneSheet.generationMetadata')}</div>
                  <Table>
                    <TableBody>
                      {[
                        [t('sceneSheet.meta.status'), statusLabel(t, status)],
                        [t('sceneSheet.meta.mediaId'), mediaId(scene, orientation, stage) ?? dash],
                        [t('sceneSheet.meta.file'), sceneSlotRef(scene, orientation, stage) ?? dash],
                        [t('sceneSheet.meta.updatedAt'), scene.updated_at],
                      ].map(([k, v]) => (
                        <TableRow key={k}>
                          <TableCell className="w-[220px]">
                            <span className="text-[10px] tracking-wide uppercase" style={{ color: 'var(--muted)' }}>{k}</span>
                          </TableCell>
                          <TableCell>
                            <span className="text-[11px] break-all" style={{ color: 'var(--text)' }}>{v}</span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="stages">
              <div className="pt-4">
                <Accordion type="multiple" defaultValue={[stage]}>
                  {SCENE_STAGES.map((sk) => {
                    const st = sceneStageStatus(scene, sk, orientation);
                    return (
                      <AccordionItem key={sk} value={sk}>
                        <AccordionTrigger>
                          <div className="flex items-center gap-3 w-full">
                            <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_COLORS[st] }} />
                            <span className="text-[11px] tracking-widest uppercase">{stageLowerLabel(t, sk)}</span>
                            <span className="text-[10px] ml-auto" style={{ color: 'var(--muted)' }}>{statusLabel(t, st)}</span>
                          </div>
                        </AccordionTrigger>
                        <AccordionContent>
                          <div className="flex flex-col gap-1 pl-1 text-[10px] tracking-wide" style={{ color: 'var(--muted)' }}>
                            <span>{t('sceneSheet.meta.mediaId')}: {mediaId(scene, orientation, sk) ?? dash}</span>
                            <span className="break-all">{t('sceneSheet.meta.file')}: {sceneSlotRef(scene, orientation, sk) ?? dash}</span>
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                    );
                  })}
                </Accordion>
              </div>
            </TabsContent>
          </Tabs>
        </div>

        <SheetFooter className="flex-row items-center gap-2.5 p-3" style={{ borderTop: '1px solid var(--border)' }}>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>{t('sceneSheet.close')}</Button>
          {upload && <span className="text-[11px]" style={{ color: upload.ok ? 'var(--green)' : 'var(--red)' }}>{upload.text}</span>}
          <span className="ml-auto" />
          <ImageUploadButton
            onFile={uploadSceneImage}
            onWrongType={(file) => setUpload({ ok: false, text: t('upload.wrongType', { file: file.name }) })}
            title={t('sceneSheet.upload.hint')}
          >
            {t('sceneSheet.upload.button')}
          </ImageUploadButton>
          <Button variant="outline" size="sm" disabled={!prompt} onClick={() => prompt && void navigator.clipboard.writeText(prompt)}>
            {t('sceneSheet.copyPrompt')}
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to={reviewHref}>{t('sceneSheet.openReview')}</Link>
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
