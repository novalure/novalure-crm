import "server-only";
import { z } from "zod";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { crmPayloadDigest } from "../crm-command";
import { withTenantTransaction, type TenantTransaction, type TenantPool } from "../db/tenant-client";
import { callbackRole, canDial, consentVersion, type CallbackRequest, type CallbackResult } from "./contract";

export class CallbackConflictError extends Error {
  constructor() { super("Callback submission or state conflict"); }
}

type Scope = { tx: TenantTransaction; workspace: string; project: string; actor: string };
type Row = {
  submission_id: string; lead_id: string; contact_id: string; task_id: string;
  state: "manual" | "queued" | "dispatching" | "calling" | "closed";
  phone_hash: string | null; provider_call_id: string | null;
  request_hash: string; payload: CallbackRequest | null; outcome: Outcome | null;
};
type Outcome = CallbackResult["outcome"] | "blocked" | "expired" | "budget";
type Receipt = { submissionId: string; callId: string; startedAt: string; phone: string };
const columns = "submission_id,lead_id,contact_id,task_id,state,phone_hash,provider_call_id,request_hash,payload,outcome";
const uuid = z.uuid();
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const providerId = z.uuid();

async function scoped<T>(operation: (scope: Scope) => Promise<T>, pool?: TenantPool): Promise<T> {
  const workspace = uuid.parse(process.env.CRM_CALLBACK_WORKSPACE_ID);
  const project = uuid.parse(process.env.CRM_CALLBACK_PROJECT_ID);
  const actor = uuid.parse(process.env.CRM_CALLBACK_OWNER_ID);
  return withTenantTransaction({ workspaceId: workspace, actorId: actor }, async tx => {
    const member = await tx.queryOne(`
      select p.id from crm_lock_active_member($1,$2) m join projects p on p.workspace_id=$1
      where p.id=$3 and p.status in ('Aktiv','Skaliert') and p.division='REAL_ESTATE_GROWTH'
        and m.operating_model='novalure_internal' and m.role in ('owner','admin')
        and crm_workspace_manager($1)
        and p.data_classification='NOVALURE_INTERNAL' and crm_classification_allowed($1,p.data_classification,p.data_purpose)
        and crm_lock_project_access($1,$3,true) for share of p`, [workspace, actor, project]);
    if (!member) throw new Error("Developer callback project unavailable");
    // All operations are short DB-only transactions. Serialize quota, consent,
    // task and replay checks together. No lock is held during provider calls.
    await tx.execute("select pg_advisory_xact_lock(hashtextextended($1,0))", [`developer-callback:${workspace}`]);
    return operation({tx,workspace,project,actor});
  }, { pool, statementTimeoutMs: 5000, requireExplicitCommit: true });
}

function requestHash(request: CallbackRequest) {
  // The receiving server can recompute timestamps on transport retry. Only
  // the first accepted schedule and consent timestamp may ever be used.
  return crmPayloadDigest({...request, requestedAt: undefined, scheduledAt: undefined, expiresAt: undefined});
}
function hashPhone(workspace: string, value: string) {
  return crmPayloadDigest([workspace, phone.parse(value)]);
}
function dailyLimit() {
  const value = process.env.CRM_CALLBACK_DAILY_LIMIT;
  if (value === "all") return Number.POSITIVE_INFINITY;
  return value && /^(?:[1-9]\d?|100)$/.test(value) ? Number(value) : 0;
}
function callCeiling() {
  const value = process.env.CRM_CALLBACK_MAX_COST_CENTS;
  return value === "600" ? 600 : 0;
}
const roleLabels = {
  developer: "Bauträger", agent: "Makler / Vertriebsteam", other: "Sonstiges", "": "Keine Angabe",
} satisfies Record<CallbackRequest["role"], string>;

function eligible(request: CallbackRequest) {
  return request.contactMethod==="ai" && callbackRole.safeParse(request.role).success && request.aiCallbackConsent===true &&
    request.consentVersion===consentVersion && canDial(request.phone);
}
async function find({tx,workspace,project}: Scope, submissionId: string) {
  return tx.queryOne<Row>(`select ${columns} from crm_developer_callbacks
    where workspace_id=$1 and project_id=$2 and submission_id=$3 for update`,
  [workspace,project,uuid.parse(submissionId)]);
}

