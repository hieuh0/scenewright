-- Flow characters: a Flow-side character (image, name, personality, voice)
-- made from an entity's reference image, attached to scenes in place of the
-- plain reference image.

ALTER TABLE character ADD COLUMN personality TEXT;
-- One of Flow's voice names (for example Achernar); voice_style is the
-- performance note Flow takes with it.
ALTER TABLE character ADD COLUMN flow_voice TEXT;
ALTER TABLE character ADD COLUMN voice_style TEXT;

CREATE TABLE flow_character (
    project_id        TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    character_id      TEXT NOT NULL REFERENCES character(id) ON DELETE CASCADE,
    -- The id in Flow's /project/<id>/character/<uuid> page.
    flow_character_id TEXT NOT NULL,
    -- The name it was saved under in Flow: what the ingredient picker lists.
    name              TEXT NOT NULL,
    voice             TEXT,
    job_id            TEXT,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (project_id, character_id),
    UNIQUE (project_id, flow_character_id)
);

-- provider_job is rebuilt to widen the kind CHECK (character). Nothing
-- references it, so a copy is safe.
CREATE TABLE provider_job_next (
    id               TEXT PRIMARY KEY,
    provider         TEXT NOT NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('image','edit_image','i2v','r2v','upscale','upload','t2v','character')),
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

INSERT INTO provider_job_next (id, provider, kind, driver, status, prompt, orientation, source_url, start_url, end_url, extra, claimed_by, claimed_at, lease_expires_at, progress, progress_message, result, error_message, retry_count, created_at, updated_at, project_id, request_id, batch_id, retry_of, max_credits, submit_intent_at, known_media_ids, media_id, flow_title, output_path, error_code)
SELECT id, provider, kind, driver, status, prompt, orientation, source_url, start_url, end_url, extra, claimed_by, claimed_at, lease_expires_at, progress, progress_message, result, error_message, retry_count, created_at, updated_at, project_id, request_id, batch_id, retry_of, max_credits, submit_intent_at, known_media_ids, media_id, flow_title, output_path, error_code FROM provider_job;
DROP TABLE provider_job;
ALTER TABLE provider_job_next RENAME TO provider_job;
CREATE INDEX idx_provider_job_provider_status ON provider_job(provider, status);
CREATE INDEX idx_provider_job_lease ON provider_job(lease_expires_at);
CREATE INDEX idx_provider_job_batch ON provider_job(batch_id);
CREATE INDEX idx_provider_job_project ON provider_job(project_id);
