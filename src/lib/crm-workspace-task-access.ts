import "server-only";
import { createPublicKey, randomUUID, verify } from "node:crypto";
import { readScheduledSeoDay, importScheduledSeoDay, type SeoImportAuthority } from "./db/marketing-seo-repository";
import type { AppSession } from "./auth/session";
import { getRolePermissions } from "./auth/permissions";
import { getProductRoleCapabilities, hasProductCapability } from "./product-model";
import { queryAuthenticationRows } from "./db/tenant-client";
import { autonomousAccessPath } from "./crm-autonomous-access";
import { assertAutonomousReceiver, autonomousReceiverProofFields, parseAutonomousReceiverPins } from "./crm-autonomous-receiver";
import {
  assertCrmFields, assertCrmUuid, assertExpectedVersion, CrmCommandError, crmPayloadDigest, executeCrmCommand,
  withCrmCommandPreflight, withCrmRead, type CrmCommandInput, type TenantTransaction, type TenantTransactionOptions,
} from "./crm-command";
import { CrmMachineAuthError, getCrmMachineBearer, verifyCrmMachineToken, type CrmMachineAuthOptions } from "./crm-machine-auth";
import { readKnowledgeJson } from "./knowledge-center/http";
import { KnowledgeCenterError } from "./knowledge-center/policy";
import { taskDueState, taskUrgencyReasons } from "./task-due";

export const workspaceTaskAccessContract = "crm-workspace-task-access-v1";
export const workspaceTaskReceiverDomain = `${workspaceTaskAccessContract}-receiver.POST.${autonomousAccessPath}`;
const internalIdentity = "EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY";
const fields = ["contractVersion", "operation", "correlationId", "idempotencyKey", "expectedVersion", "patch"];
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const grantSql = "select * from public.crm_lock_workspace_task_access_grant($1::uuid,$2::uuid)";

type Options = TenantTransactionOptions & { machineAuth?: CrmMachineAuthOptions };
type Grant = { id: string; workspace_id: string; actor_user_id: string; delegation_public_key: string };
type TaskStatus = "open" | "done";
type TaskRow = { taskId: string; projectId: string | null; status: string; version: string; updatedAt: Date };
type TaskStatusReceipt = { taskId: string; status: TaskStatus; version: number; updatedAt: string };
type CommandHeader = { contractVersion: typeof workspaceTaskAccessContract; correlationId: string; idempotencyKey: string };
type Command = CommandHeader & (
  | { operation: "CountOpenTasks"; expectedVersion: null; patch: Record<string, never> }
  | { operation: "ReadMarketingReview"; expectedVersion: null; patch: Record<string, never> }
  | { operation: "ListOpenTasks"; expectedVersion: null; patch: Record<string, never> }
  | { operation: "ReadTaskStatus"; expectedVersion: null; patch: { taskId: string } }
  | { operation: "UpdateTaskStatus"; expectedVersion: number; patch: { taskId: string; status: TaskStatus } }
);

function denied(code = "ACCESS_DENIED", status = 403): never {
  throw new CrmCommandError(code, "CRM workspace task access is not available", status);
}

function exactObject(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) denied("INVALID_REQUEST", 400);
  const object = input as Record<string, unknown>;
  assertCrmFields(object, [...keys]);
  if (Object.keys(object).length !== keys.length) denied("INVALID_REQUEST", 400);
  return object;
}

export const dailySeoContract = "crm-marketing-seo-v1";
const dailyGrantSql = "select * from public.crm_lock_marketing_seo_access_grant($1::uuid,$2::uuid)";
type DailyGrant = Grant & { project_id: string; site_id: string; expires_at: Date };
function parseDailyCommand(input: unknown) {
  const cmd = exactObject(input, fields);
  if (cmd.contractVersion !== dailySeoContract || !uuidV4.test(String(cmd.idempotencyKey)) ||
    cmd.expectedVersion !== null || (cmd.operation !== "ReadSeoDay" && cmd.operation !== "ImportSeoDay"))
    denied("INVALID_REQUEST",400);
  const correlationId = assertCrmUuid(cmd.correlationId);
  const idempotencyKey = assertCrmUuid(cmd.idempotencyKey);
  const keys = ["projectId","siteId","day"];
  const patch = exactObject(cmd.patch, cmd.operation === "ReadSeoDay" ? keys : [...keys,"report"]);
  if (typeof patch.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(patch.day)) denied("INVALID_REQUEST",400);
  const common = { contractVersion: dailySeoContract,correlationId,idempotencyKey,expectedVersion:null };
  const target = { projectId:assertCrmUuid(patch.projectId),siteId:assertCrmUuid(patch.siteId),day:patch.day };
  return cmd.operation === "ReadSeoDay"
    ? { ...common,operation:"ReadSeoDay" as const,patch:target }
    : { ...common,operation:"ImportSeoDay" as const,patch:{...target,report:patch.report} };
}

