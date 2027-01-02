import "server-only";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assertCrmUuid } from "../crm-command";

// Private registrar only. No route, session fallback, grant or actor creation.
// This is the exact normalized scope the authenticated authority must attest.
// A CRM actor UUID is never inferred from a GitHub account or an email.
export const scope = Object.freeze({
  operation: "bd-sales-v1.provision-pair",
  approvalMode: "crm-owner-mfa-v1",
  environment: "production",
  workspaceId: "8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101",
  projectId: "f7d83c6b-d08d-4d73-b822-1f1c0b4733d2",
  classification: "NOVALURE_INTERNAL",
  purpose: "crm_sales",
  workload: "bd_sales_workload",
  recipient: "bd_sales_recipient",
  role: "agent",
  productRole: "novalure_operator",
  interactive: false,
  workloadProjectRights: Object.freeze([]),
  recipientProjectRights: Object.freeze(["can_read", "can_edit_deals"]),
  registerWorkload: false,
  registerGrant: false,
  createTask: false,
  externalEffects: false,
});

type Original = Readonly<{
  bytes: Uint8Array;
  authorityReference: string;
  ownerActor: string;
  issuedAt: string;
  validUntil: string;
  scope: typeof scope;
}>;
type Admission = Readonly<{
  reference: string;
  originalDigest: string;
  ownerActor: string;
  validUntil: string;
}>;
type Tx = {
  query(sql: string, params: readonly string[]): Promise<{rows: Record<string, unknown>[]}>;
};

function requireMandate(ok: boolean): asserts ok {
  if (!ok) throw new Error("BD_SALES_MANDATE_UNAVAILABLE");
}

function instant(value: string) {
  const ms = Date.parse(value);
  requireMandate(Number.isSafeInteger(ms) && new Date(ms).toISOString() === value);
  return ms;
}

async function registerPairMandate(tx: Tx, admission: Admission, xid: string, beforeInsert: () => void) {
  const original = await readPairOriginal(tx, admission.reference, admission.ownerActor, admission.validUntil, admission.originalDigest);
  requireMandate(instant(original.validUntil) > Date.now());
  requireMandate(isDeepStrictEqual(original.scope, scope) &&
    original.bytes instanceof Uint8Array && original.bytes.byteLength > 0);
  const digest = createHash("sha256").update(Buffer.from(original.bytes)).digest("hex");
  const {authorityReference: reference, ownerActor, issuedAt, validUntil} = original;
  const expires = instant(validUntil);
  requireMandate(typeof reference === "string" && reference.length >= 1 && reference.length <= 200 &&
    reference.trim() === reference && [...reference].every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127) &&
    reference === admission.reference && digest === admission.originalDigest &&
    assertCrmUuid(ownerActor) === admission.ownerActor && validUntil === admission.validUntil &&
    instant(issuedAt) <= Date.now() && Date.now() < expires);
  const values = [reference, digest, scope.workspaceId, scope.projectId, ownerActor, validUntil, issuedAt, xid];
  // Insert only. An existing row (including an unknown previous commit)
  // is a reconciliation case. Do not overwrite or use ON CONFLICT UPDATE.
  beforeInsert();
  const result = await tx.query(`
    insert into bd_sales_private.actor_mandate
      (authority_reference,original_digest,workspace_id,project_id,owner_actor,valid_until,guard_xid)
    select $1,$2,$3::uuid,$4::uuid,$5::uuid,$6::timestamptz,$8::xid8
    where $7::timestamptz<=clock_timestamp()
      and current_user<>session_user
      and current_user not in ('novalure_app','novalure_tenant_app')
      and session_user not in ('novalure_app','novalure_tenant_app')
      and exists(select from pg_catalog.pg_roles where rolname=current_user
        and not (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
      and not has_table_privilege(current_user,'bd_sales_private.actor_mandate','UPDATE,DELETE,TRUNCATE')
      and not has_any_column_privilege(current_user,'bd_sales_private.actor_mandate','UPDATE')
      and not has_function_privilege(current_user,
        'bd_sales_private.manage_pair(uuid,text,text,text)','EXECUTE')
      and $6::timestamptz>clock_timestamp()
    returning (authority_reference=$1 and original_digest=$2 and workspace_id=$3::uuid
      and project_id=$4::uuid and owner_actor=$5::uuid and valid_until=$6::timestamptz
      and valid_until>clock_timestamp()) as matched`, values);
  requireMandate(result.rows.length === 1 && result.rows[0].matched === true && Date.now() < expires);
}

