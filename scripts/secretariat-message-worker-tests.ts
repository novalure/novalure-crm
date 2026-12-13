import assert from "node:assert/strict";
import test from "node:test";
import type { AppSession } from "../src/lib/auth/session";
import type { TenantPool } from "../src/lib/db/tenant-client";
import { processDueBookingMessages, queueBookingTestMessage } from "../src/lib/booking/messages";
import { defaultBookingCommunication } from "../src/lib/booking/templates";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const workspaceId=id(1),userId=id(2),bookingId=id(3),jobId=id(4),now=Date.parse("2035-01-01T10:00:00Z");
const recipient="hello@novalure.eu"; // Existing isolated QA allowlist; transport is always a mock.
const session={authenticated:true,source:"database",workspaceId,userId,workspaceName:"Synthetic",name:"Synthetic",email:recipient,
  role:"owner",productRole:"customer_owner",permissions:[],productPermissions:[]} as AppSession;

/** Simulates the DB protocol, not PostgreSQL/RLS; no network or provider call. */
function poolFor(policies:Array<"ordinary"|"outlook_only">) {
  let bookingReads=0,leaseOwner="",cancelled=0,sends=0;
  const row={id:bookingId,workspaceId,organizerId:userId,kind:"teams",provider:"microsoft",recipientEmail:recipient,
    recipientName:"Synthetic",communicationLanguage:"en",state:"confirmed",messageVersion:1,connectionId:id(5),
    connectionRevision:1,calendarId:"synthetic-calendar",startsAt:"2035-01-02T10:00:00.000Z",endsAt:"2035-01-02T10:30:00.000Z",
    videoStatus:"ready",videoUrl:"https://example.invalid/meeting"};
  const job={id:jobId,workspaceId,organizerId:userId,bookingId,bookingVersion:1,kind:"confirmation",templateKind:"confirmation",
    language:"en",reminderId:null,scheduledFor:new Date(now).toISOString(),status:"planned",recipientEmail:recipient,
    replyTo:"",template:{},rendered:{subject:"Synthetic",text:"Synthetic",html:"Synthetic"},firstAttemptAt:null,
    nextAttemptAt:null,attemptCount:0,leaseOwner:null,createdAt:new Date(now-1000).toISOString()};
  const result=(rows:unknown[]=[],command?:string)=>({rows,command});
  const client={release:()=>{},query:async(sql:string,params:unknown[]=[])=>{
    const q=sql.trim().toLowerCase();
    if(q==="begin"||q==="rollback"||q==="commit")return result([],q.toUpperCase());
    if(q.includes("from pg_roles runtime_role"))return result([{safe:true}]);
    if(q.includes("set_config('app.tenant_id'"))return result([{workspaceId:params[0],actorId:params[1]}]);
    if(q.includes("crm_lock_active_member"))return result([{role:"owner",productRole:"customer_owner",operatingModel:"self_service_customer",authIdentityId:null}]);
    if(q.includes("booking_actor_allowed"))return result([{allowed:true}]);
    if(q.includes("pg_advisory_xact_lock"))return result();
    if(q.startsWith("update booking_message_jobs set status='uncertain'"))return result();
    if(q.startsWith("select id from booking_message_jobs where status='planned'"))return result([{id:jobId}]);
    if(q.includes("from booking_message_jobs where id=$1::uuid") && q.includes("for update"))return result([{...job,leaseOwner:q.includes("lease_owner=$2")?leaseOwner:null}]);
    if(q.includes("from booking_reservations where id=$1::uuid and workspace_id=$2::uuid")) {
      const policy=policies[Math.min(bookingReads++,policies.length-1)];
      return result([{...row,...(q.includes("to_jsonb(booking_reservations)")?{secretariatMessagePolicy:policy}:{})}]);
    }
    if(q.includes("from booking_calendar_connections"))return result([{accountId:"synthetic-account"}]);
    if(q.includes("from booking_setup_sets"))return result([{userId:null,kind:"*",travel:{},communication:{...defaultBookingCommunication,enabled:true},companyResets:{},revision:1}]);
    if(q.includes("from booking_rule_sets")||q.includes("company_resets->'rules'"))return result();
    if(q.startsWith("update booking_message_jobs set status='sending'")){leaseOwner=String(params[2]);return result();}
    if(q.startsWith("update booking_message_jobs set status=$2")){cancelled++;return result([{bookingId,version:1}]);}
    if(q.startsWith("update booking_message_jobs set status='accepted'")||q.startsWith("update booking_reservations set notification_status"))return result();
    throw new Error("unexpected synthetic SQL");
  }};
  return {pool:{connect:async()=>client} as unknown as TenantPool,cancelled:()=>cancelled,sent:()=>sends,
    send:async()=>{sends++;return {outcome:"accepted" as const,messageId:"synthetic"};}};
}

async function withEnv(action:()=>Promise<void>) {
  const keys=["NODE_ENV","VERCEL_ENV","BOOKING_MESSAGES_ENABLED","BOOKING_MAIL_TEST_BINDINGS_JSON","SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED"] as const;
  const previous=keys.map(key=>process.env[key]);
  Object.assign(process.env,{NODE_ENV:"test",VERCEL_ENV:"preview",BOOKING_MESSAGES_ENABLED:"1",
    BOOKING_MAIL_TEST_BINDINGS_JSON:JSON.stringify([{workspaceId,userId,recipientEmail:recipient}]),SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED:"1"});
  try {await action();}finally{keys.forEach((key,i)=>previous[i]===undefined?Reflect.deleteProperty(process.env,key):Reflect.set(process.env,key,previous[i]));}
}

test("worker refuses a restricted booking before claim and again immediately before send",async()=>withEnv(async()=>{
  for(const policies of [["outlook_only"],["ordinary","outlook_only"]] as Array<Array<"ordinary"|"outlook_only">>) {
    const fake=poolFor(policies),result=await processDueBookingMessages({pool:fake.pool,now:()=>now,send:fake.send});
    assert.equal(result.accepted,0);assert.equal(fake.sent(),0);assert.equal(fake.cancelled(),1);
  }
  const ordinary=poolFor(["ordinary"]),result=await processDueBookingMessages({pool:ordinary.pool,now:()=>now,send:ordinary.send});
  assert.equal(result.accepted,1);assert.equal(ordinary.sent(),1);
}));

test("manual test message rejects a restricted booking before queueing",async()=>withEnv(async()=>{
  const fake=poolFor(["outlook_only"]);
  await assert.rejects(queueBookingTestMessage(session,{bookingId,kind:"confirmation"},{pool:fake.pool}),
    (error:unknown)=>(error as {code?:string}).code==="MAIL_TEST_RECIPIENT_NOT_ALLOWED");
  assert.equal(fake.sent(),0);
}));
