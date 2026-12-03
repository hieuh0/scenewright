import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SeoDraftSchema, type QueueJob } from '@scenewright/shared';
import { probeMedia } from '../src/media/ffmpeg.js';
import { brandVideo, logoGeometry } from '../src/publishing/brand.js';
import { autoSchedule, ChannelRulesSchema, validateSchedule, zonedTimeToUtc, type UploadHistoryEntry } from '../src/publishing/channel-rules.js';
import { buildSeoMetadata, chapterTimestamps, fitTitle, parseSeoDraft } from '../src/publishing/seo.js';
import { fitTags, normaliseHashtags, youtubeTagChars } from '../src/publishing/tags.js';
import { composeThumbnail } from '../src/publishing/thumbnail.js';
import { checkedOutputPath } from '../src/routes/publishing.js';
import { uploadVideo, type VideoResource, type YoutubeApi } from '../src/publishing/youtube.js';
import { createTestApp, json } from './helpers.js';
import { cleanupTempDirs, makeClip, makePng, pixelAt, tempDir } from './media-helpers.js';

afterAll(cleanupTempDirs);

const savedHome = process.env.SCENEWRIGHT_HOME;
beforeEach(() => {
  process.env.SCENEWRIGHT_HOME = tempDir('sw-publish-home-');
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.SCENEWRIGHT_HOME;
  else process.env.SCENEWRIGHT_HOME = savedHome;
});

async function channelDirFor(channel: string): Promise<string> {
  const dir = join(process.env.SCENEWRIGHT_HOME ?? '', 'youtube', 'channels', channel);
  await mkdir(dir, { recursive: true });
  return dir;
}

describe('YouTube tag limit (quotes count)', () => {
  it('counts +2 for tags with spaces and a comma between tags', () => {
    expect(youtubeTagChars([])).toBe(0);
    expect(youtubeTagChars(['abc'])).toBe(3);
    expect(youtubeTagChars(['abc', 'two words'])).toBe(3 + 11 + 1);
    // Code points, not UTF-16 units or bytes: Vietnamese counts per character.
    expect(youtubeTagChars(['hải đăng'])).toBe(10);
  });

  it('keeps tags in priority order up to 500 and reports what it dropped', () => {
    const tags = Array.from({ length: 60 }, (_, i) => `keyword number ${i}`);
    const fitted = fitTags(tags);
    expect(fitted.chars).toBeLessThanOrEqual(500);
    expect(fitted.chars).toBe(youtubeTagChars(fitted.tags));
    expect(fitted.tags[0]).toBe('keyword number 0');
    expect(fitted.tags.length + fitted.dropped.length).toBe(60);
    // Counting without the quotes would have kept more tags than YouTube accepts.
    const withoutQuotes = (list: string[]): number => list.reduce((sum, t) => sum + t.length, 0) + list.length - 1;
    expect(withoutQuotes([...fitted.tags, fitted.dropped[0] ?? ''])).toBeLessThanOrEqual(500);
  });

  it('exactly at the limit is accepted; one over is not', () => {
    const exact = ['a'.repeat(248), 'b c'.padEnd(249, 'c')]; // 248 + (249 + 2) + 1 = 500
    expect(youtubeTagChars(exact)).toBe(500);
    expect(fitTags(exact).dropped).toEqual([]);
    expect(fitTags([...exact.slice(0, 1), `${exact[1] ?? ''}x`]).dropped).toHaveLength(1);
  });

  it('removes duplicates and characters the API rejects; short tags still fill the space left', () => {
    const fitted = fitTags(['Hải Đăng', 'hải đăng', 'a<b>', 'x'.repeat(498), 'ok']);
    expect(fitted.tags).toEqual(['Hải Đăng', 'a b', 'ok']);
    expect(fitted.dropped).toEqual(['x'.repeat(498)]);
  });

  it('normalises hashtags to #NoSpaces, unique, at most 15', () => {
    expect(normaliseHashtags(['#Phim Tài Liệu', 'QuânSự', '#quânsự', '##x'])).toEqual(['#PhimTàiLiệu', '#QuânSự', '#x']);
    expect(normaliseHashtags(Array.from({ length: 20 }, (_, i) => `t${i}`))).toHaveLength(15);
  });
});

