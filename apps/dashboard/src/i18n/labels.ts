import type { ChainType, MediaStatus, Orientation, ProjectStatus, QueuePause } from '@scenewright/shared';
import type { Translate } from './context';
import type { TranslationKey } from './translations';
import type { VideoState } from '../lib/stage-stats';

export function statusLabel(t: Translate, status: MediaStatus): string {
  return t(`common.status.${status.toLowerCase()}` as TranslationKey);
}

export function stateLabel(t: Translate, state: VideoState | 'IDLE'): string {
  if (state === 'COMPLETED') return t('common.status.completed');
  return t(`common.state.${state.toLowerCase()}` as TranslationKey);
}

export function projectStatusLabel(t: Translate, status: ProjectStatus): string {
  return t(`common.projectStatus.${status.toLowerCase()}` as TranslationKey);
}

export function chainLabel(t: Translate, chain: ChainType): string {
  return t(`common.chain.${chain.toLowerCase()}` as TranslationKey);
}

export function orientationLabel(t: Translate, orientation: Orientation): string {
  return t(`common.orientation.${orientation.toLowerCase()}` as TranslationKey);
}

export type StageKey = 'refs' | 'image' | 'video' | 'upscale';

export function stageTitleLabel(t: Translate, stage: StageKey): string {
  return t(`common.stageTitle.${stage}` as TranslationKey);
}

export function stageLowerLabel(t: Translate, stage: StageKey): string {
  return t(`common.stageLower.${stage}` as TranslationKey);
}

export function dimensionLabel(t: Translate, key: string): string {
  const k = `common.dimension.${key}` as TranslationKey;
  const label = t(k);
  return label === k ? key.replace(/_/g, ' ') : label;
}

export function pauseReasonLabel(t: Translate, reason: QueuePause['reason'] & string): string {
  return t(`queue.reason.${reason}` as TranslationKey);
}
