import "server-only";
import { TLSSocket, checkServerIdentity } from "node:tls";
import { registerAuthorizedPairMandate } from "./bd-sales-mandate";

type Ports = Parameters<typeof registerAuthorizedPairMandate>[0];
type Receipt = Parameters<typeof registerAuthorizedPairMandate>[1];
type Session = Awaited<ReturnType<Ports["registrar"]>>;
type Purpose = "registrar" | "observer";
type Identity = Readonly<{ loginOid: string; roleOid: string }>;
type Assignment = Readonly<{
  project: "misty-cloud-70835427";
  branch: string;
  database: string;
  host: string;
  endpoint: string;
  ownerActor: string;
  registrar: Identity;
  observer: Identity;
  expiresMs: number;
}>;

// Private DBA host only. The transport owns authentication, SET ROLE for
// registrar only, full TLS verification, timeouts and abort/disconnect.
// It must expose the actual socket of the fresh session, never credentials.
// No default transport, HTTP entry, pool, app connection or environment fallback.
type DirectPrimary = Readonly<{
  // Independently enrolled from protected DBA management evidence, never
  // populated from the assignment, DNS, a request or client-settable GUCs.
  readonly enrolledPrimary: Readonly<Pick<Assignment,"project"|"branch"|"database"|"host"|"endpoint"> & {
    type: "read_write"; expiresMs: number; revoked: AbortSignal;
  }>;
  open(purpose: Purpose, host: string, database: string, signal: AbortSignal): Promise<Session & { readonly socket: TLSSocket }>;
}>;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("BD_SALES_PRIMARY_UNAVAILABLE");
}

export async function registerOnAssignedPrimary(
  assignment: Assignment, primary: DirectPrimary, stop: AbortSignal, receipt: Receipt,
) {
  const a = structuredClone(assignment);
  const ids = [a.registrar.loginOid, a.registrar.roleOid, a.observer.loginOid];
  const pin = primary.enrolledPrimary;
  check(pin && pin.type === "read_write" && pin.project === a.project && pin.branch === a.branch &&
    pin.database === a.database && pin.host === a.host && pin.endpoint === a.endpoint &&
    a.endpoint === a.host.split(".")[0] && pin.revoked instanceof AbortSignal && !pin.revoked.aborted &&
    Number.isSafeInteger(pin.expiresMs) && pin.expiresMs >= a.expiresMs);
  const remaining = a.expiresMs - Date.now();
  check(a.project === "misty-cloud-70835427" && /^br-[a-z0-9-]+$/.test(a.branch) &&
    /^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(a.host) && !a.host.includes("-pooler.") &&
    a.database && a.database.trim() === a.database && Number.isSafeInteger(a.expiresMs) && remaining > 0 &&
    ids.every(id => typeof id === "string" && /^[1-9][0-9]*$/.test(id)) && new Set(ids).size === 3 &&
    a.observer.loginOid === a.observer.roleOid && !stop.aborted);
  const signal = AbortSignal.any([stop,pin.revoked,AbortSignal.timeout(Math.min(remaining,2147483647))]);
  const sockets = new Set<TLSSocket>();
  const sequence: Purpose[] = ["registrar","registrar","observer"];
  async function connect(purpose: Purpose, lifetime: AbortSignal): Promise<Session> {
    check(sequence.shift() === purpose && !lifetime.aborted && Date.now() < a.expiresMs);
    const db = await primary.open(purpose,a.host,a.database,lifetime);
    try {
      const socket = db.socket;
      check(socket instanceof TLSSocket && socket.servername === a.host && !sockets.has(socket));
      sockets.add(socket);
      const live = () => check(!lifetime.aborted && Date.now() < a.expiresMs &&
        db.socket === socket && !socket.destroyed && socket.authorized && socket.encrypted);
      live();
      check(!checkServerIdentity(a.host,socket.getPeerCertificate()));
      const result = await db.query(`
        select 1 where not pg_catalog.pg_is_in_recovery()
          and pg_catalog.current_setting('neon.project_id',true)=$1
          and pg_catalog.current_setting('neon.branch_id',true)=$2
          and pg_catalog.current_database()=$3
          and session_user::regrole::oid=$4::oid and current_user::regrole::oid=$5::oid
          and exists(select from pg_catalog.pg_stat_ssl where pid=pg_catalog.pg_backend_pid() and ssl)
          and not exists(select from pg_catalog.pg_roles r
            where (r.oid in ($4::oid,$5::oid) or pg_catalog.pg_has_role($4::oid,r.oid,'SET')
                   or pg_catalog.pg_has_role($5::oid,r.oid,'SET'))
            and (r.oid not in ($4::oid,$5::oid) or r.rolsuper or r.rolbypassrls or
                 r.rolcreaterole or r.rolcreatedb or r.rolreplication))
          -- Include RESET ROLE and inherited privileges of the login.
          and not exists(select from (values ($4::oid),($5::oid)) as who(id)
            where pg_catalog.has_function_privilege(who.id,
                    'bd_sales_private.manage_pair(uuid,text,text,text)','EXECUTE')
              or pg_catalog.has_table_privilege(who.id,'bd_sales_private.actor_mandate','UPDATE,DELETE,TRUNCATE,TRIGGER')
              or pg_catalog.has_any_column_privilege(who.id,'bd_sales_private.actor_mandate','UPDATE')
              or pg_catalog.has_table_privilege(who.id,'bd_sales_private.mandate_readback','UPDATE,DELETE,TRUNCATE,TRIGGER')
              or pg_catalog.has_any_column_privilege(who.id,'bd_sales_private.mandate_readback','UPDATE')
              or pg_catalog.has_column_privilege(who.id,'bd_sales_private.mandate_readback','guard_xid','INSERT')
              or (who.id=$4::oid and (
                pg_catalog.has_any_column_privilege(who.id,'bd_sales_private.mandate_readback','INSERT')
                or pg_catalog.has_any_column_privilege(who.id,'bd_sales_private.actor_mandate','INSERT'))))
          and case when $6::boolean then
            pg_catalog.current_setting('default_transaction_read_only')='on'
            and pg_catalog.has_any_column_privilege(current_user,'bd_sales_private.actor_mandate','SELECT')
          else
            pg_catalog.has_column_privilege(current_user,'bd_sales_private.mandate_readback','singleton','INSERT')
          end`,[a.project,a.branch,a.database,a[purpose].loginOid,a[purpose].roleOid,String(purpose==="observer")]);
      live();
      check(result.rows.length === 1);
      return {
        async command(sql) { live(); const response = await db.command(sql); live(); return response; },
        async query(sql, params) { live(); const response = await db.query(sql,params); live(); return response; },
        destroy() { db.destroy(); },
      };
    } catch {
      db.destroy();
      throw new Error("BD_SALES_PRIMARY_UNAVAILABLE");
    }
  }
  return registerAuthorizedPairMandate({
    ownerActor:a.ownerActor,signal,
    registrar: lifetime => connect("registrar",lifetime),
    observer: lifetime => connect("observer",lifetime),
  },receipt);
}
