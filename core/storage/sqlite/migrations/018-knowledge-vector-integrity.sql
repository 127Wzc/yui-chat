-- Recovery allowance is tied to the current document/chunks/model, independently of the task queue.
CREATE TABLE knowledge_vector_checks (
  document_id TEXT PRIMARY KEY REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  missing INTEGER NOT NULL CHECK(missing >= 0),
  recovery_used INTEGER NOT NULL DEFAULT 0 CHECK(recovery_used IN (0, 1)),
  retry_at INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL
) STRICT;

CREATE TABLE knowledge_index_checks (
  knowledge_base_id TEXT PRIMARY KEY REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  base_revision INTEGER NOT NULL DEFAULT -1,
  space_id TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL DEFAULT '',
  inspection_json TEXT NOT NULL DEFAULT '{}',
  last_scan_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) STRICT;
