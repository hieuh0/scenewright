-- The pairing hint once kept the last refused extension id under this key.
-- The key was renamed (extension.unpaired_seen_ids), and refused ids are no
-- longer suggested once an extension is paired, so the old row is dead data
-- that may still name a hostile extension. Remove it.
DELETE FROM app_state WHERE key = 'extension.refused_id';
