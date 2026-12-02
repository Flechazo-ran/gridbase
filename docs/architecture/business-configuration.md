# Business configuration Business Configuration Architecture

## Scope and Boundary

Business configuration configures a real workflow on the accepted generic platform. It does not introduce a Workflow Engine, a business SQL schema, Legacy migration or startup-time provisioning.

```text
business manifest / business API / business UI
                  |
                  v
TablesService + FieldsService + ViewsService
RecordsService + PermissionService
                  |
                  v
generic metadata tables + records + record_relations + audit_logs
```

The isolated API module is `apps/api/src/modules/business/customer-contract-standard`. The isolated web route is `apps/web/src/app/business/customer-contract-standard`. Generic modules never import either layer.

## Manifest Apply and Verify

The manifest workspace package contains names, Field specs, View definitions, Formula builders, Relation and Rollup definitions. IDs are runtime inputs to `buildManifest`; Formula expressions use actual Field UUIDs.

Apply is an explicit CLI or administrator API action. It calls generic metadata services and never inserts metadata with SQL. On an empty target it creates exactly two Tables, reuses each generic default Field as the required primary Field, then creates base Fields, ID-dependent Formula/Relation/Rollup Fields and Views. The generic default `全部记录` View is preserved.

If a target object already exists, Apply first verifies the whole configuration. A matching configuration returns a no-op PASS. An incomplete or incompatible same-name configuration returns `BUSINESS_CONFIGURATION_CONFLICT`; Apply does not delete, rename or repair drift. Startup only registers the module and never calls Apply.

Verify is read-only. It checks unique active target Tables, primary Fields, Field type/required/readonly/unique/config, dynamic Formula dependencies, Relation target/multiplicity, Rollup dependencies, full View definitions, forbidden legacy Fields and forbidden mirror/standard Tables. Drift returns FAIL differences, and workflow endpoints convert it to `BUSINESS_CONFIGURATION_INVALID`.

## Business Transactions

Preview is read-only. Commit uses one interactive PostgreSQL transaction. A signed 64-bit advisory key derived from participation Table ID plus normalized standard serializes competing batches for the same standard. After acquiring it, the service reloads active participation keys and active contracts, builds the exact-match map and invokes the generic `RecordsService.batchWrite` with the same transaction client.

`RecordsService.batchWrite` retains its original self-managed transaction by default. The optional generic transaction context only lets an authorized higher-level workflow compose existing validation, optimistic versioning, Relation replacement and Audit writes atomically; it contains no business names or rules.

Rematch loads the selected/standard-scoped active participants and active contracts in bounded source queries, builds one contract map and submits versioned batch updates. It changes only the Relation Field. There is no `RecordsService.create()` hook and no automatic scan when a contract is created.

## Security

All routes use Session authentication and the password-changed guard. Apply adds the administrator guard. Workflow routes resolve Table/Field IDs only through verified server configuration and reject client-controlled target metadata IDs.

Central permission requirements are participation `edit` plus contract `view`. DTO validation limits standard names to 500 characters, pasted text to 50,000 characters, one batch to 500 parsed participants and selected Rematch records to 1,000.

Only active Records participate in duplicate checks or matching. Exact normalization is NFKC, whitespace normalization and Latin case folding. No fuzzy/AI behavior exists.

## Persistence and Database

Business Tables and Fields are rows in `data_tables`, `data_fields`, `views`, `view_filters`, `view_sorts` and `view_groups`. Business Records remain in `records`; Relations remain in `record_relations`. Formula and Rollup results are read-time materializations.

No Business configuration Prisma migration is required. The 14 generic core tables remain unchanged, and there are no physical customer, contract, standard or participant models.

## Scope Boundary

The manifest and business report define the target for Legacy migration Legacy migration. Legacy migration mapping v2 applies one approved metadata-only preservation revision: optional text fields `合同联系人`, `电话` and `邮箱` are added to `客户合同信息表` and both management View layouts. The two-business-Table model, Generic physical schema and dependency direction remain unchanged. Production deployment and backup/restore remain Production baseline; final E2E and LAN deployment remain LAN deployment.
