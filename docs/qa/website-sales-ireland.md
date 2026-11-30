# Website Sales source integration

The original bounded #149 successor starts at CRM Main `db2d466945f5032e5b9cb20e37ad5752cf93c421`, preserving the live Webchat and Task V2 release. It selectively restores the workflow/Studio sources from #136 (`74d5194929297ecadfa4ac28adc90bd921bf472c`) and Discovery sources from #139 (`dccbafa55c4b5065e89bbefcd5a21a6d4aabe142`). It does not merge their old #132 ancestry. The later family integration starts at actual #149 Main `0912515f7c337e975194e9604018f2060da0b40b`; the historical #149 results below retain their original scope.

## Bounded contract

- Ordinary session/CSRF routes use canonical companies, locations, contacts, leads, deals, tasks and offer drafts. Discovery registration is not research or contact authority.
- In #149 the separate machine receiver retained its original Ed25519 protocol and twelve workflow/Studio scopes and rejected the later families. The follow-on adds explicit `lifecycle` and `autonomy` targets with operation-specific scopes. Conversation, Enablement, Commerce and Advisory use the typed autonomy view/command contract; their names are not alternate top-level targets. A registered workload and exact project/company/location grant remain necessary; OIDC alone grants no access and old grants gain no additional scope.
- Research requires a separate current assignment for the canonical identity. Qualification requires current server-checked READY evidence and records the actual lead/deal/nextTask references atomically.
- Studio diagnosis, concept, acceptance and HTML demo remain internal. The connected example creates no QA certificate or preview grant. Its final offer is DRAFT: no approval, delivery, booking, publication or payment.
- Main authentication, Task V2 metadata owner, standalone Settings owner, command receipt binding and prebound offer IDs are preserved. The follow-on composes canonical command-first locks, current offer-evidence invalidation and actual provider-delivery receipts; provider observation does not create customer acceptance.

## Follow-on family source scope (205–210)

The selective follow-on restores Lifecycle evidence/reply/handoff (205), Operations/portfolio/pricing/outcomes/learning (206), Conversations (207), Enablement/daily work (208), Commerce documents and source-bound financial observations (209), and nine Advisory recommendations plus protected BuyerRoom/video artifacts (210). The internal workbench includes all family panels. Public preview, BuyerRoom and media routes retain their separate access, privacy and no-index boundaries.

These additions do not register workloads, enlarge existing grants, attest a customer decision, send an offer, sign a contract, issue an invoice, confirm a payment or activate a model/video provider. Lifecycle human reply-classification authority and customer acceptance remain human-only in the machine receiver. Commerce source ingestion and Advisory job processing remain separate authorities from the normal sender allowlist.

205–210 require controlled installation against the actual #149 private metadata owner and their real predecessors; existing SQL transaction boundaries must be respected. The new source does not claim that schema installation or a production family activation has occurred. The 500-cent Research authority is purpose-bound and is not a video or Advisory budget.

Existing family component fixtures and real companion clients are reused. New shared command/offer, delivery-webhook, navigation/header and cutover integration requires its affected regression and final source checks. No local full typecheck is claimed from the old generated route cache; the required clean CI checkout supplies the final Typegen/Typecheck/Build result. A blocked local `.next/types` deletion was not repeated through another channel.

The mounted Workbench and BuyerRoom use `npm run qa:website-sales:ui` after that same checkout's optimized production build. It starts one disposable loopback server and runs the existing Workbench cases followed by the Advisory harness's `--semantics-only` cases, including anonymous/account access and revocation. Ordinary password, MFA, CSRF, project and role checks remain active; no live provider or model is configured. The server compares its actual `/api/version` build revision with the checkout, and the curated results retain that binding.

This browser fixture reports `design-c-selected-originals-sales`: selected unchanged navigation/authentication predecessors plus checksummed 202–210. It verifies the installed ledger and a NOSUPERUSER/NOBYPASSRLS runtime before seeding its own synthetic records in the original internal workspace. It is not the historical full-application adapter, the standalone Settings/Task V2 schema, or a production upgrade/rollback result. Private fixture credentials, MFA cache and context are excluded from uploaded result files. Adding the path does not itself constitute a browser PASS.

