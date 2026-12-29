// Run from the CRM root with node --conditions=react-server --import tsx --test scripts/developer-callback-db-tests.mjs
// All queries use the existing disposable local sales test cluster. No external API or database is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { applySalesSchema, startLocalSalesDb } from "./lib/local-sales-db.mjs";
import { withTenantTransaction } from "../src/lib/db/tenant-client.ts";
import { consentVersion } from "../src/lib/developer-callback/contract.ts";
import {
  enqueueCallback, CallbackConflictError, claimCallback, recordCallbackCall, pendingCallbackCalls, completeCallback,
} from "../src/lib/developer-callback/repository.ts";

function request(n, overrides={}) {
  const now=Date.now();
  return {
    submissionId:randomUUID(), language:"de", name:"Synthetic Enquiry", email:`test-${n}@example.invalid`,
    phone:"+35315550"+String(n).padStart(3,"0"),company:"Synthetic",role:"developer",inquiry:"Synthetic test",
    services:["campaigns"],contactMethod:"ai",callbackWindow:"morning",aiCallbackConsent:true,consentVersion,
    requestedAt:new Date(now-60000).toISOString(), scheduledAt:new Date(now-30000).toISOString(),
    expiresAt:new Date(now+3600000).toISOString(), ...overrides,
  };
}

