# Bounded CRM workspace release

This release brings the existing normal CRM workspace corrections onto the current protected main baseline. Its scope is authorized workspace/project navigation and reload, active-project counts, and atomic workspace settings with current membership/session checks, field compare-and-swap and matching audit. Existing task, contact, lead and property modules remain available through their existing contracts.

The source is extracted from the reviewed `63fe295f22b0d125039332b0276d127153c4ce20` integration candidate. The broad A1 candidate remains parked. No autonomous access endpoint, Studio reader/qualify function, department registration, personal service identity, Preview authority, provider right, or eight-stage autonomous schema is activated by this release. Existing Microsoft pilot and outbound-send settings are not activated or reconfigured.

## Necessary schema dependency

The settings API uses exactly `crm_lock_workspace_setup(uuid,uuid)` and `crm_update_workspace_setup(uuid,uuid,jsonb,jsonb)`. They must exist before routing this application version to production. Production Misty is PostgreSQL 17.12; its current workspace, membership and authentication tables belong to `neondb_owner`, and the autonomous metadata-owner role is absent. The integration candidate's table-owner installer cannot be applied there unchanged.

The bounded installation therefore uses a dedicated `crm_workspace_setup_owner` with NOLOGIN, NOINHERIT and no superuser, BYPASSRLS, database/role creation or replication authority. It receives only the explicitly required setup/authentication metadata column privileges and row-lock prerequisites. No password, token-hash or MFA-secret column is needed. Original table owners, RLS, runtime role memberships and runtime DML grants remain unchanged. The existing application role's six setup-column UPDATE capabilities are preserved, not silently tightened or broadened.

The staged SQL executes transactionally under this already prepared restricted owner, creates two fixed-search-path SECURITY DEFINER functions and grants only the tenant-role EXECUTE capability. The protected operator prepares the finite role/column grants and temporary schema-CREATE/SET lease, restores temporary authority before commit, and proves the final native ACL/owner/RLS state. A missing prerequisite aborts installation. No business rows, fixture markers, audit history or regular migration ledger are rewritten.

## Applicable evidence and release controls

| Production category | Bounded decision |
|---|---|
| Source and quality | Exact extracted source, actual independent delta review, required CI and trusted App check on the final head. Existing 63fe checks retain their original identity. |
| Runtime and target | Exact native Git build and unchanged production project/database bindings; no environment impersonation or protection reduction. |
| Security and scope | Existing current-role/session/MFA/tenant/CAS negatives plus the restricted column-privilege installation profile; original owners, RLS and runtime permissions preserved. |
| Schema and data integrity | Test the standalone functions and role lease against the real PostgreSQL 17-compatible profile before production; capture the current applicable catalog/ACL state and use one atomic installation. |
| Backup and restore | Establish a current database recovery point appropriate to this additive metadata change. Existing restore components may be reused only for their real target/source coverage. No private file content or backup implementation is changed; the separate FULL206-file/OIDC issue is not claimed resolved. |
| Rollback | Preserve the actual c341 deployment/configuration and verify its relevant workspace read/write behavior with the additive functions present. A previous Task-only proof does not establish workspace compatibility. Application rollback may leave the inert restricted functions in place if verified safe; no business/audit deletion. |
| Functional acceptance | Reuse the unchanged workspace navigation/counter components and original 14+2/Task evidence with exact limits. Refresh the affected settings/profile evidence on the final protected build; do not repeat unrelated cases or label old runs as new. |
| Controlled production and monitoring | After actual applicable gates, use normal protected merge/deployment. Verify native revision, required normal CRM health, settings/API behavior and audit without changing productive customer records. Observe the affected errors and retain the real rollback target. |

The existing coordinator owns the single current completion list. Test, Preview and production remain separate results. An isolated browser PASS is not a production PASS. No new general user permission, personal Vercel-token capture, QA platform, database rebuild or complete department acceptance is required by this bounded scope.
