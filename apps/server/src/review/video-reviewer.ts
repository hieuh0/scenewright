import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import { ReviewRequestSchema, ReviewSubmitSchema } from '@scenewright/shared';
import type { ReviewRequest, ReviewSubmit, RoleEntry, Scene, SceneReview, VideoReview } from '@scenewright/shared';
import { HttpError } from '../http/errors.js';
import { loadVideoWorkspace, sceneClipPath, type VideoWorkspace } from '../post-production/workspace.js';
import { createContactSheets, sheetConfigFromEnv } from './contact-sheets.js';
import { resolveRole } from './cli-providers.js';
import { CliRunner, extractJsonObject } from './cli-runner.js';
import { scoreReviewAnswer, verdict } from './review-scoring.js';

/** AI video review over contact sheets, ported from Flow Kit's video_reviewer.py (CLI backend). */

export function reviewFps(mode: 'light' | 'deep'): number {
  const raw = Number(mode === 'deep' ? process.env.REVIEW_FPS_DEEP ?? '8' : process.env.REVIEW_FPS_LIGHT ?? '4');
  return Number.isFinite(raw) && raw > 0 ? raw : mode === 'deep' ? 8 : 4;
}

const RUBRIC = `== SCORING DIMENSIONS (0.0-10.0 each) ==
1. character_consistency - Do characters match references? Stable species/breed/limb count/clothing?
2. prompt_adherence - Does video match prompt? Correct characters, actions, roles?
3. motion_quality - Smooth motion? No jitter/reverse motion/teleportation?
4. visual_fidelity - Clear resolution? No artifacts/blur/brand logos?
5. temporal_coherence - Consistent lighting/shadows/background/scale across frames?
6. composition - Framing matches camera directions? Good depth/balance?

== ERROR DETECTION RUBRIC ==
Classify each error by severity tier:

CRITICAL (auto-score affected dimension 0-3):
1. Character Drift -- character morphs mid-video (extra limbs, breed changes, bipedal to quadruped). Very common after 3-4s.
2. Breed Swap -- similar characters get swapped (Doberman to Rottweiler, wrong character in wrong role).
3. Role Reversal -- wrong character performs the action (villain wins instead of hero). ~50% of fight scenes.
4. Brand Logo -- AI generates real brand logos (FENDI, Gucci, Nike, etc.). Legal liability.
5. Character Count -- rendered count differs from requested count.

HIGH (score affected dimension 4-6):
6. Camera Drift -- sudden unwanted zoom, rotation, or angle shift. ~60% of videos after 4s.
7. Object Morph -- held items change shape (envelope becomes clutch, phone becomes tablet).
8. Reverse Motion -- character does action then undoes it (steps forward then back). ~30%.
9. Human Hands -- anthropomorphic/animal characters get human hands or fingers.
10. Scale Break -- characters suddenly giant or tiny relative to environment.

MINOR (score affected dimension 7-8, still acceptable):
11. Prop Count -- small props change count (3 candles become 4).
12. Clothing Detail -- texture shift (matte becomes glossy).
13. Background Blur -- signage becomes garbled text.
14. Accessory Change -- small accessories appear/disappear.

== INSTRUCTIONS ==
- For each error found, include: severity, time_range (e.g. "3s-5s"), and description.
- Identify usable_segments: continuous segments free of CRITICAL or HIGH errors.
- If ANY CRITICAL error is present, character_consistency must be 3.0 or below.

Return ONLY valid JSON (no markdown):
{
  "dimensions": {"character_consistency": N, "prompt_adherence": N, "motion_quality": N, "visual_fidelity": N, "temporal_coherence": N, "composition": N},
  "errors": [
    {"severity": "CRITICAL|HIGH|MINOR", "time_range": "Xs-Ys", "description": "what happened"}
  ],
  "usable_segments": [{"time_range": "Xs-Ys", "score": N}]
}`;

/** The full vision prompt for one scene's sheets. */
export function buildReviewPrompt(scene: Pick<Scene, 'prompt' | 'video_prompt' | 'character_names'>, frames: number, fps: number, sheets: number): string {
  const intro =
    sheets === 1
      ? `It is a contact sheet of ${frames} video frames at ${fps}fps, each labelled with its timestamp.`
      : `These are ${sheets} sequential contact sheets covering ${frames} video frames at ${fps}fps, each labelled with its timestamp, in chronological order (sheet 1 is earliest; frames run left to right, then top to bottom).`;
  return [
    intro,
    '',
    `You are an expert AI video quality reviewer analyzing ${frames} frames from an AI-generated video clip.`,
    '',
    `SCENE IMAGE PROMPT: ${scene.prompt ?? ''}`,
    `SCENE VIDEO PROMPT: ${scene.video_prompt ?? ''}`,
    `EXPECTED CHARACTERS: ${scene.character_names?.join(', ') || 'none specified'}`,
    '',
    RUBRIC,
  ].join('\n');
}

export interface ReviewSheetInfo {
  scene_id: string;
  sheets: string[];
  n_frames: number;
  fps: number;
  prompt: string;
}

