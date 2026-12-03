import { YOUTUBE_MAX_HASHTAGS, YOUTUBE_TAGS_MAX_CHARS } from '@scenewright/shared';

/**
 * YouTube counts the tag field the way it serialises it: a tag containing a
 * space is wrapped in quotes (+2 characters) and tags are comma-separated.
 * Ignoring the quotes is what produced `invalidTags` (400) in Flow Kit:
 *   sum(len(t) + (2 if ' ' in t else 0)) + (len(tags) - 1) <= 500
 */
export function tagCost(tag: string): number {
  return [...tag].length + (tag.includes(' ') ? 2 : 0);
}

export function youtubeTagChars(tags: readonly string[]): number {
  if (tags.length === 0) return 0;
  return tags.reduce((sum, tag) => sum + tagCost(tag), 0) + (tags.length - 1);
}

/** Commas split tags and angle brackets are rejected by the API; collapse whitespace. */
export function cleanTag(tag: string): string {
  return tag.replace(/[<>,"]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Keep tags in priority order while they fit the limit; a tag that would
 * overflow is dropped and smaller ones after it are still tried.
 * Duplicates (case-insensitive) are removed first.
 */
export function fitTags(tags: readonly string[], limit = YOUTUBE_TAGS_MAX_CHARS): { tags: string[]; dropped: string[]; chars: number } {
  const seen = new Set<string>();
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const raw of tags) {
    const tag = cleanTag(raw);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    if (youtubeTagChars([...kept, tag]) <= limit) kept.push(tag);
    else dropped.push(tag);
  }
  return { tags: kept, dropped, chars: youtubeTagChars(kept) };
}

/** `#NoSpaces` form, deduplicated case-insensitively, at most 15 (YouTube ignores the rest). */
export function normaliseHashtags(hashtags: readonly string[], max = YOUTUBE_MAX_HASHTAGS): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of hashtags) {
    const body = raw.replace(/^#+/, '').replace(/[\s#,]+/g, '');
    if (!body) continue;
    const tag = `#${body}`;
    if (seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length === max) break;
  }
  return out;
}
