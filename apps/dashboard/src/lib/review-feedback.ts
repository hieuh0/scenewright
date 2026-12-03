import type { Scene } from '@scenewright/shared';
import type { ReviewFeedback, ReviewRating, SceneFeedback } from '../api/resources';

export const RATINGS: readonly ReviewRating[] = ['good', 'redo', 'skip'];

function withEntry(feedback: ReviewFeedback, sceneId: string, entry: SceneFeedback): ReviewFeedback {
  const next = { ...feedback };
  if (!entry.rating && !entry.text && !entry.history?.length && !entry.ai_review) delete next[sceneId];
  else next[sceneId] = entry;
  return next;
}

/** Set a rating; choosing the current rating again clears it (as on Flow Kit's board). */
export function toggleRating(feedback: ReviewFeedback, sceneId: string, rating: ReviewRating): ReviewFeedback {
  const { rating: current, ...rest } = feedback[sceneId] ?? {};
  return withEntry(feedback, sceneId, current === rating ? rest : { ...rest, rating });
}

export function setNotes(feedback: ReviewFeedback, sceneId: string, text: string): ReviewFeedback {
  return withEntry(feedback, sceneId, { ...feedback[sceneId], text });
}

export function setAiReview(feedback: ReviewFeedback, sceneId: string, review: NonNullable<SceneFeedback['ai_review']>): ReviewFeedback {
  return withEntry(feedback, sceneId, { ...feedback[sceneId], ai_review: review });
}

/** Archive the current rating and notes into the scene's history once the issue is handled. */
export function markDone(feedback: ReviewFeedback, sceneId: string, now: Date = new Date()): ReviewFeedback {
  const entry = feedback[sceneId];
  if (!entry?.rating) return feedback;
  const { rating, text, ...rest } = entry;
  const history = [...(entry.history ?? []), { rating, text: text ?? '', resolved_at: now.toISOString() }];
  return withEntry(feedback, sceneId, { ...rest, history });
}

export interface FeedbackStats {
  good: number;
  redo: number;
  skip: number;
  pending: number;
  total: number;
}

export function feedbackStats(scenes: readonly Scene[], feedback: ReviewFeedback): FeedbackStats {
  const stats: FeedbackStats = { good: 0, redo: 0, skip: 0, pending: 0, total: scenes.length };
  for (const s of scenes) {
    const rating = feedback[s.id]?.rating;
    if (rating) stats[rating] += 1;
    else stats.pending += 1;
  }
  return stats;
}

/** The export file: one row per scene with its rating, notes, history and prompts. */
export function exportRows(scenes: readonly Scene[], feedback: ReviewFeedback) {
  return [...scenes]
    .sort((a, b) => a.display_order - b.display_order)
    .map((s) => {
      const fb = feedback[s.id] ?? {};
      return {
        scene_number: s.display_order + 1,
        scene_id: s.id,
        chain_type: s.chain_type,
        rating: fb.rating ?? null,
        notes: fb.text || null,
        history: fb.history ?? [],
        ai_verdict: fb.ai_review?.verdict ?? null,
        ai_score: fb.ai_review?.overall_score ?? null,
        prompt: s.prompt,
        video_prompt: s.video_prompt,
        transition_prompt: s.transition_prompt,
      };
    });
}

/** "Scene 3: REDO - hands melt" lines for pasting into a chat with the agent. */
export function clipboardText(scenes: readonly Scene[], feedback: ReviewFeedback): string {
  return [...scenes]
    .sort((a, b) => a.display_order - b.display_order)
    .flatMap((s) => {
      const fb = feedback[s.id];
      if (!fb?.rating) return [];
      return [`Scene ${s.display_order + 1}: ${fb.rating.toUpperCase()}${fb.text ? ` - ${fb.text}` : ''}`];
    })
    .join('\n');
}
