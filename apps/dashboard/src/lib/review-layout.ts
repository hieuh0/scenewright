import type { Scene } from '@scenewright/shared';

export const CARD_W = 260;
export const CARD_H = 200;
export const GAP_X = 60;
export const GAP_Y = 40;
export const PAD = 60;
const SINGLE_COLUMNS = 4;

export interface Point {
  x: number;
  y: number;
}

export interface BoardLayout {
  positions: Record<string, Point>;
  /** Chains in display order; multi-scene chains first, then single scenes. */
  chains: string[][];
  width: number;
  height: number;
}

/**
 * Lay scenes out as Flow Kit's review board did: each multi-scene chain
 * (ROOT followed by its CONTINUATION children) is one horizontal row, then
 * single scenes are packed into a four-column grid underneath.
 */
export function computeLayout(scenes: readonly Scene[]): BoardLayout {
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const order = (id: string) => byId.get(id)?.display_order ?? 0;
  const children = new Map<string, string[]>();
  for (const s of scenes) {
    if (s.parent_scene_id && byId.has(s.parent_scene_id)) {
      const list = children.get(s.parent_scene_id) ?? [];
      list.push(s.id);
      children.set(s.parent_scene_id, list);
    }
  }

  const sorted = [...scenes].sort((a, b) => a.display_order - b.display_order);
  const assigned = new Set<string>();
  const chains: string[][] = [];

  const trace = (id: string, chain: string[]) => {
    if (assigned.has(id)) return;
    assigned.add(id);
    chain.push(id);
    for (const kid of [...(children.get(id) ?? [])].sort((a, b) => order(a) - order(b))) trace(kid, chain);
  };

  for (const s of sorted) {
    if (assigned.has(s.id)) continue;
    // A chain starts at a scene with no parent on this board.
    if (!s.parent_scene_id || !byId.has(s.parent_scene_id)) {
      const chain: string[] = [];
      trace(s.id, chain);
      chains.push(chain);
    }
  }
  // Anything left is part of a parent cycle; show each scene on its own.
  for (const s of sorted) {
    if (!assigned.has(s.id)) {
      assigned.add(s.id);
      chains.push([s.id]);
    }
  }

  const multis = chains.filter((c) => c.length > 1);
  const singles = chains.filter((c) => c.length === 1);
  const byFirst = (a: string[], b: string[]) => order(a[0] ?? '') - order(b[0] ?? '');
  multis.sort(byFirst);
  singles.sort(byFirst);

  const positions: Record<string, Point> = {};
  let y = PAD;
  for (const chain of multis) {
    chain.forEach((id, i) => {
      positions[id] = { x: PAD + i * (CARD_W + GAP_X), y };
    });
    y += CARD_H + GAP_Y;
  }
  const singleStartY = multis.length > 0 ? y + 20 : y;
  singles.forEach((chain, i) => {
    const id = chain[0];
    if (id === undefined) return;
    positions[id] = {
      x: PAD + (i % SINGLE_COLUMNS) * (CARD_W + GAP_X),
      y: singleStartY + Math.floor(i / SINGLE_COLUMNS) * (CARD_H + GAP_Y),
    };
  });

  let width = 0;
  let height = 0;
  for (const p of Object.values(positions)) {
    width = Math.max(width, p.x + CARD_W + PAD);
    height = Math.max(height, p.y + CARD_H + PAD);
  }
  return { positions, chains: [...multis, ...singles], width, height };
}

/** Zoom and pan that fit the whole board into a viewport, never above 1:1. */
export function fitView(layout: BoardLayout, viewport: { width: number; height: number }): { zoom: number; panX: number; panY: number } {
  if (layout.width === 0 || viewport.width === 0 || viewport.height === 0) return { zoom: 1, panX: 0, panY: 0 };
  const zoom = Math.min(1, viewport.width / layout.width, viewport.height / layout.height) * 0.95;
  return { zoom, panX: (viewport.width - layout.width * zoom) / 2, panY: (viewport.height - layout.height * zoom) / 2 };
}
