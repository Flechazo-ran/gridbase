CREATE UNIQUE INDEX IF NOT EXISTS "record_relations_active_edge_key"
ON "record_relations" ("source_record_id", "source_field_id", "target_record_id")
WHERE "deleted_at" IS NULL;
