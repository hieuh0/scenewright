import { SeoDraftSchema, YOUTUBE_DESCRIPTION_MAX_CHARS } from '@scenewright/shared';
import type { Project, Scene, SeoDraft, SeoMetadata, Video } from '@scenewright/shared';
import { CliProviderError, extractJsonObject } from '../review/cli-runner.js';
import type { ChannelRules } from './channel-rules.js';
import { fitTags, normaliseHashtags } from './tags.js';

/**
 * YouTube metadata, ported from /fk-youtube-seo. The creative fields (titles,
 * hook, summary, chapter names, keywords) come from a draft written by a
 * person or the `seo_writer` CLI role; this module enforces the limits and
 * assembles the three-zone description.
 */

export const DEFAULT_SCENE_SECONDS = 8;

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Cut a title to `max` characters at a word boundary when possible. */
export function fitTitle(title: string, max: number): string {
  const chars = [...title.trim()];
  if (chars.length <= max) return chars.join('');
  const cut = chars.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:|—-]+$/u, '');
}

/**
 * Chapter timestamps from scene durations. YouTube only turns them into
 * chapters when the first is 00:00, there are at least three and each lasts
 * 10s or more; otherwise none are emitted.
 */
export function chapterTimestamps(scenes: readonly Pick<Scene, 'display_order' | 'duration'>[], chapters: SeoDraft['chapters']): string[] {
  if (!chapters || chapters.length < 3) return [];
  const ordered = [...scenes].sort((a, b) => a.display_order - b.display_order);
  const starts = new Map<number, number>();
  let t = 0;
  for (const scene of ordered) {
    starts.set(scene.display_order, t);
    t += scene.duration ?? DEFAULT_SCENE_SECONDS;
  }
  const total = t;
  const points = [...chapters]
    .sort((a, b) => a.scene - b.scene)
    .map((c) => ({ start: starts.get(c.scene), title: c.title }))
    .filter((c): c is { start: number; title: string } => c.start !== undefined);
  if (points.length < 3 || points[0]?.start !== 0) return [];
  for (let i = 0; i < points.length; i += 1) {
    const end = points[i + 1]?.start ?? total;
    if (end - (points[i]?.start ?? 0) < 10) return [];
  }
  return points.map((p) => `${clock(p.start)} ${p.title}`);
}

export interface SeoContext {
  project: Pick<Project, 'name'>;
  scenes: readonly Pick<Scene, 'display_order' | 'duration'>[];
  rules: ChannelRules;
  channelName?: string | undefined;
  year?: number;
}

export function buildSeoMetadata(draft: SeoDraft, context: SeoContext): SeoMetadata {
  const { rules } = context;
  const titles = draft.titles.map((t) => {
    const title = fitTitle(t, rules.seo.title_max_chars);
    return { title, chars: [...title].length };
  });
  const hashtags = normaliseHashtags([...rules.seo.always_include_hashtags, ...draft.hashtags]);
  const tags = fitTags([...rules.seo.default_tags, ...draft.tags]);
  const timestamps = chapterTimestamps(context.scenes, draft.chapters);
  const niche = rules.seo.niche ?? 'video';
  const owner = context.channelName ?? rules.channel_name ?? context.project.name;

  const zones = [
    // Zone 1: above the fold.
    `${draft.hook}\n\nLike & Subscribe for more ${niche} content!\nTurn on notifications to never miss a video.`,
    // Zone 2: body.
    draft.summary,
    timestamps.length > 0 ? `Timestamps:\n${timestamps.join('\n')}` : '',
    draft.background ? `Background:\n${draft.background}` : '',
    // Zone 3: disclosure and footer.
    rules.seo.content_policy?.ai_disclosure ?? '',
    hashtags.join(' '),
    `© ${context.year ?? new Date().getFullYear()} ${owner}. All rights reserved.`,
  ].filter((zone) => zone.trim() !== '');

  let description = zones.join('\n\n');
  if ([...description].length > YOUTUBE_DESCRIPTION_MAX_CHARS) {
    description = [...description].slice(0, YOUTUBE_DESCRIPTION_MAX_CHARS).join('');
  }
  return { titles, description, hashtags, tags: tags.tags, tag_chars: tags.chars, dropped_tags: tags.dropped, timestamps };
}

/** Prompt for the `seo_writer` CLI role; it must answer with a SeoDraft JSON object. */
export function buildSeoPrompt(input: {
  project: Pick<Project, 'name' | 'story' | 'language' | 'material'>;
  video: Pick<Video, 'title' | 'description'>;
  scenes: readonly Pick<Scene, 'display_order' | 'narrator_text' | 'prompt'>[];
  entities: readonly string[];
  rules: ChannelRules;
  language: string;
  niche?: string | undefined;
}): string {
  const scenes = input.scenes
    .map((s) => `${s.display_order}: ${(s.narrator_text ?? s.prompt ?? '').replace(/\s+/g, ' ').slice(0, 300)}`)
    .join('\n');
  return `You write YouTube SEO metadata. Language for all text: ${input.language}. Keep proper diacritics.

PROJECT: ${input.project.name}
VIDEO: ${input.video.title}
STORY: ${(input.project.story ?? input.video.description ?? '').slice(0, 4000)}
STYLE: ${input.project.material}
KEY NAMES: ${input.entities.join(', ') || 'none'}
NICHE: ${input.niche ?? input.rules.seo.niche ?? 'infer it from the story'}
SCENES (display_order: narration):
${scenes}

RULES:
- 3 title variants, strongest first, each at most ${input.rules.seo.title_max_chars} characters, primary keyword in the first 5 words, one power word, a curiosity gap.
- hook: 1-2 sentences restating the title promise, with the primary and a secondary keyword (shown above the fold).
- summary: 3-5 keyword-rich, natural sentences.
- background: 2-3 sentences of real-world context (optional).
- chapters: every 4-5 scenes, {"scene": first display_order, "title": keyword-rich name}; the first must be scene 0.
- hashtags: 15 without spaces: 5 broad, 5 specific, 5 long-tail; mix English if the audience is bilingual.
- tags: exact-match first, then broad, long-tail and English crossover keywords, most important first.

Return ONLY valid JSON (no markdown):
{"titles": ["..."], "hook": "...", "summary": "...", "background": "...", "chapters": [{"scene": 0, "title": "..."}], "hashtags": ["#..."], "tags": ["..."]}`;
}

/** Parse and validate a CLI answer into a SeoDraft. */
export function parseSeoDraft(answer: string): SeoDraft {
  const parsed = SeoDraftSchema.safeParse(extractJsonObject(answer));
  if (!parsed.success) {
    throw new CliProviderError(`SEO answer does not match the expected shape: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}
