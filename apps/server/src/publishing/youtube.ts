import { createReadStream } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { auth, youtube } from '@googleapis/youtube';
import { YoutubeUploadSchema } from '@scenewright/shared';
import type { PrivacyStatus, YoutubeUpload } from '@scenewright/shared';
import { probeMedia } from '../media/ffmpeg.js';
import { isFile } from '../post-production/workspace.js';
import { appendUploadHistory, channelDir, loadChannelRules, loadUploadHistory, validateSchedule } from './channel-rules.js';
import { fitTags } from './tags.js';

/**
 * YouTube upload with the official googleapis client (`@googleapis/youtube`
 * is googleapis' per-API package). OAuth client secrets and tokens live in
 * ~/.scenewright/youtube/channels/<channel>/, never in the repository.
 */
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];

export class YoutubeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YoutubeAuthError';
  }
}

export class UploadRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadRejectedError';
  }
}

type OAuth2 = InstanceType<typeof auth.OAuth2>;

interface ClientSecrets {
  client_id: string;
  client_secret: string;
}

function secretsFile(channel: string): string {
  return join(channelDir(channel), 'client_secrets.json');
}

function tokenFile(channel: string): string {
  return join(channelDir(channel), 'token.json');
}

/** Google's "Desktop app" OAuth client file: `{installed: {client_id, client_secret, ...}}`. */
export async function readClientSecrets(channel: string): Promise<ClientSecrets> {
  let raw: string;
  try {
    raw = await readFile(secretsFile(channel), 'utf8');
  } catch {
    throw new YoutubeAuthError(
      `client_secrets.json not found for channel '${channel}'. Download a Desktop OAuth client from Google Cloud Console and save it as ${secretsFile(channel)}`,
    );
  }
  const data = JSON.parse(raw) as { installed?: Partial<ClientSecrets>; web?: Partial<ClientSecrets> };
  const entry = data.installed ?? data.web;
  if (!entry?.client_id || !entry.client_secret) throw new YoutubeAuthError(`client_secrets.json for '${channel}' has no client_id/client_secret`);
  return { client_id: entry.client_id, client_secret: entry.client_secret };
}

/** Write a token readable only by the user. */
async function saveToken(channel: string, token: object): Promise<void> {
  await mkdir(channelDir(channel), { recursive: true, mode: 0o700 });
  await writeFile(tokenFile(channel), `${JSON.stringify(token, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await chmod(tokenFile(channel), 0o600);
}

/** An authorised OAuth client for a channel; refreshed tokens are persisted as they arrive. */
export async function channelOAuthClient(channel: string): Promise<OAuth2> {
  const secrets = await readClientSecrets(channel);
  let token: Record<string, unknown>;
  try {
    token = JSON.parse(await readFile(tokenFile(channel), 'utf8')) as Record<string, unknown>;
  } catch {
    throw new YoutubeAuthError(`Channel '${channel}' is not authorised yet. Run: scenewright youtube-auth ${channel}`);
  }
  if (typeof token.refresh_token !== 'string') throw new YoutubeAuthError(`token.json for '${channel}' has no refresh_token; run scenewright youtube-auth ${channel} again`);
  const client = new auth.OAuth2(secrets.client_id, secrets.client_secret);
  client.setCredentials(token);
  client.on('tokens', (fresh) => {
    void saveToken(channel, { ...token, ...fresh }).catch(() => undefined);
  });
  return client;
}

/**
 * Installed-app OAuth flow on a loopback port: print the consent URL, wait
 * for Google's redirect, exchange the code and store the token.
 */
export async function authorizeChannel(channel: string, announce: (url: string) => void, timeoutMs = 5 * 60 * 1000): Promise<string> {
  const secrets = await readClientSecrets(channel);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new YoutubeAuthError('Could not open a loopback port');
  const redirectUri = `http://127.0.0.1:${address.port}`;
  const client = new auth.OAuth2(secrets.client_id, secrets.client_secret, redirectUri);
  try {
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new YoutubeAuthError('Timed out waiting for Google consent')), timeoutMs);
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', redirectUri);
        const value = url.searchParams.get('code');
        const error = url.searchParams.get('error');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(value ? 'Scenewright is authorised. You can close this tab.' : `Authorisation failed: ${error ?? 'no code'}`);
        clearTimeout(timer);
        if (value) resolve(value);
        else reject(new YoutubeAuthError(`Google returned: ${error ?? 'no code'}`));
      });
      announce(client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: YOUTUBE_SCOPES }));
    });
    const { tokens } = await client.getToken(code);
    if (!tokens.refresh_token) throw new YoutubeAuthError('Google returned no refresh_token; revoke access and try again');
    await saveToken(channel, tokens);
    return tokenFile(channel);
  } finally {
    server.close();
  }
}

