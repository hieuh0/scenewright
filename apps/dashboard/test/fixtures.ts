import type { Project, QueueJob, QueueStatus, Scene, SceneReview, Video } from '@scenewright/shared';

const NOW = '2026-12-04T00:00:00.000Z';

export function project(over: Partial<Project> = {}): Project {
  return {
    id: 'p1', name: 'Harbor Tales', description: null, story: 'A fox at sea', thumbnail_url: null, language: 'en', status: 'ACTIVE',
    user_paygate_tier: 'PAYGATE_TIER_ONE', narrator_voice: null, narrator_ref_audio: null, material: 'realistic', allow_music: false,
    allow_voice: false, video_model_family: 'veo', created_at: NOW, updated_at: NOW, ...over,
  };
}

export function video(over: Partial<Video> = {}): Video {
  return {
    id: 'v1', project_id: 'p1', title: 'Episode 1', description: null, display_order: 0, status: 'DRAFT', orientation: 'VERTICAL',
    vertical_url: null, horizontal_url: null, thumbnail_url: null, duration: null, target_duration_s: null, resolution: null,
    privacy: 'private', tags: null, created_at: NOW, updated_at: NOW, ...over,
  };
}

export function scene(id: string, order: number, over: Partial<Scene> = {}): Scene {
  return {
    id, video_id: 'v1', display_order: order, prompt: `Prompt ${order + 1}`, image_prompt: null, video_prompt: null, character_names: null,
    parent_scene_id: null, chain_type: 'ROOT', source: 'root',
    vertical_image_url: null, vertical_image_media_id: null, vertical_image_status: 'PENDING',
    vertical_video_url: null, vertical_video_media_id: null, vertical_video_status: 'PENDING',
    vertical_upscale_url: null, vertical_upscale_media_id: null, vertical_upscale_status: 'PENDING',
    horizontal_image_url: null, horizontal_image_media_id: null, horizontal_image_status: 'PENDING',
    horizontal_video_url: null, horizontal_video_media_id: null, horizontal_video_status: 'PENDING',
    horizontal_upscale_url: null, horizontal_upscale_media_id: null, horizontal_upscale_status: 'PENDING',
    vertical_end_scene_media_id: null, horizontal_end_scene_media_id: null, trim_start: null, trim_end: null, duration: null,
    transition_prompt: null, narrator_text: null, created_at: NOW, updated_at: NOW, ...over,
  };
}

export function aiReview(sceneId: string, over: Partial<SceneReview> = {}): SceneReview {
  return {
    scene_id: sceneId, overall_score: 4.2, verdict: 'poor',
    dimensions: { character_consistency: 4, prompt_adherence: 5, motion_quality: 3, visual_fidelity: 5, temporal_coherence: 4, composition: 5 },
    errors: [{ severity: 'CRITICAL', time_range: '0-2s', description: 'Hands melt into the rope' }],
    usable_segments: [], fix_guide: 'Regenerate with fewer hand motions.', frames_analyzed: 8, fps_used: 1, has_critical_errors: true,
    provider: 'claude', ...over,
  };
}

export function queueStatus(over: Partial<QueueStatus> = {}): QueueStatus {
  return {
    pause: { paused: false, reason: null, detail: null, job_id: null, batch_id: null, at: null },
    config: {
      min_delay_s: 20, max_delay_s: 45, max_credits_per_job: 20, max_credits_per_batch: 200, credit_cost_estimates: {}, batch_size: 10, verification: 'text',
      agent_timeout_s: 900, job_timeout_s: 600, max_in_flight: 4, lease_ttl_s: 120, ui_language: 'en', download_roots: ['/Users/me/Downloads'],
    },
    extension_connected: true,
    extension_conflict: null,
    active: null,
    next_dispatch_at: null,
    in_flight: [],
    counts: {},
    ...over,
  };
}

export function job(id: string, over: Partial<QueueJob> = {}): QueueJob {
  return {
    id, provider: 'flow', kind: 'image', driver: 'agent', status: 'QUEUED', prompt: 'A fox', orientation: 'VERTICAL', source_url: null,
    start_url: null, end_url: null, extra: null, claimed_by: null, claimed_at: null, lease_expires_at: null, progress: 0,
    progress_message: null, result: null, error_message: null, retry_count: 0, created_at: NOW, updated_at: NOW,
    project_id: 'p1', request_id: null, batch_id: null, retry_of: null, max_credits: null, submit_intent_at: null,
    known_media_ids: null, media_id: null, flow_title: null, output_path: null, error_code: null, ...over,
  };
}
