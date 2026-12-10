/**
 * The grid tile of each submitted job, kept from its submit to its result.
 *
 * Right after a submit, Flow puts a new tile at the top of the grid, labelled
 * with the prompt and showing a percentage; the same element gets the result's
 * media id once it is done (seen 08/12). Holding that element tells which
 * result is whose without comparing prompts afterwards, however far newer
 * tiles push it down. Elements live only in this document: after a reload,
 * collect passes fall back to matching prompts on detail pages.
 */
const tiles = new Map<string, { tile: Element; prompts: string[] }>();

export function trackTile(jobId: string, tile: Element, prompts: string[]): void {
  tiles.set(jobId, { tile, prompts });
}

export function trackedTile(jobId: string): { tile: Element; prompts: string[] } | undefined {
  return tiles.get(jobId);
}

/** Tiles held for jobs, so a new submit never takes one that already belongs to a job. */
export function heldTiles(): Set<Element> {
  return new Set([...tiles.values()].map((entry) => entry.tile));
}

export function forgetTile(jobId: string): void {
  tiles.delete(jobId);
}

/** Flow's generate call (`rpcids=ogiZ0b`) stays open until its result is done (seen 08/12). */
const GENERATE_RPC = /[?&]rpcids=ogiZ0b\b/;

/** When each generate call this page made ended, in page time (ms); a second "done" signal, logged next to the tile's. */
const generateEnds: { start: number; end: number }[] = [];

/** Watch the page's generate calls (timings only, never their content). Safe to call once per document. */
export function watchGenerateCalls(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (GENERATE_RPC.test(entry.name)) {
          const timing = entry as PerformanceResourceTiming;
          generateEnds.push({ start: Math.round(timing.startTime), end: Math.round(timing.responseEnd) });
        }
      }
    }).observe({ type: 'resource', buffered: true });
  } catch {
    // No resource timing here: the tile alone tells when a result is done.
  }
}

/** Generate calls that ended so far (for the log). */
export function generateCalls(): readonly { start: number; end: number }[] {
  return generateEnds;
}
