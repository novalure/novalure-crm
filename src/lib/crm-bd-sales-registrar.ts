// Private transaction adapter. The trusted host supplies a verified envelope,
// scoped SALES transaction and signer. No default role or generic Task API.
import { createHash, createPublicKey } from "node:crypto";
import type { SalesAuthority } from "./crm-bd-sales";

type Input = Parameters<SalesAuthority["lockVerified"]>[1];
type AuthorityPins = Readonly<{
  workloadActorId:string; agentId:string; delegatedTaskId:string; delegationPublicKey:string;
}>;
type Evidence = AuthorityPins & Readonly<{
  approvalDigest:string; expiresAt:number; source:"BUSINESS_DEVELOPMENT";
  recipient:"SALES"; origin:"DAILY_RESEARCH"; theme:"construction";
  classification:"NOVALURE_INTERNAL"; syntheticTest:false;
}>;
export type SalesRegistrarHost = Pick<SalesAuthority,"publicKey"|"signReceipt"|"transaction"> & {
  // Authenticate the workload and signature over this exact request, verify
  // the complete canonical D1 result and bind the independently approved target.
  // Return the authenticated delegation key, task, agent and service actor used for verification.
  // Never take this evidence from the request body or a caller-provided digest.
  verifyOriginal(input:Input):Promise<Evidence|null>;
};

type Pins = Omit<Input,"contract"|"operation"|"challenge"> & AuthorityPins & {accepted:boolean;auditReference:string;signerDigest:string;expiry:string};
export function salesRegistrar(host:SalesRegistrarHost):SalesAuthority {
  return {
    publicKey:host.publicKey, signReceipt:bytes=>host.signReceipt(bytes),
    transaction:work=>host.transaction(work),
    async lockVerified(tx,q) {
      const evidence = await host.verifyOriginal(q);
      if (!evidence || evidence.source!=="BUSINESS_DEVELOPMENT" || evidence.recipient!=="SALES" ||
          evidence.syntheticTest!==false || evidence.classification!=="NOVALURE_INTERNAL" ||
          evidence.origin!=="DAILY_RESEARCH" || evidence.theme!=="construction" ||
          !Number.isSafeInteger(evidence.expiresAt) || evidence.expiresAt<=Date.now() ||
          !/^[0-9a-f]{64}$/.test(evidence.approvalDigest)) return null;
      const key = evidence.delegationPublicKey;
      if (typeof key!=="string" || !/^[A-Za-z0-9_-]{59}$/.test(key)) return null;
      const der=Buffer.from(key,"base64url");
      try {
        const parsed=createPublicKey({key:der,format:"der",type:"spki"});
        if (parsed.asymmetricKeyType!=="ed25519" ||
            parsed.export({format:"der",type:"spki"}).toString("base64url")!==key ||
            host.publicKey.export({format:"der",type:"spki"}).equals(der)) return null;
      } catch { return null; }
      const result=await tx.queryOne<{binding:Pins|null}>(
        "select bd_sales_private.begin_read($1::uuid,$2,$3,$4::uuid,$5,$6::bigint) as binding",
        [q.workspaceId,q.requestId,evidence.approvalDigest,q.challenge,q.operation,evidence.expiresAt]);
      const row=result?.binding;
      if (!row || typeof row.accepted!=="boolean" || row.workloadActorId===q.recipientId ||
          row.workloadActorId!==evidence.workloadActorId || row.agentId!==evidence.agentId ||
          row.delegatedTaskId!==evidence.delegatedTaskId || row.delegationPublicKey!==key) return null;
      const {expiry,accepted,...pins}=row;
      return {...pins,source:evidence.source,recipient:evidence.recipient,classification:evidence.classification,
        origin:evidence.origin,theme:evidence.theme,syntheticTest:false,
        expiresAt:Math.min(Number(expiry),evidence.expiresAt),
        state:accepted?"ACCEPTED":"UNCLAIMED",canCreate:!accepted && q.operation==="Ensure"};
    },
    async acceptOnce(tx,b) {
      const row=await tx.queryOne<{id:string}>(`select bd_sales_private.accept_once($1::uuid,$2::uuid) as id`,
        [b.sourceId,b.auditReference]);
      return row?.id===b.sourceId;
    },
  };
}

