# Website Sales service identity: staged cutover

This is a source and installation plan, not an executed installation or an
authority to register a workload. The service actor is a new, non-interactive
member of the canonical internal workspace. It never adopts an existing human
identity. Provisioning requires the actual personal Owner session, completed MFA,
CSRF, fresh membership and project-write authority. The resulting actor receives
only project read permission; no workload, delegation, key or business record is
created by the personal provisioning endpoint.

## Qualification and installation

Use the existing isolated PostgreSQL fixture and protected installation path.
Do not change the original 202–210 migration bytes or their ledger checksums.
The following additive stages have no internal transaction boundary and are not
selected by the automatic migration runner.

Before installation, bind the final source, actual target, original table and
function owners, role attributes, membership edges (including grantor and
ADMIN/INHERIT/SET), schema/column/function ACLs, FORCE-RLS policies, original
Settings and Task profiles, snapshot and qualified recovery deployment. Inventory
existing Sales workloads/grants without changing their actors or authority.
Acquire the existing exclusive finite database slot, with effect and cleanup
deadlines. Unknown or partial prior installation requires reconciliation.

In one explicit transaction, with a bounded lock/statement timeout:

1. As the verified original auth/member table owner, apply
   `migrations/staged/website_sales_service_identity_schema.sql`.
   This auth-only stage also gives existing auth roles SELECT of the new purpose
   discriminator. Existing human rows retain all their original values.
2. As that original owner, apply
   `migrations/staged/website_sales_service_identity_prepare.sql`.
   It creates the private NOLOGIN/NOINHERIT/NOSUPER/NOBYPASS capability owner and
   only the listed column, scoped-policy and temporary trigger capabilities.
3. Within the established finite CREATE/SET lease, act as
   `crm_website_sales_service_identity_owner` and apply
   `migrations/staged/website_sales_service_identity_runtime.sql`.
4. Reset to the original operator. Within the separately recorded finite
   CREATE/SET lease for the existing `crm_website_sales_metadata_owner`, apply
   `migrations/staged/website_sales_service_identity_lock.sql`, followed by
   `migrations/staged/website_sales_workload_replacement.sql`.
   These preserve the current 210 delegation/resource guards and historical FKs.
5. Reset to the original operator and apply
   `migrations/staged/website_sales_service_identity_finalize.sql`.
   Revoke the exact temporary CREATE/SET/trigger capabilities and restore every
   pre-existing membership edge and grantor. Verify original owners/ACLs, the
   narrow declared additions, five private service functions, fixed search paths,
   runtime EXECUTE boundaries and no runtime membership in the capability owner.
6. Commit only after complete readback. On error, roll back the entire transaction
   and verify the original catalog/profile before considering another attempt.

The additive auth schema must be installed before routing application code that
uses `identity_purpose`. The ordinary auth fixtures apply that exact auth-only
source after the real 056 predecessor; this does not qualify the private stages.
Production routing still requires the normal exact-head review, App, CI and
target gates. A source test is not a production installation receipt.

## Explicit replacement of an existing workload

The immutable workload UUID remains the generation pin. The fixed outer identity,
OIDC contract, signed grant ID and command bytes do not change. Only an explicit
`revoked_at` transition frees the unique identity slot: disabled, expired and
kill-switched rows still reserve it.

The protected registrar accepts an exact predecessor UUID and its original
authority reference. Before replacement it requires a trusted, read-only operator
hook that proves the original sender is quiescent and resolves every original
UNKNOWN operation under its original authority. No request boolean substitutes
for that hook. If the existing original-host/receipt control cannot provide that
proof, replacement remains unavailable; new bindings must not inherit recovery.

The registrar serializes registration, checks the actual predecessor, runs that
original-authority reconciliation, then locks and rechecks its unchanged row. Its
normal revocation, the new UUID and finite grant, and complete tuple/scope readback
share one transaction. Failure rolls all of them back. Exact replay verifies the
already revoked predecessor and original new tuple; it never reactivates it.
Old actors, grants, events, receipts and FK endpoints remain unchanged.

## Operation and recovery boundaries

### Personal Owner entry in the existing access settings

The Customer access / Users and roles area contains a four-field Sales service
account form: an existing internal Web Design project, a new service address,
display name and explicit authority reference. It is rendered only for the
actual `sessionRole=owner`, the canonical internal workspace and existing
`crm:write` / `settings:manage` permissions. An Admin or a navigation profile
does not gain Owner authority from this entry.

The client uses the existing same-origin `csrfFetch` and the unchanged
`/api/settings/access/service-actors` endpoint. Before each requested operation,
the normal session GET must still identify the same personal Cookie Owner and
workspace. The server independently rechecks active human credentials, persisted
MFA, current membership and exact project write authority.
The new UI also sends its original actor ID in `X-Novalure-Expected-Actor` on
both Provision and Reconcile. The route rejects a present invalid or different
pin before calling the provisioner, including a different otherwise valid Owner
cookie arriving between the session read and CSRF/dispatch. The header grants
no authority. Existing clients without it retain their existing contract and
all original guards; this does not add atomic actor binding to those clients.

Each submitted attempt receives one UUIDv4 idempotency/correlation pair and a
fixed original payload, saved before dispatch in tab-scoped recovery storage.
Only the non-credential request fields and actor/workspace/context references
are stored: no cookies, CSRF values, passwords or authentication responses.
An unknown outcome disables a new submission. The explicit Reconcile button
uses the original endpoint, fields and metadata, changing only `operation`.
`NOT_FOUND`, a denied read or an invalid reply retains the original; no automatic
retry or replacement is offered. A different actor, workspace or surrounding
project context cannot continue it. Return to the original authorized context
before reconciliation. Damaged recovery remains blocked.

This entry does not supply real operator inputs, register a workload or grant,
or establish a usable Owner session. Publishing its source and performing any
real provisioning remain separate, target-bound release and operator steps.

No target email, actor, project, company, public key or real authority is supplied
by this source. Later provisioning uses explicit verified operator inputs and the
existing protected endpoint. A separate, scoped registration is still necessary
for any workload or delegation. Research, outreach, payment and other effects do
not follow from service membership.

Keep the current immutable production deployment as the code recovery target.
Reverting application code must retain the purpose/credential/immutable-binding
guards and historical rows. Do not drop the additive schema or restore global
identity uniqueness after a successor has been registered. Any schema recovery
then needs an explicit inventory and original-preserving plan; no destructive
down migration or history deletion is part of this change.