describe('SEO metadata', () => {
  const rules = ChannelRulesSchema.parse({
    seo: {
      niche: 'animation',
      title_max_chars: 60,
      always_include_hashtags: ['#PhimHoạtHình'],
      default_tags: ['phim hoạt hình', 'animation'],
      content_policy: { ai_disclosure: 'Visuals are AI-generated.' },
    },
  });
  const scenes = Array.from({ length: 6 }, (_, i) => ({ display_order: i, duration: 8 }));

  it('assembles the description zones, enforces limits and dedupes channel defaults', () => {
    const draft = parseSeoDraft(readFileSync(join(import.meta.dirname, 'fixtures', 'review', 'seo-answer.txt'), 'utf8'));
    const meta = buildSeoMetadata(draft, { project: { name: 'Pip' }, scenes, rules, channelName: 'pipchannel', year: 2026 });
    expect(meta.titles.every((t) => t.chars <= 60)).toBe(true);
    expect(meta.titles[1]?.title).toBe('Chú Cáo Pip Thắp Sáng Ngọn Hải Đăng Giữa Bão');
    expect(meta.hashtags).toEqual(['#PhimHoạtHình', '#HoạtHình', '#HảiĐăng', '#Pip']);
    expect(meta.tags).toEqual(['phim hoạt hình', 'animation', 'cáo pip', 'hải đăng', 'lighthouse fox']);
    expect(meta.tag_chars).toBe(youtubeTagChars(meta.tags));
    expect(meta.timestamps).toEqual(['00:00 Cơn bão kéo đến', '00:16 Leo lên hải đăng', '00:32 Ánh sáng trở lại']);
    const zones = meta.description.split('\n\n');
    expect(zones[0]).toBe(draft.hook);
    expect(meta.description).toContain('Like & Subscribe for more animation content!');
    expect(meta.description).toContain('Timestamps:\n00:00 Cơn bão kéo đến');
    expect(meta.description).toContain('Visuals are AI-generated.');
    expect(meta.description.endsWith('© 2026 pipchannel. All rights reserved.')).toBe(true);
  });

  it('omits chapters YouTube would ignore', () => {
    expect(chapterTimestamps(scenes, [{ scene: 0, title: 'a' }, { scene: 1, title: 'b' }])).toEqual([]);
    expect(chapterTimestamps(scenes, [{ scene: 1, title: 'a' }, { scene: 2, title: 'b' }, { scene: 4, title: 'c' }])).toEqual([]);
    const short = scenes.map((s) => ({ ...s, duration: 4 }));
    expect(chapterTimestamps(short, [{ scene: 0, title: 'a' }, { scene: 1, title: 'b' }, { scene: 2, title: 'c' }])).toEqual([]);
  });

  it('cuts titles at a word boundary', () => {
    expect(fitTitle('Một hai ba bốn năm sáu bảy', 15)).toBe('Một hai ba bốn');
    expect(() => parseSeoDraft('{"titles": []}')).toThrow(/expected shape/);
  });

  it('generates metadata over HTTP from a supplied draft and saves a copy', async () => {
    const app = createTestApp();
    const project = json<{ id: string }>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'SEO Project' } }), 201);
    const video = json<{ id: string }>(await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Ep 1' } }), 201);
    const draft = SeoDraftSchema.parse({ titles: ['A title'], hook: 'Hook.', summary: 'Summary.', tags: ['one tag'], hashtags: ['#a'] });
    const meta = json<{ titles: { title: string }[]; tags: string[]; written_by: string; file: string }>(
      await app.inject({ method: 'POST', url: `/videos/${video.id}/seo`, payload: { draft } }),
      200,
    );
    expect(meta).toMatchObject({ titles: [{ title: 'A title' }], tags: ['one tag'], written_by: 'request' });
    expect(JSON.parse(readFileSync(meta.file, 'utf8'))).toHaveProperty('metadata.description');
    await app.close();
  });
});