// Private, DBA-attested primary connections only. Each call opens a fresh
// session with transport deadlines. The owner ID comes from protected deployment
// configuration. The receipt only locates the original, it grants no authority.
type Connection = Tx & {
  command(sql: string): Promise<string>;
  destroy(): void;
};
type ReleasePorts = Readonly<{
  ownerActor: string;
  signal: AbortSignal;
  // Dedicated, DBA-attested primary connections with transport deadlines.
  // The registrar is already SET to its restricted role. No pooled sessions.
  registrar(signal: AbortSignal): Promise<Connection>;
  observer(signal: AbortSignal): Promise<Connection>;
}>;

export async function registerAuthorizedPairMandate(
  ports: ReleasePorts, receipt: Omit<Admission,"ownerActor">,
) {
  let reconcileOnly = false;
  let guard: Connection | undefined;
  try {
    const { reference, originalDigest, validUntil } = receipt;
    const a = Object.freeze({reference, originalDigest, validUntil, ownerActor: ports.ownerActor});
    requireMandate(ports.signal instanceof AbortSignal && assertCrmUuid(a.reference) === a.reference &&
      assertCrmUuid(a.ownerActor) === a.ownerActor && typeof a.originalDigest === "string" &&
      /^[a-f0-9]{64}$/.test(a.originalDigest) && a.originalDigest !== "0".repeat(64));
    const expires = instant(a.validUntil);
    const ms = expires - Date.now();
    requireMandate(ms > 0);
    const signal = AbortSignal.any([ports.signal, AbortSignal.timeout(Math.min(ms, 2147483647))]);
    const live = () => requireMandate(!signal.aborted && Date.now() < expires);
    const checkRow = async (tx: Tx, guardXid: string) => {
      live();
      const row = await tx.query(`select 1 from bd_sales_private.actor_mandate
        where singleton and authority_reference=$1 and original_digest=$2
          and owner_actor=$3::uuid and valid_until=$4::timestamptz and valid_until>clock_timestamp()
          and workspace_id=$5::uuid and project_id=$6::uuid and guard_xid=$7::xid8 and not pg_is_in_recovery()`,
        [a.reference,a.originalDigest,a.ownerActor,a.validUntil,scope.workspaceId,scope.projectId,guardXid]);
      requireMandate(row.rows.length === 1);
      live();
    };
    const identity = async (db: Tx) => {
      live();
      const r = await db.query(`select session_user::regrole::oid::text as login,
        current_user::regrole::oid::text as role_id where not pg_is_in_recovery()`, []);
      requireMandate(r.rows.length === 1 && typeof r.rows[0].login === "string" &&
        typeof r.rows[0].role_id === "string");
      live();
      return [r.rows[0].login,r.rows[0].role_id];
    };
    live();
    // Keep the original, MFA session and project rows locked across the
    // writer commit and observer snapshot. Never hand this connection to either.
    guard = await ports.registrar(signal);
    live();
    requireMandate(await guard.command("begin isolation level read committed read write") === "BEGIN");
    live();
    requireMandate(await guard.command("set local lock_timeout='3s'") === "SET");
    live();
    requireMandate(await guard.command("set local synchronous_commit=on") === "SET");
    const guardIdentity = await identity(guard);
    const guardDb = guard;
    const guardXid = async () => {
      live();
      const result = await guardDb.query("select pg_current_xact_id()::text as xid", []);
      const xid = result.rows[0]?.xid;
      requireMandate(result.rows.length === 1 && typeof xid === "string" && /^[1-9]\d*$/.test(xid));
      live();
      return xid;
    };
    const xid = await guardXid();
    await readPairOriginal(guard,a.reference,a.ownerActor,a.validUntil,a.originalDigest);
    live();
    const db = await ports.registrar(signal);
    requireMandate(db !== guard);
    let writer: string[];
    try {
      live();
      requireMandate(await db.command("begin isolation level read committed read write") === "BEGIN");
      live();
      requireMandate(await db.command("set local synchronous_commit=on") === "SET");
      live();
      requireMandate(await db.command("set local lock_timeout='3s'") === "SET");
      writer = await identity(db);
      requireMandate(isDeepStrictEqual(writer,guardIdentity));
      const tx: Tx = {async query(sql, params) {
        live();
        const result = await db.query(sql,params);
        live();
        return result;
      }};
      await registerPairMandate(tx,a,xid, () => {
        live();
        // A singleton conflict can mean another transaction already won.
        // Even a pre-COMMIT failure now requires reconciliation, never retry.
        reconcileOnly = true;
      });
      await checkRow(tx,xid);
      requireMandate(await guardXid() === xid);
      requireMandate(await db.command("commit") === "COMMIT");
    } finally { db.destroy(); }
    live();
    const read = await ports.observer(signal);
    try {
      live();
      requireMandate(read !== guard && read !== db && await read.command("begin isolation level repeatable read read only") === "BEGIN");
      const observer = await identity(read);
      requireMandate(observer.every(id => !writer.includes(id)));
      const rights = await read.query(`select 1 where current_setting('transaction_read_only')='on'
        and not exists(select from pg_catalog.pg_roles r
          where (r.rolname in (current_user,session_user)
            or pg_catalog.pg_has_role(session_user,r.oid,'SET')
            or pg_catalog.pg_has_role(current_user,r.oid,'SET'))
          and (r.rolsuper or r.rolbypassrls or r.rolcreaterole or
            pg_has_role(r.oid,$1::oid,'MEMBER') or pg_has_role(r.oid,$2::oid,'MEMBER') or
            has_table_privilege(r.oid,'bd_sales_private.actor_mandate','INSERT,UPDATE,DELETE,TRUNCATE') or
            has_any_column_privilege(r.oid,'bd_sales_private.actor_mandate','INSERT,UPDATE') or
            has_table_privilege(r.oid,'bd_sales_private.mandate_readback','INSERT,UPDATE,DELETE,TRUNCATE') or
            has_any_column_privilege(r.oid,'bd_sales_private.mandate_readback','INSERT,UPDATE') or
            has_function_privilege(r.oid,'bd_sales_private.manage_pair(uuid,text,text,text)','EXECUTE')))`,writer);
      requireMandate(rights.rows.length === 1);
      await checkRow(read,xid);
      requireMandate(await read.command("commit") === "COMMIT");
      live();
    } finally { read.destroy(); }
    live();
    requireMandate(await guardXid() === xid);
    const seal = await guard.query(`with sealed as (
      insert into bd_sales_private.mandate_readback(singleton)
      select true where pg_current_xact_id()=$1::xid8 and $2::timestamptz>clock_timestamp()
      returning 1
    ) select 1 from sealed`,[xid,a.validUntil]);
    requireMandate(seal.rows.length === 1);
    live();
    requireMandate(await guard.command("commit") === "COMMIT");
    live();
    return Object.freeze({status:"MANDATE_READ_BACK" as const});
  } catch {
    throw new Error(reconcileOnly ? "BD_SALES_RECONCILE_ONLY" : "BD_SALES_MANDATE_UNAVAILABLE");
  } finally {
    try { guard?.destroy(); }
    catch { throw new Error("BD_SALES_RECONCILE_ONLY"); }
  }
}

