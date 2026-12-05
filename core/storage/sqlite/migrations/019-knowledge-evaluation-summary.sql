-- Derived summaries keep history pagination independent of full result snapshots.
ALTER TABLE knowledge_evaluation_runs ADD COLUMN summary_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(summary_json));
CREATE INDEX knowledge_evaluation_runs_created ON knowledge_evaluation_runs(created_at DESC, id DESC);
