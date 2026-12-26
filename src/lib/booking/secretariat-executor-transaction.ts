import "server-only";
import type { SecretariatGraphFacts } from "./secretariat-graph-facts";
import { createHash } from "node:crypto";
import { Pool, type PoolClient } from "@neondatabase/serverless";
import { getCrmMachineBearer, verifyCrmMachineToken, type CrmMachineAuthOptions } from "@/lib/crm-machine-auth";
import { getTrustedAuthClientIp, protectLowEntropyValue } from "@/lib/auth/auth-security";
import { studioEnquiryProject } from "@/lib/studio-enquiry-contract";
import { crmCanonicalPayload, crmPayloadDigest } from "@/lib/crm-command";
import { digestSecretariatTestDecision, parseSecretariatTestDecision, verifySecretariatTestDecision, type SecretariatTestDecision } from "./secretariat-decision-contract";
import { matchesSecretariatDecisionScope, snapshotSecretariatBookingDispatch, type SecretariatBookingSnapshot } from "./secretariat-booking-payload";
import { secretariatSessionRequestBytes, snapshotSecretariatSessionRequest, verifySecretariatSessionRequest } from "./secretariat-session-contract";
import { secretariatSessionReviewBytes, snapshotSecretariatSessionReview } from "./secretariat-session-review-contract";
import { verifySecretariatSessionReviewProof } from "./secretariat-session-review-proof";
import {secretariatRefreshReviewBytes,snapshotSecretariatRefreshReview} from "./secretariat-refresh-review-contract";
import {refreshReviewProofExpiry,verifySecretariatRefreshReviewProof} from "./secretariat-refresh-review-proof";
import {secretariatRefreshStartBytes,snapshotSecretariatRefreshStart} from "./secretariat-refresh-start-contract";
import {refreshStartProofExpiry,verifySecretariatRefreshStartProof} from "./secretariat-refresh-start-proof";

// Dedicated transport only. This does not authenticate a workload, verify a
// signature, authorize an action or make the staged RPCs executable. Its
// restricted callback must never be treated as an authorization decision.
const executorRole="novalure_secretariat_booking_executor";
// Matches the repository's existing CRM production target profile. Separate
// target/readback/release qualification is still required before activation.
const targetHost="ep-wandering-union-alem0781-pooler.c-3.eu-central-1.aws.neon.tech";
const targetProject="misty-cloud-70835427",targetBranch="br-spring-night-alyu48yp",targetDatabase="neondb";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash=/^[a-f0-9]{64}$/;
type ExecutorPool = Readonly<{ connect(): Promise<PoolClient> }>;
export type SecretariatExecutorTransaction = Readonly<{
  lockTransport(grantId:string,decisionHash:string):Promise<string|null>;
  consumeNonce(grantId:string,decisionHash:string,requestHash:string,nonce:string,expiresAt:number):Promise<boolean>;
}>;
type TestAuth = Readonly<{ machineAuth:CrmMachineAuthOptions; receiver:NodeJS.ProcessEnv }>;
type PrivateTransaction = { queryRows<T>(sql:string,args:readonly unknown[]):Promise<T[]>; bindingStarted:boolean; verifiedExpiresAt?:number; commitDeadline?:string; testAuth?:TestAuth };
const transactions=new WeakMap<SecretariatExecutorTransaction,PrivateTransaction>();
const sessionStatusMethod:unique symbol=Symbol("secretariat-session-status");
const sessionIssueMethod:unique symbol=Symbol("secretariat-session-issue");
const sessionReviewMethod:unique symbol=Symbol("secretariat-session-review");
const dispatchReceiptMethod:unique symbol=Symbol("secretariat-dispatch-receipt");
const operationClaimMethod:unique symbol=Symbol("secretariat-operation-claim");
let cached:Pool|null=null, cachedUrl="";
const unavailable=():never=>{throw new Error("SECRETARIAT_EXECUTOR_UNAVAILABLE");};

/** Fixed target profile only; never returns or logs connection material. */
export function isSecretariatExecutorTargetUrl(raw:unknown):boolean {
  if(typeof raw!=="string")return false;
  try {
    const url=new URL(raw);
    return ["postgres:","postgresql:"].includes(url.protocol)&&decodeURIComponent(url.username)===executorRole&&
      !!url.password&&url.hostname===targetHost&&(!url.port||url.port==="5432")&&url.pathname===`/${targetDatabase}`&&!url.hash&&
      url.searchParams.getAll("sslmode").length===1&&["require","verify-full"].includes(url.searchParams.get("sslmode")??"")&&
      url.searchParams.getAll("channel_binding").length<=1&&
      [...url.searchParams].every(([key,value])=>key==="sslmode"||(key==="channel_binding"&&value==="require"));
  } catch{return false;}
}
async function executorPool():Promise<{pool:ExecutorPool;databaseName:string}> {
  const raw=process.env.SECRETARIAT_BOOKING_DATABASE_URL;
  if(!raw||!isSecretariatExecutorTargetUrl(raw))return unavailable();
  if(cached&&cachedUrl!==raw)return unavailable();
  if(!cached)try {cached=new Pool({connectionString:raw,max:2,idleTimeoutMillis:10_000,allowExitOnIdle:true});cachedUrl=raw;}
  catch{return unavailable();}
  return {pool:cached,databaseName:targetDatabase};
}