function parseCommand(value: unknown): Command {
  const request = exactObject(value, fields);
  if (request.contractVersion !== workspaceTaskAccessContract || !uuidV4.test(String(request.idempotencyKey))) denied("INVALID_REQUEST", 400);
  assertCrmUuid(request.correlationId);
  if ((request.operation === "CountOpenTasks" || request.operation === "ListOpenTasks" || request.operation === "ReadMarketingReview") && request.expectedVersion === null)
    exactObject(request.patch, []);
  else if (request.operation === "ReadTaskStatus" && request.expectedVersion === null) {
    const patch = exactObject(request.patch, ["taskId"]);
    assertCrmUuid(patch.taskId, "taskId");
  } else if (request.operation === "UpdateTaskStatus") {
    const patch = exactObject(request.patch, ["taskId", "status"]);
    assertCrmUuid(patch.taskId, "taskId");
    if (patch.status !== "open" && patch.status !== "done") denied("INVALID_REQUEST", 400);
    assertExpectedVersion(request.expectedVersion);
  } else denied("INVALID_REQUEST", 400);
  return request as unknown as Command;
}

function readDelegation(value: string | null) {
  const parts = value?.split(".");
  if (!parts || parts.length !== 4 || parts[0] !== "v1" || !uuidV4.test(parts[1]!) ||
    !/^[A-Za-z0-9_-]{1,1400}$/.test(parts[2]!) || !/^[A-Za-z0-9_-]{86}$/.test(parts[3]!)) denied("DELEGATION_INVALID", 401);
  return { grantId: parts[1]!, payload: parts[2]!, signature: parts[3]! };
}

function verifyDelegation(delegation: ReturnType<typeof readDelegation>, grant: Grant, requestHash: string, seconds: number,
  env: NodeJS.ProcessEnv, domain = workspaceTaskReceiverDomain): string {
  let payload: Record<string, unknown>;
  try {
    payload = exactObject(JSON.parse(Buffer.from(delegation.payload, "base64url").toString("utf8")),
      ["issuedAt", "expiresAt", "nonce", "requestHash", ...autonomousReceiverProofFields]);
    const key = createPublicKey({ key: Buffer.from(grant.delegation_public_key, "base64url"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519" || !verify(null,
      Buffer.from(`${domain}.${grant.id}.${delegation.payload}`), key, Buffer.from(delegation.signature, "base64url")))
      denied("DELEGATION_INVALID", 401);
  } catch {
    denied("DELEGATION_INVALID", 401);
  }
  const issued = Number(payload.issuedAt), expires = Number(payload.expiresAt);
  if (typeof payload.issuedAt !== "number" || typeof payload.expiresAt !== "number" || !Number.isSafeInteger(issued) ||
    !Number.isSafeInteger(expires) || issued > seconds + 30 || expires <= seconds || expires <= issued || expires - issued > 60 ||
    typeof payload.nonce !== "string" || !uuidV4.test(payload.nonce) || payload.requestHash !== requestHash)
    denied("DELEGATION_INVALID", 401);
  const pins = parseAutonomousReceiverPins(payload);
  if (!pins) denied("DELEGATION_INVALID", 401);
  assertAutonomousReceiver(pins, env);
  return payload.nonce;
}

const enabledTasks = `not exists (select 1 from public.workspace_module_settings settings
  where settings.workspace_id=t.workspace_id and settings.module_key='tasks' and not settings.enabled)`;
const internalTask = `t.workspace_id=$1::uuid and t.data_classification='NOVALURE_INTERNAL' and t.data_purpose='crm_sales'
  and (t.metadata #>> '{websiteSales,syntheticTest}') is distinct from 'true'`;
const taskFields = `t.id as "taskId",t.project_id as "projectId",t.status,t.version::text,t.updated_at as "updatedAt"`;
const readableTask = `(case when t.project_id is null then public.crm_workspace_manager(t.workspace_id)
  else public.crm_project_access(t.workspace_id,t.project_id,false) end)`;
const writableTask = `(case when t.project_id is null then public.crm_workspace_manager(t.workspace_id)
  else public.crm_project_access(t.workspace_id,t.project_id,true) end)`;

function countOrVersion(value: string, minimum: number): number {
  const number = Number(value);
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(number) || number < minimum) denied("INVALID_CRM_RESPONSE", 502);
  return number;
}

