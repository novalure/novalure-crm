# Studio follow-up contract — WIP checkpoint

Status: design/checkpoint only. No new runtime, SQL, registrar, service right,
test implementation or deployment is included in this checkpoint.

Base: CRM PR #157, head `42dadffd05725e2de326ff1243aae36ed3f01f8e`,
tree `ba7e68b82e8a35472f8a11b793fb069a9b46f49d`.
That exact base passed native Quality 47108708347 (attempt 1), Secret
47108708758, the optimized browser/build/integration gates and 180/180 tests in
the Studio entry. Those results are not tests of this new proposed contract.
H1–H3 failure originals remain preserved. The release coordinator owns the
existing shared completion record.

## Authorized boundary

The extension is limited to accepted Studio enquiries in the existing
Novalure Growth / Novalure Eigenakquise project and its original Studio form.
Use the existing canonical constants `websiteSalesWorkspaceId`,
`studioEnquiryCrmProject` and `websiteSalesFormId`; establish their actual current
bindings before any operational step. Preserve the project's REAL_ESTATE_GROWTH
division, the original Lead/Contact/Submission and any NULL company association.

The intended effect is independently confirmed internal Studio qualification
plus exactly one internal sales follow-up Task per accepted original. Missing
information must remain visible. This does not claim a customer, purchasing
interest, externally verified business facts, or readiness for an offer.

Do not reuse or weaken the Ireland research/Company/Location/READY/Deal rules.
Do not repurpose the buyer/investor Qualification model. No customer message,
offer, deal creation, broad department access or account/MFA transfer follows.

## Existing endpoint and proposed wire

Use the existing `POST /api/integrations/evelyn/website-sales` endpoint with a
strict, separate `target: "studio"` branch. Existing targets and their guards
remain unchanged. The new branch is not implemented yet.

Proposed operations:

- `read`: narrowly read the accepted original and current Lead version/facts,
  under the current Studio read delegation and exact SOURCE binding.
- `execute`: independently confirm bounded Studio facts and create the single
  internal Task in the same receipt transaction.
- `reconcile`: read the original receipt under fresh current authority; never
  create or repair a Task.

The immutable business command for execute/reconcile is proposed as:

```ts
{
  contractVersion: "crm-studio-followup-v1";
  original: {
    operationId: string;
    revision: number;
    payloadHash: string;
    leadId: string;
    submissionId: string;
    acceptedAt: string;
  };
  expectedLeadVersion: number;
  qualification: {
    outcome: "needs_information" | "sufficient_for_internal_follow_up";
    summary: string;
    missingInformation: string[];
  };
}
```

The exact bounded vocabulary/length limits and read DTO are still to be frozen
against the existing Studio brief schema and Evelyn caller. This example is not
an executable schema or an authorization decision.

The server derives Workspace, Project, Form, original Contact and permitted
internal Task assignment from the verified original and approved binding.
There is no caller-selected Company, Location, Deal, Contact replacement,
Task owner or recipient. Task text/assignment and the small qualification
projection must be bounded and verified before implementation. Do not silently
promote Lead status or clear missing information.

A separate `request.execution` frame carries current SOURCE grant/reference,
transport trace and the existing A1 execution/claim references. Known #039 names
are `requestId`, `sourceVersion`, `packageDigest`, `actionsDigest`, `decisionId`
and `decisionVersion`; the existing claim adds its tenant/project/mission/task,
attempt/coordinator/lease/registry/revision/reservation/fence binding. Their
exact existing types must come from the A1 owner, not a new approval format.

The existing Ed25519 delegation signs the request hash of the entire envelope.
`commandDigest` binds only the immutable business command. It must not include
its own A1 publication/action digests, a later decision ID, refreshed SOURCE
grant, nonce or signature. Current execution references are authenticated
separately. This avoids a self-referential digest and permits legitimate fresh
transport/authority on original reconciliation.

## Atomicity and replay

Reuse the existing command receipt/audit/transaction primitives. A deterministic
server semantic effect key binds the Studio domain, canonical Workspace and
original Studio operation, independently of caller UUID or current grant.
The full original tuple and business-command digest distinguish conflicting
bytes at that same key. Changed bytes must conflict rather than create a
second Task.

Within one authorized transaction: lock/revalidate the exact original Lead and
version; validate original Contact/Submission/transfer and current authority;
record only bounded internal qualification; create one internal Task; persist
the immutable receipt, Task ID and audit/domain event. A separate Task.Create
HTTP request is not an implementation of this transaction.

Existing `upsertTaskRecord` or Core storage code may only be reused after its
actual transaction nesting and permission behavior are verified. No generic
Core CREATE or project-write permission is implied. Initially reuse immutable
`crm_command_receipts`; a new business/handoff table is not assumed necessary.

