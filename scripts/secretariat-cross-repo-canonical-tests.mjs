import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join,resolve } from "node:path";
import test from "node:test";

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const fixture={
  session:{action:"session",body:{operationId:id(1),sessionId:id(2),tokenHash:"a".repeat(64)}},
  decision:{contractVersion:"crm-secretariat-booking-test-decision-v2",mode:"test",grantId:id(1),decisionId:id(2),principalId:id(3),
    delegationKeyDigest:"a".repeat(64),ownerUserId:id(4),ownerIdentityId:id(5),ownerSessionId:id(6),ownerPreparedAt:"2026-12-11T09:00:00.000Z",
    workspaceId:id(7),projectId:id(8),actorUserId:id(9),sourceGrantId:id(10),originalOperationId:id(11),originalRevision:1,
    originalPayloadHash:"b".repeat(64),originalLeadId:id(12),originalSubmissionId:id(13),originalContactId:id(14),originalAcceptedAt:"2026-12-01T10:00:00.000Z",
    targetContactId:id(15),organizerId:id(16),publicationId:id(17),publicationRevision:1,appointmentTypeId:id(18),connectionId:id(19),connectionRevision:1,eventTitle:"Synthetischer Termin",organizerName:"Synthetischer Organisator",testRecipientDigest:"d".repeat(64),testConsent:true,
    calendarId:"synthetic-calendar-ä",appointmentKind:"teams",selectedStart:"2026-12-11T10:00:00.000Z",selectedEnd:"2026-12-11T10:30:00.000Z",
    availabilityDate:"2026-12-11",timeZone:"Europe/Vienna",consentReference:id(20),summaryDigest:"c".repeat(64),holdKey:id(21),
    receiverDeploymentId:"dpl_synthetic",receiverRevision:"d".repeat(40),notBefore:"2026-12-11T09:00:00.000Z",expiresAt:"2026-12-11T09:30:00.000Z"},
  payload:{action:"hold",body:{startsAt:"2026-12-11T10:00:00.000Z",recipientEmail:["synthetic",["example","invalid"].join(".")].join("@"),recipientName:"",idempotencyKey:id(21)}},
};

test("CRM bytes and existing Evelyn canonicalizer agree across available Node runtimes and requested locale settings",{timeout:90_000},async t=>{
  const pilot=process.env.SECRETARIAT_EVELYN_PILOT_ROOT,reference=process.env.SECRETARIAT_EVELYN_REFERENCE_ROOT,extraNode=process.env.SECRETARIAT_EXTRA_NODE;
  assert.ok(pilot&&reference&&extraNode,"explicit pilot/reference/runtime paths are required");
  for(const path of ["src/business-pipelines/website-sales-runtime.ts","package-lock.json"]){
    const [a,b]=await Promise.all([readFile(join(pilot,path)),readFile(join(reference,path))]);
    assert.deepEqual(a,b,`reference checkout differs at ${path}`);
  }
  const child=resolve("scripts/secretariat-canonical-child.ts"),outputs=[];
  for(const node of [process.execPath,extraNode])for(const locale of ["C","en_US.UTF-8","de_AT.UTF-8"])for(const side of ["crm","evelyn"]){
    const result=spawnSync(node,["--conditions=react-server","--import","tsx",child,side],{cwd:process.cwd(),input:JSON.stringify(fixture),encoding:"utf8",timeout:15_000,
      env:{...process.env,LANG:locale,LC_ALL:locale,SECRETARIAT_EVELYN_REFERENCE_ROOT:reference}});
    const diagnostic=/CANONICAL_CHILD_FAILED:[A-Za-z]+/.exec(result.stderr)?.[0]??"NO_SAFE_DIAGNOSTIC";
    assert.equal(result.status,0,`canonical child failed for ${side}/${locale}: ${diagnostic}`);
    const output=JSON.parse(result.stdout);
    assert.match(output.version,/^v24\./,"only the already available compatible Node 24 runtimes are accepted");
    outputs.push({side,requestedLocale:locale,...output});
  }
  const baseline=outputs[0];
  for(const value of outputs)for(const field of ["sessionBytes","sessionHash","decisionBytes","decisionHash","payloadHash"])
    assert.equal(value[field],baseline[field],`${field} differs for ${value.side}/${value.requestedLocale}/${value.locale}/${value.version}`);
  for(const value of outputs)for(const simulation of value.simulations){
    assert.equal(simulation.resolved.split("-")[0],simulation.requested.split("-")[0],"requested ICU locale unavailable");
    for(const field of ["sessionHash","decisionHash","payloadHash"])
      assert.equal(simulation[field],baseline[field],`${field} differs under simulated ${simulation.requested}/${value.version}`);
  }
  assert.ok(new Set(outputs.map(value=>value.version)).size>=2,"two distinct installed runtimes must be checked");
  t.diagnostic(`Runtime versions: ${[...new Set(outputs.map(value=>value.version))].join(", ")}; actual resolved locales: ${[...new Set(outputs.map(value=>value.locale))].join(", ")}`);
  t.diagnostic("Explicit ICU simulations: de-AT, en-US, tr-TR; deployed default locales were not simulated.");
});