// A website request is scoped to this enquiry. Never promote it to a reusable
// contact opt-in. Also check prior refusals for the same destination/identity.
// A change of project must never hide an objection. Only inspect the current
// internal workspace, under manager RLS, and return no other contact details.
async function blocked({tx,workspace}: Scope, request: CallbackRequest) {
  const parsed = parsePhoneNumberFromString(request.phone, { extract: false });
  const aliases = new Set([request.phone.slice(1)]);
  if (parsed) {
    // Older contacts may carry the local trunk prefix, including "+353 (0)…".
    aliases.add(parsed.formatNational().replace(/\D/g, ""));
    aliases.add(parsed.countryCallingCode + "0" + parsed.nationalNumber);
  }
  const denial = "opt.?out|abgemeldet|unsubscribe|widerspruch|widerruf|revoked|blocked|gesperrt|do.not.call|stop|^no$|^false$";
  const match = await tx.queryOne(`
    select 1 where exists (
      select 1 from crm_developer_callbacks b
      where b.workspace_id=$1 and b.phone_hash=$2
        and b.submission_id<>$3 and (b.outcome in ('do_not_call','unknown')
          or b.state in ('queued','dispatching','calling') or b.started_at>clock_timestamp()-interval '24 hours'
          or (b.state='manual' and b.method='human' and b.created_at>clock_timestamp()-interval '24 hours'))
    ) or exists (
      select 1 from contacts c where c.workspace_id=$1
        and (lower(c.email)=lower($4) or regexp_replace(regexp_replace(coalesce(c.phone,''),'[^0-9]','','g'),'^00','')=any($5::text[]))
        and (c.consent_label ~* $6 or exists (
          select 1 from consent_records r where r.workspace_id=c.workspace_id and r.contact_id=c.id
          and lower(r.channel) in ('telefon','phone','telephone','voice','all') and r.status ~* $6))
    )`,[workspace,hashPhone(workspace,request.phone),request.submissionId,request.email,[...aliases],denial]);
  return !!match;
}

const actions: Record<Outcome,string> = {
  interested: "Interesse am Projektgespräch prüfen",
  human_requested: "Persönlichen Rückruf übernehmen",
  later: "Späteren Kontaktwunsch prüfen",
  declined: "Kein Interesse – nicht nachfassen",
  do_not_call: "Telefonkontakt gesperrt",
  no_answer: "Nicht erreicht – Anfrage prüfen",
  failed: "KI-Anruf fehlgeschlagen – Anfrage prüfen",
  unknown: "Anrufstatus unklar – vor Kontakt manuell prüfen",
  expired: "Rückruffenster verpasst – Anfrage prüfen",
  blocked: "Anruf gesperrt – Anfrage ohne Rückruf prüfen",
  budget: "KI-Rückrufbudget ausgeschöpft – Anfrage persönlich prüfen",
};