The successful receipt must bind original Workspace/Project/Lead/Submission/
operation, `receiptId`, immutable `commandDigest`, `nextTaskId` and resulting
Lead version. A new transport nonce/signature or allowed grant renewal does
not create a second effect. UNKNOWN requires original-command reconciliation
and current authority. The advisory/receipt lock behavior and absence of an
in-flight-commit read race still need direct verification in the implementation.

Synthetic lineage comes only from the verified stored original and current
one-case admission. Preserve the existing permanent notification exclusions
on derived Task/Lead metadata. No client-supplied synthetic flag creates
authority. Only a confirmed Task receipt can allow the single marked private
MISSION_COMPLETED event through Evelyn's existing deduplicated path.

## Independent confirmation is still an explicit integration boundary

Existing A1 #039 reads `read_a1_execution_publication(...)` and persists the
decision through `issue_a1_execution_decision(...)`. The native effect gateway
rechecks `lock_a1_native_effect_call(...)` against the loaded target/artifact
immediately before POST. The A1 decision/claim fields are references, not a
CRM-verifiable issuer bearer token.

The selected integration is the existing fenced A1 EFFECT-host path, not a
new #039 bearer token or decision-callback service. The current #039/#040
issuer, target, artifact and claim checks through
`lock_a1_native_effect_call(...)` must pass, and the real fences must remain
held while signing and POSTing to CRM. The signing port must only be available
inside that verified effect context, never as a freely callable signer for
SOURCE, model output or arbitrary payloads.

CRM verifies production OIDC and its narrowly registered Studio delegation;
the signature binds the complete envelope and separate execution references.
Bare #039 IDs are never authority. Current grant/expiry/revocation is checked
again before commit. The concrete fence lifetime, call chain and signer
custody still require source verification and affected tests; they are not
implemented or qualified by this checkpoint. Missing real fences must fail
closed. Owner-test ingress HMAC and the SOURCE grant do not replace independent
confirmation.

## Dedicated Studio service authority; preserve P1

The live P1 Core Workload, its actor association and grants must not be changed,
relabelled or replaced to create a Studio service. Its caller OIDC trust may
only be reused unchanged where legitimate. A human-classified member is not
thereby a new noninteractive service identity.

The current base SOURCE reader selects the existing Core identity via
`crm_authenticate_autonomous_workload`. The original Core identity has a unique,
fixed identity constraint. A second dedicated Studio identity cannot simply be
inserted into that unchanged Core shape, and no dummy Task/Core access grant
may be used as an identity bootstrap.

The new minimal service binding must instead resolve a genuinely dedicated,
server-bound Studio service principal/workload, exact Project/Form grant,
production OIDC claims, current receiver pins and current revocation. Verify a
suitable existing service principal/registrar first; otherwise define only the
small additive identity-only/project-scoped provisioning seam. This is still
an unresolved source/operational contract, not an already existing endpoint.

New authority is limited to accepted-Studio read, independent confirmation and
one internal follow-up Task. Do not add a workspace-manager product role or
general `can_edit_deals`. A narrowly functional existing project member role or
project-bound Lead/Task function capability needs explicit implementation and
verification. Do not change global `crm_project_access`, Core Task-only,
buyer/deal guards or human login/MFA behavior.

The existing Owner settings/provisioner cannot be assumed to support this
canonical Studio project or the required narrow role without its exact guards
being checked. Actual Owner session/MFA, registration/SET operator path,
least-privilege fields, authority/custody and Recovery pins remain separate
operational gates. No direct owner-DB business shortcut is authorized here.

## Next concrete work item and checks

Freeze the strict read/execute/reconcile variants and prove the selected
existing #039 fenced-host call chain/custody with the sole Evelyn #314 owner. Then implement the smallest closed
Studio receiver/service-grant adapter against this base, preserving P1 and
Ireland rules, and connect actual record/receipt primitives.

Affected checks belong in the existing protected cloud CI/fixtures: original
org-NULL intake; dedicated service/OIDC/Project/Form/receiver scope; actual
current independent decision; exactly one Task and no Deal; original replay;
changed-command conflict; commit-UNKNOWN reconciliation; revocation/expiry;
and permanent synthetic containment. Include ordinary/other-project negative
controls. Reuse unchanged base component evidence. No new test platform or
local installation/build/Postgres is planned.

This checkpoint has only a document/source/privacy review and native Git
object verification. It has no new runtime, SQL, PG, App or live PASS. No ref
update, PR replacement, CI dispatch, IAM/secret/DDL or deployment is part of
checkpoint creation. Old physical/untracked and alternative RAM drafts remain
preserved as old/incomplete; local disk writes/deletion remain stopped.
