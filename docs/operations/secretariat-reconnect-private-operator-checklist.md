# Secretariat booking reconnect: private operator preparation

Status: local planning only, 11 December 2026. No host, signer, credential,
database role, task, provider call or production feature is installed by this
document. Do not copy secret values, OAuth responses, customer data or database
URLs into this document, tickets, chat, logs or command output.

## Established target and limits

### Single-create pilot credential evidence

Before provisioning the Azure marker capability, the credential operator must
identify the dedicated delegated Microsoft client, its callback and a pilot
connection separate from the Sales connection upsert. Record an issuance intent
in the independent journal before exchanging the authorization code. A missing
or ambiguous exchange result leaves that generation blocked for reconciliation.
Record the acknowledged generation, token expiry, account, connection revision
and selected calendar in the private operator channel. Issue no refresh token
for this one-off path. Derive the private token digest from that issuance and
bind it to the same decision and one-time capability. Never log the digest.
Before issuance of the capability, verify the journal has no unresolved attempt
and that no competing writer can replace or revoke the generation without
closing dispatch. A token digest alone does not establish this history.

The Azure subscription Owner can perform teardown while a separate restricted
issuer operates. The existing CRM/Evelyn workflows and current subscription
role inventory have not established an independently runnable cleanup job for
the test scope. Qualify its scope, owner and timed execution before allocation.

- CRM Vercel team: `team_sjD78IkSicXJK6TAOR1JC7Wv`; existing project:
  `novalure-crm` (`prj_R32Okl6AHijTohvuKmryuTLjWMsk`).
- Vercel-managed Neon organization `Vercel: Novalure`; existing project
  `neon-red-blanket` (`misty-cloud-70835427`), branch `main`
  (`br-spring-night-alyu48yp`), database `neondb`. These identify the
  previously inspected target; verify the target independently before any
  later operation. Neither the identifiers nor database connection settings
  prove that the correct cloud resource or operator is in use.
- The existing Evelyn Studio read/effect/recovery keys are purpose-bound
  Ed25519 credentials and are not reconnect keys. The staged reconnect writer
  verifies an independent HMAC-SHA-256 attestation. The documented Vercel KMS
  message-signing interface uses asymmetric signatures and is not established
  as a drop-in for that verifier. A previous read-only KMS query returned 403;
  its cause and feature availability are unknown. Do not repeat that query or
  assume the issuer or a permissible key exists.
- No separately isolated reconnect host, dedicated signer/secret, live
  executor credential, protected credential channel, actual OIDC host path or
  production-ready atomic writer has been demonstrated. A project-scoped
  environment secret in the ordinary CRM deployment alone does not establish
  separation from that deployment's other server code.

## Decision package for the responsible operator

These are decisions to prepare and review, not instructions to provision. The
specific authorized person and actual existing host/secret-provider inventory
are not established by the available evidence.

1. Select the existing protected execution environment, or prepare a concrete
   proposal for a separate one if none is suitable. Specify its owner,
   deployment identity, exact Vercel/other platform project and revision,
   workload OIDC issuer/audience/subject, network ingress, access policy,
   secret isolation and lifecycle. Establish whether the operator can enforce
   the intended isolation and exact target without changing permissions or
   incurring cost. If not, record the precise additional access and cost for a
   later decision; do not create or enable anything from this checklist.
2. Select a **new, reconnect-only** signing capability and independent key.
   Document whether the approved design retains the prepared HMAC contract or
   requires a reviewed replacement verifier for an asymmetric managed signer.
   No generic signing oracle, reuse of Studio/recovery keys, extraction of
   provider credentials, or assertion that a platform key exists is allowed.
   Define key custody, issuance scope, expiry, rotation, revocation and
   separation from the ordinary CRM runtime and database login. The signer
   must itself authenticate the actual personal session and OIDC/nonce/`/me`
   evidence and bind the actual complete reconnect write, not sign arbitrary
   caller-supplied claims.
3. Identify the dedicated runtime database identity and the precise reviewed
   scoped RPC permissions and target catalog profile needed for the eventual
   host. Do not assume the existing `neondb_owner` is appropriate: it has
   `BYPASSRLS` on the previously read target. The separate planned roles and
   staged RPCs are not evidence of provisioned permissions. Existing booking
   owners and functions must not gain additional privileges. Preserve the
   documented stage guards until the exact profile and all gates pass.
4. Bind the real cookie-authenticated organizer/MFA session, one-use state and
   nonce, verified Microsoft tenant/object/subject and `/me` account, locked
   connection/revision and exact post-trigger encrypted-token write in one
   approved transactional completion. Establish the late-write/commit fence,
   protected status reconciliation after unknown commit and the behavior of
   all existing refresh/reconnect paths before considering activation.
   Neither signed bytes nor local synthetic tests establish those boundaries.
5. Produce one reviewable plan with a named responsible operator, target,
   exact permissions and rollback, cost/availability evidence, independent
   exact-revision review, targeted actual-host checks, CI and release gates.
   No real booking, connection change, key provisioning or live migration is
   authorized by this preparation alone.

## Existing read-only administration route

The Vercel team owner may inspect the existing Neon resource in Vercel Storage
and use **Open in Neon** for the target check. According to the
[Neon Vercel-managed integration documentation](https://neon.com/docs/guides/vercel-managed-integration),
the first use requires personal authentication and can link that Vercel member
to the Neon organization. Thus this is not guaranteed to be a purely read-only
identity operation. That documentation also describes broad Vercel-to-Neon
role mapping; do not infer a least-privilege pilot role from it. Existing access,
actual person, plan and effective rights remain to be verified without exposing
secrets. No such linking or role change was performed for this checklist.
