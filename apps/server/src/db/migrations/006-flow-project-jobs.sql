-- flow_project jobs: the extension makes a new Flow project and titles it,
-- so a Scenewright project no longer needs one made by hand.

-- provider_job is rebuilt to widen the kind CHECK (flow_project). Nothing
-- references it, so a copy is safe.
CREATE TABLE provider_job_next (
    id               TEXT PRIMARY KEY,
    provider         TEXT NOT NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('image','edit_image','i2v','r2v','upscale','upload','t2v','character','flow_project')),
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