export async function enqueueCallback(request: CallbackRequest, pool?: TenantPool): Promise<{replayed: boolean}> {
  const ai = request.contactMethod === "ai";
  if (ai !== request.aiCallbackConsent || (ai ? !eligible(request) : !callbackRole.safeParse(request.role).success)) {
    throw new CallbackConflictError();
  }
  if (request.contactMethod !== "email") phone.parse(request.phone);
  return scoped(async scope => {
    const {tx,workspace,project,actor} = scope;
    const existing = await find(scope,request.submissionId);
    if (existing) {
      if (existing.request_hash !== requestHash(request)) throw new CallbackConflictError();
      return { replayed: true };
    }
    const automatic = ai && dailyLimit() > 0 && callCeiling() > 0;
    const suppressed = request.contactMethod !== "email" && ((!automatic && ai) || await blocked(scope, request));
    const state = suppressed ? "closed" : automatic ? "queued" : "manual";
    const next = suppressed ? actions.blocked : ai ? "KI-Rückruf angefordert – Ergebnis prüfen"
      : request.contactMethod === "human" ? "Persönlicher Rückruf angefragt" : "Projektanfrage per E-Mail beantworten";
    // Keep CRM categories stable for segments and imports. Show the full answer in the intent.
    const roleLabel = roleLabels[request.role];
    const type = request.role === "agent" ? "Makler" : request.role === "developer" ? "Bauträger" : "Projektanfrage";
    const description = [request.language.toUpperCase(), roleLabel, request.company, request.services.join(", "), request.inquiry].filter(Boolean).join(" · ");
    const details = JSON.stringify({source:"novalure.eu",submissionId:request.submissionId,language:request.language,
      role:request.role,company:request.company,services:request.services,contactMethod:request.contactMethod,
      callbackWindow:request.callbackWindow,requestedAt:request.requestedAt,aiCallbackConsent:request.aiCallbackConsent,
      consentVersion:request.consentVersion,identityVerified:false});
    // Isolate this unverified public identity from existing master records.
    const contact = await tx.queryOne<{id:string}>(`
      insert into contacts(workspace_id,project_id,owner_user_id,name,role,source,intent,consent_label,email,phone,metadata)
      values($1,$2,$3,$4,$5,'novalure.eu',$6,'Nur CRM',$7,nullif($8,''),$9::jsonb) returning id`,
    [workspace,project,actor,request.name,type,description,request.email,request.phone,details]);
    if (!contact) throw new Error("Missing callback contact");
    const lead = await tx.queryOne<{id:string}>(`
      insert into leads(workspace_id,project_id,contact_id,assigned_to_user_id,source,type,status,intent,next_action,
        received_at,sla_due_at,metadata,division)
      values($1,$2,$3,$4,'novalure.eu',$5,'Neu',$6,$7,$8,$9,$10::jsonb,'REAL_ESTATE_GROWTH') returning id`,
    [workspace,project,contact.id,actor,type,description,next,request.requestedAt,request.scheduledAt,details]);
    if (!lead) throw new Error("Missing callback lead");
    const task = await tx.queryOne<{id:string}>(`
      insert into tasks(workspace_id,project_id,contact_id,lead_id,owner_user_id,title,due_at,metadata)
      values($1,$2,$3,$4,$5,$6,$7,$8::jsonb) returning id`,
    [workspace,project,contact.id,lead.id,actor,next,request.scheduledAt,JSON.stringify({
      actionType:!suppressed && request.contactMethod==="human" ? "callback":"task",
      callbackSubmissionId:request.submissionId,description,
    })]);
    if (!task) throw new Error("Missing callback task");
    await tx.execute(`
      insert into crm_developer_callbacks(workspace_id,project_id,submission_id,lead_id,contact_id,task_id,
        request_hash,phone_hash,method,ai_consent,consent_version,requested_at,scheduled_at,expires_at,
        state,payload,outcome,closed_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,
        case when $15='closed' then clock_timestamp() end)`,
    [workspace,project,request.submissionId,lead.id,contact.id,task.id,requestHash(request),
      request.contactMethod==="email" ? null : hashPhone(workspace,request.phone),request.contactMethod,ai,
      request.consentVersion,request.requestedAt,request.scheduledAt,request.expiresAt,state,
      state==="queued" ? JSON.stringify(request):null,suppressed ? "blocked":null]);
    return {replayed:false};
  },pool);
}