// Both the guard and the writer independently lock and verify the CRM original.
async function readPairOriginal(tx: Tx, reference: string, ownerActor: string, validUntil: string, digest: string): Promise<Original> {
  const result = await tx.query(`
    select original,digest,audit,correlation,session_digest
    from bd_sales_private.lock_original($1::uuid,$2::uuid,$3::text,$4::text)`,
    [reference,ownerActor,validUntil,digest]);
  const row=result.rows[0];
  if(result.rows.length!==1 || typeof row.original!=="string" || createHash("sha256").update(row.original,"utf8").digest("hex")!==row.digest || row.digest!==digest) throw new Error("BD_SALES_ORIGINAL_UNAVAILABLE");
  requireMandate(typeof row.session_digest === "string" && /^[a-f0-9]{64}$/.test(row.session_digest) &&
    assertCrmUuid(row.audit) === row.audit && assertCrmUuid(row.correlation) === row.correlation);
  const value=JSON.parse(row.original);
  if (!isDeepStrictEqual(value.scope,scope) || value.authorityReference!==reference || value.sessionDigest!==row.session_digest ||
      value.decision!=="APPROVE" || value.auditReference!==row.audit || value.correlationId!==row.correlation ||
      value.ownerActor!==ownerActor || value.validUntil!==validUntil) throw new Error("BD_SALES_ORIGINAL_UNAVAILABLE");
  return Object.freeze({bytes:Buffer.from(row.original,"utf8"),authorityReference:reference,
    ownerActor,issuedAt:value.issuedAt,validUntil,scope:scope});
}
