# Secretariat booking pilot: inactive staged installation plan

This is a preparation for an isolated, synthetic database rehearsal, not an
installer, deployment instruction, authorization to alter a real target, or
evidence that the stage was applied. The pilot has no active grant, session,
provider effect, or customer recipient. The current staged checks intentionally
deny and their runtime EXECUTE privileges are revoked. Preserve both limits.

**Known target blocker:** The coordinator's current read-only production
catalog check found that the existing Booking function owner has `BYPASSRLS`.
That owner does not satisfy this stage's required no-BYPASS role check, so
the two-owner sequence below cannot be applied there as written. A separate
owner transfer or no-BYPASS execution arrangement, including preservation of
the existing function's complete rights and behavior, has not been designed or
approved. Do not change any live owner to make this stage pass.

Use the existing protected operator and the transaction/lease pattern in
`website-sales-service-identity-cutover.md` and `studio-followup-service.md`.
The local fixture `scripts/lib/studio-followup-profile-fixture.ts` illustrates
that pattern; its synthetic owner and role names do not prove a real target's
owner, role edges or rights. Do not copy fixture credentials or business data.

## Bind and inspect before a rehearsal

1. Pin the reviewed commit and exact bytes of
   `migrations/staged/studio_secretariat_booking_pilot.sql`, the existing
   booking function and the prerequisite Studio stages. Check the actual
   isolated target, migration ledger and a verified recovery point. Do not
   replay an already installed stage. A partial or unknown installation stays
   held for reconciliation.
2. Read the actual owners and ACLs for `public`,
   `booking_channel_upstream_allowed(uuid)`, `crm_studio_service_principals`,
   `crm_studio_source_grants`, `booking_calendar_connections`,
   `booking_publication_assignments` and `booking_channel_sessions`. Record
   membership edges including grantor and ADMIN/INHERIT/SET, effective schema
   and column privileges, function owner/definition/security attributes/ACL,
   FORCE-RLS and applicable policies. Capture only catalog metadata, never
   credentials, contact details, mailbox data or raw booking records.
   Include effective `public` schema USAGE, EXECUTE on the exact helper
   functions used by the stage (including `digest`, `booking_actor_allowed`
   and the Studio source matcher), and the RLS and lock permissions needed by
   the intended closed checks. Missing privileges remain a blocker; do not
   silently expand the staged role to make a check appear successful.
3. Identify the existing non-login, non-inheriting Booking function owner and
   the original Studio metadata owner from this target. The stage must execute
   as the actual Booking function owner and enforces its own role, definition,
   search-path and ACL preconditions. If either owner, a prerequisite, the
   grantor, the protected operator's authority or the target differs from the
   reviewed two-owner plan, stop; do not adopt a similarly named role.
4. Compute the exact missing privileges from the baseline. Creating the
   staged tables requires REFERENCES on the two Studio `id` columns and on the
   exact referenced Booking columns: `(workspace_id,user_id,id)` for calendar
   connections, `(workspace_id,organizer_id,id)` for assignments, and `id` for
   sessions. Ownership or existing grants may already provide these. Do not
   assume a whole-table grant is needed or revoke a pre-existing edge. If a
   different third owner must grant a privilege, hold the plan for review.

## One bounded transaction, only after qualification

An authorized operator uses the existing direct, transaction-capable protected
database path and finite exclusive slot. Bound the exact lock, statement and
idle-transaction timeouts and the effect/cleanup deadline before starting. On
one connection, capture the baseline, start one transaction, and use only the
original, verified grantors to establish the minimal temporary SET, public
schema CREATE and missing column REFERENCES capabilities. Use SET without
ADMIN or INHERIT. Preserve pre-existing privileges and membership options.

Set the local role to the verified Booking function owner and apply the exact
pinned stage once. Reset the role. Using the same original grantors, remove only
capabilities added by this attempt, before commit. Compare actual role edges,
grantors, schema/column ACLs and original protected objects with the baseline;
check that the new objects have forced RLS and the pilot checks remain deny-only.
Compare complete ACLs and effective rights for every newly created table and
function against the reviewed allowlist, including PUBLIC, both runtime roles,
object owners, inherited/default-ACL grantees, and BYPASSRLS effects. Revoking
only the roles named in the stage does not prove that no other role has access.
Verify that the replacement of the existing booking authorizer retained its owner,
security attributes and ACL, with only the reviewed inactive pilot branch added.

Commit only if the stage and every applicable readback succeed before the
deadline. Any failure or uncertain result requires rollback and catalog/ledger
reconciliation; never infer a successful cleanup from a lost acknowledgement.
No business-authorization grant, pilot session, credential, provider call or
scheduler activation is part of this operation; only the temporary technical
rights described above may be granted and restored. A committed additive schema
is retained across code rollback; do not remove historic records or downgrade protective
boundaries.

## Evidence still required

Before any real application, prove the exact two-owner and grantor arrangement,
minimal temporary REFERENCES feasibility and revocation without changing the
baseline, all original ACL/RLS/owner preservation, forced denial of the pilot,
and unchanged existing booking behavior in the existing isolated PostgreSQL
fixture. Record actual SQL execution, cleanup and results for that exact revision
and environment; static inspection alone is not that evidence. Exact-revision
independent review, applicable CI, branch protection and target-specific release
gates remain separate. Provider-side effect fencing, authenticated operator
decision, session issuance and current booking rights are not supplied here.