async function finish({tx,workspace,project}:Scope, row:Row, outcome:Outcome, note="") {
  const title = actions[outcome];
  const closed = outcome==="do_not_call" || outcome==="declined";
  const meta = { actionType:outcome==="human_requested" ? "callback":"task",description:note || title,callbackOutcome:outcome };
  // Preserve user edits to the task. State, lead activity and next step are
  // committed together, even for an orphaned dispatch or expired window.
  await tx.execute(`update crm_developer_callbacks set state='closed',outcome=$4,closed_at=clock_timestamp(),payload=null
    where workspace_id=$1 and project_id=$2 and submission_id=$3`,[workspace,project,row.submission_id,outcome]);
  await tx.execute(`update tasks set title=$6,status=$7,metadata=metadata||$8::jsonb,updated_at=now(),due_at=now()
    where workspace_id=$1 and project_id=$2 and id=$3 and lead_id=$4 and contact_id=$5 and status='open' and version=1`,
    [workspace,project,row.task_id,row.lead_id,row.contact_id,title,closed ? "done":"open",JSON.stringify(meta)]);
  await tx.execute(`update leads set next_action=case when version=1 then $4 else next_action end,
    metadata=metadata||$5::jsonb,updated_at=now(),version=version+1
    where workspace_id=$1 and project_id=$2 and id=$3`,
    [workspace,project,row.lead_id,title,JSON.stringify({callbackOutcome:outcome})]);
  await tx.execute(`insert into contact_timeline_items(workspace_id,project_id,contact_id,channel,title,detail,outcome,metadata)
    select $1,$2,c.id,'Telefon',$4,$5,$6,$7::jsonb from contacts c
    where c.workspace_id=$1 and c.project_id=$2 and c.id=$3`,
    [workspace,project,row.contact_id,title,note,outcome,JSON.stringify({leadId:row.lead_id,submissionId:row.submission_id})]);
  if (outcome==="do_not_call") {
    await tx.execute(`insert into consent_records(workspace_id,project_id,contact_id,channel,status,source,metadata)
      select $1,$2,c.id,'Telefon','Opt-out','novalure.eu',$4::jsonb from contacts c
      where c.workspace_id=$1 and c.project_id=$2 and c.id=$3`,
      [workspace,project,row.contact_id,JSON.stringify({submissionId:row.submission_id})]);
  }
}

export async function claimCallback(allowedWindows: CallbackRequest["callbackWindow"][],pool?: TenantPool):
Promise<{submissionId:string;request:CallbackRequest}|null> {
  const limit = dailyLimit(), ceiling = callCeiling();
  if (!limit || !ceiling || !allowedWindows.length) return null;
  return scoped(async scope => {
    const {tx,workspace,project,actor} = scope;
    if (Number.isFinite(limit)) {
      const usage = await tx.queryOne<{used:number}>(`select count(*)::int as used from crm_developer_callbacks
        where workspace_id=$1 and project_id=$2 and started_at>=
        (date_trunc('day',clock_timestamp() at time zone 'Europe/Dublin') at time zone 'Europe/Dublin')`,[workspace,project]);
      if (!usage || usage.used>=limit) return null;
    }
    const rows = await tx.query<Row>(`select ${columns} from crm_developer_callbacks
      where workspace_id=$1 and project_id=$2 and state='queued' and method='ai' and ai_consent
        and scheduled_at<=clock_timestamp() and expires_at>clock_timestamp()
        and consent_version=$4
        and payload->>'callbackWindow'=any($3::text[])
      order by scheduled_at,created_at,submission_id limit 8 for update skip locked`,[workspace,project,allowedWindows,consentVersion]);
    for (const row of rows) {
      const req=row.payload;
      const valid = req && req.submissionId===row.submission_id && eligible(req) && allowedWindows.includes(req.callbackWindow) &&
        phone.safeParse(req.phone).success && hashPhone(workspace,req.phone)===row.phone_hash &&
        requestHash(req)===row.request_hash;
      const current = valid && await tx.queryOne(`
        select l.id from leads l join contacts c on c.workspace_id=l.workspace_id and c.project_id=l.project_id and c.id=l.contact_id
          join tasks t on t.workspace_id=l.workspace_id and t.project_id=l.project_id and t.lead_id=l.id and t.contact_id=c.id
        where l.workspace_id=$1 and l.project_id=$2 and l.id=$3 and c.id=$4 and t.id=$5 and c.phone=$6
          and c.archived_at is null and t.status='open' and l.status='Neu' and l.version=1 and t.version=1
          and t.owner_user_id=$7 and l.assigned_to_user_id=$7 for share of c,l,t`,
        [workspace,project,row.lead_id,row.contact_id,row.task_id,req.phone,actor]);
      if (!valid || !current || await blocked(scope,req)) {
        await finish(scope,row,"blocked");
        continue;
      }
      const reserved = await tx.queryOne<{at:Date|string}>(`
        insert into crm_developer_callback_budget as b(workspace_id,month_start,reserved_cents)
        values($1,date_trunc('month',statement_timestamp() at time zone 'Europe/Dublin')::date,$2)
        on conflict (workspace_id,month_start) do update
          set reserved_cents=b.reserved_cents+excluded.reserved_cents
          where b.reserved_cents+excluded.reserved_cents<=3000
        returning statement_timestamp() as at`,[workspace,ceiling]);
      if (!reserved) {
        await finish(scope,row,"budget");
        continue;
      }
      const accepted = await tx.queryOne(`
        update crm_developer_callbacks set state='dispatching',started_at=$4,payload=null,reserved_cents=$5
        where workspace_id=$1 and project_id=$2 and submission_id=$3 and state='queued'
          and expires_at>clock_timestamp() and scheduled_at<=clock_timestamp() returning submission_id`,
        [workspace,project,row.submission_id,reserved.at,ceiling]);
      if (!accepted) throw new CallbackConflictError();
      return {submissionId:row.submission_id,request:req};
    }
    return null;
  },pool);
}

