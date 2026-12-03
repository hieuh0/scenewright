import type { MediaStatus, Orientation, Scene } from '@scenewright/shared';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { useTranslation } from '../../i18n/use-translation';
import { stageTitleLabel, statusLabel } from '../../i18n/labels';
import { sceneMediaUrl } from '../../lib/media';
import { sceneStageStatus, type SceneStage } from '../../lib/stage-stats';
import { STATUS_COLORS, VERDICT_COLORS } from '../status-colors';

interface SceneCardProps {
  scene: Scene;
  stage: SceneStage;
  orientation: Orientation;
  verdict?: string | undefined;
  onClick: () => void;
}

const STATUS_TINT: Record<MediaStatus, string> = {
  COMPLETED: 'linear-gradient(135deg, rgba(34,197,94,.07), rgba(59,130,246,.05))',
  PROCESSING: 'linear-gradient(135deg, rgba(245,158,11,.10), rgba(245,158,11,.02))',
  FAILED: 'linear-gradient(135deg, rgba(239,68,68,.10), rgba(239,68,68,.02))',
  PENDING: 'none',
};

export default function SceneCard({ scene, stage, orientation, verdict, onClick }: SceneCardProps) {
  const { t } = useTranslation();
  const status = sceneStageStatus(scene, stage, orientation);
  const thumbUrl = sceneMediaUrl(scene, orientation, 'image');
  const prompt = stage === 'video' ? scene.video_prompt : (scene.image_prompt ?? scene.prompt);
  const title = t('sceneCard.scene', { n: scene.display_order + 1 });

  return (
    <button onClick={onClick} className="text-left w-full">
      <Card className="gap-3 py-4 h-full">
        <CardHeader>
          <CardTitle>
            <span className="text-sm tracking-wide">{title}</span>
          </CardTitle>
          <CardDescription>
            <span className="text-[10px] tracking-wide">
              {stageTitleLabel(t, stage)} · {scene.duration ? `${scene.duration}s` : t('sceneCard.still')}
            </span>
          </CardDescription>
          <CardAction>
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[9px] tracking-widest border" style={{ borderColor: 'var(--border)', color: STATUS_COLORS[status] }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_COLORS[status] }} />
              {statusLabel(t, status)}
            </span>
          </CardAction>
        </CardHeader>
        <CardContent>
          <div className="relative flex items-center justify-center overflow-hidden rounded-md" style={{ aspectRatio: '16/9', background: 'var(--surface)', border: '1px solid var(--border)' }}>
            {thumbUrl ? (
              <img src={thumbUrl} alt={title} className="w-full h-full object-cover" />
            ) : (
              <>
                <div className="absolute inset-0" style={{ background: STATUS_TINT[status] }} />
                <span className="relative text-[10px] tracking-widest" style={{ color: 'var(--muted)' }}>
                  {status === 'PENDING' ? t('sceneCard.notGenerated') : status === 'FAILED' ? t('sceneCard.noOutput') : t('sceneCard.noPreview')}
                </span>
              </>
            )}
          </div>
          {prompt && (
            <p className="mt-3 text-[11px] leading-snug overflow-hidden" style={{ color: 'var(--muted)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
              {prompt}
            </p>
          )}
          {verdict && (
            <div className="flex items-center gap-2 mt-3 text-[10px] tracking-wide">
              <span className="ml-auto uppercase" style={{ color: VERDICT_COLORS[verdict] ?? 'var(--muted)' }}>{verdict}</span>
            </div>
          )}
        </CardContent>
      </Card>
    </button>
  );
}