function timestamp(date: Date): string {
  if (!(date instanceof Date) || !Number.isFinite(date.valueOf())) denied("INVALID_CRM_RESPONSE", 502);
  return date.toISOString();
}

function taskReceipt(row: TaskRow): TaskStatusReceipt {
  if (row.status !== "open" && row.status !== "done") denied("INVALID_CRM_RESPONSE", 502);
  return { taskId: row.taskId, status: row.status, version: countOrVersion(row.version, 1), updatedAt: timestamp(row.updatedAt) };
}

async function readEditableTask(tx: TenantTransaction, workspaceId: string, taskId: string, lock = false): Promise<TaskRow> {
  const row = await tx.queryOne<TaskRow>(`select ${taskFields} from public.tasks t
    where ${internalTask} and t.id=$2::uuid and ${writableTask} and ${enabledTasks}${lock ? " for share of t" : ""}`,
  [workspaceId, taskId]);
  if (!row) denied();
  return row;
}

async function countOpenTasks(tx: TenantTransaction, workspaceId: string) {
  const row = await tx.queryOne<{ count: string; asOf: Date }>(`select statement_timestamp() as "asOf",
    (select count(*)::text from public.tasks t where ${internalTask} and ${readableTask} and t.status='open') as count
    from public.workspaces t where t.id=$1::uuid and t.operating_model='novalure_internal' and not exists (
      select 1 from public.workspace_module_settings settings where settings.workspace_id=t.id and settings.module_key='tasks' and not settings.enabled)`,
  [workspaceId]);
  if (!row) denied();
  return { openTasks: { count: countOrVersion(row.count, 0), asOf: timestamp(row.asOf) } };
}

async function listOpenTasks(tx: TenantTransaction, workspaceId: string) {
  const row = await tx.queryOne<{ total: string; asOf: Date; tasks: unknown }>(`with allowed_tasks as materialized (
    select t.id,t.title,t.due_at,t.priority from public.tasks t
    where ${internalTask} and ${readableTask} and ${enabledTasks} and t.status='open'
  ) select statement_timestamp() as "asOf",(select count(*)::text from allowed_tasks) as total,
    coalesce((select jsonb_agg(jsonb_build_object('taskId',batch.id,'title',left(batch.title,240),
      'dueAt',batch.due_at,'priority',batch.priority) order by batch.due_at asc nulls last,
      case batch.priority when 'Hoch' then 0 when 'Mittel' then 1 else 2 end,batch.id)
      from (select * from allowed_tasks order by due_at asc nulls last,
        case priority when 'Hoch' then 0 when 'Mittel' then 1 else 2 end,id limit 8) batch),'[]'::jsonb) as tasks
    from public.workspaces workspace where workspace.id=$1::uuid and workspace.operating_model='novalure_internal'
      and not exists(select 1 from public.workspace_module_settings settings where settings.workspace_id=workspace.id
        and settings.module_key='tasks' and not settings.enabled)`, [workspaceId]);
  if (!row) denied();
  const asOf = timestamp(row.asOf), total = countOrVersion(row.total, 0);
  if (!Array.isArray(row.tasks) || row.tasks.length > 8 || row.tasks.length !== Math.min(total, 8))
    denied("INVALID_CRM_RESPONSE", 502);
  const tasks = row.tasks.map(value => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4 ||
        !["taskId", "title", "dueAt", "priority"].every(key => Object.hasOwn(value, key)))
      denied("INVALID_CRM_RESPONSE", 502);
    const task = value as Record<string, unknown>;
    const taskId = assertCrmUuid(task.taskId, "taskId");
    if (typeof task.title !== "string" || typeof task.priority !== "string" || !["Hoch", "Mittel", "Normal"].includes(task.priority) ||
        (task.dueAt !== null && typeof task.dueAt !== "string")) denied("INVALID_CRM_RESPONSE", 502);
    // PostgreSQL JSON timestamps can have microseconds. Normalize through Date
    // before using the same millisecond-precision parser as the CRM queue.
    const instant = task.dueAt === null ? null : new Date(task.dueAt as string);
    const due = taskDueState(instant && Number.isFinite(instant.valueOf()) ? instant.toISOString() : "", row.asOf);
    const priority = task.priority as "Hoch" | "Mittel" | "Normal";
    return { taskId, title: task.title.slice(0, 240).replace(/[\uD800-\uDBFF]$/, ""), dueDate: due.dateKey, priority,
      urgencyReasons: taskUrgencyReasons({ status: "open", priority }, due) };
  });
  return { asOf, total, tasks };
}

