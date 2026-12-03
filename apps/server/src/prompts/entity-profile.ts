import type { EntityType, Material } from '@scenewright/shared';

/** How each entity type is framed in its reference image. */
export const COMPOSITION_GUIDELINES: Readonly<Record<EntityType, string>> = {
  character:
    'COMPOSITION: Full body shot from head to toe, standing upright and straight (not tilted or leaning). ' +
    'Centered in frame with balanced composition. Front-facing view, looking directly at camera. ' +
    "Neutral simple background that doesn't distract from the subject. " +
    'Proper proportions and anatomy. Character perfectly vertical, not skewed or rotated.',
  location:
    'COMPOSITION: Establishing shot showing the full environment. ' +
    'Balanced level composition with straight horizon. Clear focal point. ' +
    'Atmospheric and richly detailed. Show depth and spatial layout.',
  creature:
    "COMPOSITION: Full body shot showing the creature's complete form. " +
    'Emphasize natural stance (quadrupedal on all fours, bipedal upright, etc.). ' +
    'Centered with clear view of distinctive features. Neutral background. ' +
    'Proper scale and proportions relative to body structure.',
  visual_asset:
    "COMPOSITION: Clear detailed view showing the asset's complete form. " +
    'Appropriate angle to showcase distinctive features and functional elements. ' +
    'Centered with proper scale reference. Neutral background. ' +
    'Show key details, materials, and surface textures.',
  generic_troop:
    'COMPOSITION: Military/tactical pose showing readiness. ' +
    'Full or three-quarter body view. Centered composition. ' +
    'Neutral background. Proper perspective and proportions.',
  faction:
    'COMPOSITION: Military/tactical pose showing readiness. ' +
    'Full or three-quarter body view. Centered composition. ' +
    'Neutral background. Proper perspective and proportions.',
};

/** Entity types with a body, face or skin. Locations and props are not living. */
const LIVING_ENTITY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  'character',
  'creature',
  'generic_troop',
  'faction',
]);

const SINGLE_IMAGE_NOTE = 'ONE single image only, NOT a multi-panel grid or multiple views. ';

export type ProfileMaterial = Pick<
  Material,
  'style_instruction' | 'environment_style_instruction' | 'negative_prompt' | 'lighting'
>;

export interface EntityProfileInput {
  name: string;
  /** User-supplied appearance; falls back to the name when empty. */
  description?: string | null | undefined;
  /** Project story; adds story context and the single-image note when present. */
  story?: string | null | undefined;
  entityType: EntityType;
  material: ProfileMaterial;
}

export interface EntityProfile {
  description: string;
  image_prompt: string;
}

/** End `text` with exactly one sentence terminator. */
export function asSentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Style text for an entity: living subjects get the full instruction, others the environment variant. */
export function styleInstructionFor(material: ProfileMaterial, entityType: EntityType): string {
  if (LIVING_ENTITY_TYPES.has(entityType)) return material.style_instruction;
  return material.environment_style_instruction ?? material.style_instruction;
}

/**
 * Build the stored description and the reference-image prompt for an entity.
 *
 * Appearance is defined here, once, so scene prompts only need to describe
 * action, environment and composition.
 */
export function buildEntityProfile(input: EntityProfileInput): EntityProfile {
  const base = input.description?.trim() || input.name;
  const composition = COMPOSITION_GUIDELINES[input.entityType];
  const story = input.story ?? '';

  let description: string;
  let imagePrefix: string;
  let singleImageNote: string;
  if (story) {
    description = `${input.name}: ${asSentence(base)} Story context: ${story}`;
    imagePrefix = `Single reference image of ${asSentence(base)} `;
    singleImageNote = SINGLE_IMAGE_NOTE;
  } else {
    description = base;
    imagePrefix = `Reference image of ${asSentence(base)} `;
    singleImageNote = '';
  }

  let style = styleInstructionFor(input.material, input.entityType);
  if (input.material.negative_prompt) {
    style += ` ${input.material.negative_prompt}`;
  }

  const image_prompt = `${imagePrefix}${style} ${composition} ${singleImageNote}${input.material.lighting}`;
  return { description, image_prompt };
}
