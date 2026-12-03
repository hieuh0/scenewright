import { describe, expect, it } from 'vitest';
import {
  FilmRequestSchema,
  RoleEntrySchema,
  TextOverlayMapSchema,
  VoiceTemplateImportSchema,
  YoutubeUploadSchema,
} from '../src/index.js';

describe('post-production and publishing schemas', () => {
  it('film requests default to narration fitting with Flow Kit volumes', () => {
    expect(FilmRequestSchema.parse({})).toMatchObject({
      fit_narration: true, buffer_s: 0.5, skip_head_s: 1, sfx_volume: 0.3, narration_volume: 1.5, crossfade_chains: true, fps: 24,
    });
    expect(FilmRequestSchema.safeParse({ music: { path: '/m.mp3', volume: 3 } }).success).toBe(false);
  });

  it('text overlays: keys are display orders, at most two items of 40 characters', () => {
    expect(TextOverlayMapSchema.safeParse({ '0': [{ text: 'ok', style: 'cost' }] }).success).toBe(true);
    expect(TextOverlayMapSchema.safeParse({ first: [{ text: 'ok', style: 'cost' }] }).success).toBe(false);
    expect(TextOverlayMapSchema.safeParse({ '0': [{ text: 'ok', style: 'headline' }] }).success).toBe(false);
  });

  it('voice import needs a transcript or transcription', () => {
    expect(VoiceTemplateImportSchema.safeParse({ name: 'vi_male', audio_path: '/a.wav' }).success).toBe(false);
    expect(VoiceTemplateImportSchema.safeParse({ name: 'vi_male', audio_path: '/a.wav', transcribe: true }).success).toBe(true);
    expect(VoiceTemplateImportSchema.safeParse({ name: '../x', audio_path: '/a.wav', ref_text: 't' }).success).toBe(false);
  });

  it('uploads default to private and reject model slugs that look like flags', () => {
    expect(YoutubeUploadSchema.parse({ video_path: '/v.mp4', title: 't' }).privacy_status).toBe('private');
    expect(YoutubeUploadSchema.safeParse({ video_path: '/v.mp4', title: 't', privacy_status: 'friends' }).success).toBe(false);
    expect(RoleEntrySchema.safeParse({ provider: 'claude', model: '--dangerously-skip-permissions' }).success).toBe(false);
    expect(RoleEntrySchema.parse({ provider: 'codex' })).toEqual({ provider: 'codex', model: null, effort: null });
  });
});