export async function recordCallbackCall(submissionId:string,callId:string,pool?:TenantPool):Promise<void> {
  providerId.parse(callId);
  return scoped(async scope => {
    const row=await find(scope,submissionId);
    if (row?.provider_call_id===callId) return;
    if (row?.state!=="dispatching") throw new CallbackConflictError();
    await scope.tx.execute(`update crm_developer_callbacks set state='calling',provider_call_id=$4
      where workspace_id=$1 and project_id=$2 and submission_id=$3`,[scope.workspace,scope.project,submissionId,callId]);
  },pool);
}

export async function pendingCallbackCalls(limit=5,pool?:TenantPool):Promise<Receipt[]> {
  z.number().int().min(1).max(100).parse(limit);
  return scoped(async scope => {
    const {tx,workspace,project}=scope;
    // A lost response can mean the call was placed. Escalate it, never retry.
    const stale=await tx.query<Row>(`select ${columns} from crm_developer_callbacks
      where workspace_id=$1 and project_id=$2 and (
        (state='queued' and expires_at<=clock_timestamp()) or
        (state='dispatching' and started_at<=clock_timestamp()-interval '5 minutes') or
        (state='calling' and started_at<=clock_timestamp()-interval '2 hours'))
      order by created_at limit 20 for update skip locked`,[workspace,project]);
    for (const row of stale) await finish(scope,row,row.state==="queued" ? "expired":"unknown");
    const calls=await tx.query<Row & {phone:string|null; started_at:string|Date}>(`
      select b.*, c.phone from crm_developer_callbacks b left join contacts c
        on c.workspace_id=b.workspace_id and c.project_id=b.project_id and c.id=b.contact_id
      where b.workspace_id=$1 and b.project_id=$2 and b.state='calling'
        and (b.last_poll_at is null or b.last_poll_at<clock_timestamp()-interval '30 seconds')
      order by b.last_poll_at nulls first,b.started_at limit $3 for update of b skip locked`,[workspace,project,limit]);
    const results:Receipt[]=[];
    for (const row of calls) {
      if (!row.phone || !phone.safeParse(row.phone).success || hashPhone(workspace,row.phone)!==row.phone_hash || !row.provider_call_id) {
        await finish(scope,row,"unknown");
        continue;
      }
      await tx.execute(`update crm_developer_callbacks set last_poll_at=clock_timestamp()
        where workspace_id=$1 and project_id=$2 and submission_id=$3`,[workspace,project,row.submission_id]);
      results.push({submissionId:row.submission_id,callId:row.provider_call_id,phone:row.phone,startedAt:new Date(row.started_at).toISOString()});
    }
    return results;
  },pool);
}

export async function completeCallback(submissionId:string,result:CallbackResult,callId?:string,pool?:TenantPool):Promise<void> {
  if (callId!==undefined) providerId.parse(callId);
  return scoped(async scope => {
    const row=await find(scope,submissionId);
    if (!row || row.provider_call_id!==(callId??null)) throw new CallbackConflictError();
    if (row.state==="closed" && row.outcome===result.outcome) return;
    if (callId ? row.state!=="calling" : row.state!=="dispatching" || !["failed","unknown"].includes(result.outcome)) {
      throw new CallbackConflictError();
    }
    await finish(scope,row,result.outcome,result.note.trim().slice(0,320));
  },pool);
}