describe('thumbnail', () => {
  it('composites text and the channel logo onto a 1280x720 PNG', async () => {
    const dir = tempDir('sw-thumb-');
    const image = await makePng(join(dir, 'thumbnail_v1.png'), 1024, 1024, '#203040');
    const logo = await makePng(join(dir, 'logo.png'), 300, 300, '#FF0000');
    const result = await composeThumbnail({ image_path: image, line1: 'IRAN TẤN CÔNG!', line2: 'Hải Quân Mỹ Mắc Kẹt Eo Biển Tử Thần', logo_path: logo });
    expect(result.output).toBe(join(dir, 'thumbnail_v1_final.png'));
    const meta = await sharp(result.output).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1280, 720, 'png']);
    const { data, info } = await sharp(result.output).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number): number[] => Array.from(data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3));
    expect(px(1280 - 16 - 36, 720 - 16 - 36)).toEqual([255, 0, 0]); // logo, bottom-right
    expect(px(10, 360)).toEqual([0, 0, 0]); // letterbox
    // Gold hook text somewhere in the top band.
    let gold = 0;
    for (let y = 40; y < 160; y += 1) for (let x = 0; x < 1280; x += 2) {
      const [r = 0, g = 0, b = 0] = px(x, y);
      if (r > 230 && g > 190 && g < 230 && b < 40) gold += 1;
    }
    expect(gold).toBeGreaterThan(200);
  });

  it('queues the thumbnail image as a project job that GET /jobs?project_id= lists', async () => {
    const app = createTestApp();
    const project = json<{ id: string }>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Thumbs' } }), 201);
    const other = json<{ id: string }>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Other' } }), 201);
    const job = json<QueueJob>(
      await app.inject({ method: 'POST', url: `/projects/${project.id}/thumbnail-jobs`, payload: { prompt: 'YouTube thumbnail, bold text', variant: 2 } }),
      201,
    );
    expect(job).toMatchObject({
      provider: 'flow',
      kind: 'image',
      driver: 'agent',
      status: 'QUEUED',
      orientation: 'HORIZONTAL',
      project_id: project.id,
      extra: { purpose: 'thumbnail', character_names: [], variant: 2, ingredients: [], target: null },
    });
    expect(typeof job.extra?.model_label).toBe('string');

    const listed = json<QueueJob[]>(await app.inject({ method: 'GET', url: `/jobs?project_id=${project.id}` }), 200);
    expect(listed.map((j) => j.id)).toEqual([job.id]);
    expect(json<QueueJob[]>(await app.inject({ method: 'GET', url: `/jobs?project_id=${other.id}` }), 200)).toEqual([]);
    await app.close();
  });

  it('refuses a thumbnail job that names a character without a Flow reference', async () => {
    const app = createTestApp();
    const project = json<{ id: string }>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Thumbs' } }), 201);
    const response = await app.inject({ method: 'POST', url: `/projects/${project.id}/thumbnail-jobs`, payload: { prompt: 'Thumbnail', character_names: ['Pip'] } });
    expect(json<{ error: string }>(response, 409).error).toContain('unknown entity "Pip"');
    expect(json<QueueJob[]>(await app.inject({ method: 'GET', url: `/jobs?project_id=${project.id}` }), 200)).toEqual([]);
    await app.close();
  });
});

describe('output paths of publishing renders', () => {
  it('accepts only absolute files inside the output root with the expected extension', () => {
    const root = '/Users/me/.scenewright/output';
    expect(checkedOutputPath(undefined, ['.png'], root)).toBeUndefined();
    expect(checkedOutputPath(`${root}/p_1/thumb.PNG`, ['.png'], root)).toBe(`${root}/p_1/thumb.PNG`);
    for (const bad of ['thumb.png', '-y.png', '/etc/thumb.png', `${root}/../thumb.png`, `${root}-evil/thumb.png`, `${root}/p_1/thumb.sh`, root]) {
      expect(() => checkedOutputPath(bad, ['.png'], root), bad).toThrow();
    }
  });

  it('refuses an output path outside the output root before rendering anything', async () => {
    const app = createTestApp();
    try {
      for (const [url, payload] of [
        ['/thumbnails/compose', { image_path: '/tmp/none.png', output_path: '/tmp/evil.png' }],
        ['/brand/video', { channel: 'demo', video_path: '/tmp/none.mp4', output_path: '-f.mp4' }],
      ] as const) {
        const res = await app.inject({ method: 'POST', url, payload });
        expect(res.statusCode, url).toBe(400);
        expect(res.json<{ error: string }>().error).toMatch(/output_path/);
      }
    } finally {
      await app.close();
    }
  });
});