/** Fixed, aggregate-only projection. No CRM content, contact fields or free text cross the boundary. */
export async function readMarketingReview(tx: TenantTransaction, workspace: string, project: string, site: string) {
  const row = await tx.queryOne<{
    taskId: string; reportId: string; ownerId: string | null; status: string; dueAt: Date | null;
    asOf: Date; observedAt: Date; planned: number; inProgress: number; verified: number; dismissed: number;
    expected: number; title: boolean; heading: boolean; description: boolean;
  }>(`with latest as (
      select r.* from crm_seo_reports r join crm_seo_sites s
        on (s.workspace_id,s.project_id,s.id)=(r.workspace_id,r.project_id,r.site_id)
      where r.workspace_id=$1::uuid and r.project_id=$2::uuid and r.site_id=$3::uuid
        and r.review_task_id is not null and s.site_url='https://www.novalure.eu' and crm_project_access(r.workspace_id,r.project_id,false)
      order by r.generated_at desc,r.imported_at desc,r.id desc limit 1
    )
    select t.id as "taskId",r.id as "reportId",t.owner_user_id as "ownerId",t.status,t.due_at as "dueAt",
      statement_timestamp() as "asOf",r.generated_at as "observedAt",a.*,jsonb_array_length(r.report->'actions') as expected,
      r.report->'findings' @> '[{"code":"TITLE_AUDIENCE"}]' as title,
      r.report->'findings' @> '[{"code":"H1_SERVICE"}]' as heading,
      r.report->'findings' @> '[{"code":"DESCRIPTION_HANDOVER"}]' as description
    from latest r join tasks t on (t.workspace_id,t.project_id,t.id)=(r.workspace_id,r.project_id,r.review_task_id)
      and t.metadata->>'seoReviewKey'=r.review_key and t.metadata->>'seoSiteId'=r.site_id::text
    cross join lateral (
      select count(*) filter(where status='planned')::int as planned,
        count(*) filter(where status='in_progress')::int as "inProgress",
        count(*) filter(where status='verified')::int as verified,
        count(*) filter(where status='dismissed')::int as dismissed
      from crm_seo_actions where workspace_id=r.workspace_id and project_id=r.project_id and report_id=r.id
    ) a
    where ${internalTask} and ${readableTask} and ${enabledTasks}
      and r.data_classification='NOVALURE_INTERNAL' and r.data_purpose='crm_sales'
      and not exists (select 1 from public.workspace_module_settings where workspace_id=t.workspace_id and module_key='analytics' and not enabled)
      and r.report->'pages'->0->>'url'='https://www.novalure.eu/en'
      and jsonb_array_length(r.report->'pages')=1 and r.generated_at <= statement_timestamp()`,
    [workspace,project,site]);
  // A scheduled observation carries no authority to open, complete or reassign a task.
  const scheduled = await tx.queryOne<{
    reportId:string; observedAt:Date; scheduledAsOf:Date; expected:number;
    planned:number; inProgress:number; verified:number; dismissed:number;
    title:boolean; heading:boolean; description:boolean;
  }>(`select r.id as "reportId",r.generated_at as "observedAt",statement_timestamp() as "scheduledAsOf",
      jsonb_array_length(r.report->'actions') as expected,
      r.report->'findings' @> '[{"code":"TITLE_AUDIENCE"}]' as title,
      r.report->'findings' @> '[{"code":"H1_SERVICE"}]' as heading,
      r.report->'findings' @> '[{"code":"DESCRIPTION_HANDOVER"}]' as description,a.*
    from crm_seo_reports r join crm_seo_sites s
      on (s.workspace_id,s.project_id,s.id)=(r.workspace_id,r.project_id,r.site_id)
    cross join lateral (
      select count(*) filter(where status='planned')::int as planned,
        count(*) filter(where status='in_progress')::int as "inProgress",
        count(*) filter(where status='verified')::int as verified,
        count(*) filter(where status='dismissed')::int as dismissed
      from crm_seo_actions where workspace_id=r.workspace_id and project_id=r.project_id and report_id=r.id
    ) a
    where r.workspace_id=$1::uuid and r.project_id=$2::uuid and r.site_id=$3::uuid
      and r.schedule_day is not null and r.review_task_id is null
      and s.site_url='https://www.novalure.eu' and crm_project_access(r.workspace_id,r.project_id,false)
      and r.data_classification='NOVALURE_INTERNAL' and r.data_purpose='crm_sales'
      and s.data_classification='NOVALURE_INTERNAL' and s.data_purpose='crm_sales'
      and not exists(select 1 from public.workspace_module_settings where workspace_id=r.workspace_id and module_key in ('analytics','tasks') and not enabled)
      and r.report->'pages'->0->>'url'='https://www.novalure.eu/en'
      and jsonb_array_length(r.report->'pages')=1 and r.generated_at<=statement_timestamp()
    order by r.schedule_day desc limit 1`,[workspace,project,site]);
  const daily = scheduled && (() => {
    const { expected, scheduledAsOf, ...fields } = scheduled;
    if (expected !== 3 || !fields.title || !fields.heading || !fields.description ||
        fields.planned + fields.inProgress + fields.verified + fields.dismissed !== expected) denied();
    return { ...fields, observedAt:timestamp(fields.observedAt),asOf:timestamp(scheduledAsOf) };
  })();
  if (!row && daily) return { ...daily, projectId:project,siteId:site, taskId:null,ownerId:null,dueAt:null,status:null };
  if (!row) denied();
  const { expected, ...fields } = row;
  if (expected < 1 || row.planned + row.inProgress + row.verified + row.dismissed !== expected ||
      !["open","done"].includes(row.status)) denied();
  return { ...fields, projectId: project, siteId: site, ...(daily ? {daily} : {}), asOf: daily?.asOf ?? timestamp(row.asOf), observedAt: timestamp(row.observedAt),
    dueAt: row.dueAt ? timestamp(row.dueAt) : null };
}

