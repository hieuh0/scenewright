-- Durable job queue for the browser extension (drivers `click` and `agent`),
-- Flow Agent batches, and the mapping between Scenewright entities/scenes and
-- Flow project assets.

-- Which Flow project (flow.google.com/project/<uuid>) a Scenewright project uses.
CREATE TABLE flow_project_link (
    project_id      TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
    flow_project_id TEXT NOT NULL,
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One Flow Agent message covering several image jobs. `send_intent_at` is
-- written before the real key press; once set, the batch is never sent again.
CREATE TABLE agent_batch (
    id               TEXT PRIMARY KEY,
    project_id       TEXT REFERENCES project(id) ON DELETE CASCADE,
    status           TEXT NOT NULL DEFAULT 'ASSIGNED'
                     CHECK (status IN ('ASSIGNED','SENT','DOWNLOADING','DONE','FAILED')),
    message          TEXT NOT NULL,
    items            TEXT NOT NULL,  -- JSON array: P1..Pn with job id, prompt, reference titles
    aspect           TEXT NOT NULL CHECK (aspect IN ('9:16','16:9')),
    claimed_by       TEXT,
    lease_expires_at TEXT,
    send_intent_at   TEXT,
    sent_at          TEXT,
    known_media_ids  TEXT,  -- JSON array: result cards visible before the send
    verification     TEXT,  -- JSON report of the post-batch check
    error_message    TEXT,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_agent_batch_status ON agent_batch(status);

-- provider_job is rebuilt to widen the kind CHECK (upload, t2v) and add the
-- queue bookkeeping columns. Nothing references it, so a copy is safe.
CREATE TABLE provider_job_next (
    id               TEXT PRIMARY KEY,
    provider         TEXT NOT NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('image','edit_image','i2v','r2v','upscale','upload','t2v')),
    driver           TEXT NOT NULL DEFAULT 'agent' CHECK (driver IN ('agent','click')),
    status           TEXT NOT NULL DEFAULT 'QUEUED'
                     CHECK (status IN ('QUEUED','CLAIMED','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
    prompt           TEXT NOT NULL DEFAULT '',
    orientation      TEXT CHECK (orientation IN ('VERTICAL','HORIZONTAL')),
    source_url       TEXT,
    start_url        TEXT,
    end_url          TEXT,
    extra            TEXT,  -- JSON object: target, model label, ingredients, video settings, upload file
    claimed_by       TEXT,
    claimed_at       TEXT,
    lease_expires_at TEXT,
    progress         INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    progress_message TEXT,
    result           TEXT,  -- JSON object
    error_message    TEXT,
    retry_count      INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

    project_id       TEXT REFERENCES project(id) ON DELETE CASCADE,
    request_id       TEXT REFERENCES request(id) ON DELETE SET NULL,
    batch_id         TEXT REFERENCES agent_batch(id) ON DELETE SET NULL,
    retry_of         TEXT,  -- job this one re-runs (verification re-queue or a user retry)
    max_credits      INTEGER,
    -- Written before the real click. Once set the job is never submitted
    -- again: an unknown outcome is reconciled against Flow instead.
    submit_intent_at TEXT,
    known_media_ids  TEXT,  -- JSON array: result cards visible before the click
    media_id         TEXT,
    flow_title       TEXT,
    output_path      TEXT,
    error_code       TEXT
);
INSERT INTO provider_job_next (id, provider, kind, driver, status, prompt, orientation, source_url, start_url,
    end_url, extra, claimed_by, claimed_at, lease_expires_at, progress, progress_message, result, error_message,
    retry_count, created_at, updated_at)
SELECT id, provider, kind, driver, status, prompt, orientation, source_url, start_url,
    end_url, extra, claimed_by, claimed_at, lease_expires_at, progress, progress_message, result, error_message,
    retry_count, created_at, updated_at
FROM provider_job;
DROP TABLE provider_job;
ALTER TABLE provider_job_next RENAME TO provider_job;
CREATE INDEX idx_provider_job_provider_status ON provider_job(provider, status);
CREATE INDEX idx_provider_job_lease ON provider_job(lease_expires_at);
CREATE INDEX idx_provider_job_batch ON provider_job(batch_id);
CREATE INDEX idx_provider_job_project ON provider_job(project_id);

-- Flow project assets known to Scenewright: media UUID (from /edit/<uuid>),
-- the title Flow gave it, and what it stands for. Extras produced by Flow
-- Agent are kept and flagged, never deleted.
CREATE TABLE flow_asset (
    id           TEXT PRIMARY KEY,
    project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    media_id     TEXT NOT NULL,
    title        TEXT,
    kind         TEXT NOT NULL CHECK (kind IN ('image','video')),
    role         TEXT NOT NULL CHECK (role IN ('reference','scene_image','scene_video','upload','extra')),
    character_id TEXT REFERENCES character(id) ON DELETE SET NULL,
    scene_id     TEXT REFERENCES scene(id) ON DELETE SET NULL,
    orientation  TEXT CHECK (orientation IN ('VERTICAL','HORIZONTAL')),
    job_id       TEXT,
    local_path   TEXT,
    width        INTEGER,
    height       INTEGER,
    -- Why a person should look at this asset: 'extra' (not requested),
    -- 'duplicate_title' (Flow Agent could pick the wrong reference).
    flag         TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (project_id, media_id)
);
CREATE INDEX idx_flow_asset_character ON flow_asset(character_id);
CREATE INDEX idx_flow_asset_scene ON flow_asset(scene_id);
