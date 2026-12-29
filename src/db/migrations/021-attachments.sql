-- Images in cards, comments and documents (src/services/attachments/).
-- The attachment table of 001 was never read or written by any release, so it
-- is replaced rather than altered. Files live on disk; these rows describe
-- them. Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
DROP TABLE attachment;

CREATE TABLE attachment (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  -- Null once the project is gone: the cleanup job still has to find the file.
  project_id         TEXT REFERENCES project(id) ON DELETE SET NULL,
  uploader_id        TEXT REFERENCES principal(id) ON DELETE SET NULL,
  filename           TEXT NOT NULL,
  mime_type          TEXT,
  -- While pending this is the size reserved for the upload.
  size_bytes         INTEGER NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('pending', 'ready')),
  created_at         TEXT NOT NULL,
  unreferenced_since TEXT
);

CREATE INDEX idx_attachment_workspace ON attachment(workspace_id);
CREATE INDEX idx_attachment_project ON attachment(project_id);

-- Where a file is used. Exactly one target per row; each cascades, so every
-- way of deleting a card, comment or document also drops its references.
CREATE TABLE attachment_ref (
  attachment_id       TEXT NOT NULL REFERENCES attachment(id) ON DELETE CASCADE,
  card_id             TEXT REFERENCES card(id) ON DELETE CASCADE,
  comment_id          TEXT REFERENCES comment(id) ON DELETE CASCADE,
  document_version_id TEXT REFERENCES document_version(id) ON DELETE CASCADE,
  CHECK (
    (CASE WHEN card_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN comment_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN document_version_id IS NULL THEN 0 ELSE 1 END) = 1
  )
);

CREATE INDEX idx_attachment_ref_attachment ON attachment_ref(attachment_id);
CREATE INDEX idx_attachment_ref_card ON attachment_ref(card_id);
CREATE INDEX idx_attachment_ref_comment ON attachment_ref(comment_id);
CREATE INDEX idx_attachment_ref_document_version ON attachment_ref(document_version_id);
