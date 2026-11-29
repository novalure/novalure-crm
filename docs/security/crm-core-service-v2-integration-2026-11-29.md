# Task service access on the productive CRM Core

This bounded successor starts from CRM main `8c30144400dd5b38de6699e27c77f7bf2ca1c2aa`. The productive application is the reviewed Core source `a0e05544c80e47f1145398ee7691072720a757f1`, deployment `dpl_EYxqH4Q9d2ALF2v2i6MZq3eUUHDJ`. That deployment and its actual Core database profile are the application rollback baseline. Earlier C341 Task tests are component evidence, not a complete rollback qualification for this change.

## Bounded behavior

The existing `/api/integrations/evelyn/access` contract restores registered V2 Task DescribeAssignment, Read, title Update, exact receipt Reconcile and independently authorized Close. Department and subagent grants retain their stored workspace, project, source, task, actor, field masks, parent chain, key and current revocation boundaries. A platform token or an application session alone creates no assignment. The first hosted acceptance is one permitted internal Task title read; it does not attest the sixteen Departments, commercial effects, Studio transfers or the complete CRM system.

The Core installation adds a database-enforced ceiling: only V2 `Task`, `EXISTING` lifecycle, empty related resources, `crm.tasks.read` / `crm.tasks.write`, and `title` fields can be registered. Runtime support for other previously reviewed entities does not grant them authority in this profile. The normal legacy isolated fixture retains its original vocabulary for existing component regression. No Studio SOURCE reader, Studio ingress, Sales machine endpoint, regular 202/203 migration or QA retirement stage is included in this successor.

## Preserved source and sender contract

The nineteen required runtime/policy files are selected from reviewed `63fe295f22b0d125039332b0276d127153c4ce20` through their actual import closure. They are not a reintroduction of the complete parked broad tree. The shared command preflight retains canonical command-lock ordering before grant and business locks. Human-session changes are type additions. Existing Core Settings source, owner installer, two definer functions and its 32 column privileges remain unchanged. The normal sales test command continues to include the Settings route tests.

The actual Evelyn counterpart is `95eb7966763255fe2a45d6280754f30f6e5ce281`, tree `72d79955391d7080b775b3edc5a54ed53a9223ed`. Its operation, recovery and machine sender bytes are unchanged from the previously compiled 324d counterpart. The existing compiled-pair harness checks the actual clean checkout and these three SHA256 pins before importing them:

| Compiled module | SHA256 |
| --- | --- |
| crm-operations-client.js | `3533e15c07f1fd4b5ee2e5614338d37751852fe93f237db027bf2ba2d023a989` |
| crm-nonexecution-client.js | `93b7cd4df34aab62b5709be856f52a94b26549d722918bfbe3ede7bd2f18c3ba` |
| crm-machine-client.js | `8387aa63bdc1dc3063cf5b7df7163b942fab847ea340d0918ecb401d85b56587` |

Both signed receiver fields, `receiverDeploymentId` and `receiverRevision`, remain mandatory together on the bound path. The three receiver-specific operation, reconciliation and closure signature domains prevent an older unbound receiver from accepting a pinned proof. The server checks actual native deployment metadata before access/effect and after awaited locks. A version GET alone is observational. Original command bytes, request digests and committed receipts remain stable across recovery.

Production keeps its original team issuer, project/subject and `urn:novalure:crm:production` audience. The explicit Preview profile uses `urn:novalure:crm:autonomous-access-v2:preview:prj_R32Okl6AHijTohvuKmryuTLjWMsk`, a fresh platform token with at most five minutes of receiver acceptance, a separate original platform-protection header, and exact native Preview deployment pins. Preview remains restricted to the real LongFog branch/database/runtime role and its registered finite synthetic Task/run bundle. Preview flags do not authorize production, and a caller cannot select a profile through the request body.

## Core database installation

The original owner retains every original CRM relation and its existing RLS, runtime ACL and standalone Settings capability. The new NOLOGIN metadata owner owns only the new service metadata and functions. It receives selected assignment/receipt metadata columns, required foreign-key references and benign row-lock columns; it does not receive authentication secrets, task titles, receipt response payloads or general contact/commercial payload SELECT privileges.

Use one externally controlled transaction in this order:

1. As the actual original owner, execute `evelyn_autonomous_core_prepare.sql` with fresh target, catalog and owner guards.
2. Establish the existing finite schema CREATE and SET lease for the new metadata owner.
3. As that metadata owner, install `evelyn_autonomous_access.sql`, `evelyn_autonomous_personal_source.sql`, `evelyn_autonomous_modules.sql`, `evelyn_autonomous_business_authority.sql`, then `evelyn_autonomous_nonexecution.sql` in that order.
4. Only for an admitted real LongFog Preview, install the separately guarded `evelyn_autonomous_preview_qa.sql`; it is not a production stage.
5. Return to the actual original owner and execute `evelyn_autonomous_core_finalize.sql`.
6. Restore schema CREATE, creator-edge and SET-lease state exactly, verify the native profile, and commit the single outer transaction.

The SQL files contain no inner COMMIT. The temporary installer discriminator is original-owner-owned, invoker-only and catalog-bound; it is not a caller flag, runtime authority or general SQL proxy. Finalization removes it. The final receipt-insert fence is necessary for Close to stop a late legacy effect, while the original business tables and Core Settings functions retain their ownership.

The business-authority stage is a dependency of the independently authorized receipt/recovery fence. Its presence does not register a commercial permission or approve any business action. The first service read still needs a real persisted workload and Task grant, the hosted Evelyn JOB and current `CRM_DEPARTMENT_CONTEXT_READ` gate, exact receiver/sender deployments and actual protected key custody.

## Verification and activation boundary

The existing autonomous suite covers the affected authentication, registration, field, parent, revocation, expiry, replay, command-lock, recovery and Preview boundaries. The added Core-profile case uses a real nonsuperuser original-owner login, a separate metadata role, actual installers, real runtime handlers and local PostgreSQL. It checks original owner/RLS/runtime/Settings preservation and rejection of broader registration. The compiled Evelyn pair exercises actual handlers, signatures and PostgreSQL with an injected local transport; its version GET and synthetic keys are not native hosting evidence.

The normal required CI includes that suite when the classified change is not LOW. Valid old component evidence is reused only for unchanged bytes and its original scope. The final head still needs its genuine independent App check and applicable release CI. Native installation, hosted JOB/GATE registration, a real service read, the current Core rollback qualification and production activation are separate actual steps; no local result claims they have occurred. Use the existing coordinator's one closure list for their current status.
