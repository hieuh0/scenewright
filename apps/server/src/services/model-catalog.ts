import type { Database } from 'better-sqlite3';
import type { ModelCatalog, ModelDefaultsUpdate, ModelInfo } from '@scenewright/shared';
import { HttpError } from '../http/errors.js';
import { getState, setState } from '../repositories/app-state-repository.js';

/**
 * The Flow models Scenewright uses, keyed by the label the Flow model picker
 * shows. Which ones Flow offers depends on the account tier and changes with
 * releases (10/12/2026: a Pro account lost Nano Banana Pro and gained Nano
 * Banana 3), so none is dropped: a job asks for its model and the extension
 * takes the first fallback Flow offers.
 */
export const IMAGE_MODELS: readonly ModelInfo[] = [
  { id: 'NANO_BANANA_3', kind: 'image', ui_label: 'Nano Banana 3', family: null, verified_in_ui: true },
  { id: 'NANO_BANANA_PRO', kind: 'image', ui_label: 'Nano Banana Pro', family: null, verified_in_ui: true },
  { id: 'NANO_BANANA_2_1', kind: 'image', ui_label: 'Nano Banana 2.1', family: null, verified_in_ui: true },
  { id: 'NANO_BANANA_2_LITE', kind: 'image', ui_label: 'Nano Banana 2 Lite', family: null, verified_in_ui: true },
];

/** Models the extension picks instead, in order, when Flow does not offer the one asked for. */
const FALLBACKS: Readonly<Record<string, readonly string[]>> = {
  'Nano Banana 3': ['Nano Banana 2.1'],
  'Nano Banana Pro': ['Nano Banana 3', 'Nano Banana 2.1'],
};

/** The labels to try after `label` when Flow does not offer it. */
export function modelFallbacks(label: string): string[] {
  return [...(FALLBACKS[label] ?? [])];
}

export const VIDEO_MODELS: readonly ModelInfo[] = [
  { id: 'VEO_3_1_LITE', kind: 'video', ui_label: 'Veo 3.1 - Lite', family: 'veo', verified_in_ui: true },
  { id: 'OMNI_1_2_FLASH', kind: 'video', ui_label: 'Omni 1.2 Flash', family: 'omni_flash', verified_in_ui: true },
];

/** Defaults: Nano Banana 3 for images (Nano Banana 2.1 when Flow lacks it), Veo 3.1 Lite for video. */
const DEFAULTS = { default_image_model: 'NANO_BANANA_3', default_video_model: 'VEO_3_1_LITE' } as const;

const STATE_KEYS = {
  default_image_model: 'models.default_image_model',
  default_video_model: 'models.default_video_model',
} as const;

function knownOrDefault(stored: string | undefined, models: readonly ModelInfo[], fallback: string): string {
  return stored && models.some((model) => model.id === stored) ? stored : fallback;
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