/** The two API calls an upload needs; injectable so tests never touch the network. */
export interface YoutubeApi {
  insertVideo(videoPath: string, resource: VideoResource): Promise<{ id: string }>;
  setThumbnail(videoId: string, imagePath: string): Promise<void>;
}

export interface VideoResource {
  snippet: { title: string; description: string; tags: string[]; categoryId: string };
  status: { privacyStatus: PrivacyStatus; selfDeclaredMadeForKids: boolean; publishAt?: string };
}

export function googleYoutubeApi(client: OAuth2): YoutubeApi {
  const api = youtube({ version: 'v3', auth: client });
  return {
    async insertVideo(videoPath, resource) {
      const response = await api.videos.insert({
        part: ['snippet', 'status'],
        requestBody: resource,
        media: { mimeType: 'video/mp4', body: createReadStream(videoPath) },
      });
      const id = response.data.id;
      if (!id) throw new Error('YouTube returned no video id');
      return { id };
    },
    async setThumbnail(videoId, imagePath) {
      await api.thumbnails.set({ videoId, media: { mimeType: 'image/png', body: createReadStream(imagePath) } });
    },
  };
}

/** Short: under 61 s and taller than wide (Flow Kit's rule). */
export async function detectShort(videoPath: string): Promise<boolean> {
  const info = await probeMedia(videoPath);
  return info.duration < 61 && info.video !== null && info.video.height > info.video.width;
}

export interface UploadResult {
  youtube_id: string;
  url: string;
  title: string;
  privacy_status: PrivacyStatus;
  publish_at: string | null;
  tags: string[];
  dropped_tags: string[];
  is_short: boolean;
  thumbnail_set: boolean;
}

/**
 * Build the request from channel rules (title limit, default tags, category,
 * #Shorts) and upload. A scheduled upload is private until `publishAt`.
 */
export async function uploadVideo(channel: string, raw: YoutubeUpload, api: YoutubeApi): Promise<UploadResult> {
  const input = YoutubeUploadSchema.parse(raw);
  if (!isFile(input.video_path)) throw new UploadRejectedError(`Video file not found: ${input.video_path}`);
  if (input.thumbnail_path && !isFile(input.thumbnail_path)) throw new UploadRejectedError(`Thumbnail not found: ${input.thumbnail_path}`);
  const rules = await loadChannelRules(channel);
  const isShort = input.is_short ?? (await detectShort(input.video_path));

  let publishAt: string | null = null;
  if (input.schedule_at) {
    const at = new Date(input.schedule_at);
    if (at.getTime() <= Date.now()) throw new UploadRejectedError('schedule_at must be in the future');
    const check = validateSchedule(rules, await loadUploadHistory(channel), at, isShort);
    if (!check.ok) throw new UploadRejectedError(`Schedule rejected by channel rules: ${check.reason}`);
    publishAt = at.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  let title = input.title;
  if (isShort && !/#shorts/i.test(title)) title = `${title} #Shorts`;
  // Keep #Shorts when cutting to the channel's title limit.
  const max = rules.seo.title_max_chars;
  if ([...title].length > max) {
    const suffix = isShort ? ' #Shorts' : '';
    title = [...title.replace(/\s*#shorts\s*$/i, '')].slice(0, max - suffix.length).join('').trimEnd() + suffix;
  }
  const tags = fitTags([...input.tags, ...rules.seo.default_tags]);
  const privacy: PrivacyStatus = publishAt ? 'private' : input.privacy_status;
  const resource: VideoResource = {
    snippet: { title, description: input.description, tags: tags.tags, categoryId: input.category_id ?? rules.seo.default_category },
    status: { privacyStatus: privacy, selfDeclaredMadeForKids: false, ...(publishAt ? { publishAt } : {}) },
  };

  const { id } = await api.insertVideo(input.video_path, resource);
  let thumbnailSet = false;
  if (input.thumbnail_path) {
    await api.setThumbnail(id, input.thumbnail_path);
    thumbnailSet = true;
  }
  await appendUploadHistory(channel, {
    youtube_id: id,
    title,
    video_path: input.video_path,
    is_short: isShort,
    privacy_status: privacy,
    schedule_at: publishAt,
    uploaded_at: new Date().toISOString(),
  });
  return {
    youtube_id: id,
    url: isShort ? `https://youtube.com/shorts/${id}` : `https://youtu.be/${id}`,
    title,
    privacy_status: privacy,
    publish_at: publishAt,
    tags: tags.tags,
    dropped_tags: tags.dropped,
    is_short: isShort,
    thumbnail_set: thumbnailSet,
  };
}

/** What is configured for a channel, without revealing any secret. */
export function channelStatus(channel: string): { channel: string; dir: string; client_secrets: boolean; authorised: boolean; icon: boolean } {
  const dir = channelDir(channel);
  return {
    channel,
    dir,
    client_secrets: isFile(secretsFile(channel)),
    authorised: isFile(tokenFile(channel)),
    icon: isFile(join(dir, `${channel}_icon.png`)),
  };
}
