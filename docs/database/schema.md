# Core schema Database Schema

## Runtime Baseline

- PostgreSQL: `18.3` (`postgres:18.3-bookworm`)
- PostgreSQL image digest used during verification: `sha256:80630f83606d8db77d30b3851b16a9f78be2d0d4dda6f7b82a1fdca5ebe3acba`
- Prisma CLI / Client / PostgreSQL adapter: `7.9.1`
- Node.js verified: `22.23.2`
- Development database: `internal_multitable`
- Default host port: `5432` (override with `POSTGRES_PORT` when occupied)

The root `.env` is the canonical local environment file and is ignored by Git. Prisma 7 loads it through `apps/api/prisma.config.ts`; the NestJS entry point loads the same file. No environment file is copied into an application directory.

Required development variables:

| Variable | Purpose |
|---|---|
| `POSTGRES_HOST` | Host used by local tools |
| `POSTGRES_PORT` | Published Docker port |
| `POSTGRES_DB` | Development database name |
| `POSTGRES_USER` | Development database role |
| `POSTGRES_PASSWORD` | Non-production local password |
| `DATABASE_URL` | Canonical Prisma/PostgreSQL connection URL |

Start and verify the database:

```bash
pnpm db:up
pnpm db:validate
pnpm db:generate
pnpm db:migrate
pnpm db:verify
```

`pnpm db:down` stops and removes the Compose container and network but deliberately does not pass `-v`; the `internal_multitable_postgres_data` volume remains intact.

## Core Tables

| Table | Role |
|---|---|
| `users` | Login identity metadata prepared for Authentication |
| `table_permissions` | Per-user, per-table permission metadata |
| `data_tables` | User-configurable table definitions |
| `data_fields` | Dynamic field definitions and JSONB config |
| `field_options` | Ordered options for select fields |
| `records` | Dynamic record values in JSONB with optimistic-lock version |
| `record_relations` | Normalized record-to-record relation edges |
| `views` | Grid view metadata and JSONB layout config |
| `view_filters` | Persisted filter clauses |
| `view_sorts` | Persisted sort clauses |
| `view_groups` | Persisted group clauses |
| `attachments` | Attachment metadata only |
| `record_attachments` | Normalized record/field/attachment links |
| `audit_logs` | Append-only operation history with entity snapshots |

```mermaid
erDiagram
  users ||--o{ table_permissions : receives
  users ||--o{ data_tables : creates
  users o|--o{ records : creates_or_updates
  users o|--o{ views : creates
  users o|--o{ attachments : uploads
  data_tables ||--o{ table_permissions : scopes
  data_tables ||--o{ data_fields : defines
  data_tables o|--o| data_fields : primary_field
  data_tables ||--o{ records : contains
  data_tables ||--o{ views : presents
  data_fields ||--o{ field_options : offers
  data_fields ||--o{ record_relations : source_field
  records ||--o{ record_relations : source_record
  records ||--o{ record_relations : target_record
  views ||--o{ view_filters : filters
  views ||--o{ view_sorts : sorts
  views ||--o{ view_groups : groups
  data_fields ||--o{ view_filters : filters_by
  data_fields ||--o{ view_sorts : sorts_by
  data_fields ||--o{ view_groups : groups_by
  records ||--o{ record_attachments : owns
  data_fields ||--o{ record_attachments : attachment_field
  attachments ||--o{ record_attachments : linked_by
```

`audit_logs.user_id`, `table_id`, and `record_id` intentionally have no ER foreign-key edges.

## Storage Principles

### UUID

All core entity IDs use PostgreSQL UUID columns with database-side `gen_random_uuid()` defaults. `audit_logs.id` is the sole exception and uses `BIGSERIAL` for append-heavy history. The migration creates `pgcrypto` with `CREATE EXTENSION IF NOT EXISTS`, so a clean database does not require an administrator to prepare UUID support manually.

### JSONB

Dynamic field values live in `records.data`, keyed by field UUID rather than display name. Relation values and attachment values do not live in that object; they are normalized into `record_relations` and `record_attachments`. Field and view configuration use `data_fields.config` and `views.config`. Database CHECK constraints require these columns, `records.data`, and `audit_logs.metadata` to contain JSON objects.

Formula, Lookup, and Rollup are represented only by field type plus JSONB config in Core schema. No calculation engine, cache, or stored result is implemented.

### Relations