// The role is independently checked on the actual connection. PUBLIC grants,
// inherited privileges or ownership must not silently give it wider access.
const roleCheck=`select (
 current_user=$1 and session_user=$1 and current_database()=$2
 and current_setting('neon.project_id',true)=$3 and current_setting('neon.branch_id',true)=$4
 and current_setting('session_replication_role')='origin'
 and r.rolcanlogin and not r.rolinherit and not r.rolsuper and not r.rolbypassrls
 and not r.rolcreatedb and not r.rolcreaterole and not r.rolreplication
 and not exists(select 1 from pg_auth_members m where m.member=r.oid)
 and not exists(select 1 from pg_namespace n where n.nspname !~ '^pg_' and n.nspname<>'information_schema'
   and (n.nspowner=r.oid or has_schema_privilege(r.oid,n.oid,'CREATE')))
 and not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname !~ '^pg_' and n.nspname<>'information_schema' and
   (c.relowner=r.oid or (c.relkind in ('r','p','v','m','f') and
      (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
     or (c.relkind='S' and has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE'))))
 and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname !~ '^pg_' and n.nspname<>'information_schema' and (p.proowner=r.oid or
    (has_function_privilege(r.oid,p.oid,'EXECUTE') and p.oid not in (
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_principal(text,text,text,text,text,uuid,text)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_lock(uuid,text,uuid)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_consume(uuid,text,text,uuid,bigint,uuid)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_check_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamp with time zone,text,text,date)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_session_status(uuid,uuid,text,uuid,uuid,text)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_issue_session(uuid,uuid,text,uuid,text,uuid,uuid,text,text)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_session_review_lock(uuid,uuid,uuid,text,uuid,uuid)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_session_review_request(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_bind_dispatch(uuid,uuid,text,uuid,uuid,uuid,uuid,text,text)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_claim_confirm(uuid,uuid,text,uuid,uuid,uuid,text,text,text)')::oid,0),
      coalesce(to_regprocedure('public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint)')::oid,0),
      coalesce(to_regprocedure('public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text)')::oid,0),
      coalesce(to_regprocedure('public.crm_secretariat_booking_executor_claim_hold(uuid,uuid,text,uuid,uuid,text,text)')::oid,0)))))
 ) as safe from pg_roles r where r.rolname=current_user`;

/** Fixed SQL operations on one dedicated connection/transaction. The staged
 * RPCs currently deny this role; grant them no access until independently
 * qualified together with the actual signed claim and session binding. */
export async function withSecretariatExecutorTransaction<T>(
  work:(tx:SecretariatExecutorTransaction)=>Promise<T>,
  test?:Readonly<{pool:ExecutorPool;databaseName:string;timeoutMs?:number;auth?:TestAuth}>,
):Promise<T> {
  if(test&&(process.env.NODE_ENV!=="test"||process.env.VERCEL_ENV))return unavailable();
  const {pool,databaseName}=test??await executorPool();
  const timeoutMs=test?.timeoutMs??10_000;
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<10||timeoutMs>30_000)return unavailable();
  const deadlineAt=Date.now()+timeoutMs;
  let client:PoolClient;
  let expired=false, acquisitionTimer:ReturnType<typeof setTimeout>|undefined;
  const connecting=Promise.resolve().then(()=>pool.connect()).then(connection=>{if(expired)connection.release(true);return connection;});
  try {client=await Promise.race([connecting,new Promise<never>((_,reject)=>{
    acquisitionTimer=setTimeout(()=>{expired=true;reject(new Error("timeout"));},timeoutMs);
  })]);}catch{expired=true;return unavailable();}finally{if(acquisitionTimer)clearTimeout(acquisitionTimer);}
  let active=false, begun=false, failed=false, released=false, commitAttempted=false, commitConfirmed=false, timedOut=false, commitClockUnconfirmed=false;
  let deadlineTimer:ReturnType<typeof setTimeout>|undefined;
  const deadline=new Promise<never>((_,reject)=>{
    deadlineTimer=setTimeout(()=>{timedOut=true;active=false;if(!released){client.release(true);released=true;}reject(new Error("timeout"));},
      Math.max(0,deadlineAt-Date.now()));
  });
  const bounded=<R>(operation:Promise<R>):Promise<R>=>Promise.race([operation,deadline]);
  let pending:Promise<void>=Promise.resolve();
  const queryRows=async<T>(sql:string,args:readonly unknown[]):Promise<T[]>=>{
    if(!active||failed)return unavailable();
    const scheduled=pending.then(async()=>{
      if(!active||failed)return unavailable();
      return client.query(sql,[...args]);
    });
    pending=scheduled.then(()=>undefined,()=>{failed=true;});
    try {const result=await scheduled;if(!active||timedOut||failed)return unavailable();return result.rows as T[];}
    catch {failed=true;return unavailable();}
  };
  const query=async<T>(sql:string,args:readonly unknown[]):Promise<T|null>=>(await queryRows<T>(sql,args))[0]??null;
  const tx:SecretariatExecutorTransaction=Object.freeze({
    async lockTransport(grantId:string,decisionHash:string){
      if(!test)return unavailable();
      if(!uuid.test(grantId)||!hash.test(decisionHash))return unavailable();
      const row=await query<{key:string|null}>("select public.crm_secretariat_booking_lock_transport($1::uuid,$2::text) as key",[grantId,decisionHash]);
      if(row?.key===null)return null;
      if(typeof row?.key!=="string"||!/^[A-Za-z0-9_-]{59}$/.test(row.key))return unavailable();
      return row.key;
    },
    async consumeNonce(grantId:string,decisionHash:string,requestHash:string,nonce:string,expiresAt:number){
      if(!test)return unavailable();
      if(!uuid.test(grantId)||!hash.test(decisionHash)||!hash.test(requestHash)||!uuid.test(nonce)||!Number.isSafeInteger(expiresAt))return unavailable();
      const row=await query<{accepted:boolean}>("select public.crm_secretariat_booking_consume_nonce($1::uuid,$2::text,$3::text,$4::uuid,$5::bigint) as accepted",
        [grantId,decisionHash,requestHash,nonce,expiresAt]);
      return row?.accepted===true;
    },
  });
  transactions.set(tx,{queryRows,bindingStarted:false,...(test?.auth?{testAuth:test.auth}:{})});
  try {
    const checked=await bounded(client.query<{safe:boolean}>(roleCheck,[executorRole,databaseName,targetProject,targetBranch]));
    if(checked.rows[0]?.safe!==true)return unavailable();
    await bounded(client.query("begin"));
    begun=true;
    await bounded(client.query("set local statement_timeout = '5s'"));
    await bounded(client.query("set local lock_timeout = '5s'"));
    active=true;
    const result=await bounded(work(tx));
    await bounded(pending);
    if(failed)return unavailable();
    const target=await bounded(client.query<{safe:boolean}>(`select (current_database()=$1 and
      current_setting('neon.project_id',true)=$2 and current_setting('neon.branch_id',true)=$3 and
      current_setting('session_replication_role')='origin') as safe`,[databaseName,targetProject,targetBranch]));
    if(target.rows[0]?.safe!==true)return unavailable();
    const expiresAt=transactions.get(tx)?.verifiedExpiresAt;
    const commitDeadline=transactions.get(tx)?.commitDeadline;
    if(expiresAt!==undefined&&expiresAt<=Math.floor(Date.now()/1000))return unavailable();
    if(commitDeadline){const clock=await bounded(client.query<{valid:boolean}>("select clock_timestamp() < $1::timestamptz as valid",[commitDeadline]));
      if(clock.rows.length!==1||clock.rows[0]?.valid!==true)return unavailable();}
    active=false;
    commitAttempted=true;
    const committed=await bounded(client.query("commit"));
    if(committed.command!=="COMMIT")return unavailable();
    commitConfirmed=true;
    if(expiresAt!==undefined&&expiresAt<=Math.floor(Date.now()/1000))throw new Error("committed expired");
    if(commitDeadline){commitClockUnconfirmed=true;
      const clock=await bounded(client.query<{valid:boolean}>("select clock_timestamp() < $1::timestamptz as valid",[commitDeadline]));
      if(clock.rows.length!==1||typeof clock.rows[0]?.valid!=="boolean")throw new Error("clock unconfirmed");
      commitClockUnconfirmed=false;if(!clock.rows[0]!.valid)throw new Error("committed expired");}
    return result;
  } catch {
    active=false;
    if(commitConfirmed&&commitClockUnconfirmed)throw new Error("SECRETARIAT_EXECUTOR_COMMITTED_UNCONFIRMED");
    if(commitConfirmed)throw new Error("SECRETARIAT_EXECUTOR_COMMITTED_EXPIRED");
    if(commitAttempted){if(!released){client.release(true);released=true;}throw new Error("SECRETARIAT_EXECUTOR_COMMIT_UNKNOWN");}
    if(begun&&!timedOut)try {await bounded(client.query("rollback"));}catch{if(!released){client.release(true);released=true;}}
    return unavailable();
  } finally {active=false;transactions.delete(tx);if(deadlineTimer)clearTimeout(deadlineTimer);if(!released)client.release();}
}

