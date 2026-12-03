# Studio SOURCE and canonical qualification: bounded integration contract

Status: local source preparation only. Production SOURCE/issuer objects and the
five required registered references are not established. This document grants no
authority and records no completed end-to-end implementation or activation.

## Baseline and responsibilities

- CRM baseline: main `c36659cb130e2a1a78af9691f52d303b7727d8be`, tree
  `208030621f1e95eacdb39e2cada68b01bae27965`. The completed task-agenda release
  remains unchanged.
- The existing CRM writer integrates CRM source. The existing #314 owner alone
  integrates the Evelyn A1 counterpart. The main coordinator owns the shared
  candidate and acceptance record.
- Historical CRM `63fe295f22b0d125039332b0276d127153c4ce20` supplies selected
  SOURCE and Studio-transfer components. It is not the current release base.
  Its unrelated runtime, authorization, workflow and QA changes are not imported.

## Existing behavior to preserve

The signed public Studio intake already persists one canonical Lead and original
submission. Operation ID, revision, payload hash and original snapshot protect
reserve/finalize/status replay. Finalize does not itself create a Task, Deal or
customer communication. Existing contacts and consents remain protected.

"Lead-only" here means preserving that original Lead. A later canonical
qualification may reuse its existing Deal or create the single Deal required by
the existing Sales path. It must not duplicate either Lead or Deal on replay.
There is no new null-Deal workflow or nullable research-resource requirement.

The existing Website Sales receiver and protected Registrar remain in use.
Normal research qualification keeps its READY-evidence, project, resource,
version and authority checks. No Company, Location, Observation or evidence is
invented to make a Studio case pass those checks.

## SOURCE contract and current gaps

The historical `POST /api/integrations/evelyn/studio/source` uses the existing
production machine identity, exact receiver revision/deployment, current saved
SOURCE grant, expiry/revocation and a sealed cursor. The page request remains
`{ cursor: null | string, limit: integer }` with the existing limit of 1–25.
The ordinary accepted-transfer projection is:

```ts
{
  state: "accepted";
  operationId: string;
  revision: number;
  payloadHash: string;
  workspaceId: string;
  crmProjectId: string;
  leadId: string;
  submissionId: string;
  acceptedAt: string;
  syntheticTest: false;
}
```

Production starts from an immutable activation boundary. Cursor absence is not
permission to reset it to null. The historical sequence only covers later
reserved-to-accepted transitions; an already accepted original is not silently
backfilled, replaced by a new operation or moved across the activation boundary.
The actual state of the intended original must be established before activation.

Current main lacks the reader, route, SOURCE registry and exact Studio transfer
binding. Historical preview targets and ownership assumptions are not proof for
the current production schema. Any eventual staged installer must preserve the
actual original table owners and runtime ACLs, using the existing finite
operator/metadata-owner procedure rather than transferring existing tables.

## One marked owner-acceptance case

The normal source excludes synthetic transfers. A synthetic flag, TEST text,
fixture row, public snapshot or confirmation timestamp is never authorization.

A SOURCE grant with the existing all-or-none Owner-Test tuple is restricted to
that exact synthetic original and its current stored proof. It cannot list or
match normal live receipts, including after the Owner-Test admission expires.
Only an unpinned grant retains the normal live-receipt path. This restriction is
enforced by both SOURCE candidate selection and the transfer matcher; no caller
flag selects or widens the grant. The existing tuple, receiver, expiry and
revocation checks remain in force.

The existing intake checks the full-body signature, fresh timestamp and the
additional Owner-Test HMAC. Current persistence keeps the original transfer but
does not keep a distinct verified Owner-Test attestation. The narrow extension
must persist the successful server verification without rewriting snapshot text.
It should reuse the existing transfer/audit mechanism; it is not a new approval
or issuer platform and cannot replace the existing #039 effect authority.

The acceptance subject must bind the entire original transfer and current
SOURCE grant: operation ID, revision, payload hash, Workspace, Project, Form,
Lead, Submission and accepted timestamp. Its proof identifies the stored
verification, existing authority reference, verified time and finite expiry.
Missing, revoked, stale, future-dated or mismatching proof fails closed.