function aggregate(videoId: string, mode: 'light' | 'deep', workspace: VideoWorkspace, reviews: SceneReview[], skipped: VideoReview['skipped']): VideoReview {
  const overall = reviews.length > 0 ? Math.round((reviews.reduce((sum, r) => sum + r.overall_score, 0) / reviews.length) * 100) / 100 : 0;
  return {
    video_id: videoId,
    mode,
    orientation: workspace.orientation,
    overall_score: overall,
    verdict: verdict(overall),
    scene_reviews: reviews,
    scenes_reviewed: reviews.length,
    scenes_skipped: skipped.length,
    skipped,
  };
}

function selectScenes(workspace: VideoWorkspace, sceneIds: readonly string[] | undefined): Scene[] {
  if (!sceneIds) return workspace.scenes;
  const wanted = new Set(sceneIds);
  const scenes = workspace.scenes.filter((s) => wanted.has(s.id));
  if (scenes.length !== wanted.size) throw new HttpError(404, 'Some scene_ids do not belong to this video');
  return scenes;
}

export class VideoReviewer {
  constructor(private readonly cli: CliRunner = new CliRunner()) {}

  /** Review one scene's local clip with the given role (resolved once per video review). */
  async reviewScene(scene: Scene, clip: string, mode: 'light' | 'deep', role: RoleEntry): Promise<SceneReview> {
    const fps = reviewFps(mode);
    const scratch = await mkdtemp(join(tmpdir(), 'sw-review-'));
    try {
      const sheets = await createContactSheets(clip, fps, scratch, sheetConfigFromEnv());
      const prompt = buildReviewPrompt(scene, sheets.frames, fps, sheets.sheets.length);
      const answer = await this.cli.run(role, { prompt, images: sheets.sheets });
      return scoreReviewAnswer(scene.id, extractJsonObject(answer), sheets.frames, fps, role.provider);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  /**
   * Review every scene (or the chosen ones). The role is resolved once so a
   * config change mid-review cannot mix providers in one average. A scene
   * that fails is reported as skipped with its reason.
   */
  async reviewVideo(db: Database, videoId: string, raw: ReviewRequest): Promise<VideoReview> {
    const input = ReviewRequestSchema.parse(raw);
    const workspace = loadVideoWorkspace(db, videoId, input.orientation);
    const role = resolveRole(db, 'video_review');
    if (role.provider === 'manual') {
      throw new HttpError(409, "video_review is set to 'manual': use POST /videos/:id/review-sheets, then POST /videos/:id/review-submit");
    }
    const reviews: SceneReview[] = [];
    const skipped: VideoReview['skipped'] = [];
    for (const scene of selectScenes(workspace, input.scene_ids)) {
      const clip = sceneClipPath(workspace, scene);
      if (!clip) {
        skipped.push({ scene_id: scene.id, reason: `no local ${workspace.orientation.toLowerCase()} clip` });
        continue;
      }
      try {
        reviews.push(await this.reviewScene(scene, clip, input.mode, role));
      } catch (error) {
        skipped.push({ scene_id: scene.id, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return aggregate(videoId, input.mode, workspace, reviews, skipped);
  }

  /** Persist contact sheets and the rubric for hand scoring (the `manual` provider). */
  async prepareSheets(db: Database, videoId: string, raw: ReviewRequest): Promise<{ video_id: string; sheets: ReviewSheetInfo[]; skipped: VideoReview['skipped'] }> {
    const input = ReviewRequestSchema.parse(raw);
    const workspace = loadVideoWorkspace(db, videoId, input.orientation);
    const fps = reviewFps(input.mode);
    const infos: ReviewSheetInfo[] = [];
    const skipped: VideoReview['skipped'] = [];
    for (const scene of selectScenes(workspace, input.scene_ids)) {
      const clip = sceneClipPath(workspace, scene);
      if (!clip) {
        skipped.push({ scene_id: scene.id, reason: `no local ${workspace.orientation.toLowerCase()} clip` });
        continue;
      }
      const dir = join(workspace.videoDir, 'review', scene.id);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      const sheets = await createContactSheets(clip, fps, dir, sheetConfigFromEnv());
      infos.push({ scene_id: scene.id, sheets: sheets.sheets, n_frames: sheets.frames, fps, prompt: buildReviewPrompt(scene, sheets.frames, fps, sheets.sheets.length) });
    }
    return { video_id: videoId, sheets: infos, skipped };
  }

  /** Score hand-written answers with exactly the rules a CLI answer gets. */
  submitScores(db: Database, videoId: string, raw: ReviewSubmit): VideoReview {
    const input = ReviewSubmitSchema.parse(raw);
    const workspace = loadVideoWorkspace(db, videoId, input.orientation);
    const known = new Set(workspace.scenes.map((s) => s.id));
    const reviews = input.scores.map((score) => {
      if (!known.has(score.scene_id)) throw new HttpError(404, `Scene ${score.scene_id} does not belong to this video`);
      return scoreReviewAnswer(score.scene_id, score, score.n_frames, score.fps, 'manual');
    });
    return aggregate(videoId, input.mode, workspace, reviews, []);
  }
}