/** Bind only server-verified OIDC claims to the principal locked by the
 * dedicated DB resolver. No caller-supplied scope is used as authority. This
 * is not a signed request check, action authorization, or booking claim. */
export async function bindSecretariatExecutorWorkload(tx:SecretariatExecutorTransaction,request:Pick<Request,"headers">,raw:unknown,sessionId:string):Promise<Readonly<{
  candidate:Readonly<SecretariatTestDecision>; decisionHash:string;
  verifyAndConsume(proof:string,signature:string,dispatch:unknown):Promise<SecretariatBookingSnapshot|null>;
}>> {
  const state=transactions.get(tx);
  if(!state||state.bindingStarted)return unavailable();
  state.bindingStarted=true;
  try {
    const candidate=parseSecretariatTestDecision(raw), decisionHash=digestSecretariatTestDecision(candidate);
    if(!uuid.test(sessionId))return unavailable();
    const token=getCrmMachineBearer(request.headers);if(!token)return unavailable();
    const claims=await verifyCrmMachineToken(token,state.testAuth?.machineAuth),env=state.testAuth?.receiver??process.env;
    if(env.VERCEL!=="1"||env.VERCEL_ENV!=="production"||env.VERCEL_PROJECT_ID!==studioEnquiryProject||
        env.VERCEL_DEPLOYMENT_ID!==candidate.receiverDeploymentId||env.VERCEL_GIT_COMMIT_SHA!==candidate.receiverRevision||
        claims.workspaceId!==candidate.workspaceId||claims.expiresAt<=Math.floor(Date.now()/1000))return unavailable();
    state.verifiedExpiresAt=claims.expiresAt;
    const rows=await state.queryRows<{principal_id:string;workspace_id:string;actor_user_id:string}>(
      "select * from public.crm_secretariat_booking_executor_principal($1,$2,$3,$4,$5,$6::uuid,$7)",
      [claims.issuer,claims.audience,claims.projectId,claims.ownerId,claims.subject,claims.workspaceId,claims.environment]);
    if(rows.length!==1)return unavailable();
    const principal=rows[0]!;
    if(principal.principal_id!==candidate.principalId||principal.workspace_id!==candidate.workspaceId||
        principal.actor_user_id!==candidate.actorUserId||!uuid.test(principal.principal_id)||!uuid.test(principal.actor_user_id))return unavailable();
    const context=await state.queryRows<{tenant:string;actor:string}>(
      "select set_config('app.tenant_id',$1,true) as tenant,set_config('app.actor_id',$2,true) as actor",
      [principal.workspace_id,principal.actor_user_id]);
    if(context.length!==1||context[0]!.tenant!==principal.workspace_id||context[0]!.actor!==principal.actor_user_id)return unavailable();
    const source=await state.queryRows<{allowed:boolean}>("select public.crm_secretariat_booking_executor_source($1::uuid,$2::text,$3::uuid) as allowed",
      [candidate.grantId,decisionHash,principal.principal_id]);
    if(source.length!==1||source[0]!.allowed!==true||claims.expiresAt<=Math.floor(Date.now()/1000))return unavailable();
    const current=()=>{if(claims.expiresAt<=Math.floor(Date.now()/1000))return unavailable();};
    const verifyAndConsume=async(proof:string,signature:string,dispatch:unknown)=>{
        let captured:SecretariatBookingSnapshot;try{captured=snapshotSecretariatBookingDispatch(dispatch);}catch{return null;}
        if(!matchesSecretariatDecisionScope(captured,candidate))return null;
        current();const rows=await state.queryRows<{key:string|null}>(
        "select public.crm_secretariat_booking_executor_lock($1::uuid,$2::text,$3::uuid) as key",
        [candidate.grantId,decisionHash,principal.principal_id]);
        if(rows.length!==1)return unavailable();const key=rows[0]!.key;
        if(key===null)return null;if(typeof key!=="string"||!/^[A-Za-z0-9_-]{59}$/.test(key))return unavailable();
        const verified=verifySecretariatTestDecision({candidate,request:captured,publicKey:key,proof,signature,nowSeconds:Math.floor(Date.now()/1000)});
        if(!verified||verified.expiresAt>claims.expiresAt)return null;current();
        state.verifiedExpiresAt=Math.min(state.verifiedExpiresAt??claims.expiresAt,verified.expiresAt);
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const actual=verified.dispatch;
        const payload=await state.queryRows<{allowed:boolean}>(
          "select public.crm_secretariat_booking_executor_check_payload($1::uuid,$2::uuid,$3::text,$4::uuid,$5::text,$6::uuid,$7::uuid,$8::timestamptz,$9::text,$10::text,$11::date) as allowed",
          [principal.principal_id,candidate.grantId,decisionHash,sessionId,actual.action,
           actual.action==="confirm"?actual.body.bookingId:actual.action==="status"&&"bookingId" in actual.body?actual.body.bookingId:null,
           actual.action==="hold"?actual.body.idempotencyKey:actual.action==="status"&&"idempotencyKey" in actual.body?actual.body.idempotencyKey:null,
           actual.action==="hold"?actual.body.startsAt:null,
           actual.action==="hold"?createHash("sha256").update(actual.body.recipientEmail,"utf8").digest("hex"):null,
           actual.action==="confirm"?crmPayloadDigest(actual.body.summary):null,
           actual.action==="availability"?actual.body.date:null]);
        current();
        if(payload.length!==1||payload[0]!.allowed!==true)return null;
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const consumed=await state.queryRows<{accepted:boolean}>(
          "select public.crm_secretariat_booking_executor_consume($1::uuid,$2::text,$3::text,$4::uuid,$5::bigint,$6::uuid) as accepted",
          [candidate.grantId,decisionHash,crmPayloadDigest(verified.dispatch),verified.nonce,verified.expiresAt,principal.principal_id]);
        current();
        if(consumed.length!==1||consumed[0]!.accepted!==true)return null;
        state.verifiedExpiresAt=Math.min(state.verifiedExpiresAt??claims.expiresAt,verified.expiresAt);
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        return {dispatch:verified.dispatch,nonce:verified.nonce};
    };
    return Object.freeze({candidate,decisionHash,
      async verifyAndConsume(proof:string,signature:string,dispatch:unknown){
        return (await verifyAndConsume(proof,signature,dispatch))?.dispatch??null;
      },
      async [dispatchReceiptMethod](proof:string,signature:string,raw:unknown,bookingId:string,operationId:string,facts:SecretariatGraphFacts){
        const verified=await verifyAndConsume(proof,signature,raw);
        if(!verified || verified.dispatch.action!=="confirm" || verified.dispatch.body.bookingId!==bookingId ||
          facts.recipientHash!==candidate.testRecipientDigest || facts.recipientName!=="" || facts.organizerId!==candidate.organizerId ||
          facts.subject!==candidate.eventTitle || facts.start!==candidate.selectedStart || facts.end!==candidate.selectedEnd ||
          facts.connectionId!==candidate.connectionId || facts.connectionRevision!==candidate.connectionRevision || facts.calendarId!==candidate.calendarId ||
          facts.operationId!==operationId || facts.bookingMarker!==candidate.workspaceId+":"+bookingId ||
          facts.attendeeCount!==1 || facts.location!=="" || facts.timeZone!=="UTC" ||
          facts.isOnlineMeeting!==true || facts.onlineMeetingProvider!=="teamsForBusiness")return unavailable();
        const result=await state.queryRows<{bound:boolean}>(
          "select public.crm_secretariat_bind_dispatch($1,$2,$3,$4,$5,$6,$7,$8,$9) as bound",
          [principal.principal_id,candidate.grantId,decisionHash,sessionId,bookingId,operationId,verified.nonce,crmPayloadDigest(facts),crmPayloadDigest(verified.dispatch)]);
        if(result.length!==1||result[0]?.bound!==true)return unavailable();
        return Object.freeze({ grantId: candidate.grantId,
          expiresAt: Math.min(state.verifiedExpiresAt! * 1000, Date.parse(candidate.expiresAt)),
          binding: crmPayloadDigest({ domain: "secretariat-outlook-create-v1", decision: decisionHash,
            confirmation: crmPayloadDigest(verified.dispatch), proof, signature, graph: facts }) });
      },
      async [operationClaimMethod](proof:string,signature:string,rawOperation:unknown){
        const verified=await verifyAndConsume(proof,signature,rawOperation);
        if(!verified || (verified.dispatch.action!=="hold" && verified.dispatch.action!=="confirm"))return unavailable();
        const dispatch=verified.dispatch;
        const identity=[principal.principal_id,candidate.grantId,decisionHash,sessionId,verified.nonce];
        const requestBytes=crmCanonicalPayload(dispatch),bodyBytes=crmCanonicalPayload(dispatch.body);
        const rows=dispatch.action==="hold"
          ? await state.queryRows<{result:unknown}>(
            "select public.crm_secretariat_booking_executor_claim_hold($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid,$6::text,$7::text) as result",
            [...identity,requestBytes,bodyBytes])
          : await state.queryRows<{result:unknown}>(
            "select public.crm_secretariat_booking_executor_claim_confirm($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid,$6::uuid,$7::text,$8::text,$9::text) as result",
            [...identity,dispatch.body.bookingId,requestBytes,bodyBytes,crmCanonicalPayload(dispatch.body.summary)]);
        const expectedBooking=dispatch.action==="confirm"?dispatch.body.bookingId:null;
        current();if(state.verifiedExpiresAt===undefined||state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const value=rows.length===1?rows[0]!.result:null;
        if(!value||typeof value!=="object"||Array.isArray(value))return unavailable();
        const result=value as Record<string,unknown>;
        if(Object.keys(result).sort().join(",")!=="bookingId,claimed,coreKey,errorCode,operationId,state"||
          typeof result.claimed!=="boolean"||typeof result.operationId!=="string"||!uuid.test(result.operationId)||
          typeof result.coreKey!=="string"||!uuid.test(result.coreKey)||
          !(result.bookingId===null||(typeof result.bookingId==="string"&&uuid.test(result.bookingId)))||
          !(result.errorCode===null||typeof result.errorCode==="string")||
          !["attempting","succeeded","unknown","rejected"].includes(String(result.state)))return unavailable();
        if(dispatch.action==="confirm" && result.bookingId!==expectedBooking)return unavailable();
        if(result.claimed){
          if(result.state!=="attempting"||result.bookingId!==expectedBooking||result.errorCode!==null)return unavailable();
          return Object.freeze({status:"CLAIMED" as const,operationId:result.operationId,coreKey:result.coreKey});
        }
        // Existing work must only be reconciled, never dispatched again.
        return Object.freeze({status:"EXISTING" as const,operationId:result.operationId,state:String(result.state),bookingId:result.bookingId});
      },
      async [sessionReviewMethod](proof:string,signature:string,rawReview:unknown){
        const request=snapshotSecretariatSessionReview(rawReview);
        if(request.body.sessionId!==sessionId)return unavailable();
        current();const locked=await state.queryRows<{key:string|null}>(
          "select public.crm_secretariat_session_review_lock($1::uuid,$2::uuid,$3::uuid,$4::text,$5::uuid,$6::uuid) as key",
          [principal.principal_id,request.body.reviewGrantId,candidate.grantId,decisionHash,sessionId,request.body.operationId]);
        if(locked.length!==1||typeof locked[0]!.key!=="string")return unavailable();
        const verified=verifySecretariatSessionReviewProof({reviewGrantId:request.body.reviewGrantId,publicKey:locked[0]!.key,
          bookingKeyDigest:candidate.delegationKeyDigest,decisionHash,request,proof,signature,nowSeconds:Math.floor(Date.now()/1000)});
        if(!verified||verified.expiresAt>claims.expiresAt)return unavailable();
        state.verifiedExpiresAt=Math.min(state.verifiedExpiresAt??claims.expiresAt,verified.expiresAt);
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const rows=await state.queryRows<{result:unknown}>(
          "select public.crm_secretariat_session_review_request($1::uuid,$2::uuid,$3::uuid,$4::text,$5::uuid,$6::uuid,$7::uuid,$8::bigint,$9::text) as result",
          [principal.principal_id,request.body.reviewGrantId,candidate.grantId,decisionHash,sessionId,request.body.operationId,
            verified.nonce,verified.expiresAt,secretariatSessionReviewBytes(verified.request).toString("utf8")]);
        current();if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const result=rows.length===1?rows[0]!.result:null;
        if(!result||typeof result!=="object"||Array.isArray(result))return unavailable();
        const record=result as Record<string,unknown>;
        if(Object.keys(record).sort().join(",")!=="status,taskId"||(record.status!=="CREATED"&&record.status!=="REPLAY")||
          typeof record.taskId!=="string"||!uuid.test(record.taskId))return unavailable();
        return Object.freeze({status:record.status,taskId:record.taskId});
      },
      async [sessionStatusMethod](proof:string,signature:string,rawStatus:unknown){
        const status=snapshotSecretariatSessionRequest(rawStatus);
        if(status.action!=="session_status"||status.body.sessionId!==sessionId)return unavailable();
        current();const locked=await state.queryRows<{key:string|null}>(
          "select public.crm_secretariat_booking_executor_lock($1::uuid,$2::text,$3::uuid) as key",
          [candidate.grantId,decisionHash,principal.principal_id]);
        if(locked.length!==1||typeof locked[0]!.key!=="string")return unavailable();
        const verified=verifySecretariatSessionRequest({candidate,request:status,publicKey:locked[0]!.key,proof,signature,nowSeconds:Math.floor(Date.now()/1000)});
        if(!verified||verified.expiresAt>claims.expiresAt)return unavailable();
        state.verifiedExpiresAt=Math.min(state.verifiedExpiresAt??claims.expiresAt,verified.expiresAt);
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const consumed=await state.queryRows<{accepted:boolean}>(
          "select public.crm_secretariat_booking_executor_consume($1::uuid,$2::text,$3::text,$4::uuid,$5::bigint,$6::uuid) as accepted",
          [candidate.grantId,decisionHash,crmPayloadDigest(verified.request),verified.nonce,verified.expiresAt,principal.principal_id]);
        if(consumed.length!==1||consumed[0]!.accepted!==true||state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const rows=await state.queryRows<{status:string}>(
          "select public.crm_secretariat_booking_executor_session_status($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid,$6::text) as status",
          [principal.principal_id,candidate.grantId,decisionHash,verified.request.body.operationId,verified.request.body.sessionId,verified.request.body.tokenHash]);
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const value=rows.length===1?rows[0]!.status:null;
        if(value!=="MATCHED"&&value!=="CONFLICT"&&value!=="UNAVAILABLE")return unavailable();
        return value;
      },
      async [sessionIssueMethod](proof:string,signature:string,rawIssue:unknown,trustedIpHash:string){
        const issue=snapshotSecretariatSessionRequest(rawIssue);
        if(issue.action!=="session"||issue.body.sessionId!==sessionId||!hash.test(trustedIpHash))return unavailable();
        current();const locked=await state.queryRows<{key:string|null}>(
          "select public.crm_secretariat_booking_executor_lock($1::uuid,$2::text,$3::uuid) as key",
          [candidate.grantId,decisionHash,principal.principal_id]);
        if(locked.length!==1||typeof locked[0]!.key!=="string")return unavailable();
        const verified=verifySecretariatSessionRequest({candidate,request:issue,publicKey:locked[0]!.key,proof,signature,nowSeconds:Math.floor(Date.now()/1000)});
        if(!verified||verified.expiresAt>claims.expiresAt)return unavailable();
        state.verifiedExpiresAt=Math.min(state.verifiedExpiresAt??claims.expiresAt,verified.expiresAt);
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const consumed=await state.queryRows<{accepted:boolean}>(
          "select public.crm_secretariat_booking_executor_consume($1::uuid,$2::text,$3::text,$4::uuid,$5::bigint,$6::uuid) as accepted",
          [candidate.grantId,decisionHash,crmPayloadDigest(verified.request),verified.nonce,verified.expiresAt,principal.principal_id]);
        if(consumed.length!==1||consumed[0]!.accepted!==true||state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const rows=await state.queryRows<{status:string}>(
          "select public.crm_secretariat_booking_executor_issue_session($1::uuid,$2::uuid,$3::text,$4::uuid,$5::text,$6::uuid,$7::uuid,$8::text,$9::text) as status",
          [principal.principal_id,candidate.grantId,decisionHash,verified.nonce,secretariatSessionRequestBytes(verified.request).toString("utf8"),
            verified.request.body.operationId,verified.request.body.sessionId,verified.request.body.tokenHash,trustedIpHash]);
        if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
        const value=rows.length===1?rows[0]!.status:null;
        if(value!=="CREATED"&&value!=="REPLAY")return unavailable();
        return value;
      },
    });
  } catch{return unavailable();}
}

export type SecretariatSessionStatus="MATCHED"|"CONFLICT"|"UNAVAILABLE";
export type SecretariatSessionIssueStatus="CREATED"|"REPLAY";
export type SecretariatSessionReviewResult=Readonly<{status:"CREATED"|"REPLAY";taskId:string}>;
export type SecretariatRefreshReviewResult=Readonly<{status:"CREATED"|"REPLAY";taskId:string}>;
export type SecretariatRefreshStartResult=Readonly<{status:"CREATED";attemptId:string}>;
export type SecretariatHoldClaimResult=Readonly<{status:"CLAIMED";operationId:string;coreKey:string}>|
  Readonly<{status:"EXISTING";operationId:string;state:string;bookingId:string|null}>;

/** Commits only a PENDING refresh attempt; this result is not permission to
 * contact Microsoft. Missing acknowledgements require status reconciliation,
 * never a blind second start. The actual provider fence remains unimplemented. */
export async function startSecretariatRefresh(input:{request:Request;start:unknown;proof:string;signature:string},
  test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatRefreshStartResult> {
  const start=snapshotSecretariatRefreshStart(input.start),proof=input.proof,signature=input.signature;
  const token=getCrmMachineBearer(input.request.headers);if(!token)return unavailable();
  return withSecretariatExecutorTransaction(async tx=>{
    const state=transactions.get(tx);if(!state||state.bindingStarted)return unavailable();state.bindingStarted=true;
    const claims=await verifyCrmMachineToken(token,state.testAuth?.machineAuth),env=state.testAuth?.receiver??process.env;
    if(env.VERCEL!=="1"||env.VERCEL_ENV!=="production"||env.VERCEL_PROJECT_ID!==studioEnquiryProject||
      !env.VERCEL_DEPLOYMENT_ID||!/^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA??"")||
      claims.expiresAt<=Math.floor(Date.now()/1000))return unavailable();
    state.verifiedExpiresAt=claims.expiresAt;
    const rows=await state.queryRows<{principal_id:string;workspace_id:string;actor_user_id:string}>(
      "select * from public.crm_secretariat_booking_executor_principal($1,$2,$3,$4,$5,$6::uuid,$7)",
      [claims.issuer,claims.audience,claims.projectId,claims.ownerId,claims.subject,claims.workspaceId,claims.environment]);
    if(rows.length!==1)return unavailable();const principal=rows[0]!;
    if(!uuid.test(principal.principal_id)||!uuid.test(principal.actor_user_id)||principal.workspace_id!==claims.workspaceId)return unavailable();
    const context=await state.queryRows<{tenant:string;actor:string}>(
      "select set_config('app.tenant_id',$1,true) as tenant,set_config('app.actor_id',$2,true) as actor",
      [principal.workspace_id,principal.actor_user_id]);
    if(context.length!==1||context[0]!.tenant!==principal.workspace_id||context[0]!.actor!==principal.actor_user_id)return unavailable();
    const expiry=refreshStartProofExpiry(proof,Math.floor(Date.now()/1000));
    if(expiry===null||expiry>claims.expiresAt)return unavailable();
    const locked=await state.queryRows<{key:string|null}>(
      "select public.crm_booking_refresh_start_lock($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::bigint) as key",
      [principal.principal_id,start.body.startGrantId,start.body.connectionId,start.body.connectionRevision,expiry]);
    if(locked.length!==1||typeof locked[0]!.key!=="string")return unavailable();
    const verified=verifySecretariatRefreshStartProof({publicKey:locked[0]!.key,proof,signature,request:start,nowSeconds:Math.floor(Date.now()/1000)});
    if(!verified||verified.expiresAt!==expiry||expiry<=Math.floor(Date.now()/1000))return unavailable();
    state.verifiedExpiresAt=Math.min(claims.expiresAt,expiry);
    const rows2=await state.queryRows<{result:unknown}>(
      "select public.crm_booking_refresh_start($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::uuid,$7::bigint,$8::text,$9::text) as result",
      [principal.principal_id,start.body.startGrantId,start.body.connectionId,start.body.refreshAttemptId,start.body.connectionRevision,
        verified.nonce,verified.expiresAt,locked[0]!.key,secretariatRefreshStartBytes(verified.request).toString("utf8")]);
    const value=rows2.length===1?rows2[0]!.result:null;
    if(!value||typeof value!=="object"||Array.isArray(value))return unavailable();
    const result=value as Record<string,unknown>,until=result.validUntil;
    if(Object.keys(result).sort().join(",")!=="attemptId,status,validUntil"||result.status!=="CREATED"||
      result.attemptId!==start.body.refreshAttemptId||typeof until!=="string"||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(until)||until.startsWith("0000-")||
      !Number.isFinite(Date.parse(until))||new Date(until).toISOString()!==until||Date.parse(until)>expiry*1000||
      state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
    state.commitDeadline=until;
    return Object.freeze({status:"CREATED" as const,attemptId:start.body.refreshAttemptId});
  },test);
}

/** Inactive, unrouted neutral review. An unknown commit must be reconciled by
 * a separately qualified status path; never automatically repeat this call.
 * RPC EXECUTE and role-check qualification remain deliberately absent. */
export async function requestSecretariatRefreshReview(input:{request:Request;review:unknown;proof:string;signature:string},
  test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatRefreshReviewResult> {
  const review=snapshotSecretariatRefreshReview(input.review),proof=input.proof,signature=input.signature;
  const token=getCrmMachineBearer(input.request.headers);if(!token)return unavailable();
  return withSecretariatExecutorTransaction(async tx=>{
    const state=transactions.get(tx);if(!state||state.bindingStarted)return unavailable();state.bindingStarted=true;
    const claims=await verifyCrmMachineToken(token,state.testAuth?.machineAuth),env=state.testAuth?.receiver??process.env;
    if(env.VERCEL!=="1"||env.VERCEL_ENV!=="production"||env.VERCEL_PROJECT_ID!==studioEnquiryProject||
      !env.VERCEL_DEPLOYMENT_ID||!/^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA??"")||
      claims.expiresAt<=Math.floor(Date.now()/1000))return unavailable();
    state.verifiedExpiresAt=claims.expiresAt;
    const rows=await state.queryRows<{principal_id:string;workspace_id:string;actor_user_id:string}>(
      "select * from public.crm_secretariat_booking_executor_principal($1,$2,$3,$4,$5,$6::uuid,$7)",
      [claims.issuer,claims.audience,claims.projectId,claims.ownerId,claims.subject,claims.workspaceId,claims.environment]);
    if(rows.length!==1)return unavailable();const principal=rows[0]!;
    if(!uuid.test(principal.principal_id)||!uuid.test(principal.actor_user_id)||principal.workspace_id!==claims.workspaceId)return unavailable();
    const context=await state.queryRows<{tenant:string;actor:string}>(
      "select set_config('app.tenant_id',$1,true) as tenant,set_config('app.actor_id',$2,true) as actor",
      [principal.workspace_id,principal.actor_user_id]);
    if(context.length!==1||context[0]!.tenant!==principal.workspace_id||context[0]!.actor!==principal.actor_user_id)return unavailable();
    const expiry=refreshReviewProofExpiry(proof,Math.floor(Date.now()/1000));
    if(expiry===null||expiry>claims.expiresAt)return unavailable();
    const locked=await state.queryRows<{key:string|null}>(
      "select public.crm_booking_refresh_review_lock($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint) as key",
      [principal.principal_id,review.body.reviewGrantId,review.body.connectionId,review.body.refreshAttemptId,expiry]);
    if(locked.length!==1||typeof locked[0]!.key!=="string")return unavailable();
    const verified=verifySecretariatRefreshReviewProof({publicKey:locked[0]!.key,proof,signature,request:review,nowSeconds:Math.floor(Date.now()/1000)});
    if(!verified||verified.expiresAt!==expiry||expiry<=Math.floor(Date.now()/1000))return unavailable();
    state.verifiedExpiresAt=Math.min(claims.expiresAt,expiry);
    const result=await state.queryRows<{result:unknown}>(
      "select public.crm_booking_refresh_review_request($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::text,$8::text) as result",
      [principal.principal_id,review.body.reviewGrantId,review.body.connectionId,review.body.refreshAttemptId,
        verified.nonce,verified.expiresAt,locked[0]!.key,secretariatRefreshReviewBytes(verified.request).toString("utf8")]);
    if(state.verifiedExpiresAt<=Math.floor(Date.now()/1000))return unavailable();
    const value=result.length===1?result[0]!.result:null;
    if(!value||typeof value!=="object"||Array.isArray(value))return unavailable();
    const record=value as Record<string,unknown>;
    if(Object.keys(record).sort().join(",")!=="status,taskId"||(record.status!=="CREATED"&&record.status!=="REPLAY")||
      typeof record.taskId!=="string"||!uuid.test(record.taskId))return unavailable();
    return Object.freeze({status:record.status,taskId:record.taskId});
  },test);
}

/** Commits only the existing channel-operation claim. It does not dispatch a
 * booking or provider effect. EXISTING must be reconciled, never dispatched. */
export async function claimSecretariatBookingHold(input:{request:Request;candidate:unknown;sessionId:string;hold:unknown;proof:string;signature:string},
  test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatHoldClaimResult> {
  const hold=snapshotSecretariatBookingDispatch(input.hold);
  if(hold.action!=="hold")return unavailable();
  return claimBookingOperation(input,hold,test);
}

export async function claimSecretariatBookingConfirmation(input:{request:Request;candidate:unknown;sessionId:string;confirmation:unknown;proof:string;signature:string},
  test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatHoldClaimResult> {
  const confirmation=snapshotSecretariatBookingDispatch(input.confirmation);
  if(confirmation.action!=="confirm")return unavailable();
  return claimBookingOperation(input,confirmation,test);
}

export type SignedDispatchAuthorization=Parameters<typeof claimSecretariatBookingConfirmation>[0];

export async function bindInvitationDispatch(input:SignedDispatchAuthorization,sessionId:string,bookingId:string,operationId:string,
  facts:SecretariatGraphFacts,test?:Parameters<typeof withSecretariatExecutorTransaction>[1]) {
  if(input.sessionId!==sessionId || !uuid.test(bookingId) || !uuid.test(operationId))return unavailable();
  const candidate=parseSecretariatTestDecision(input.candidate),dispatch=snapshotSecretariatBookingDispatch(input.confirmation);
  const proof=input.proof,signature=input.signature,request={headers:new Headers(input.request.headers)};
  const snapshot=Object.freeze({...facts});
  return withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,request,candidate,sessionId);
    const internal=bound as typeof bound & {[dispatchReceiptMethod](proof:string,signature:string,raw:unknown,bookingId:string,operationId:string,facts:SecretariatGraphFacts):Promise<Readonly<{grantId:string;expiresAt:number;binding:string}>>};
    return internal[dispatchReceiptMethod](proof,signature,dispatch,bookingId,operationId,snapshot);
  },test);
}

async function claimBookingOperation(input:{request:Request;candidate:unknown;sessionId:string;proof:string;signature:string},
  dispatch:ReturnType<typeof snapshotSecretariatBookingDispatch>,test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatHoldClaimResult> {
  const candidate=parseSecretariatTestDecision(input.candidate),proof=input.proof,signature=input.signature,sessionId=input.sessionId;
  if(!uuid.test(sessionId))return unavailable();
  const token=getCrmMachineBearer(input.request.headers);if(!token)return unavailable();
  const request={headers:new Headers({authorization:`Bearer ${token}`})};
  return withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,request,candidate,sessionId);
    const internal=bound as typeof bound & { [operationClaimMethod](proof:string,signature:string,raw:unknown):Promise<SecretariatHoldClaimResult> };
    return internal[operationClaimMethod](proof,signature,dispatch);
  },test);
}

/** A neutral internal task request, returned only after confirmed COMMIT.
 * It proves neither token loss nor any customer communication. */
export async function requestSecretariatSessionReview(input:{request:Request;candidate:unknown;review:unknown;proof:string;signature:string},
  test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatSessionReviewResult> {
  const review=snapshotSecretariatSessionReview(input.review);
  const candidate=parseSecretariatTestDecision(input.candidate),proof=input.proof,signature=input.signature;
  const token=getCrmMachineBearer(input.request.headers);if(!token)return unavailable();
  const request={headers:new Headers({authorization:`Bearer ${token}`})};
  return withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,request,candidate,review.body.sessionId);
    const internal=bound as typeof bound & { [sessionReviewMethod](proof:string,signature:string,raw:unknown):Promise<SecretariatSessionReviewResult> };
    return internal[sessionReviewMethod](proof,signature,review);
  },test);
}