/** Production-only receiver for the separate workspace task grant. */
export async function handleWorkspaceTaskAccess(request: Request, options: Options = {}, daily = false): Promise<Response> {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== autonomousAccessPath || url.search || request.headers.has("origin") ||
      request.headers.has("cookie") || request.headers.has("x-evelyn-reconcile-only")) denied("ACCESS_DENIED", 401);
    const token = getCrmMachineBearer(request.headers);
    if (!token) denied("ACCESS_DENIED", 401);
    const claims = await verifyCrmMachineToken(token, options.machineAuth);
    const command = daily ? parseDailyCommand(await readKnowledgeJson(request, fields, 131072))
      : parseCommand(await readKnowledgeJson(request, fields, 2048));
    const domain = daily ? dailySeoContract + "-receiver.POST." + autonomousAccessPath : workspaceTaskReceiverDomain;
    const grantQuery = daily ? dailyGrantSql : grantSql;
    const requestHash = crmPayloadDigest(command);
    const delegation = readDelegation(request.headers.get("x-evelyn-delegation"));
    const principal = (await queryAuthenticationRows<{ id: string; workspace_id: string; identity_id: string }>(
      "select * from public.crm_authenticate_autonomous_workload($1,$2,$3,$4,$5,$6::uuid,$7)", [
        claims.issuer, claims.audience, claims.projectId, claims.ownerId, claims.subject, claims.workspaceId, claims.environment,
      ], options))[0];
    if (!principal || principal.identity_id !== internalIdentity || principal.workspace_id !== claims.workspaceId) denied();
    const grant = (await queryAuthenticationRows<Grant>(grantQuery, [principal.id, delegation.grantId], options))[0];
    if (!grant || grant.id !== delegation.grantId || grant.workspace_id !== claims.workspaceId) denied();
    const env = options.machineAuth?.env ?? process.env;
    const now = () => Math.floor((options.machineAuth?.now ?? new Date()).valueOf() / 1000);
    const nonce = verifyDelegation(delegation, grant, requestHash, now(), env, domain);
    // Bind both sides of COMMIT to the earliest verified authority deadline, including UTC day rollover.
    const txOptions: Options = daily ? { ...options, requireExplicitCommit:true, commitDeadline:() => {
      const signed = JSON.parse(Buffer.from(delegation.payload,"base64url").toString("utf8")) as { expiresAt:number };
      const deadline = Math.min(signed.expiresAt*1000, claims.expiresAt*1000, new Date((grant as DailyGrant).expires_at).valueOf(),
        ("day" in command.patch ? Date.parse(String(command.patch.day)+"T00:00:00Z")+86400000 : NaN), options.commitDeadline ? Date.parse(options.commitDeadline()) : Infinity);
      return new Date(deadline).toISOString();
    } } : options;
    const session: AppSession = { authenticated: true, source: "database", userId: grant.actor_user_id,
      workspaceId: grant.workspace_id, workspaceName: "Registered internal operations", name: "Registered CRM service actor",
      email: "delegated-agent@service.invalid", role: "agent", productRole: "novalure_operator", permissions: getRolePermissions("agent"),
      productPermissions: getProductRoleCapabilities("novalure_operator"),
      serviceIdentity: { identityId: principal.identity_id, role: claims.role, consumer: claims.consumer,
        environment: claims.environment, jtiHash: claims.jtiHash } };

    async function revalidate(tx: TenantTransaction) {
      const current = await tx.queryOne<Grant>(grantQuery, [principal.id, grant.id]);
      if (!current || current.id !== grant.id || current.workspace_id !== grant.workspace_id ||
        (daily && timestamp((current as DailyGrant).expires_at) !== timestamp((grant as DailyGrant).expires_at)) ||
        current.actor_user_id !== grant.actor_user_id || current.delegation_public_key !== grant.delegation_public_key ||
        claims.expiresAt <= now()) denied();
      verifyDelegation(delegation, current, requestHash, now(), env, domain);
    }

    async function beginAccess(tx: TenantTransaction) {
      await revalidate(tx);
      await tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`crm-workspace-task:${grant.id}:${nonce}`]);
      if (await tx.queryOne(daily ? "select nonce from public.crm_marketing_seo_access_events where grant_id=$1 and nonce=$2" : "select nonce from public.crm_workspace_task_access_events where grant_id=$1 and nonce=$2", [grant.id, nonce]))
        denied("NONCE_REPLAY", 409);
    }

    async function recordAccess(tx: TenantTransaction, auditReference: string) {
      await revalidate(tx);
      await tx.execute(`insert into public.${daily ? "crm_marketing_seo_access_events" : "crm_workspace_task_access_events"}
        (grant_id,workspace_id,actor_user_id,nonce,operation,correlation_id,request_hash,oidc_jti_hash,audit_reference)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [grant.id, grant.workspace_id, grant.actor_user_id, nonce, command.operation, command.correlationId,
        requestHash, claims.jtiHash, auditReference]);
    }

    const result = await withCrmRead(session, async (tx, fresh) => {
      if (fresh.role !== "agent" || fresh.productRole !== "novalure_operator" || !hasProductCapability(fresh.productRole, "novalure:internal"))
        denied();
      if (command.operation === "ReadSeoDay" || command.operation === "ImportSeoDay") {
        const scope = { tenantId: fresh.workspaceId, projectId: command.patch.projectId,
          siteId: command.patch.siteId, day: command.patch.day };
        const authority: SeoImportAuthority = { revalidate: async (target, user) => {
          const pin = await target.queryOne<DailyGrant>(dailyGrantSql, [principal.id, grant.id]);
          if (!pin || pin.id !== grant.id || pin.workspace_id !== user.workspaceId || pin.actor_user_id !== user.userId ||
            pin.delegation_public_key !== grant.delegation_public_key || pin.project_id !== scope.projectId ||
            pin.site_id !== scope.siteId || claims.expiresAt <= now()) denied();
          verifyDelegation(delegation,pin,requestHash,now(),env,domain);
          return { operation:"importReport", grantId:pin.id, actorId:pin.actor_user_id, workspaceId:pin.workspace_id,
            projectId:pin.project_id, siteId:pin.site_id, expiresAt:timestamp(pin.expires_at),assignReview:false };
        } };
        await beginAccess(tx);
        const effect = command.operation === "ImportSeoDay" ? await importScheduledSeoDay(fresh,scope,command.patch.report,
          { correlationId:command.correlationId, idempotencyKey:command.idempotencyKey },authority,txOptions) : null;
        const data = await readScheduledSeoDay(fresh,scope,authority,txOptions);
        if (effect && (!data || data.reportId !== (command.patch as { report: {reportId:string} }).report.reportId)) denied();
        const auditReference = effect?.auditReference ?? randomUUID();
        await recordAccess(tx,auditReference);
        return { data,auditReference,replayed:effect?.replayed ?? false };
      }
      if (command.operation === "ReadMarketingReview") {
        await beginAccess(tx);
        const binding = env.EVELYN_MARKETING_REVIEW_READ;
        const [boundGrant, workspaceId, actor, projectId, siteId, until] = (binding ?? "").split(":");
        if (!binding || binding.split(":").length !== 6 || boundGrant !== grant.id || workspaceId !== fresh.workspaceId ||
            actor !== fresh.userId || !projectId || !siteId || !until || !/^[0-9]{10}$/.test(until) || now() >= Number(until)) denied();
        assertCrmUuid(projectId); assertCrmUuid(siteId);
        const data = await readMarketingReview(tx, workspaceId, projectId, siteId);
        if (!data || binding !== env.EVELYN_MARKETING_REVIEW_READ || now() >= Number(until)) denied();
        const auditReference = randomUUID();
        await recordAccess(tx, auditReference);
        return { data, auditReference, replayed: false };
      }
      if (command.operation === "CountOpenTasks" || command.operation === "ListOpenTasks") {
        await beginAccess(tx);
        const data = command.operation === "ListOpenTasks" ? await listOpenTasks(tx, fresh.workspaceId) :
          await countOpenTasks(tx, fresh.workspaceId);
        const auditReference = randomUUID();
        await recordAccess(tx, auditReference);
        return { data, auditReference, replayed: false };
      }
      if (!fresh.permissions.includes("crm:write") || !hasProductCapability(fresh.productRole, "workspace:operate")) denied();
      if (command.operation === "ReadTaskStatus") {
        await beginAccess(tx);
        const data = taskReceipt(await readEditableTask(tx, fresh.workspaceId, command.patch.taskId, true));
        const auditReference = randomUUID();
        await recordAccess(tx, auditReference);
        return { data, auditReference, replayed: false };
      }

      // Determine the target project from the authorized CRM row. The canonical
      // command lock precedes every delegated/nonce lock and handles recovery.
      const current = await readEditableTask(tx, fresh.workspaceId, command.patch.taskId);
      const input: CrmCommandInput = { operation: "crm.workspace_task.status.update", resourceId: current.taskId,
        projectId: current.projectId ?? undefined, expectedVersion: command.expectedVersion, capability: "workspace:operate",
        idempotencyKey: command.idempotencyKey, correlationId: command.correlationId,
        payload: { grantId: grant.id, status: command.patch.status } };

      return withCrmCommandPreflight(fresh, input, async commandTx => {
        await beginAccess(commandTx);
        const effect = await executeCrmCommand(fresh, input, async effectTx => {
          const updated = await effectTx.queryOne<TaskRow>(`update public.tasks t
            set status=$3,version=t.version+1,updated_at=clock_timestamp()
            where ${internalTask} and t.id=$2::uuid and t.version=$4::bigint
              and t.project_id is not distinct from $5::uuid and ${writableTask} and ${enabledTasks}
            returning ${taskFields}`,
          [fresh.workspaceId, current.taskId, command.patch.status, command.expectedVersion, current.projectId]);
          if (!updated) denied("VERSION_CONFLICT", 409);
          return taskReceipt(updated);
        }, options);
        // Receipts follow present-day access and must not survive task relocation.
        const target = await readEditableTask(commandTx, fresh.workspaceId, current.taskId, true);
        if (target.projectId !== current.projectId) denied();
        await recordAccess(commandTx, effect.auditReference);
        return { data: effect.data, auditReference: effect.auditReference, replayed: effect.replayed };
      }, options);
    }, txOptions);

    return Response.json({ contractVersion: daily ? dailySeoContract : workspaceTaskAccessContract, operation: command.operation,
      correlationId: command.correlationId, grantId: grant.id, workspaceId: grant.workspace_id, ...result }, { headers });
  } catch (error) {
    const known = error instanceof CrmCommandError || error instanceof CrmMachineAuthError;
    return Response.json({ contractVersion: daily ? dailySeoContract : workspaceTaskAccessContract,
      code: error instanceof KnowledgeCenterError ? "INVALID_REQUEST" : known ? error.code : "ACCESS_UNAVAILABLE" }, {
      status: error instanceof KnowledgeCenterError ? 400 : known ? error.status : 503, headers,
    });
  }
}
