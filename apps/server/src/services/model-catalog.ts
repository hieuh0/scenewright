import type { Database } from 'better-sqlite3';
import type { ModelCatalog, ModelDefaultsUpdate, ModelInfo } from '@scenewright/shared';
import { HttpError } from '../http/errors.js';
import { getState, setState } from '../repositories/app-state-repository.js';

/**
 * Flow models known from Flow Kit's models.json, keyed by the label the Flow
 * model picker shows. `verified_in_ui` marks labels seen in the live UI.
 */
export const IMAGE_MODELS: readonly ModelInfo[] = [
  { id: 'NANO_BANANA_PRO', kind: 'image', ui_label: 'Nano Banana Pro', family: null, verified_in_ui: false },
  { id: 'NANO_BANANA_2_1', kind: 'image', ui_label: 'Nano Banana 2.1', family: null, verified_in_ui: true },
  { id: 'NANO_BANANA_2', kind: 'image', ui_label: 'Nano Banana 2', family: null, verified_in_ui: false },
  { id: 'NANO_BANANA_2_LITE', kind: 'image', ui_label: 'Nano Banana 2 Lite', family: null, verified_in_ui: false },
];

export const VIDEO_MODELS: readonly ModelInfo[] = [
  { id: 'VEO_3_1_LITE', kind: 'video', ui_label: 'Veo 3.1 - Lite', family: 'veo', verified_in_ui: false },
  { id: 'VEO_3_1_FAST', kind: 'video', ui_label: 'Veo 3.1 - Fast', family: 'veo', verified_in_ui: false },
  { id: 'OMNI_1_1_FLASH', kind: 'video', ui_label: 'Omni 1.1 Flash', family: 'omni_flash', verified_in_ui: false },
  { id: 'OMNI_1_2_FLASH', kind: 'video', ui_label: 'Omni 1.2 Flash', family: 'omni_flash', verified_in_ui: true },
];

/** Flow Kit defaults: NANO_BANANA_PRO for images, Veo 3.1 Lite for video. */
const DEFAULTS = { default_image_model: 'NANO_BANANA_PRO', default_video_model: 'VEO_3_1_LITE' } as const;

const STATE_KEYS = {
  default_image_model: 'models.default_image_model',
  default_video_model: 'models.default_video_model',
} as const;

function knownOrDefault(value: string | undefined, models: readonly ModelInfo[], fallback: string): string {
  return value && models.some((model) => model.id === value) ? value : fallback;
}

export function getModelCatalog(db: Database): ModelCatalog {
  return {
    image_models: [...IMAGE_MODELS],
    video_models: [...VIDEO_MODELS],
    default_image_model: knownOrDefault(
      getState(db, STATE_KEYS.default_image_model),
      IMAGE_MODELS,
      DEFAULTS.default_image_model,
    ),
    default_video_model: knownOrDefault(
      getState(db, STATE_KEYS.default_video_model),
      VIDEO_MODELS,
      DEFAULTS.default_video_model,
    ),
  };
}

export function updateModelDefaults(db: Database, patch: ModelDefaultsUpdate): ModelCatalog {
  const checks = [
    ['default_image_model', patch.default_image_model, IMAGE_MODELS],
    ['default_video_model', patch.default_video_model, VIDEO_MODELS],
  ] as const;
  for (const [field, value, models] of checks) {
    if (value !== undefined && !models.some((model) => model.id === value)) {
      throw new HttpError(400, `Unknown ${field} '${value}'`);
    }
  }
  db.transaction(() => {
    for (const [field, value] of checks) {
      if (value !== undefined) setState(db, STATE_KEYS[field], value);
    }
  })();
  return getModelCatalog(db);
}
