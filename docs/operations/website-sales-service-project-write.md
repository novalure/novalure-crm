# Explicit project editing for an existing non-interactive Sales member

Source-only proposal following the six installed service-identity stages. It does
not replace the READ-only provisioner, create a member, register a workload/grant,
provide a key, or authorize research/business effects. PR153 remains unchanged.

## Personal operation and exact identity

The existing internal Owner access section gains a separate form. The actual
personal cookie Owner must choose an existing canonical internal Web Design
project and supply the confirmed service-member UUID. No human account list or
customer-access alias is used. A normal current-session GET precedes every
request; the route requires its expected-actor header, normal MFA/CSRF and fresh
Owner/project checks. The SQL function independently locks that same human
session, member, workspace and exact service-member/purpose tuple.

GET of `/api/settings/access/service-actors/project-permission` returns only the
exact existing permission, immutable service authority, flags and permission
version. Initial version0 is admitted only when the explicit service profile is
still READ-only and has no project-write metadata. An existing unbound edit grant
or inconsistent metadata is a HOLD, not an adopted permission.

An explicit command carries the original permission UUID, target service member,
project, immutable service-authority reference, expected permission version,
selected edit boolean, new authority reference, UUIDv4 idempotency key and
correlation ID. Only `can_edit_deals` and the namespaced
`metadata.websiteSalesServiceProjectWrite` are updated. That metadata contains
contract/version/permission UUID/service authority/decision authority/edit value;
its stored decision must equal the real flag. Unrelated metadata is preserved.
`can_read` stays true. Move, Close and Reopen stay false.

The existing command transaction provides original receipt, audit and event
identity. The permission version is a dedicated nonnegative CAS in the command
payload; it is not mislabelled as the generic strictly-positive resource version.
Version changes and the actual permission update commit together. Historical
receipt replay never executes a setter or re-grants a subsequently revoked flag.

UNKNOWN retains the exact original payload in normal sessionStorage without
auth/session/CSRF values. It blocks both a new permission change and new service
provisioning. Recovery changes only operation to `reconcile`; NOT_FOUND and denial
retain the original. There is no automatic original retry or new UUID pair. A
changed owner/workspace/project context cannot continue the original.

## Existing grants and revocation

Before a false-to-true edit change, the function takes the same registration
advisory lock as the existing registrar. A private, read-only helper owned by the
existing Sales metadata owner rejects every still-unrevoked non-read grant for
the exact delegated actor/project, including disabled/future/expired grants.
Those original grants must be retired through their separately authorized
existing lifecycle first. No grant is revoked, extended, reactivated or inserted
by the permission operation. Existing READ-only grants keep their original scopes.

Revocation only sets edit=false and increments this permission version. It is
allowed for active or suspended service members; it never reactivates a member.
Machine grant locking rechecks the real permission for subsequent effects. An
already executing transaction holding its ordinary permission SHARE lock finishes
before the UPDATE lock can revoke it; lock timeout causes ordinary rollback.
There is no claim of cancelling or undoing an already committed effect.

Pure `workflow/read` still needs only the provisioner's READ permission and its
separate exact read-only machine grant/OIDC/SPKI/resource binding. This proposal
is relevant only for later explicitly authorized Observe/general Reconcile/write
scope; it is not a prerequisite for that first read.

## Three explicit additive stages, no automatic runner

One later independently reviewed outer transaction must capture/compare the
current actual Core/Task/Settings/auth/metadata owner, ACL, policy and creator-edge
profiles, target, original ledger, recovery and budgets first. These source files
are deliberately absent from the automatic numeric migration runner.

1. As the actual original `project_pipeline_permissions` table owner, run
   `website_sales_service_project_write_prepare.sql`. It adds only SELECT of the
   enumerated permission columns, UPDATE of edit+metadata, and SELECT/UPDATE RLS
   policies constrained to canonical internal service-purpose rows with Read and
   no Move/Close/Reopen. Existing owners, FORCE RLS and original policies remain.
2. Under the existing finite CREATE/SET lease for
   `crm_website_sales_metadata_owner`, run
   `website_sales_service_project_write_metadata.sql`. This adds only the private
   no-unretired-write-grant assertion. PUBLIC is revoked; the service-purpose
   owner alone can call it. Original registrar/lock functions and ACLs are retained.
3. Under the existing finite CREATE/SET lease for
   `crm_website_sales_service_identity_owner`, run
   `website_sales_service_project_write_runtime.sql`. Three new fixed-search-path
   functions are added. The internal snapshot helper has no runtime EXECUTE;
   only exact read/set wrappers are executable by `novalure_tenant_app`.
4. RESET ROLE and restore both exact original creator/member/SET edges and schema
   CREATE capabilities before COMMIT. Expected service-purpose function inventory
   becomes the original five plus exactly these three (all three Definer); the
   metadata owner gains exactly its one assertion. No table owner, auth capability,
   password, parent membership or original shared function is changed. Do not
   rerun the old five-function finalize assertion after adding the new functions.

No new role, broad table DML, runtime membership, customer binding or operator
lease is created by the source. Real installation must first qualify the same
restricted roles and updated exact inventories in the existing isolated PG path.
Original installation receipts remain scoped to their old five-function profile.
Unknown COMMIT is reconciled, never followed by a blind second mutation.

## Prepared checks and honest limits

The existing isolated service-actor fixture gains an opt-in installation of the
three exact staged files under its existing two leases. Its ordinary real
cookie/TOTP/CSRF HTTP test adds version0->grant->replay/reconcile->revoke, stale
version, wrong human/tenant, expected-actor, no-CSRF, no machine-row mutation,
unretired-write-grant hold, CAS concurrency and suspended-member revocation.
Existing client tests gain exact payload, UNKNOWN/no-retry and foreign-profile
cases; the existing four-control assertion is scoped to its original creation
form because the second independent form has its own controls.

These are only prepared source cases. No test, installation, target read/write,
App, CI, branch update, merge, or deployment is claimed by this unapplied patch.
Integration needs the ordinary independent scoped review and actual affected
checks, current owner/ACL/recovery/target admission and its own endfinite effect
allocation. Service-address/Owner choices and business authority remain separate.
