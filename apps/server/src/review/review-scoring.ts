import type {
  CliProvider,
  DimensionScores,
  ReviewSeverity,
  ReviewVerdict,
  SceneReview,
  SegmentScore,
  VideoError,
} from '@scenewright/shared';

/**
 * Turn a reviewer's raw answer into a scored SceneReview, ported from Flow
 * Kit's score_review_answer. Every backend (CLI or hand-scored) goes through
 * the same repairs, severity rules, CRITICAL caps and weighting.
 */
export class ReviewAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewAnswerError';
  }
}

const WEIGHTS: Record<keyof DimensionScores, number> = {
  character_consistency: 0.25,
  prompt_adherence: 0.2,
  motion_quality: 0.2,
  visual_fidelity: 0.15,
  temporal_coherence: 0.1,
  composition: 0.1,
};

const DIMENSIONS = Object.keys(WEIGHTS) as (keyof DimensionScores)[];
const SEVERITIES: readonly ReviewSeverity[] = ['CRITICAL', 'HIGH', 'MINOR'];

/** Near-miss keys models write instead of the rubric's names. */
const ERROR_KEY_ALIASES: Record<string, string> = { timerange: 'time_range', time: 'time_range', desc: 'description', level: 'severity' };
const SEGMENT_KEY_ALIASES: Record<string, string> = { timerange: 'time_range', time: 'time_range' };

function normaliseKeys(entry: Record<string, unknown>, aliases: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entry).map(([key, value]) => [aliases[key.replace(/_/g, '').toLowerCase()] ?? key, value]));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeOverall(dims: DimensionScores): number {
  return round2(DIMENSIONS.reduce((sum, key) => sum + dims[key] * WEIGHTS[key], 0));
}

export function verdict(score: number): ReviewVerdict {
  if (score >= 9) return 'excellent';
  if (score >= 7.5) return 'good';
  if (score >= 6) return 'acceptable';
  if (score >= 4) return 'poor';
  return 'unusable';
}

/** What to change before regenerating: from critical error patterns, else the weakest dimension. */
export function fixGuide(dims: DimensionScores, errors: readonly VideoError[]): string {
  const found = new Set<string>();
  for (const error of errors) {
    const desc = error.description.toLowerCase();
    if (error.severity === 'CRITICAL') {
      if (/drift|morph|limb|breed/.test(desc)) found.add('drift');
      if (desc.includes('swap') || desc.includes('wrong character')) found.add('swap');
      if (desc.includes('count') || desc.includes('number of character')) found.add('count');
      if (desc.includes('logo') || desc.includes('brand')) found.add('logo');
      if (desc.includes('role') || desc.includes('wrong action')) found.add('role');
    } else if (error.severity === 'HIGH' && desc.includes('reverse')) {
      found.add('reverse');
    }
  }
  if (found.size > 0) {
    const hints: Record<string, string> = {
      drift: "simplify prompt, add 'steady camera, minimal movement'",
      swap: 'use stronger color contrast between characters',
      count: 'make ONE character dominant, others in background',
      logo: "add 'no brand logos, no text' to prompt",
      role: 'rewrite prompt to clarify which character does which action',
      reverse: 'regenerate video (reverse motion is random, retry may fix)',
    };
    const order = ['drift', 'swap', 'count', 'logo', 'role', 'reverse'];
    return `REGENERATE_IMAGE then GENERATE_VIDEO: ${order.filter((k) => found.has(k)).map((k) => hints[k]).join('; ')}`;
  }
  const lowest = DIMENSIONS.reduce((min, key) => (dims[key] < dims[min] ? key : min), DIMENSIONS[0] ?? 'composition');
  const guides: Record<keyof DimensionScores, string> = {
    character_consistency: 'Check character references, consider EDIT_IMAGE with closer framing',
    prompt_adherence: 'Rewrite scene prompt to be more specific, then REGENERATE_IMAGE',
    motion_quality: 'Regenerate video (motion artifacts are random, retry may fix)',
    visual_fidelity: 'Consider UPSCALE_VIDEO or REGENERATE_IMAGE with better lighting',
    temporal_coherence: 'Regenerate video, check scene lighting consistency',
    composition: 'Edit video_prompt camera directions, then regenerate',
  };
  return guides[lowest];
}

