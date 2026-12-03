import { describe, expect, it } from 'vitest';
import { BUILTIN_MATERIALS } from '../src/prompts/materials.js';
import { golden } from './golden.js';

describe('built-in materials', () => {
  it('are the same 13 styles as Flow Kit, in the same order', () => {
    expect(BUILTIN_MATERIALS.map((m) => m.id)).toEqual(Object.keys(golden.materials));
    expect(BUILTIN_MATERIALS).toHaveLength(13);
  });

  it.each(BUILTIN_MATERIALS.map((m) => [m.id, m] as const))('%s matches Flow Kit verbatim', (id, material) => {
    const flowkit = golden.materials[id];
    expect(flowkit).toBeDefined();
    expect({
      name: material.name,
      style_instruction: material.style_instruction,
      negative_prompt: material.negative_prompt,
      scene_prefix: material.scene_prefix,
      lighting: material.lighting,
    }).toEqual(flowkit);
  });

  it('only define an environment variant when it differs from the full style', () => {
    for (const material of BUILTIN_MATERIALS) {
      if (material.environment_style_instruction !== null) {
        expect(material.environment_style_instruction).not.toBe(material.style_instruction);
      }
    }
  });
});
