import { describe, expect, it } from 'vitest';
import type { EntityType } from '@scenewright/shared';
import { asSentence, buildEntityProfile } from '../src/prompts/entity-profile.js';
import { BUILTIN_MATERIALS, getBuiltinMaterial } from '../src/prompts/materials.js';
import { expectedProfile, findGolden, golden } from './golden.js';

function build(input: (typeof golden.profiles)[number]['input']) {
  const material = getBuiltinMaterial(input.material);
  if (!material) throw new Error(`unknown material ${input.material}`);
  return buildEntityProfile({
    name: input.name,
    description: input.description,
    story: input.story,
    entityType: input.entity_type,
    material,
  });
}

const STORY = 'A young fox and an old otter run a fishing boat in a stormy harbor town';
const CHARACTER_ONLY_WORDS = /\b(skin|eyes|anatomy|minifigures|claw hands|heads and bodies|puppets|poses|character designs|sculpted features)\b/i;

/** Positive style text only: negative prompts ("NOT smooth skin") exclude rather than describe. */
const withoutNegatives = (prompt: string): string => prompt.replace(/NOT [^,.]+[,.]/g, '');

describe('buildEntityProfile parity with Flow Kit', () => {
  it.each(golden.profiles.map((profile) => [profile.input.material, profile.input.entity_type, profile] as const))(
    '%s %s',
    (_material, _type, profile) => {
      expect(build(profile.input)).toEqual(expectedProfile(profile));
    },
  );

  it('is byte-identical to Flow Kit wherever neither bug applies', () => {
    const unaffected = golden.profiles.filter(
      (p) => !p.flowkit.description.includes('..') && !p.flowkit.image_prompt.includes('..') &&
        expectedProfile(p).image_prompt === p.flowkit.image_prompt,
    );
    // 13 characters + 10 locations/props in the 5 materials without an environment
    // variant + creature, troop, faction + the no-story and no-description cases
    expect(unaffected).toHaveLength(28);
    for (const profile of unaffected) expect(build(profile.input)).toEqual(profile.flowkit);
  });

  it('matches Flow Kit for characters in all 13 materials', () => {
    const characters = golden.profiles.filter(
      (p) => p.input.entity_type === 'character' && p.input.description?.endsWith('.') !== true,
    );
    expect(new Set(characters.map((p) => p.input.material)).size).toBe(13);
    for (const profile of characters) expect(build(profile.input)).toEqual(profile.flowkit);
  });
});

describe('fix: no double period after a description ending in "."', () => {
  it('Flow Kit produced ".." and Scenewright produces "."', () => {
    const profile = findGolden(
      (i) => i.material === 'realistic' && i.entity_type === 'character' && i.description?.endsWith('.') === true,
    );
    expect(profile.flowkit.description).toContain('jacket.. Story context');
    expect(profile.flowkit.image_prompt).toContain('jacket.. Photorealistic');

    const ours = build(profile.input);
    expect(ours.description).toBe(`Captain Mira: An otter captain in a navy jacket. Story context: ${STORY}`);
    expect(ours.image_prompt.startsWith('Single reference image of An otter captain in a navy jacket. Photorealistic')).toBe(true);
    expect(ours.description).not.toContain('..');
    expect(ours.image_prompt).not.toContain('..');
  });

  it('keeps "!" and "?" endings without adding a period', () => {
    const material = getBuiltinMaterial('realistic')!;
    const ours = buildEntityProfile({ name: 'Boom', description: 'A loud cannon!', story: STORY, entityType: 'visual_asset', material });
    expect(ours.description).toBe(`Boom: A loud cannon! Story context: ${STORY}`);
    expect(ours.image_prompt.startsWith('Single reference image of A loud cannon! Photorealistic')).toBe(true);
  });

  it('asSentence adds exactly one terminator', () => {
    expect(asSentence('A fox')).toBe('A fox.');
    expect(asSentence('A fox.')).toBe('A fox.');
    expect(asSentence('  A fox.  ')).toBe('A fox.');
  });
});

describe('fix: character-only style descriptors stay out of locations and props', () => {
  it('Flow Kit put skin and eyes into a 3D Pixar location; Scenewright does not', () => {
    const profile = findGolden((i) => i.material === '3d_pixar' && i.entity_type === 'location' && i.description?.endsWith('.') !== true);
    expect(profile.flowkit.image_prompt).toContain('subsurface scattering skin, expressive cartoon eyes');

    const ours = build(profile.input);
    expect(ours.image_prompt).not.toMatch(CHARACTER_ONLY_WORDS);
    expect(ours.image_prompt).toContain('3D animated style, Pixar-quality rendering, Disney-Pixar aesthetic. Stylized shapes, vibrant saturated colors.');
  });

  const nonLiving: EntityType[] = ['location', 'visual_asset'];
  it.each(BUILTIN_MATERIALS.flatMap((m) => nonLiving.map((t) => [m.id, t] as const)))(
    '%s %s has no character-only words',
    (materialId, entityType) => {
      const material = getBuiltinMaterial(materialId)!;
      const ours = buildEntityProfile({ name: 'Thing', description: 'A wooden crate', story: STORY, entityType, material });
      expect(withoutNegatives(ours.image_prompt)).not.toMatch(CHARACTER_ONLY_WORDS);
    },
  );

  it.each(['character', 'creature', 'generic_troop', 'faction'] as const)('%s keeps the full 3D Pixar style', (entityType) => {
    const material = getBuiltinMaterial('3d_pixar')!;
    const ours = buildEntityProfile({ name: 'Gull', description: 'A grey gull', story: STORY, entityType, material });
    expect(ours.image_prompt).toContain('Smooth subsurface scattering skin, expressive cartoon eyes');
  });
});

describe('buildEntityProfile shape', () => {
  const material = getBuiltinMaterial('realistic')!;

  it('without a story keeps the raw description and omits the single-image note', () => {
    const ours = buildEntityProfile({ name: 'Pip', description: 'A red fox', story: null, entityType: 'character', material });
    expect(ours.description).toBe('A red fox');
    expect(ours.image_prompt.startsWith('Reference image of A red fox. ')).toBe(true);
    expect(ours.image_prompt).not.toContain('ONE single image only');
  });

  it('falls back to the name when there is no description', () => {
    const ours = buildEntityProfile({ name: 'Pip', description: '  ', story: STORY, entityType: 'character', material });
    expect(ours.description).toBe(`Pip: Pip. Story context: ${STORY}`);
  });

  it('uses a custom material without an environment variant for every type', () => {
    const custom = { style_instruction: 'Paper cutout style.', environment_style_instruction: null, negative_prompt: null, lighting: 'Soft light' };
    const ours = buildEntityProfile({ name: 'Bridge', description: 'A rope bridge', story: null, entityType: 'location', material: custom });
    expect(ours.image_prompt).toBe(
      'Reference image of A rope bridge. Paper cutout style. COMPOSITION: Establishing shot showing the full environment. ' +
        'Balanced level composition with straight horizon. Clear focal point. Atmospheric and richly detailed. ' +
        'Show depth and spatial layout. Soft light',
    );
  });
});
