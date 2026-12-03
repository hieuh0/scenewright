-- Flow Kit import bookkeeping.

-- Media a Flow Kit import could not bring over as a local file: a signed URL
-- that may have expired (NEEDS_REDOWNLOAD) or a local path that no longer
-- exists (MISSING_LOCAL_FILE). The media slot's URL is left NULL; its Flow
-- media id, when known, is kept on the owner row and here.
CREATE TABLE media_redownload (
    id         INTEGER PRIMARY KEY,
    owner_type TEXT NOT NULL CHECK (owner_type IN ('project','entity','video','scene')),
    owner_id   TEXT NOT NULL,
    field      TEXT NOT NULL,
    media_id   TEXT,
    source_url TEXT NOT NULL,
    state      TEXT NOT NULL CHECK (state IN ('NEEDS_REDOWNLOAD','MISSING_LOCAL_FILE')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (owner_type, owner_id, field)
);
CREATE INDEX idx_media_redownload_owner ON media_redownload(owner_type, owner_id);

-- Owners are polymorphic, so markers are removed by trigger instead of a foreign key.
CREATE TRIGGER trg_project_delete_media_redownload AFTER DELETE ON project
BEGIN DELETE FROM media_redownload WHERE owner_type = 'project' AND owner_id = OLD.id; END;
CREATE TRIGGER trg_entity_delete_media_redownload AFTER DELETE ON character
BEGIN DELETE FROM media_redownload WHERE owner_type = 'entity' AND owner_id = OLD.id; END;
CREATE TRIGGER trg_video_delete_media_redownload AFTER DELETE ON video
BEGIN DELETE FROM media_redownload WHERE owner_type = 'video' AND owner_id = OLD.id; END;
CREATE TRIGGER trg_scene_delete_media_redownload AFTER DELETE ON scene
BEGIN DELETE FROM media_redownload WHERE owner_type = 'scene' AND owner_id = OLD.id; END;

-- One row per imported project: where it came from and the backup taken first.
CREATE TABLE flowkit_import (
    id          INTEGER PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    source_db   TEXT NOT NULL,
    backup_path TEXT NOT NULL,
    summary     TEXT NOT NULL,  -- JSON counts and warnings
    imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_flowkit_import_project ON flowkit_import(project_id);
