-- Core data model, ported from Flow Kit's agent/db/schema.py.
-- Timestamps are ISO-8601 UTC with milliseconds so ordering by creation is stable.

-- Reference entities: characters, locations, props (visual_asset), creatures, troops, factions.
CREATE TABLE character (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    slug                TEXT NOT NULL,
    entity_type         TEXT NOT NULL DEFAULT 'character'
                        CHECK (entity_type IN ('character','location','creature','visual_asset','generic_troop','faction')),
    description         TEXT,
    image_prompt        TEXT,
    voice_description   TEXT,
    reference_image_url TEXT,
    media_id            TEXT,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE project (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    description        TEXT,
    story              TEXT,
    thumbnail_url      TEXT,
    language           TEXT NOT NULL DEFAULT 'en',
    status             TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED','DELETED')),
    user_paygate_tier  TEXT NOT NULL DEFAULT 'PAYGATE_TIER_ONE'
                       CHECK (user_paygate_tier IN ('PAYGATE_TIER_ONE','PAYGATE_TIER_TWO')),
    narrator_voice     TEXT,
    narrator_ref_audio TEXT,
    material           TEXT NOT NULL DEFAULT 'realistic',
    allow_music        INTEGER NOT NULL DEFAULT 0 CHECK (allow_music IN (0,1)),
    allow_voice        INTEGER NOT NULL DEFAULT 0 CHECK (allow_voice IN (0,1)),
    video_model_family TEXT NOT NULL DEFAULT 'veo' CHECK (video_model_family IN ('veo','omni_flash')),
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Custom materials only; the 13 built-in materials live in code.
CREATE TABLE material (
    id                            TEXT PRIMARY KEY,
    name                          TEXT NOT NULL,
    style_instruction             TEXT NOT NULL,
    environment_style_instruction TEXT,
    negative_prompt               TEXT,
    scene_prefix                  TEXT,
    lighting                      TEXT NOT NULL DEFAULT 'Studio lighting, highly detailed',
    created_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE project_character (
    project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES character(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, character_id)
);
CREATE INDEX idx_project_character_character ON project_character(character_id);

CREATE TABLE video (
    id                TEXT PRIMARY KEY,
    project_id        TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    title             TEXT NOT NULL,
    description       TEXT,
    display_order     INTEGER NOT NULL DEFAULT 0,
    status            TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PROCESSING','COMPLETED','FAILED')),
    vertical_url      TEXT,
    horizontal_url    TEXT,
    thumbnail_url     TEXT,
    duration          REAL,
    target_duration_s REAL,
    resolution        TEXT,
    orientation       TEXT CHECK (orientation IN ('VERTICAL','HORIZONTAL')),
    youtube_id        TEXT,
    privacy           TEXT NOT NULL DEFAULT 'unlisted',
    tags              TEXT,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_video_project ON video(project_id);

CREATE TABLE scene (
    id              TEXT PRIMARY KEY,
    video_id        TEXT NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    display_order   INTEGER NOT NULL DEFAULT 0,
    prompt          TEXT,
    image_prompt    TEXT,
    video_prompt    TEXT,
    character_names TEXT,  -- JSON array of referenced entity names or slugs

    parent_scene_id TEXT REFERENCES scene(id) ON DELETE SET NULL,
    chain_type      TEXT NOT NULL DEFAULT 'ROOT' CHECK (chain_type IN ('ROOT','CONTINUATION','INSERT')),
    source          TEXT NOT NULL DEFAULT 'root' CHECK (source IN ('root','user','system')),

    vertical_image_url        TEXT,
    vertical_image_media_id   TEXT,
    vertical_image_status     TEXT NOT NULL DEFAULT 'PENDING' CHECK (vertical_image_status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),
    vertical_video_url        TEXT,
    vertical_video_media_id   TEXT,
    vertical_video_status     TEXT NOT NULL DEFAULT 'PENDING' CHECK (vertical_video_status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),
    vertical_upscale_url      TEXT,
    vertical_upscale_media_id TEXT,
    vertical_upscale_status   TEXT NOT NULL DEFAULT 'PENDING' CHECK (vertical_upscale_status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),

    horizontal_image_url        TEXT,
    horizontal_image_media_id   TEXT,
    horizontal_image_status     TEXT NOT NULL DEFAULT 'PENDING' CHECK (horizontal_image_status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),
    horizontal_video_url        TEXT,
    horizontal_video_media_id   TEXT,
    horizontal_video_status     TEXT NOT NULL DEFAULT 'PENDING' CHECK (horizontal_video_status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),
    horizontal_upscale_url      TEXT,
    horizontal_upscale_media_id TEXT,
    horizontal_upscale_status   TEXT NOT NULL DEFAULT 'PENDING' CHECK (horizontal_upscale_status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),

    -- End frame handed to the next scene of a CONTINUATION chain
    vertical_end_scene_media_id   TEXT,
    horizontal_end_scene_media_id TEXT,

    trim_start        REAL,
    trim_end          REAL,
    duration          REAL,
    transition_prompt TEXT,
    narrator_text     TEXT,

    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_scene_order ON scene(video_id, display_order);
CREATE INDEX idx_scene_parent ON scene(parent_scene_id);

CREATE TABLE request (
    id              TEXT PRIMARY KEY,
    project_id      TEXT REFERENCES project(id) ON DELETE CASCADE,
    video_id        TEXT REFERENCES video(id) ON DELETE CASCADE,
    scene_id        TEXT REFERENCES scene(id) ON DELETE CASCADE,
    character_id    TEXT REFERENCES character(id) ON DELETE CASCADE,
    type            TEXT NOT NULL CHECK (type IN ('GENERATE_IMAGE','REGENERATE_IMAGE','EDIT_IMAGE','GENERATE_VIDEO','REGENERATE_VIDEO','GENERATE_VIDEO_REFS','UPSCALE_VIDEO','GENERATE_CHARACTER_IMAGE','REGENERATE_CHARACTER_IMAGE','EDIT_CHARACTER_IMAGE')),
    orientation     TEXT CHECK (orientation IN ('VERTICAL','HORIZONTAL')),
    status          TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),
    request_id      TEXT,
    media_id        TEXT,
    output_url      TEXT,
    error_message   TEXT,
    retry_count     INTEGER NOT NULL DEFAULT 0,
    next_retry_at   TEXT,
    edit_prompt     TEXT,
    source_media_id TEXT,
    provider        TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_request_status ON request(status);
CREATE INDEX idx_request_scene ON request(scene_id);
CREATE INDEX idx_request_project ON request(project_id);
CREATE INDEX idx_request_character ON request(character_id);

-- Handoff queue between the server and the extension (or another provider).
-- `driver` selects how the job reaches Flow: one Flow Agent message per batch
-- ('agent') or composer clicks per job ('click').
CREATE TABLE provider_job (
    id               TEXT PRIMARY KEY,
    provider         TEXT NOT NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('image','edit_image','i2v','r2v','upscale')),
    driver           TEXT NOT NULL DEFAULT 'agent' CHECK (driver IN ('agent','click')),
    status           TEXT NOT NULL DEFAULT 'QUEUED'
                     CHECK (status IN ('QUEUED','CLAIMED','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
    prompt           TEXT NOT NULL DEFAULT '',
    orientation      TEXT CHECK (orientation IN ('VERTICAL','HORIZONTAL')),
    source_url       TEXT,
    start_url        TEXT,
    end_url          TEXT,
    extra            TEXT,  -- JSON object
    claimed_by       TEXT,
    claimed_at       TEXT,
    lease_expires_at TEXT,
    progress         INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    progress_message TEXT,
    result           TEXT,  -- JSON object
    error_message    TEXT,
    retry_count      INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_provider_job_provider_status ON provider_job(provider, status);
CREATE INDEX idx_provider_job_lease ON provider_job(lease_expires_at);