`record_relations` is an independent ordered edge table. Its active partial unique index prevents duplicate `(source_record_id, source_field_id, target_record_id)` edges while permitting a soft-deleted edge to be recreated. Source and target traversal each have active partial indexes.

PostgreSQL foreign keys prove only that the target is a record. They cannot prove that `target_record.table_id` equals the relation field's `config.targetTableId`; the future `RelationService` must enforce that rule transactionally.

### Soft Delete

Primary metadata and record tables use nullable `deleted_at`. Case-insensitive uniqueness is enforced only for active rows by partial expression indexes. This permits a soft-deleted username, table name, field name, option label, view name, or relation edge to be reused without hard deletion. `audit_logs` has no `deleted_at` because audit history is append-only.

### Record Version

`records.version` is `BIGINT NOT NULL DEFAULT 1` with a `version >= 1` CHECK. Future Record writes must compare the submitted version in the update predicate and increment it atomically. The concurrency behavior and HTTP 409 mapping belong to Records, not Core schema.

### Audit Independence

`audit_logs.user_id`, `table_id`, and `record_id` are UUID snapshots without foreign keys. Historical rows therefore survive physical removal of referenced entities. `metadata` is reserved for stable snapshots such as a table name or record display value. Core schema does not implement `AuditService`.

## PostgreSQL-managed Features

The migration is the database source of truth for features Prisma schema cannot fully express:

- `pgcrypto` and `pg_trgm` extensions
- partial and expression unique indexes using `LOWER(...) WHERE deleted_at IS NULL`
- active-record and active-relation partial indexes
- the `records.data::text` GIN trigram expression index
- allowed-value and JSON-object CHECK constraints
- the `set_updated_at()` function and row triggers

The standard JSONB GIN index `records_data_gin_idx` is represented in both Prisma schema and migration. This keeps Prisma's schema diff empty. The expression and partial indexes remain migration-managed because Prisma 7.9.1 cannot express them completely.

`set_updated_at()` runs before update on `users`, `table_permissions`, `data_tables`, `data_fields`, `records`, and `views`. Prisma fields deliberately do not use `@updatedAt`; the database owns timestamp semantics for Prisma and native SQL alike.

Important partial indexes:

- `users_active_username_lower_uidx`
- `data_tables_active_name_lower_uidx`
- `data_fields_active_table_name_lower_uidx`
- `field_options_active_field_label_lower_uidx`
- `views_active_table_name_lower_uidx`
- `records_active_table_created_at_idx`
- `record_relations_active_identity_uidx`
- `record_relations_active_source_idx`
- `record_relations_active_target_idx`

Search indexes:

- `records_data_gin_idx`: JSONB containment/path operations
- `records_data_trgm_idx`: generic text search over `records.data::text`

## Service-layer Invariants Reserved for Future Work

The database intentionally leaves these cross-row or dynamic invariants to future services:

- `data_tables.primary_field_id` must reference a field belonging to the same table. The future Table/Field Service will enforce it transactionally.
- A relation target record must belong to the target table declared in the relation field config. The future `RelationService` will enforce it.
- `data_fields.unique_value` is metadata only. The future Field/Record Service will enforce dynamic uniqueness with a transaction, a field/table-scoped PostgreSQL advisory lock, and an existence check. Field-specific expression unique indexes may be added later for proven performance needs.

No service implementation for these rules exists in Core schema.

## Migration and Rebuild

Formal schema changes follow:

```text
schema.prisma -> reviewed migration.sql -> migrate deploy
```

`prisma db push` is not a formal schema path. The initial migration is `20260807083216_core_schema_core_schema`.

The Core schema clean-rebuild acceptance used the disposable database `internal_multitable_core_schema_rebuild`:

```text
CREATE empty disposable database
-> pnpm db:deploy with its DATABASE_URL
-> pnpm --filter @internal-multitable/api db:verify
-> DROP disposable database
```

The development database and its named volume were not cleared. A second `pnpm db:deploy` against the already-migrated development database reports no pending migrations.

## Scope Boundary

Core schema provides PostgreSQL, Prisma, migrations, schema constraints, connection lifecycle, seed infrastructure, and database verification only. Authentication owns authentication behavior, password hashing, login/logout/change-password flows, sessions, and initial administrator behavior. Permissions, table/field APIs, Record CRUD, Relation behavior, views, calculations, files, audit UI/business behavior, trash, and private-data migration belong to their respective components.