// Private registrar only. The D1 authority must authenticate the complete
// canonical work and separate SALES allocation before inserting the claim.
// Never source this record from Ensure, a QA reader or the pair mandate alone.
type Claim = Omit<Input,"contract"|"operation"|"challenge"> & Evidence & Readonly<{
  authorityReference:string; originalDigest:string; receiptKeyDigest:string;
  validFrom:number;
}>;
type Scope = Pick<Claim,"workspaceId"|"evelynProjectId"|"runtimeId"|"crmProjectId"|"grantId"|
  "identityId"|"recipientId"|"sourceId"|"revision"|"crmRevision"|"receiptKeyDigest"|"requestId">;
type Reservation = Scope & Readonly<{reservationId:string;runId:string;reservationDigest:string}>;
type Bound = Reservation & Readonly<{workDigest:string}>;
type Grant = Readonly<{
  workloadId:string;workloadActorId:string;grantId:string;actorId:string;projectId:string;
  sourceId:string;agentId:string;taskId:string;publicKey:string;authorityReference:string;
  expiresAt:string;sourceProfile:"PRODUCTION";entity:"Task";departmentId:"SALES";
  scopes:readonly string[];
  module:Readonly<{contractVersion:"crm-autonomous-access-v2";lifecycleMode:"CREATE";
    delegationKind:"DEPARTMENT";parentGrantId:null;readFields:readonly string[];
    writeFields:readonly string[];relatedResources:Readonly<Record<string,string>>}>;
}>;
type ClaimHost = Readonly<{
  // Authenticated host, no request authority. Atomically reserve a single fresh
  // run with NO usable rights. Attest pair, mandate, budget, identity, release,
  // signer, STOP and expiry through the entire first run. Never resume or retry.
  reserveOnce(scope:Scope):Reservation;
  held(reservation:Reservation):boolean;
  // Consume the same durable reservation once. Independently verify created=true
  // and a fresh identical D1 read in this run, canonical digest, deadline and
  // separate SALES approval covering all private claim fields and reservation.
  consumeVerifiedFirst(bound:Bound):Promise<Readonly<{binding:Bound;claim:Claim;created:true}>>;
  // Separate metadata owner calls registerAutonomousCrmAccess only after claim
  // readback. Require actual COMMIT ACK, then independent effective ACL readback.
  registerOnce(bound:Bound,grant:Grant):Promise<boolean>;
  confirmEffective(bound:Bound,grant:Grant):Promise<boolean>;
  // Dedicated metadata transaction only. Own the transaction, exact OID/ACL
  // checks, deadlines, rollback and disconnect. Return only after COMMIT ACK.
  transaction<T>(work:(query:(sql:string,args:string[])=>Promise<number>)=>Promise<T>):Promise<T>;
  // Separate fresh primary RR READ ONLY, compare all columns including expiry,
  // approval and revocation, plus the active pair and original authority.
  confirmOriginal(claim:Claim):Promise<boolean>;
}>;

const hash=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
const uuid=(s:string)=>typeof s==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const pin=(s:string)=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s)&&s!=="0".repeat(64);
const scopeFields = ["workspaceId","evelynProjectId","runtimeId","crmProjectId","grantId","identityId",
  "recipientId","sourceId","revision","crmRevision","receiptKeyDigest","requestId"] as const;