/** Returns a lookup result only after transaction commit. It never issues a
 * session, recovers a lost token, or turns a status into booking authority. */
export async function reconcileSecretariatSessionStatus(input:{request:Request;candidate:unknown;status:unknown;proof:string;signature:string},
  test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatSessionStatus> {
  const status=snapshotSecretariatSessionRequest(input.status);
  if(status.action!=="session_status")return unavailable();
  const candidate=parseSecretariatTestDecision(input.candidate),proof=input.proof,signature=input.signature;
  const token=getCrmMachineBearer(input.request.headers);if(!token)return unavailable();
  const request={headers:new Headers({authorization:`Bearer ${token}`})};
  return withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,request,candidate,status.body.sessionId);
    const internal=bound as typeof bound & { [sessionStatusMethod](proof:string,signature:string,raw:unknown):Promise<SecretariatSessionStatus> };
    return internal[sessionStatusMethod](proof,signature,status);
  },test);
}

/** No token is generated, returned or logged here. A missing COMMIT response
 * is unknown and requires separately signed status reconciliation first. */
export async function issueSecretariatSession(input:{request:Request;candidate:unknown;issue:unknown;proof:string;signature:string},
  test?:Parameters<typeof withSecretariatExecutorTransaction>[1]):Promise<SecretariatSessionIssueStatus> {
  const issue=snapshotSecretariatSessionRequest(input.issue);
  if(issue.action!=="session")return unavailable();
  const candidate=parseSecretariatTestDecision(input.candidate),proof=input.proof,signature=input.signature;
  const token=getCrmMachineBearer(input.request.headers);if(!token)return unavailable();
  // Match the existing booking channel budget exactly, using the platform
  // request rather than the signed request body. Host provenance is an
  // independent prerequisite; this un-routed helper cannot prove it.
  let trustedIpHash:string;
  try {trustedIpHash=protectLowEntropyValue("booking-channel-ip",getTrustedAuthClientIp(input.request.headers)??"unavailable");}
  catch {return unavailable();}
  const request={headers:new Headers({authorization:`Bearer ${token}`})};
  return withSecretariatExecutorTransaction(async tx=>{
    const bound=await bindSecretariatExecutorWorkload(tx,request,candidate,issue.body.sessionId);
    const internal=bound as typeof bound & { [sessionIssueMethod](proof:string,signature:string,raw:unknown,trustedIpHash:string):Promise<SecretariatSessionIssueStatus> };
    return internal[sessionIssueMethod](proof,signature,issue,trustedIpHash);
  },test);
}