test("Developer callback persistence on isolated PostgreSQL", {timeout:90000}, async t => {
  const db=await startLocalSalesDb();
  const {admin,pool}=db;
  const windows=["next","morning"];
  const claim=()=>claimCallback(windows,pool);
  // Simulate a historical claim at its first write. The ledger forbids backdating it later.
  const historicalClaim=ageMs=>claimCallback(windows,{
    async connect(){
      const client=await pool.connect();
      return {
        release:client.release.bind(client),
        async query(sql,...params){
          const result=await client.query(sql,...params);
          if (typeof sql==="string" && sql.includes("returning statement_timestamp() as at") && result.rows.length) {
            result.rows[0].at=new Date(Date.now()-ageMs);
          }
          return result;
        },
      };
    },
  });
  const enq=r=>enqueueCallback(r,pool);
  const first=async (sql,params=[]) => (await admin.query(sql,params)).rows[0];
  const receipt=id=>first(`select b.*,t.title,t.metadata as task_meta,t.status as task_status,l.next_action
    from crm_developer_callbacks b join tasks t on t.id=b.task_id join leads l on l.id=b.lead_id
    where submission_id=$1`,[id]);
  const seed=async ()=>{
    const workspace=randomUUID(),actor=randomUUID(),project=randomUUID();
    await admin.query("insert into workspaces(id,name,operating_model,customer_type) values ($1,'Synthetic callback','novalure_internal','novalure_internal')",[workspace]);
    await admin.query("insert into workspace_users(id,workspace_id,name,email,role,product_role) values($1,$2,'Synthetic owner',$3,'owner','novalureAdmin')",[actor,workspace,actor+'@example.invalid']);
    await admin.query("insert into projects(id,workspace_id,name,type,division) values($1,$2,'Synthetic development','Bauträger','REAL_ESTATE_GROWTH')",[project,workspace]);
    return {workspace,actor,project};
  };
  const configure=({workspace,actor,project})=>Object.assign(process.env,{
    CRM_CALLBACK_WORKSPACE_ID:workspace,CRM_CALLBACK_OWNER_ID:actor,CRM_CALLBACK_PROJECT_ID:project,
    CRM_CALLBACK_DAILY_LIMIT:"all",CRM_CALLBACK_MAX_COST_CENTS:"600",
  });
  try {
    await applySalesSchema(db,{maxMigrationNumber:90});
    await admin.query(await readFile("migrations/214_developer_callbacks.sql","utf8"));
    const own=await seed(),other=await seed();
    configure(own);
    const original=request(1);
    await t.test("concurrent intake replays only the original signed enquiry",async ()=>{
      const results=await Promise.all([enq(original),enq(original)]);
      assert.deepEqual(results.map(r=>r.replayed).sort(),[false,true]);
      assert.deepEqual(await enq({...original,requestedAt:new Date().toISOString()}),{replayed:true});
      await assert.rejects(enq({...original,phone:request(2).phone}),CallbackConflictError);
      await assert.rejects(enq(request(2,{aiCallbackConsent:false})),CallbackConflictError);
      await assert.rejects(enq(request(2,{role:"admin"})),CallbackConflictError);
      const row=await receipt(original.submissionId);
      assert.equal(row.workspace_id,own.workspace);
      assert.equal(row.state,"queued");
      assert.equal((await first("select count(*)::int as n from leads where workspace_id=$1",[own.workspace])).n,1);
    });
    await t.test("unrelated actor and tenant cannot read or claim work",async ()=>{
      const check=await withTenantTransaction({actorId:other.actor,workspaceId:other.workspace},
        tx=>tx.query("select submission_id from crm_developer_callbacks"),{pool});
      assert.equal(check.length,0);
      configure({...own,actor:other.actor});
      await assert.rejects(claim());
      configure(other);
      assert.equal(await claim(),null);
      configure(own);
    });
    await t.test("one claim, one provider ID, matching result and no raw transcript",async ()=>{
      assert.equal(await claimCallback([],pool),null);
      assert.equal(await claimCallback(["afternoon"],pool),null);
      const claimed=(await Promise.all([claim(),claim(),claim()])).filter(Boolean);
      assert.equal(claimed.length,1);
      assert.equal(claimed[0].submissionId,original.submissionId);
      const row=await receipt(original.submissionId);
      assert.equal(row.payload,null);
      assert.equal(row.reserved_cents,600);
      const callId=randomUUID();
      await recordCallbackCall(original.submissionId,callId,pool);
      await recordCallbackCall(original.submissionId,callId,pool);
      await assert.rejects(recordCallbackCall(original.submissionId,randomUUID(),pool),CallbackConflictError);
      const calls=await pendingCallbackCalls(5,pool);
      assert.equal(calls.length,1);
      assert.equal(calls[0].phone,original.phone);
      assert.equal(calls[0].callId,callId);
      assert.deepEqual(await pendingCallbackCalls(5,pool),[]);
      const result={outcome:"human_requested",note:"Contact requested"};
      await assert.rejects(completeCallback(original.submissionId,result,randomUUID(),pool),CallbackConflictError);
      await completeCallback(original.submissionId,result,callId,pool);
      await completeCallback(original.submissionId,result,callId,pool);
      const done=await receipt(original.submissionId);
      assert.equal(done.outcome,"human_requested");
      assert.equal(done.task_meta.actionType,"callback");
      assert.equal((await first("select count(*)::int as n from contact_timeline_items where contact_id=$1",[done.contact_id])).n,1);
      const second=request(1);
      await enq(second);
      assert.equal((await receipt(second.submissionId)).outcome,"blocked");
    });
    await t.test("each role is recorded faithfully and cannot bypass consent or the same-number lock",async ()=>{
      configure(await seed());
      const labels = ["Bauträger", "Makler / Vertriebsteam", "Sonstiges", "Keine Angabe"];
      const categories = ["Bauträger", "Makler", "Projektanfrage", "Projektanfrage"];
      for (const [index,role] of ["developer", "agent", "other", ""].entries()) {
        const n = 30 + index;
        const item = request(n,{role});
        await assert.rejects(enq({...item,aiCallbackConsent:false}),CallbackConflictError);
        await enq(item);
        const row = await first(`select c.role,c.metadata->>'role' as contact_role,l.type,l.metadata->>'role' as lead_role,l.intent
          from crm_developer_callbacks b join contacts c on c.id=b.contact_id join leads l on l.id=b.lead_id
          where b.submission_id=$1`, [item.submissionId]);
        assert.deepEqual(row,{role:categories[index],contact_role:role,type:categories[index],lead_role:role,
          intent:["DE",labels[index],"Synthetic","campaigns","Synthetic test"].join(" · ")});
        const job = await claim();
        assert.equal(job.submissionId,item.submissionId);
        assert.equal(job.request.role,role);
        const callId=randomUUID();
        await recordCallbackCall(item.submissionId,callId,pool);
        await completeCallback(item.submissionId,{outcome:"interested",note:"Synthetic"},callId,pool);
        const duplicate=request(n,{role:role==="developer"?"agent":"developer"});
        await enq(duplicate);
        assert.equal((await receipt(duplicate.submissionId)).outcome,"blocked");
      }
    });
    await t.test("manual callbacks do not dial, stale work is escalated",async ()=>{
      configure(own);
      const human=request(3,{contactMethod:"human",aiCallbackConsent:false,consentVersion:""});
      await enq(human);
      assert.equal((await receipt(human.submissionId)).task_meta.actionType,"callback");
      assert.equal(await claim(),null);
      const old=request(4,{expiresAt:new Date(Date.now()-10000).toISOString()});
      const uncertain=request(5);
      await enq(old);
      await enq(uncertain);
      assert.equal((await historicalClaim(600000)).submissionId,uncertain.submissionId);
      await pendingCallbackCalls(5,pool);
      assert.equal((await receipt(old.submissionId)).outcome,"expired");
      assert.equal((await receipt(uncertain.submissionId)).outcome,"unknown");
      assert.equal(await claim(),null);
    });
    await t.test("budget and daily limits survive concurrent claims and failed dispatch",async ()=>{
      configure(other);
      await admin.query(`insert into crm_developer_callback_budget(workspace_id,month_start,reserved_cents)
        values ($1,(date_trunc('month',now() at time zone 'Europe/Dublin')-interval '1 month')::date,3000)`,[other.workspace]);
      const a=request(6), b=request(7);
      await enq(a);
      await enq(b);
      for (const value of ["","0","599","601","3001","1.5","3e2"]) {
        process.env.CRM_CALLBACK_MAX_COST_CENTS=value;
        assert.equal(await claim(),null);
      }
      process.env.CRM_CALLBACK_MAX_COST_CENTS="600";
      process.env.CRM_CALLBACK_DAILY_LIMIT="1";
      const issued=(await Promise.all([claim(),claim()])).filter(Boolean);
      assert.equal(issued.length,1);
      await completeCallback(issued[0].submissionId,{outcome:"failed",note:"No delivery"},undefined,pool);
      assert.equal(await claim(),null);
      process.env.CRM_CALLBACK_DAILY_LIMIT="all";
      for (const n of [8,42,43,44]) await enq(request(n));
      const finalClaims = await Promise.all(Array.from({length:5},claim));
      assert.equal(finalClaims.filter(Boolean).length,4);
      assert.equal(await claim(),null);
      const summary=await first(`select sum(reserved_cents)::int as used,count(*) filter (where outcome='budget')::int as denied
        from crm_developer_callbacks where workspace_id=$1`,[other.workspace]);
      assert.deepEqual(summary,{used:3000,denied:1});
      assert.equal((await first("select reserved_cents from crm_developer_callback_budget where workspace_id=$1 and month_start=date_trunc('month',now() at time zone 'Europe/Dublin')::date",[other.workspace])).reserved_cents,3000);
      await assert.rejects(withTenantTransaction({actorId:other.actor,workspaceId:other.workspace},
        tx=>tx.execute("update crm_developer_callback_budget set reserved_cents=1 where workspace_id=$1",[other.workspace]),
        {pool}),/cannot be reversed/);
    });
    await t.test("workspace-wide objections survive project changes, with tenant and manager boundaries",async ()=>{
      const scope=await seed();
      configure(scope);
      const second=randomUUID();
      await admin.query("insert into projects(id,workspace_id,name,type,division) values($1,$2,'Other synthetic project','Bauträger','REAL_ESTATE_GROWTH')",[second,scope.workspace]);
      const past=request(55);
      await enq(past);
      await claim();
      const callId=randomUUID();
      await recordCallbackCall(past.submissionId,callId,pool);
      await completeCallback(past.submissionId,{outcome:"do_not_call",note:"stop"},callId,pool);
      await assert.rejects(withTenantTransaction({actorId:scope.actor,workspaceId:scope.workspace},
        tx=>tx.execute("update crm_developer_callbacks set outcome='interested' where submission_id=$1",[past.submissionId]),
        {pool}),/Callback history is immutable/);
      configure({...scope,project:second});
      const retry=request(55,{email:"distinct@example.invalid"});
      await enq(retry);
      assert.equal((await receipt(retry.submissionId)).outcome,"blocked");
      const globalContact=request(56);
      await enq(globalContact);
      await admin.query(`insert into contacts(workspace_id,owner_user_id,name,role,source,intent,consent_label,phone)
        values ($1,$2,'Global synthetic contact','Makler','Manual','Stop','Opt-out',$3)`,
        [scope.workspace,scope.actor,globalContact.phone]);
      assert.equal(await claim(),null);
      assert.equal((await receipt(globalContact.submissionId)).outcome,"blocked");
      await admin.query("update workspace_users set status='suspended' where id=$1",[scope.actor]);
      await assert.rejects(claim());
      configure(await seed());
      const unrelated=request(56);
      await enq(unrelated);
      assert.equal((await claim()).submissionId,unrelated.submissionId);
    });
    await t.test("opt-outs and staff changes are checked before the irreversible claim",async ()=>{
      configure(own);
      const optOut=request(9);
      await enq(optOut);
      const callId=randomUUID();
      assert.equal((await historicalClaim(2*86400000)).submissionId,optOut.submissionId);
      await recordCallbackCall(optOut.submissionId,callId,pool);
      await completeCallback(optOut.submissionId,{outcome:"do_not_call",note:"No calls"},callId,pool);
      const done=await receipt(optOut.submissionId);
      assert.equal(done.task_status,"done");
      assert.equal((await first("select status from consent_records where channel='Telefon' and contact_id=$1",[done.contact_id])).status,"Opt-out");
      assert.ok(new Date(done.started_at).getTime() < Date.now()-86400000);
      const repeat=request(9,{email:"different@example.invalid"});
      await enq(repeat);
      assert.equal((await receipt(repeat.submissionId)).outcome,"blocked");
      const canceled=request(10), opted=request(11);
      await enq(canceled);
      await enq(opted);
      await admin.query("update tasks set status='done',title='Handled by team' where id=$1",[(await receipt(canceled.submissionId)).task_id]);
      await admin.query("update contacts set consent_label='Opt-out' where id=$1",[(await receipt(opted.submissionId)).contact_id]);
      assert.equal(await claim(),null);
      assert.equal((await receipt(canceled.submissionId)).title,"Handled by team");
      assert.equal((await receipt(opted.submissionId)).outcome,"blocked");
      for (const local of ["01 555 0021", "+353 (0)1 555 0021", "00353 1 555 0021"]) {
        await admin.query("update contacts set phone=$1 where id=$2",[local,(await receipt(opted.submissionId)).contact_id]);
        const fresh=request(21,{email:"unrelated@example.invalid"});
        await enq(fresh);
        assert.equal((await receipt(fresh.submissionId)).outcome,"blocked");
      }
    });
    await t.test("atomic rollback, no retries after unknown dispatch, and 24-hour exclusion across IDs",async ()=>{
      const bad=request(12,{expiresAt:new Date(Date.now()-120000).toISOString()});
      await assert.rejects(enq(bad));
      assert.equal((await first("select count(*)::int as n from contacts where email=$1",[bad.email])).n,0);
      const firstTry=request(13),duplicate=request(13);
      await Promise.all([enq(firstTry),enq(duplicate)]);
      const attempts=(await Promise.all([claim(),claim()])).filter(Boolean);
      assert.equal(attempts.length,1);
      const id=attempts[0].submissionId;
      await assert.rejects(completeCallback(id,{outcome:"interested",note:"No call ID"},undefined,pool),CallbackConflictError);
      await completeCallback(id,{outcome:"unknown",note:"No confirmation"},undefined,pool);
      assert.equal((await receipt(id)).outcome,"unknown");
      assert.equal((await receipt(id)).reserved_cents,600);
      assert.equal(await claim(),null);
    });
    await t.test("missing COMMIT acknowledgement withholds a paid dispatch even when PostgreSQL committed",async ()=>{
      configure(own);
      const enquiry=request(14);
      await enq(enquiry);
      let acknowledgementsRemoved=0;
      const unconfirmedPool={
        async connect(){
          const client=await pool.connect();
          return {
            release:client.release.bind(client),
            async query(sql,...params){
              const response=await client.query(sql,...params);
              if (sql!=="commit") return response;
              assert.equal(response.command,"COMMIT");
              acknowledgementsRemoved++;
              return {rows:response.rows};
            },
          };
        },
      };
      await assert.rejects(claimCallback(windows,unconfirmedPool),/Tenant transaction did not commit/);
      assert.equal(acknowledgementsRemoved,1);
      const row=await receipt(enquiry.submissionId);
      assert.equal(row.state,"dispatching");
      assert.equal(row.reserved_cents,600);
      assert.equal(row.provider_call_id,null);
      assert.equal(await claim(),null);
      assert.deepEqual(await enq(enquiry),{replayed:true});
      assert.equal(await claim(),null);
    });
  } finally { await db.stop(); }
});
