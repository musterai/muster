-- Short-lived upload and download links for agents, which cannot send a file
-- through an MCP call (src/services/attachments/attachment-link.service.ts).
-- Only the hash of a link's token is stored.
CREATE TABLE attachment_link (
  token_hash    TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('upload', 'download')),
  -- For an upload this is the id the file will get, so no foreign key.
  attachment_id TEXT NOT NULL,
  workspace_id  TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  -- Set for uploads only.
  project_id    TEXT REFERENCES project(id) ON DELETE CASCADE,
  uploader_id   TEXT REFERENCES principal(id) ON DELETE CASCADE,
  filename      TEXT,
  expires_at    TEXT NOT NULL
);

CREATE INDEX idx_attachment_link_expires_at ON attachment_link(expires_at);