const reservedFields = [...scopeFields,"reservationId","runId","reservationDigest"] as const;
const boundFields = [...reservedFields,"workDigest"] as const;
function exact<T extends object>(input:T,fields:readonly (keyof T)[]):Readonly<T>{
  if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==fields.length||
    fields.some(k=>typeof Object.getOwnPropertyDescriptor(input,k)?.value!=="string"||
      !Object.prototype.propertyIsEnumerable.call(input,k)))throw Error();
  return Object.freeze({...input});
}
export function bindSalesClaim(host:ClaimHost){
  let attempted=false,spent=false,blocked=false,reservation:Reservation|undefined;
  const fail=():never=>{blocked=true;throw Error("BD_SALES_RECONCILE_ONLY")};
  function held(input:Reservation){
    try{
      const x=exact(input,reservedFields);
      if(!blocked&&reservation&&reservedFields.every(k=>x[k]===reservation?.[k])&&
         host.held(reservation)===true&&!blocked)return true;
    }catch{ /* terminal */ }
    blocked=true;return false;
  }
  function reserve(input:Scope):Reservation{
    if(attempted||blocked)return fail();
    attempted=true;
    try{
      const c=exact(input,scopeFields);
      if(c.workspaceId!=="8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101"||c.crmProjectId!=="f7d83c6b-d08d-4d73-b822-1f1c0b4733d2"||
         ![c.evelynProjectId,c.runtimeId,c.grantId,c.identityId,c.recipientId,c.sourceId].every(uuid)||
         c.identityId===c.recipientId||!pin(c.receiptKeyDigest)||
         ![c.revision,c.crmRevision].every(v=>typeof v==="string"&&/^[0-9a-f]{40}$/.test(v)&&v!=="0".repeat(40))||
         c.requestId!=="bd:work:"+hash(JSON.stringify(["bd-v1",c.workspaceId,c.evelynProjectId,"construction"]))||
         blocked)throw Error();
      const result=exact(host.reserveOnce(c),reservedFields);
      if(scopeFields.some(k=>result[k]!==c[k])||!uuid(result.reservationId)||!uuid(result.runId)||
         result.runId===result.reservationId||!pin(result.reservationDigest))throw Error();
      reservation=result;
      if(!held(result))throw Error();
      return result;
    }catch{return fail()}
  }
  async function activateOnce(input:Bound):Promise<Bound>{
    if(spent||!reservation||blocked)return fail();
    spent=true;
    const saved=reservation;
    try{
      const bound=exact(input,boundFields);
      if(reservedFields.some(k=>bound[k]!==saved[k])||!pin(bound.workDigest)||!held(saved))throw Error();
      const original=await host.consumeVerifiedFirst(bound);
      const binding=exact(original.binding,boundFields);
      const c=Object.freeze({...original.claim});
      if(!held(saved)||original.created!==true||boundFields.some(k=>binding[k]!==bound[k])||
         scopeFields.some(k=>bound[k]!==c[k])||bound.workDigest!==c.workDigest||
         ![c.workloadActorId,c.delegatedTaskId,c.authorityReference].every(uuid)||
         c.source!=="BUSINESS_DEVELOPMENT"||c.recipient!=="SALES"||c.theme!=="construction"||
         c.origin!=="DAILY_RESEARCH"||c.classification!=="NOVALURE_INTERNAL"||c.syntheticTest!==false||
         c.workloadActorId===c.recipientId||![c.workDigest,c.approvalDigest,c.originalDigest,c.receiptKeyDigest].every(pin)||
         typeof c.agentId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(c.agentId)||
         typeof c.delegationPublicKey!=="string"||!/^[A-Za-z0-9_-]{59}$/.test(c.delegationPublicKey))throw Error();
      const der=Buffer.from(c.delegationPublicKey,"base64url");
      const key=createPublicKey({type:"spki",format:"der",key:der});
      if(key.asymmetricKeyType!=="ed25519"||key.export({type:"spki",format:"der"}).toString("base64url")!==c.delegationPublicKey||
         hash(der)===c.receiptKeyDigest)throw Error();
      const live=()=>{
        if(!held(saved)||!Number.isSafeInteger(c.validFrom)||!Number.isSafeInteger(c.expiresAt)||
           c.validFrom<=0||Date.now()<c.validFrom||Date.now()>=c.expiresAt)throw Error();
      };
      live();
      const from=new Date(c.validFrom).toISOString(),until=new Date(c.expiresAt).toISOString();

      const inserted=Symbol("claim");
      let started=false;
      const ack=await host.transaction(async query=>{
        if(started)throw Error();
        started=true;
        live();
        // RETURN takes FOR UPDATE. Take a new snapshot after any wait.
        if(await query(`select singleton from bd_sales_private.actor_pair
          where singleton and worker=$1::uuid and recipient=$2::uuid
          and created_in<>pg_current_xact_id() and current_setting('transaction_isolation')='read committed'
          and current_setting('synchronous_commit')='on' for share`,[c.workloadActorId,c.recipientId])!==1)throw Error();
        live();
        if(await query(`insert into bd_sales_private.claim
          (workspace_id,request_id,source_id,grant_id,workload_id,recipient_id,project_id,
           evelyn_project_id,runtime_id,work_digest,revision,crm_revision,receipt_key_digest,
           approval_digest,valid_from,expires_at,workload_actor_id,agent_id,delegated_task_id,delegation_public_key)
          select m.workspace_id,$1,$2::uuid,$3::uuid,$4::uuid,p.recipient,m.project_id,
            $5::uuid,$6::uuid,$7,$8,$9,$10,$11,$12::timestamptz,$13::timestamptz,p.worker,$14,$15::uuid,$16
          from bd_sales_private.actor_mandate m
          join bd_sales_private.mandate_readback r using(singleton,guard_xid)
          join bd_sales_private.actor_pair p using(singleton)
          where m.singleton and m.authority_reference=$17 and m.original_digest=$18
            and m.workspace_id=$19::uuid and m.project_id=$20::uuid
            and p.worker=$21::uuid and p.recipient=$22::uuid
            and not exists(select from bd_sales_private.actor_return)
            and $12::timestamptz<=clock_timestamp() and clock_timestamp()<$13::timestamptz
            and $13::timestamptz<=m.valid_until`,
          [c.requestId,c.sourceId,c.grantId,c.identityId,c.evelynProjectId,c.runtimeId,c.workDigest,
           c.revision,c.crmRevision,c.receiptKeyDigest,c.approvalDigest,from,until,c.agentId,
           c.delegatedTaskId,c.delegationPublicKey,c.authorityReference,c.originalDigest,c.workspaceId,
           c.crmProjectId,c.workloadActorId,c.recipientId])!==1)throw Error();
        live();
        return inserted;
      });
      if(ack!==inserted)throw Error();
      live();
      if(await host.confirmOriginal(c)!==true)throw Error();
      live();
      const grant:Grant=Object.freeze({
        workloadId:c.identityId,workloadActorId:c.workloadActorId,grantId:c.grantId,actorId:c.recipientId,
        projectId:c.crmProjectId,sourceId:c.sourceId,agentId:c.agentId,taskId:c.delegatedTaskId,
        publicKey:c.delegationPublicKey,authorityReference:c.authorityReference,expiresAt:until,
        sourceProfile:"PRODUCTION",entity:"Task",departmentId:"SALES",
        scopes:Object.freeze(["crm.tasks.read","crm.tasks.create"]),
        module:Object.freeze({contractVersion:"crm-autonomous-access-v2",lifecycleMode:"CREATE",
          delegationKind:"DEPARTMENT",parentGrantId:null,readFields:Object.freeze(["status"]),
          writeFields:Object.freeze(["title"]),relatedResources:Object.freeze({})})
      });
      live();
      if(await host.registerOnce(bound,grant)!==true)throw Error();
      live();
      if(await host.confirmEffective(bound,grant)!==true)throw Error();
      live();
      return bound;
    }catch{return fail()}
  }
  return Object.freeze({reserve,held,activateOnce});
}
