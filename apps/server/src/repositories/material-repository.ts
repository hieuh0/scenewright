import type { Database } from 'better-sqlite3';
import type { Material, MaterialCreate } from '@scenewright/shared';
import { DEFAULT_LIGHTING } from '@scenewright/shared';
import { BUILTIN_MATERIALS, getBuiltinMaterial } from '../prompts/materials.js';
import { toSql } from './sql.js';

const CUSTOM_COLUMNS =
  'id, name, style_instruction, environment_style_instruction, negative_prompt, scene_prefix, lighting';

type CustomRow = Omit<Material, 'is_builtin'>;

const custom = (row: CustomRow): Material => ({ ...row, is_builtin: false });

/** Built-in materials first (in their canonical order), then custom ones by creation. */
export function listMaterials(db: Database): Material[] {
  const rows = db.prepare(`SELECT ${CUSTOM_COLUMNS} FROM material ORDER BY created_at, rowid`).all() as CustomRow[];
  return [...BUILTIN_MATERIALS.map((m) => ({ ...m, is_builtin: true })), ...rows.map(custom)];
}

export function findMaterial(db: Database, id: string): Material | undefined {
  const builtin = getBuiltinMaterial(id);
  if (builtin) return { ...builtin, is_builtin: true };
  const row = db.prepare(`SELECT ${CUSTOM_COLUMNS} FROM material WHERE id = ?`).get(id) as CustomRow | undefined;
  return row ? custom(row) : undefined;
}

export function countCustomMaterials(db: Database): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM material').get() as { n: number }).n;
}

export function insertCustomMaterial(db: Database, input: MaterialCreate): Material {
  db.prepare(
    `INSERT INTO material (${CUSTOM_COLUMNS})
     VALUES (@id, @name, @style_instruction, @environment_style_instruction, @negative_prompt, @scene_prefix, @lighting)`,
  ).run({
    id: input.id,
    name: input.name,
    style_instruction: input.style_instruction,
    environment_style_instruction: toSql(input.environment_style_instruction),
    negative_prompt: toSql(input.negative_prompt),
    scene_prefix: toSql(input.scene_prefix),
    lighting: input.lighting ?? DEFAULT_LIGHTING,
  });
  const material = findMaterial(db, input.id);
  if (!material) throw new Error(`Material ${input.id} vanished after write`);
  return material;
}

export function deleteCustomMaterial(db: Database, id: string): boolean {
  return db.prepare('DELETE FROM material WHERE id = ?').run(id).changes > 0;
}

/** Projects that still reference a material; deleting it would break their prompts. */
export function countProjectsUsingMaterial(db: Database, id: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM project WHERE material = ?').get(id) as { n: number }).n;
}