The same case must be checked by intake persistence, SOURCE selection/output,
the exact transfer matcher and the existing Evelyn event/promotion path.
The existing SOURCE page remains unchanged. On the same POST route, the strict
read-only lookup request is `{ operation: "owner_test_proof", subject }`, with
exact subject keys `operationId`, `revision`, `payloadHash`, `workspaceId`,
`crmProjectId`, `formId`, `leadId`, `submissionId`, `acceptedAt`, `sourceGrantId`.
All identifiers are expected pins within the authenticated saved grant. They do
not choose another tenant, form, project, operation or receiver.

Success is `{ proof, sourceGrantId, receiverRevision, receiverDeploymentId }`.
The proof contains those ten subject keys plus `proofId`,
`status: "VERIFIED_ACTIVE"`, `authorityReference`, `verifiedAtMs`, `expiresAtMs`.
The existing Evelyn port checks the envelope pins and receives only `proof`.
Unknown/foreign/revoked/expired proof or grant is denied, never a successful null.
Disabled/missing-schema state is unavailable; malformed requests are invalid.
No proof field or header supplied by an ordinary caller can attest itself.

The stored ingress verification uses the existing full-body signature and
`x-studio-synthetic-test-proof`, with the existing signing secret and domain.
No additional key or authentication header is introduced. `checkedAtMs` is the
actual ingress check time; `verifiedAtMs` is the actual DB attestation time at
or after the millisecond-canonical accepted timestamp. `ingressExpiresAtMs`
records the original HMAC freshness boundary, checked during first acceptance.
An accepted proof is not invalidated when that historical ingress window ends.
The wire `expiresAtMs` instead comes from the current saved SOURCE grant and its
exact one-operation Owner-Test admission. Replay changes none of these facts.

The accepted synthetic case remains `syntheticTest: true` and its original
submission remains `mode: "test"`. All other synthetic transfers remain
excluded. Expiry and current grant/authority are checked inside the actual
effect transaction, including immediately before commit. Proof verification
alone grants neither qualification nor message-delivery rights.

## Qualification, replay and notification containment

The Studio command binds the accepted transfer's canonical Contact, Lead and
original Deal. Execute and reconcile use the existing signed Sales contract,
current project rights and exact SOURCE transfer checks. They do not select a
different Lead by a broad Contact/source search.

One canonical Qualify command creates its internal follow-up Task in the same
transaction and stores `nextTaskId` in the original receipt. There is no second
`Task.Create`. Repeated or commit-unknown delivery preserves the original body,
correlation, idempotency key and expected version. Receipt-only reconciliation
does not create an effect and does not override present revocation.

Synthetic lineage is copied from the verified original to derived objects; it
cannot be selected by arbitrary command JSON. The existing new-Lead projection
already excludes the marker. Relevant Task/digest and Teams/Google SLA selectors
must also preserve that exclusion permanently. Expired acceptance must never
turn a test into ordinary production notification input.

Routine successes stay in the leading system under the existing reporting
matrix. The single marked acceptance completion and genuine errors stay
visible. The existing A1 outbox must deduplicate the one permitted private test
message; a completion-notice descriptor alone is not delivery implementation.

## Smallest affected source and tests

1. Select the reader, route and manual SOURCE schema components from the donor,
   adapted to current ownership and the exact marked-case boundary.
2. Extend only `website-sales-machine.ts`, `website-sales-machine-authority.ts`,
   `db/website-sales-inbound-repository.ts` and
   `db/website-sales-ireland-repositories.ts` for verified Studio lineage.
3. Persist the verified Owner-Test attestation in the existing intake mechanism;
   cover its actual route/contract/persistence changes together.
4. Add only necessary workflow lineage metadata. Preserve normal Deal and
   research-resource constraints; any other conditional change needs a concrete
   Studio requirement and independent review.
5. Apply the exact synthetic-lineage exclusions to the existing notification
   selectors and their affected tests. Do not change global cron schedules.
6. Classify any actually referenced new server variables in the existing env
   manifest and add the exact feature-branch NoBuild rule before publication.

Reuse `test:studio-enquiry`, `test:website-sales-core`, the existing SOURCE-reader
test components and the current protected cloud CI. Add the connecting case:
accepted original -> same Lead/Contact -> at most one canonical Deal -> exactly
one internal Task -> identical receipt on replay. Test missing/wrong/stale owner
proof, foreign operation/revision/hash/Lead, other synthetic transfers, missing
or revoked/foreign SOURCE grants, late expiry/revocation, commit uncertainty,
cursor retention and permanent notification exclusion. Keep real ordinary
qualification as the positive control. A connected counterpart test requires
the actual agreed Evelyn source pin, not a copied fixture called production.

