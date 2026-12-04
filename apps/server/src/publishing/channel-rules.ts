import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { youtubeChannelsDir } from '../config/paths.js';

/**
 * Per-channel SEO rules, ported from Flow Kit's youtube/upload.py. Files live
 * in ~/.scenewright/youtube/channels/<channel>/.
 */
export const ChannelRulesSchema = z.object({
  seo: z
    .object({
      niche: z.string().optional(),
      title_max_chars: z.number().int().min(10).max(100).default(65),
      always_include_hashtags: z.array(z.string()).default([]),
      default_tags: z.array(z.string()).default([]),
      default_category: z.string().regex(/^\d{1,3}$/).default('25'),
      hashtag_language: z.string().optional(),
      content_policy: z.object({ ai_disclosure: z.string().optional() }).optional(),
    })
    .default({ title_max_chars: 65, always_include_hashtags: [], default_tags: [], default_category: '25' }),
  channel_name: z.string().optional(),
});
export type ChannelRules = z.infer<typeof ChannelRulesSchema>;

export function channelDir(channel: string): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(channel)) throw new Error(`Invalid channel name: ${channel}`);
  return join(youtubeChannelsDir(), channel);
}

export async function loadChannelRules(channel: string): Promise<ChannelRules> {
  let raw: string;
  try {
    raw = await readFile(join(channelDir(channel), 'channel_rules.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ChannelRulesSchema.parse({});
    throw error;
  }
  const parsed = ChannelRulesSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`channel_rules.json for ${channel} is invalid: ${parsed.error.message}`);
  return parsed.data;
}
