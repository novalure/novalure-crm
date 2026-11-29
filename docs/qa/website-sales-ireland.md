# Website Sales source integration

This bounded successor starts at CRM Main `db2d466945f5032e5b9cb20e37ad5752cf93c421`, preserving the live Webchat and Task V2 release. It selectively restores the workflow/Studio sources from #136 (`74d5194929297ecadfa4ac28adc90bd921bf472c`) and Discovery sources from #139 (`dccbafa55c4b5065e89bbefcd5a21a6d4aabe142`). It does not merge their old #132 ancestry.

## Bounded contract

- Ordinary session/CSRF routes use canonical companies, locations, contacts, leads, deals, tasks and offer drafts. Discovery registration is not research or contact authority.
- The separate machine receiver retains its original Ed25519 protocol and twelve workflow/Studio scopes. Lifecycle, autonomy, conversation, enablement, commerce and advisory request families are rejected. A registered workload and exact project/company/location grant remain necessary; OIDC alone grants no access.
- Research requires a separate current assignment for the canonical identity. Qualification requires current server-checked READY evidence and records the actual lead/deal/nextTask references atomically.
- Studio diagnosis, concept, acceptance and HTML demo remain internal. The connected example creates no QA certificate or preview grant. Its final offer is DRAFT: no approval, delivery, booking, publication or payment.
- Current Main authentication, command/reconcile locks, offer semantics, Task V2 metadata owner and standalone Settings owner are preserved. Optional source-binding helpers do not activate their later business modules.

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

No cloud schema, workload, grant or deployment is created by this source integration. Migrations 202 (locations/evidence/workflows), 203 (separate machine registration) and 204 (internal Studio artifacts) require their actual target plan and current owner/RLS/role/ledger qualification. The ordinary connected example uses 202 and 204; machine tests separately exercise 203. These files do not replace the live Task V2 or Settings owner contracts.

Before a later release, confirm the actual target has no older lifecycle invalidation or commerce job/contract state requiring its corresponding offer integrity hooks. Main offer code is deliberately retained for the initial 202–204 DRAFT path. Do not import the older offer implementation or silently activate later migrations.

Required final-head CI, independent App review and production backup/rollback/target checks remain open. Paid research/model activation remains held until the separate 500-cent aggregate ceiling, cross-version lock and exact account/target binding are effective. The preview-key custody rejection is not bypassed, and no native 16-department or public Studio acceptance is claimed.
