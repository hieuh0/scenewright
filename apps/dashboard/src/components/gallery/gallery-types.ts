import type { Orientation, Scene } from '@scenewright/shared';

/** A scene shown in the gallery, with the video it belongs to and that video's orientation. */
export interface GalleryScene {
  scene: Scene;
  videoTitle: string;
  orientation: Orientation;
}