describe('channel logo watermark', () => {
  it('overlays the logo bottom-right and appends the outro', async () => {
    const channelDir = await channelDirFor('demo');
    await makePng(join(channelDir, 'demo_icon.png'), 200, 200, '#00FF00');
    await makeClip(join(channelDir, 'outro_1080.mp4'), { duration: 1, width: 640, height: 360, tone: null, pattern: 'smptebars' });
    const work = tempDir('sw-brand-');
    const video = await makeClip(join(work, 'final.mp4'), { duration: 2, width: 640, height: 360, tone: 440 });

    const result = await brandVideo({ channel: 'demo', video_path: video });
    expect(result.output).toBe(join(work, 'final_branded.mp4'));
    expect(result.logo).toMatchObject({ size: 55, pad: 8 });
    expect(result.intro).toBeNull();
    expect(result.outro).toContain('outro_1080.mp4');
    const info = await probeMedia(result.output);
    expect(info.duration).toBeGreaterThan(2.9);
    expect(info.duration).toBeLessThan(3.3);
    expect(info.audio).toMatchObject({ sampleRate: 48000, channels: 2 });
    const { r, g, b } = await pixelAt(result.output, 0.5, 640 - 8 - 27, 360 - 8 - 27, work);
    expect(g).toBeGreaterThan(200);
    expect(r + b).toBeLessThan(80);
  }, 60_000);

  it('sizes the logo by resolution and requires the channel icon', async () => {
    expect(logoGeometry(3840, 2160)).toEqual({ size: 220, pad: 40 });
    expect(logoGeometry(1080, 1920)).toEqual({ size: 130, pad: 24 });
    expect(logoGeometry(1280, 720)).toEqual({ size: 110, pad: 16 });
    const work = tempDir('sw-brand-');
    const video = await makeClip(join(work, 'v.mp4'), { duration: 1, tone: null });
    await expect(brandVideo({ channel: 'nochannel', video_path: video })).rejects.toThrow(/nochannel_icon\.png/);
  }, 60_000);
});

describe('upload scheduling rules', () => {
  const rules = ChannelRulesSchema.parse({});
  const at = (iso: string): Date => new Date(iso);
  const entry = (iso: string, isShort = true): UploadHistoryEntry => ({ youtube_id: 'x', title: 't', video_path: '/v', is_short: isShort, privacy_status: 'private', schedule_at: iso, uploaded_at: iso });

  it('counts days and avoid-hours in the channel time zone', () => {
    // 2026-12-05 07:00 in Ho Chi Minh is 00:00 UTC.
    expect(zonedTimeToUtc(2026, 12, 5, 7, 0, 'Asia/Ho_Chi_Minh').toISOString()).toBe('2026-12-05T00:00:00.000Z');
    // 02:00 local = 19:00 UTC the day before: avoided because of local time.
    const avoided = validateSchedule(rules, [], at('2026-12-04T19:00:00Z'), true);
    expect(avoided.ok).toBe(false);
    expect(avoided.reason).toContain('avoid_hours');
    expect(validateSchedule(rules, [entry('2026-12-05T00:00:00Z')], at('2026-12-05T02:00:00Z'), true).reason).toMatch(/Less than 4h/);
    const three = ['2026-12-05T00:00:00Z', '2026-12-05T05:00:00Z', '2026-12-05T10:00:00Z'].map((iso) => entry(iso));
    expect(validateSchedule(rules, three, at('2026-12-05T15:00:00Z'), true).reason).toMatch(/Max 3 shorts\/day/);
  });

  it('auto-schedules at the optimal local times', () => {
    const slots = autoSchedule(rules, [], 4, true, at('2026-12-04T23:30:00Z'));
    expect(slots).toEqual(['2026-12-05T00:00:00.000Z', '2026-12-05T05:00:00.000Z', '2026-12-05T10:00:00.000Z', '2026-12-06T00:00:00.000Z']);
  });
});

