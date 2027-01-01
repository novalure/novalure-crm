// Private server adapter only. No route, default authority, credentials or runtime wiring.
import { createHash, verify, type KeyObject } from "node:crypto";
import type { TenantTransaction } from "./db/tenant-client";

const ids = ["workspaceId","evelynProjectId","runtimeId","crmProjectId","grantId","identityId","recipientId","sourceId"] as const;
const pins = [...ids,"requestId","workDigest","revision","crmRevision"] as const;
type Pins = Readonly<Record<typeof pins[number],string>>;
type Request = Pins & Readonly<{contract:"bd-sales-v1"; operation:"Ensure"|"Read"; challenge:string}>;
type Binding = Pins & Readonly<{
  source:"BUSINESS_DEVELOPMENT"; recipient:"SALES"; theme:"construction"; origin:"DAILY_RESEARCH";
  classification:"NOVALURE_INTERNAL"; syntheticTest:false; expiresAt:number; signerDigest:string;
  auditReference:string; state:"UNCLAIMED"|"ACCEPTED"; canCreate:boolean;
}>;
type Receipt = Request & {department:"SALES"; taskId:string; status:"open"|"completed";
  updatedAt:string; issuedAt:number; auditReference:string; signature:string};
type Row = {id:string; status:string; updated_at:Date};

// Trusted server implementation only. The registrar independently verifies the
// D1 receipt (workDigest = SHA256 of recursively key-sorted complete work JSON),
// workload, revision, current scoped grant, challenge and recipient.
// Lock one durable unique (workspace, requestId) -> immutable task PK, including
// tombstones, through commit. Never derive the binding from the request.
// Run with the scoped SALES actor under RLS. Commit before returning; no retry.
export type SalesAuthority = Readonly<{
  transaction<T>(work:(tx:TenantTransaction)=>Promise<T>):Promise<T>;
  lockVerified(tx:TenantTransaction, request:Request):Promise<Binding|null>;
  acceptOnce(tx:TenantTransaction, binding:Binding):Promise<boolean>;
  publicKey:KeyObject;
  signReceipt(bytes:Buffer):Promise<Buffer>;
}>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex = /^[0-9a-f]{64}$/;
const sha = /^[0-9a-f]{40}$/;
const hash = (v:string|Buffer)=>createHash("sha256").update(v).digest("hex");
function deny():never { throw new Error("BD_SALES_UNAVAILABLE"); }

function parse(input:unknown):Request {
  if (!input || typeof input!=="object" || Object.getPrototypeOf(input)!==Object.prototype) deny();
  const keys = [...pins,"contract","operation","challenge"] as const;
  if (Reflect.ownKeys(input).length!==keys.length ||
      keys.some(k=>typeof Object.getOwnPropertyDescriptor(input,k)?.value!=="string")) deny();
  const q = Object.freeze({...input}) as Request;
  if (Object.keys(q).length!==keys.length) deny();
  if (q.contract!=="bd-sales-v1" || !["Ensure","Read"].includes(q.operation) ||
      !uuid.test(q.challenge) || ids.some(k=>!uuid.test(q[k])) || !sha.test(q.revision) ||
      !sha.test(q.crmRevision) || !hex.test(q.workDigest) ||
      q.requestId!=="bd:work:"+hash(JSON.stringify(["bd-v1",q.workspaceId,q.evelynProjectId,"construction"]))) deny();
  return q;
}

export async function receiveSalesWork(port:SalesAuthority, input:unknown):Promise<Receipt> {
  const q = parse(input);
  const key = port.publicKey;
  if (key.type!=="public" || key.asymmetricKeyType!=="ed25519") deny();
  const fingerprint = hash(key.export({format:"der",type:"spki"}));
  const result = await port.transaction(async tx=>{
    const locked = await port.lockVerified(tx,q);
    if (!locked) deny();
    const b = Object.freeze({...locked});
    if (pins.some(k=>b[k]!==q[k]) || b.source!=="BUSINESS_DEVELOPMENT" ||
        b.recipient!=="SALES" || b.theme!=="construction" || b.origin!=="DAILY_RESEARCH" ||
        b.syntheticTest!==false || b.classification!=="NOVALURE_INTERNAL" ||
        !uuid.test(b.auditReference) || !Number.isSafeInteger(b.expiresAt) ||
        b.expiresAt<=Date.now() || b.signerDigest!==fingerprint) deny();
    const meta = JSON.stringify({source:"bd-sales-v1",requestId:q.requestId,workDigest:q.workDigest,
      syntheticTest:false,externalEffect:false});
    const args = [q.sourceId,q.workspaceId,q.crmProjectId,q.recipientId,meta];
    if (b.state==="UNCLAIMED") {
      if (q.operation!=="Ensure" || b.canCreate!==true) deny();
      const inserted = await tx.queryOne<{id:string}>(`insert into public.tasks
        (id,workspace_id,project_id,owner_user_id,metadata,title,status,data_classification,data_purpose)
        values ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::jsonb,
          'Interne Bedarfsprüfung Bauprojekte Irland','open','NOVALURE_INTERNAL','crm_sales')
        on conflict (id) do nothing returning id`,args);
      if (inserted?.id!==q.sourceId || await port.acceptOnce(tx,b)!==true) deny();
    } else if (b.state!=="ACCEPTED") deny();
    const row = await tx.queryOne<Row>(`select id,status,updated_at from public.tasks
      where id=$1::uuid and workspace_id=$2::uuid and project_id=$3::uuid
        and owner_user_id=$4::uuid and metadata=$5::jsonb
        and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales'
        and contact_id is null and lead_id is null for share`,args);
    if (!row || row.id!==q.sourceId || (row.status!=="open" && row.status!=="done")) deny();
    const issuedAt = Date.now();
    const body = {...q,department:"SALES" as const,taskId:row.id,
      status:row.status==="done"?"completed" as const:"open" as const,
      updatedAt:row.updated_at.toISOString(),issuedAt,auditReference:b.auditReference};
    const bytes = Buffer.from(JSON.stringify(body,Object.keys(body).sort()));
    if (issuedAt>=b.expiresAt) deny();
    const sig = await port.signReceipt(Buffer.from(bytes));
    if (sig.length!==64 || !verify(null,bytes,key,sig) || Date.now()>=b.expiresAt) deny();
    return {receipt:{...body,signature:sig.toString("base64url")},expiresAt:b.expiresAt};
  });
  if (Date.now()>=result.expiresAt) deny();
  return result.receipt;
}
