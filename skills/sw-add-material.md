---
name: sw-add-material
description: List, create or delete image materials (named visual styles applied to entity reference prompts and scene prompts) and pick one for a project; use when choosing or defining a project's look.
---

# sw-add-material — Image Material System

Image Material controls the **visual style** of every image generated in a project — both entity reference images and scene images. Set it once at project creation; it applies automatically to all generations.

## What Is Image Material?

Each material is a named style profile with:
- **style_instruction** — included in entity image prompts (controls how characters/creatures/troops/factions look)
- **environment_style_instruction** — optional; used instead of `style_instruction` for locations and props, so character-only words (skin, eyes, anatomy) never leak into them
- **scene_prefix** — prepended to scene prompts automatically at scene creation time
- **negative_prompt** — tells the model what to avoid (appended to entity image prompts)
- **lighting** — lighting descriptor for entity images

The `scene_prefix` is baked into each scene's `prompt` field when the scene is created (`POST /videos/<VID>/scenes`). You do not add style language to `prompt` yourself. `image_prompt` and `video_prompt` do not get the prefix, so write the style into them when you set them. (A prompt rewritten later with `PATCH /scenes/<SID>` is stored as given — keep the prefix at its start.)

---

## Built-In Materials

| ID | Display Name | Style |
|----|-------------|-------|
| `realistic` | Photorealistic | RAW photography, Canon EOS R5, natural light |
| `3d_pixar` | 3D Pixar | Pixar/Disney 3D animation, studio rendering |
| `anime` | Anime | Japanese anime cel-shaded, vibrant colors |
| `ghibli` | Studio Ghibli | Hand-painted watercolor backgrounds, Miyazaki aesthetic, magical realism |
| `stop_motion` | Felt & Wood Stop Motion | Handcrafted felt/wood puppets, miniature sets (Laika/Wes Anderson) |
| `minecraft` | Minecraft | Blocky voxel style, pixel textures, cubic world |
| `oil_painting` | Oil Painting | Classical oil painting, visible brushstrokes, canvas texture |
| `watercolor` | Watercolor | Soft wet brushwork, translucent washes, ink outlines |
| `comic_book` | Comic Book | Bold ink outlines, flat colors, halftone shading (Marvel/DC) |
| `cyberpunk` | Cyberpunk | Neon-lit dark urban, holographic, Blade Runner aesthetic |
| `claymation` | Claymation | Clay puppets with fingerprint textures (Wallace & Gromit/Aardman) |
| `lego` | LEGO | Minifigure characters, brick-built worlds, ABS plastic |
| `retro_vhs` | Retro VHS | 1980s analog VHS, scan lines, CRT curvature, warm grain |

---

## List All Materials

```bash
curl -s http://127.0.0.1:8787/materials
```

Returns built-in + any custom materials you've added (`is_builtin` tells them apart). One material:

```bash
curl -s http://127.0.0.1:8787/materials/<NAME>
```

---

## Create a Custom Material

```bash
curl -s http://127.0.0.1:8787/materials -X POST -H 'Content-Type: application/json' -d '{
    "id": "pastel_watercolor",
    "name": "Pastel Watercolor",
    "style_instruction": "Soft watercolor painting, loose wet brushwork, translucent pastel color washes, white paper showing through, delicate ink outlines. Impressionistic and dreamy.",
    "environment_style_instruction": "Soft watercolor landscape painting, loose wet brushwork, translucent pastel washes, white paper showing through.",
    "negative_prompt": "NOT photorealistic, NOT 3D render, NOT digital art, NOT anime, NOT sharp edges.",
    "scene_prefix": "Watercolor painting style, soft wet brushwork, translucent pastel washes, delicate ink outlines.",
    "lighting": "Soft diffused natural light, watercolor wash"
  }'
```

Answers 201 with the material. 400 if the id is a built-in or invalid, 409 if it already exists or the limit of 50 custom materials is reached.

### Fields

| Field | Required | Description |
|-------|----------|-------------|
| `id` | Yes | Unique identifier: lowercase slug starting with a letter (`a-z`, `0-9`, `_`, 2-64 characters). Cannot conflict with built-in IDs. |
| `name` | Yes | Human-readable display name (max 100 characters) |
| `style_instruction` | Yes | Included in entity image prompts. Describe the art style in detail (10-2000 characters). |
| `environment_style_instruction` | No | Variant for locations and props (10-2000 characters). |
| `negative_prompt` | No | What to exclude. Start each item with "NOT". |
| `scene_prefix` | No | Auto-prepended to scene prompts. Keep concise (1-2 sentences, max 500 characters). |
| `lighting` | No | Lighting descriptor for entity images. Defaults to "Studio lighting, highly detailed". |

---

## Delete a Custom Material

```bash
curl -s http://127.0.0.1:8787/materials/pastel_watercolor -X DELETE
```

**Note:** Built-in materials cannot be deleted (400). A material still used by a project cannot be deleted either (409) — switch those projects first.

---

## Use Material in Project Creation

Pass `material` when creating a project (it defaults to `realistic`; always choose it explicitly). See `/sw-create-project`.

```bash
curl -s http://127.0.0.1:8787/projects -X POST -H 'Content-Type: application/json' -d '{
    "name": "My Animated Story",
    "description": "A short animated film",
    "story": "...",
    "material": "3d_pixar",
    "entities": [
      {"name": "Luna", "entity_type": "character", "description": "Young girl with curly red hair..."},
      {"name": "Forest", "entity_type": "location", "description": "Ancient enchanted forest..."}
    ]
  }'
```

The material ID propagates to:
1. Entity image generation — `style_instruction` (or `environment_style_instruction` for locations and props), `negative_prompt` and `lighting` are built into every entity's `image_prompt` when the entity is created
2. Scene creation — `scene_prefix` is automatically prepended to every scene's `prompt`

To change the material of an existing project use `PATCH /projects/<PID>` `{"material": "<id>"}`. Entities and scenes created before keep their old prompts: rewrite their `image_prompt` / `prompt` with `PATCH /entities/<EID>` and `PATCH /scenes/<SID>`, then regenerate with `force`.

---

## Tips for Custom Materials

**style_instruction** — what makes a good one:
- Be specific about the medium: "watercolor on cold-press paper" vs just "watercolor"
- Name reference studios/artists when applicable: "Laika Studios stop-motion", "Studio Ghibli anime"
- Include texture words: "visible brushstrokes", "pixel textures", "felt fabric"
- Include rendering quality: "highly detailed", "studio-quality rendering"
- Length: 2-4 sentences is ideal — enough to anchor the style, not so much it overrides content

**scene_prefix** — keep it short:
- 1-2 sentences max — it's prepended to every scene prompt
- Include the key style signal and lighting mood: `"Watercolor style, soft washes, natural light."`
- Don't repeat the full style_instruction — just the essential identifier

**negative_prompt** — be explicit:
- List competing styles as "NOT X": `"NOT photorealistic, NOT 3D render, NOT anime"`
- The more styles you exclude, the more consistent results you get

**Avoid:**
- Mixing incompatible style signals (e.g. "photorealistic anime")
- Describing character appearance in style_instruction (that belongs in entity descriptions)
- Adding style text to scene prompts manually — scene_prefix handles this automatically
