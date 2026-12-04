# Project-bound Studio follow-up

This is the additive source contract on PR157. It is not evidence that the new
schema, account, registry, secrets or effect have been installed in production.
The earlier H42 SOURCE/negative tests remain valid for their unchanged paths;
the new service/effect requires its own isolated PostgreSQL evidence and final
required CI/App review before a separately coordinated release.

## Receiver and immutable original

The existing `POST /api/integrations/evelyn/website-sales` discriminates the new
`request.command.contractVersion = crm-studio-followup-v1` before the existing
Company-based Studio parser. Other Sales contracts keep their original guards.
Only this deployment's own immutable production Vercel origin is accepted.

`read` carries the original six fields: `operationId`, `revision`, `payloadHash`,
`leadId`, `submissionId`, `acceptedAt`. Its execution frame contains only
`sourceGrantId` and a transport `correlationId`. It can read the original brief
and current Lead version before an A1 publication exists. It creates no Task.

`execute` and `reconcile` additionally carry `expectedLeadVersion` and bounded
`qualification` (`outcome`, `summary`, `missingInformation`). The only outcomes
are `needs_information` and `sufficient_for_internal_follow_up`. Missing fields
must actually be empty in the accepted original brief. A summary is an internal
qualification reviewed by the independent issuer; it is not proof of consent,
interest, a customer status, or authority to contact anyone.

No caller-selected workspace, project, Form, contact, Company, Location, Deal,
Task recipient or task title is accepted. Those relationships are derived from
the accepted transfer, original submission and locked Lead. The canonical Studio
project retains its REAL_ESTATE_GROWTH division and a new contact may retain its
NULL organization. The Ireland research/Deal path is unchanged.

The protected function validates the exact stored original snapshot bytes and
accepted SOURCE tuple. A synthetic flag alone cannot open the test exception:
the durable verified Owner ingress proof and current one-case SOURCE admission
remain mandatory. The ordinary website must use the existing V2 enquiry
reserve/status/finalize protocol. The older `website-sales-lead-v1` receipt is
not a V2 proof and must not be relabelled or replayed into a second Lead.

## Authentication and narrow authority

Existing production OIDC trust is reused unchanged. The separate
`EVELYN_STUDIO_INTAKE_INTERNAL_IDENTITY` resolves through protected Studio
principal/delegation tables. The Core/P1 identity, actor and grants are untouched.
The only new business scopes are `crm.studio.source.read`,
`crm.studio.intake.confirm` and `crm.studio.followup.task`.

The account has the existing noninteractive service identity purpose, a fixed
service-project binding, `agent / project_sales_member`, disabled credentials,
no password/MFA and project READ only. Purpose guards reject human login/reset,
member promotion, reparenting and generic pipeline edit/move/close/reopen rights.
The existing personal Owner Settings form infers the closed Studio profile from
the exact selected project and retains cookie/MFA/CSRF/expected-actor checks.

No internal capability or generic `crm_project_access` exception is added.
Read, effect and recovery keys have distinct receiver-enforced authority classes:
`STUDIO_READ` has read/confirm scopes only; `A1_HOST` has confirm plus task and
may execute; `A1_RECOVERY` has confirm only and may reconcile receipts. Reusing
one signing key across authority classes is rejected. A Recovery key cannot
sign a business execute at either the Node verifier or protected SQL boundary.

Only the protected Studio purpose function can qualify this original Lead and
create its one internal Task. Original-owner stages add scoped metadata-owner
ACLs/RLS; original object owners and tenant runtime role memberships stay intact.
Registry/operator installation and real Owner provisioning are separate effects.

The Ed25519 delegation binds the entire exact transport envelope, including
current SOURCE and A1 references. Each transport has a bounded timestamp and
one-use nonce. Current principal, purpose membership, project/Form, receiver,
delegation and SOURCE authority are checked again after lock waits. Effect and
SOURCE delegations may use different keys; both actual delegation rows are held
through the transaction so revocation has a defined commit order.

## Existing A1 trust boundary

The business command's locale-canonical JSON bytes define `commandDigest` and
the existing A1 action's `artifactDigest`. They exclude later publication,
decision, delegation, signature and nonce values. Those current references sit
in `execution.a1`; they are not bearer authority or a new approval token.

The registered `A1_HOST` effect signer and separate `A1_RECOVERY` signer belong
exclusively to their existing held native gateway contexts. The real
`lock_a1_native_effect_call` callback verifies
the current issuer decision, claim, target, artifact and CRM fence before signer
resolution and immediately before POST, with real locks held over the network
operation. The source/model cannot access a free signing port. CRM verifies the
registered key, production OIDC, immutable receiver and narrow current grant.
CRM-only fixtures do not prove the actual Evelyn gateway/fence composition.

## Atomicity, replay and UNKNOWN

The server derives one semantic UUID from its domain, canonical workspace and
original operation. Execute and reconcile take the same advisory transaction
lock before receipt lookup. Caller keys, transport nonces, grant/key rotation
and fresh A1 references cannot select a second effect.

Fresh authority comes first. A matching immutable command receipt then wins over
a stale expected Lead version; different business bytes conflict. A new effect
locks the original submission/Lead relationships, performs explicit Lead-version
CAS, creates exactly one internal Task (or verifies/reuses the original intake
Task), and appends the existing immutable receipt/audit/domain event atomically.
Task ownership comes from the original Lead assignment, never the service actor.
Trusted synthetic lineage stays on Task metadata permanently, independent of
the admission expiry, so ordinary SLA/task/digest selectors exclude it.

The response receipt contains canonical scope, original tuple, receipt ID,
business command digest, resulting Lead version and `nextTaskId`. Its audit ID
is the original commit audit, unchanged on replay; transport attempts have their
separate nonce/event ledger. Unknown commit responses only reconcile the same
original business bytes under fresh authority. `NOT_FOUND` is not proof that an
earlier unobserved send can be retried automatically. Only a verified Task receipt
may release Evelyn's separately deduplicated marked private completion message.

## Installation and release boundaries

The four earlier SOURCE stages are prerequisites, not instructions to replay
installed SQL. In one reviewed finite operator transaction: new service prepare
and follow-up prepare run as original owner; service identity runtime under the
existing identity-purpose owner; service registry and follow-up effect under the
existing Sales metadata owner; service finalize as original owner; the operator
removes its temporary SET/CREATE edges and verifies the original profile.
All six new stage definitions are passive: no role creation, account seed,
registry activation, customer data, secret, compute or provider mutation.

`CRM_STUDIO_SOURCE_PRINCIPAL_KIND=STUDIO_SERVICE` is an explicit server-owned
SOURCE realm cutover; default `CORE_LEGACY` retains the earlier behavior.
`CRM_STUDIO_FOLLOWUP_ENABLED` remains default off. Real registry/keys/Owner
provisioning/receiver pins, recovery and serial target slots must be bound before
activation. Existing native required CI, genuine App review, protected merge,
one protected stage and final receiver checks still apply.
