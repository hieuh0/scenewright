import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { EntityTypeSchema } from '@scenewright/shared';
import { getBuiltinMaterial } from '../src/prompts/materials.js';
import { styleInstructionFor } from '../src/prompts/entity-profile.js';

/**
 * Output of Flow Kit's `_build_character_profile` and `materials.py`, captured
 * by fixtures/generate-flowkit-golden.py.
 */
const GoldenSchema = z.object({
  materials: z.record(
    z.string(),
    z.object({
      name: z.string(),
      style_instruction: z.string(),
      negative_prompt: z.string(),
      scene_prefix: z.string(),
      lighting: z.string(),
    }),
  ),
  profiles: z.array(
    z.object({
      input: z.object({
        material: z.string(),
        entity_type: EntityTypeSchema,
        name: z.string(),
        description: z.string().nullable(),
        story: z.string().nullable(),
      }),
      flowkit: z.object({ description: z.string(), image_prompt: z.string() }),
    }),
  ),
});
export type GoldenProfile = z.infer<typeof GoldenSchema>['profiles'][number];

export const golden = GoldenSchema.parse(
  JSON.parse(readFileSync(new URL('./fixtures/flowkit-golden.json', import.meta.url), 'utf8')),
);

/**
 * Flow Kit's output with exactly the two known bugs corrected:
 * 1. a description ending in "." produced ".." when joined with ". ";
 * 2. character-only style text (skin, eyes, anatomy) was used for locations and props.
 */
export function expectedProfile(profile: GoldenProfile): { description: string; image_prompt: string } {
  const material = getBuiltinMaterial(profile.input.material);
  if (!material) throw new Error(`Unknown material in fixture: ${profile.input.material}`);
  const description = profile.flowkit.description.replaceAll('..', '.');
  const image_prompt = profile.flowkit.image_prompt
    .replaceAll('..', '.')
    .replace(material.style_instruction, styleInstructionFor(material, profile.input.entity_type));
  return { description, image_prompt };
}

export function findGolden(predicate: (input: GoldenProfile['input']) => boolean): GoldenProfile {
  const found = golden.profiles.find((profile) => predicate(profile.input));
  if (!found) throw new Error('No matching golden profile');
  return found;
}