function parseErrors(raw: unknown): VideoError[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ReviewAnswerError('review answer "errors" is not a list');
  return raw.map((entry: unknown): VideoError => {
    // Legacy shape: a bare sentence, no severity to lose.
    if (typeof entry === 'string') return { severity: 'HIGH', time_range: '?', description: entry };
    if (typeof entry !== 'object' || entry === null) {
      throw new ReviewAnswerError(`review answer had an unreadable error entry: ${JSON.stringify(entry).slice(0, 200)}`);
    }
    const e = normaliseKeys(entry as Record<string, unknown>, ERROR_KEY_ALIASES);
    // Severity decides the verdict (CRITICAL caps the score), so an unusable
    // one fails the scene instead of silently passing it.
    const severity = (typeof e.severity === 'string' ? e.severity.trim().toUpperCase() : '') as ReviewSeverity;
    if (!SEVERITIES.includes(severity)) {
      throw new ReviewAnswerError(`review answer had an error entry with no usable severity: ${JSON.stringify(entry).slice(0, 200)}`);
    }
    const timeRange = typeof e.time_range === 'string' && e.time_range.trim() ? e.time_range : '?';
    const description = typeof e.description === 'string' && e.description.trim() ? e.description : '(no description given)';
    return { severity, time_range: timeRange, description };
  });
}

function parseDimensions(raw: unknown): DimensionScores {
  // Defaults would turn an answer with no scores into a plausible 5.0 review.
  if (typeof raw !== 'object' || raw === null || Object.keys(raw).length === 0) {
    throw new ReviewAnswerError('review answer had no dimensions');
  }
  const source = raw as Record<string, unknown>;
  const dims = {} as DimensionScores;
  for (const key of DIMENSIONS) {
    const value = source[key] === undefined ? 5 : Number(source[key]);
    if (!Number.isFinite(value)) throw new ReviewAnswerError(`review answer dimension ${key} is not a number`);
    dims[key] = Math.min(10, Math.max(0, value));
  }
  return dims;
}

/** Unreadable segments are dropped: losing one errs toward less usable footage. */
function parseSegments(raw: unknown): SegmentScore[] {
  if (!Array.isArray(raw)) return [];
  const segments: SegmentScore[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const s = normaliseKeys(entry as Record<string, unknown>, SEGMENT_KEY_ALIASES);
    const score = Number(s.score);
    if (s.score === undefined || !Number.isFinite(score)) continue;
    segments.push({ time_range: typeof s.time_range === 'string' && s.time_range.trim() ? s.time_range : '?', score });
  }
  return segments;
}

export function scoreReviewAnswer(sceneId: string, answer: unknown, framesAnalyzed: number, fps: number, provider: CliProvider): SceneReview {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) {
    throw new ReviewAnswerError('review answer is not a JSON object');
  }
  const result = answer as Record<string, unknown>;
  const errors = parseErrors(result.errors);
  const hasCritical = errors.some((e) => e.severity === 'CRITICAL');
  const dims = parseDimensions(result.dimensions);
  if (hasCritical && dims.character_consistency > 3) dims.character_consistency = 3;
  let overall = computeOverall(dims);
  // A CRITICAL error forces the verdict below acceptable.
  if (hasCritical && overall > 5.9) overall = 5.9;
  return {
    scene_id: sceneId,
    overall_score: overall,
    verdict: verdict(overall),
    dimensions: dims,
    errors,
    usable_segments: parseSegments(result.usable_segments),
    fix_guide: fixGuide(dims, errors),
    frames_analyzed: framesAnalyzed,
    fps_used: fps,
    has_critical_errors: hasCritical,
    provider,
  };
}