## Reproducible local checks

`npm run test:website-sales-core` runs the bounded workflow, Discovery, machine, Studio and HTTP security suites against the existing disposable local PostgreSQL fixture. The fixture deliberately omits historical production-only cutovers; it is not a production upgrade or rollback proof.

Connected checks require both actual companion source paths from the same checkout:

```powershell
$env:EVELYN_WEBSITE_SALES_SOURCE='C:/Projects/evelyn-website-discovery-20261122/src/business-pipelines/website-sales-client.ts'
$env:EVELYN_WEBSITE_DISCOVERY_SOURCE='C:/Projects/evelyn-website-discovery-20261122/src/business-pipelines/website-sales-discovery-client.ts'
npm run test:website-sales-connected
npm run test:website-sales-discovery-connected
```

Companion checked: #312 source `dc6d20d54dd1effe8f09212a7804a39ed4a8b8f9`, merged as `d7e20d7e346efb51760fd698621ad858500574ee`; executable sources retain the `6ec27ca8` runtime component. Sources/search/extraction/interpretation and exact research authorization are explicit synthetic ports. Actual companion workflow/client code, CRM HTTP/session/CSRF handlers, PostgreSQL persistence and HTML renderer execute normally.

The one additional connected example checks sourced Discovery → canonical identity → denial without research authority → separate exact assignment → OBSERVED/READY → Qualify → persisted lead/deal/nextTask → diagnosis/concept/acceptance/demo → DRAFT. Repeating original commands and reconciling receipts preserves the object counts and creates zero deliveries.

Local author results on 29 November 2026: Discovery/machine/Studio 37/37, workflow/HTTP 21/21, connected suites 14/14, all with zero skips. These are separate test scopes, not native or production acceptance. Logs remain in the existing ignored `.npm-cache/qa/website-sales-core-20261129/` output directory.

## Target work still separate

No cloud schema, workload or grant is created by this source integration. Migrations 202 (locations/evidence/workflows), 203 (separate machine registration) and 204 (internal Studio artifacts) require their actual target plan and current owner/RLS/role/ledger qualification. The ordinary connected example uses 202 and 204; machine tests separately exercise 203. These files do not replace the live Task V2 or Settings owner contracts.

The first source push triggered an automatic Git Preview despite the project's `gitProviderOptions.createDeployments=disabled` setting. Deployment `dpl_9KHxKK8VuTBTWjLhQAYGvN68HQms` failed during webpack compilation because of explicit `.js` imports of TypeScript sources. The imports now follow Main's extensionless convention. An exact branch rule in `vercel.json` disables further automatic Git deployments for this source branch; it changes no other branch, production routing, protection or cron definition. The failed build is not functional acceptance, and no retry or explicit deployment is performed by this correction.

The reply-stop verifier now uses `row_security=on` with SELECT policies only for its actual schema installer/owner, scoped to the caller's internal tenant and current project access. Contacts also require their actual internal classification. Runtime receives no conversation-table SELECT or new DML, role membership or SET privilege. The complete local workflow suite now installs 202 under a real NOSUPERUSER/NOBYPASSRLS owner: 18/18, including direct function scope denial, current nonmanager project-grant withdrawal, inbound-reply stop and denied raw message access. The import correction's actual companion HTTP/SQL suite is separately 9/9. Earlier results remain at their original scopes.

All three schema files are explicit cutovers in the existing runner. Default plans exclude them; 203 and 204 each require a checksummed 202 predecessor. The existing plan-token/target/role/ledger checks remain in force. This is controlled schema sequencing, not a personal login or a new manual functional-test requirement.

Before a later release, confirm the actual target has no older lifecycle invalidation or commerce job/contract state requiring its corresponding offer integrity hooks. Main offer code is deliberately retained for the initial 202–204 DRAFT path. Do not import the older offer implementation or silently activate later migrations.

Required final-head CI, independent App review and production backup/rollback/target checks remain open. Paid research/model activation remains held until the separate 500-cent aggregate ceiling, cross-version lock and exact account/target binding are effective. The preview-key custody rejection is not bypassed, and no native 16-department or public Studio acceptance is claimed.
