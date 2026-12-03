import type { Entity, Orientation, Scene, Video } from '@scenewright/shared';
import { apiUrl } from '../api/client';

export type MediaSlot = 'image' | 'video' | 'upscale';

/** Remote references (signed URLs, data URIs) load directly; anything else is a local file the server streams. */
function isDirect(reference: string): boolean {
  return /^(https?:|data:|blob:)/i.test(reference);
}

function prefix(orientation: Orientation): 'vertical' | 'horizontal' {
  return orientation === 'VERTICAL' ? 'vertical' : 'horizontal';
}

export function sceneSlotRef(scene: Scene, orientation: Orientation, slot: MediaSlot): string | null {
  return scene[`${prefix(orientation)}_${slot}_url`];
}

/** Browser URL for one media slot of a scene, or null when the slot is empty. */
export function sceneMediaUrl(scene: Scene, orientation: Orientation, slot: MediaSlot): string | null {
  const ref = sceneSlotRef(scene, orientation, slot);
  if (!ref) return null;
  if (isDirect(ref)) return ref;
  return apiUrl(`/local-media/scenes/${encodeURIComponent(scene.id)}/${prefix(orientation)}/${slot}`);
}

/** Best playable clip: the upscale, else the scene video. Local files go through the server's clip resolver. */
export function sceneClipUrl(scene: Scene, orientation: Orientation): string | null {
  const ref = sceneSlotRef(scene, orientation, 'upscale') ?? sceneSlotRef(scene, orientation, 'video');
  if (!ref) return null;
  if (isDirect(ref)) return ref;
  return apiUrl(`/local-media/scenes/${encodeURIComponent(scene.id)}/${prefix(orientation)}/clip`);
}

export function entityImageUrl(entity: Entity): string | null {
  const ref = entity.reference_image_url;
  if (!ref) return null;
  if (isDirect(ref)) return ref;
  return apiUrl(`/local-media/entities/${encodeURIComponent(entity.id)}`);
}

export function filmUrl(video: Video, orientation: Orientation): string | null {
  const ref = orientation === 'VERTICAL' ? video.vertical_url : video.horizontal_url;
  if (!ref) return null;
  if (isDirect(ref)) return ref;
  return apiUrl(`/local-media/videos/${encodeURIComponent(video.id)}/${prefix(orientation)}`);
}