describe('YouTube upload (injected client, no network)', () => {
  function fakeApi(): YoutubeApi & { inserted: { path: string; resource: VideoResource }[]; thumbnails: string[] } {
    const api = {
      inserted: [] as { path: string; resource: VideoResource }[],
      thumbnails: [] as string[],
      insertVideo(path: string, resource: VideoResource) {
        api.inserted.push({ path, resource });
        return Promise.resolve({ id: 'yt123' });
      },
      setThumbnail(videoId: string, path: string) {
        api.thumbnails.push(`${videoId}:${path}`);
        return Promise.resolve();
      },
    };
    return api;
  }

  it('uploads privately with channel defaults, fitted tags and a thumbnail, then logs history', async () => {
    const dir = await channelDirFor('mychan');
    await writeFile(join(dir, 'channel_rules.json'), JSON.stringify({ seo: { title_max_chars: 30, default_tags: ['default tag'], default_category: '1' } }));
    const work = tempDir('sw-upload-');
    const video = await makeClip(join(work, 'short.mp4'), { duration: 2, width: 360, height: 640, tone: 440 });
    const thumb = await makePng(join(work, 'thumb.png'), 1280, 720, '#123456');
    const api = fakeApi();

    const result = await uploadVideo('mychan', { video_path: video, title: 'A very long title that needs cutting', tags: ['one', 'two words'], thumbnail_path: thumb }, api);
    expect(result).toMatchObject({ youtube_id: 'yt123', privacy_status: 'private', is_short: true, thumbnail_set: true, url: 'https://youtube.com/shorts/yt123' });
    const resource = api.inserted[0]?.resource;
    expect(resource?.snippet.title).toBe('A very long title that #Shorts');
    expect([...(resource?.snippet.title ?? '')].length).toBeLessThanOrEqual(30);
    expect(resource?.snippet).toMatchObject({ tags: ['one', 'two words', 'default tag'], categoryId: '1' });
    expect(resource?.status).toEqual({ privacyStatus: 'private', selfDeclaredMadeForKids: false });
    expect(api.thumbnails).toEqual([`yt123:${thumb}`]);
    const history = JSON.parse(readFileSync(join(dir, 'upload_history.json'), 'utf8')) as { youtube_id: string }[];
    expect(history.map((h) => h.youtube_id)).toEqual(['yt123']);
  }, 60_000);

  it('honours the privacy param and forces private + publishAt for scheduled uploads', async () => {
    await channelDirFor('chan2');
    const work = tempDir('sw-upload-');
    const video = await makeClip(join(work, 'long.mp4'), { duration: 1, width: 640, height: 360, tone: null });
    const api = fakeApi();
    await uploadVideo('chan2', { video_path: video, title: 'Unlisted', privacy_status: 'unlisted' }, api);
    expect(api.inserted[0]?.resource.status.privacyStatus).toBe('unlisted');
    expect(api.inserted[0]?.resource.snippet.title).toBe('Unlisted');

    const when = zonedTimeToUtc(new Date().getUTCFullYear() + 1, 1, 15, 19, 0, 'Asia/Ho_Chi_Minh').toISOString();
    const scheduled = await uploadVideo('chan2', { video_path: video, title: 'Later', privacy_status: 'public', schedule_at: when }, api);
    expect(scheduled.privacy_status).toBe('private');
    expect(api.inserted[1]?.resource.status.publishAt).toBe(when.replace('.000Z', 'Z'));
    await expect(uploadVideo('chan2', { video_path: video, title: 'Past', schedule_at: '2020-01-01T00:00:00Z' }, api)).rejects.toThrow(/future/);
    await expect(uploadVideo('chan2', { video_path: join(work, 'missing.mp4'), title: 'x' }, api)).rejects.toThrow(/not found/);
  }, 60_000);

  it('reports a channel without OAuth set up instead of uploading', async () => {
    const app = createTestApp();
    const work = tempDir('sw-upload-');
    const video = await makeClip(join(work, 'v.mp4'), { duration: 1, tone: null });
    const response = await app.inject({ method: 'POST', url: '/youtube/channels/nochan/upload', payload: { video_path: video, title: 'x' } });
    expect(response.statusCode).toBe(409);
    expect((JSON.parse(response.body) as { error: string }).error).toMatch(/client_secrets\.json/);
    const status = json<{ client_secrets: boolean; authorised: boolean }>(await app.inject({ method: 'GET', url: '/youtube/channels/nochan' }), 200);
    expect(status).toMatchObject({ client_secrets: false, authorised: false });
    await app.close();
  }, 60_000);
});