The staged SOURCE definition reuses the existing protected Sales metadata owner.
The original owner prepares only the additive transfer columns; the
existing owner installs metadata/functions; the original owner attaches the
sequence trigger and revokes its temporary trigger-creation permission. No
existing table changes owner and no new role is created. A narrow acceptance
trigger persists only immutable receipt metadata in the protected SOURCE
projection; the metadata owner receives no SELECT grant or new RLS policy on
the legacy transfer table. The operator must
still bind actual original ACLs/owners, a finite lease and cleanup before any
future execution; these source definitions are not that production admission.

No local full build, installation, new test platform, public push, live schema,
registry/Workload/Grant, secret/environment write, owner test, customer contact or
paid commitment follows from this source-preparation document.

## Local candidate verification (3 December 2026)

Eighteen affected pure Unit cases passed: fourteen SOURCE format/early-denial
cases, two existing-HMAC/opaque-context cases and two signed-Qualify/context
cases. These use synthetic input and injected verification or a connection-
rejecting sentinel; they are not current production authority or database proof.
The affected source/import-graph no-emit check and changed-TypeScript lint
passed. Generated Next route roots and a full application build were outside
that local probe.

Independent nonauthor reviews covered the notification, intake/persistence,
SOURCE and machine/qualification deltas separately. A direct-SQL NULL-limit
issue and an optional accepted-timestamp issue were fixed and independently
rechecked. No App or whole-release approval follows from these scoped reviews.

The combined `scripts/lib/studio-source-profile-fixture.ts` reuses the existing
isolated service-actor harness, unchanged Settings/Core stages and the four new
Studio stages in that same disposable database. Its catalog/ACL checks preserve
the original profile. Actual results must come from the exact candidate's
`test:studio-enquiry` cloud-CI run; definitions alone are not PG or native proof.

The fixed Studio intake project is canonically `REAL_ESTATE_GROWTH` under
migrations 030/087/094. SOURCE must retain that exact original Project, Lead,
Contact and Submission. The existing Sales grant lock and Company/Pipeline
guards require `WEB_DESIGN`. The current Studio case therefore cannot be a
positive Sales qualification control. Its actual earliest scope denial must
remain explicit, with exactly one original Lead, no Deal and no Task. Neither
the fixture nor product may reclassify the canonical project to make it pass.

A freshly reserved/finalized Studio enquiry also creates a Contact whose
`organization_id` is NULL. That is a separate unfinished association contract;
a preceding project/scope rejection does not prove that the contact guard was
reached. Do not invent a Company, Location or READY observation, or reassign a
contact, to bypass either boundary. Existing separate WEB_DESIGN qualification,
receipt, Task, replay and commit-UNKNOWN evidence stays scoped to that family;
it is not a successful Studio-to-Qualify integration.

The bounded Studio fixture instead checks the real reserve/finalize original,
SOURCE/Owner-proof reads and replay under its unchanged canonical scope, plus
the actual denied Sales boundary and absence of qualification side effects.
Current SOURCE grant/attestation tuple, expiry and revocation remain mandatory.
No stub authenticator, relaxed owner/ACL guard or fake research resource may
replace the missing business composition. Production SOURCE/issuer objects,
five registered references and real effect/checkpoint/outbox composition remain
additional activation dependencies, separate from these source checks.

The isolated SOURCE fixture initializes one synthetic Workload identity under
the existing protected Core metadata owner and reads back its complete identity,
OIDC, actor, workspace and enabled-state pins. It creates no Task anchor and no
Core access grant. The test calls the unchanged database authenticator through
the ordinary read-only tenant transport and requires exactly that principal;
runtime metadata-table reads remain denied by the existing ACL/RLS boundaries.
SOURCE authority comes only from the separate receiver-bound SOURCE grant.

This is fixture initialization, not an identity-only production registrar or
proof of a supported live registration path. Production must separately bind a
legitimate existing Workload or its supported operator registration, plus the
actual SOURCE/issuer authority. No dummy Task or unrelated Task grant can stand
in for that missing activation evidence.
