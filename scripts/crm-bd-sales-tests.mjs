import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { receiveSalesWork } from "../src/lib/crm-bd-sales.ts";

const digest = x=>createHash("sha256").update(x).digest("hex");
function fixture() {
  const {publicKey, privateKey}=generateKeyPairSync("ed25519");
  const workspaceId=randomUUID(), evelynProjectId=randomUUID();
  const pins={workspaceId,evelynProjectId,crmProjectId:randomUUID(),runtimeId:randomUUID(),
    grantId:randomUUID(),identityId:randomUUID(),recipientId:randomUUID(),sourceId:randomUUID(),
    requestId:"bd:work:"+digest(JSON.stringify(["bd-v1",workspaceId,evelynProjectId,"construction"])),
    workDigest:digest("synthetic-test-vector"),revision:"a".repeat(40),crmRevision:"b".repeat(40)};
  const request=(operation="Ensure")=>({...pins,operation,contract:"bd-sales-v1",challenge:randomUUID()});
  const state={tail:Promise.resolve(),accepted:false,row:null,creates:0};
  // Model an exclusive registrar transaction, including rollback; no DB or service.
  const port=()=>({
    publicKey, signReceipt:async bytes=>sign(null,bytes,privateKey),
    lockVerified:async()=>({...pins,origin:"DAILY_RESEARCH",theme:"construction",source:"BUSINESS_DEVELOPMENT",
      recipient:"SALES",classification:"NOVALURE_INTERNAL",syntheticTest:false,expiresAt:Date.now()+30000,
      state:state.accepted?"ACCEPTED":"UNCLAIMED",canCreate:true,auditReference:randomUUID(),
      signerDigest:digest(publicKey.export({type:"spki",format:"der"}))}),
    acceptOnce:async tx=>{tx.accepted=true;return true;},
    transaction(fn){
      const task=state.tail.then(async()=>{
        const tx={accepted:state.accepted,row:state.row,async queryOne(sql,args){
          assert.deepEqual(args.slice(0,4),[pins.sourceId,workspaceId,pins.crmProjectId,pins.recipientId]);
          if(sql.startsWith("insert")){
            assert.match(sql,/on conflict \(id\) do nothing/);
            if(this.row)return null;
            this.row={id:pins.sourceId,status:"open",updated_at:new Date()};
            return {id:this.row.id};
          }
          assert.match(sql,/contact_id is null and lead_id is null for share/);
          return this.row;
        }};
        const result=await fn(tx);
        if(!state.row && tx.row)state.creates++;
        Object.assign(state,{row:tx.row,accepted:tx.accepted});
        return result;
      });
      state.tail=task.catch(()=>{});
      return task;
    }
  });
  return {port,request,state,publicKey};
}
test("concurrent delivery, lost response and fresh reader share one task",async()=>{
  const {port,request,state,publicKey}=fixture();
  await Promise.all([receiveSalesWork(port(),request()),receiveSalesWork(port(),request())]);
  assert.equal(state.creates,1);
  state.row.status="done";
  const q=request("Read");
  const {signature,...body}=await receiveSalesWork(port(),q);
  assert.equal(body.challenge,q.challenge);
  assert.equal(body.status,"completed");
  assert.equal(body.taskId,q.sourceId);
  const bytes=Buffer.from(JSON.stringify(body,Object.keys(body).sort()));
  assert.ok(verify(null,bytes,publicKey,Buffer.from(signature,"base64url")));
  state.row=null;
  await assert.rejects(receiveSalesWork(port(),request()),/BD_SALES_UNAVAILABLE/);
  assert.equal(state.creates,1);
});
test("no receipt on conflict, wrong scope, revoked grant or invalid signature",async()=>{
  const {port,request,state}=fixture();
  const reject=(p,q=request())=>assert.rejects(receiveSalesWork(p,q),/BD_SALES_UNAVAILABLE/);
  await reject(port(),request("Read"));
  for(const delta of [{recipientId:randomUUID()},{workDigest:"a".repeat(64)},{contactId:randomUUID()},
    {requestId:"bd:case:"+"a".repeat(64)}])await reject(port(),{...request(),...delta});
  for(const delta of [{syntheticTest:true},{recipient:"WEBSITE_STUDIO"},{canCreate:false},{expiresAt:1}]){
    const p=port();
    await reject({...p,lockVerified:async()=>({...await p.lockVerified(),...delta})});
  }
  await reject({...port(),acceptOnce:async()=>false});
  await reject({...port(),signReceipt:async()=>Buffer.alloc(64)});
  assert.equal(state.row,null);
  assert.equal(state.accepted,false);
  state.row={id:request().sourceId,status:"open",updated_at:new Date()};
  await reject(port());
  assert.equal(state.creates,0);
});
