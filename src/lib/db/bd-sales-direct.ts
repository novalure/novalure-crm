import "server-only";
import { Client } from "pg";
import { TLSSocket, checkServerIdentity } from "node:tls";
import { registerOnAssignedPrimary } from "./bd-sales-primary";

type Args = Parameters<typeof registerOnAssignedPrimary>;
type Primary = Args[1];
type Purpose = Parameters<Primary["open"]>[0];
type Login = Readonly<{
  user: string;
  // Resolved only in the private DBA process during a verified TLS handshake.
  password(signal: AbortSignal): Promise<string>;
}>;
type Custody = Readonly<{
  enrolledPrimary: Primary["enrolledPrimary"];
  registrar: Login;
  observer: Login;
  registrarRole: string;
}>;

function requireBinding(ok: unknown): asserts ok {
  if (!ok) throw new Error("BD_SALES_DIRECT_UNAVAILABLE");
}

// The only public operation is mandate registration. Never return the raw
// client, token, SQL executor or database errors to an HTTP caller.
export async function registerWithDirectPrimary(
  assignment: Args[0], custody: Custody, stop: AbortSignal, receipt: Args[3],
) {
  const pin = Object.freeze({...custody.enrolledPrimary});
  const role = custody.registrarRole;
  const names = [custody.registrar.user, custody.observer.user, role];
  requireBinding(new Set(names).size === 3 && names.every(name =>
    typeof name === "string" && /^[a-z_][a-z0-9_]{0,62}$/.test(name) &&
    !/^(?:pg_|postgres$|neondb_owner$|novalure_(?:tenant_)?app$)/.test(name)));
  const logins = {
    registrar: {user:names[0], resolve:custody.registrar.password.bind(custody.registrar)},
    observer: {user:names[1], resolve:custody.observer.password.bind(custody.observer)},
  };
  const expected = structuredClone(assignment);
  const primary: Primary = {
    enrolledPrimary:pin,
    async open(purpose: Purpose,host,database,lifetime) {
      requireBinding(host === pin.host && database === pin.database && !database.includes("\0") &&
        !lifetime.aborted && !pin.revoked.aborted && Date.now() < expected.expiresMs);
      const login = logins[purpose];
      let closed = false;
      function live() {
        requireBinding(!closed && !lifetime.aborted && !pin.revoked.aborted &&
          Date.now() < expected.expiresMs);
      }
      function socket(): TLSSocket {
        live();
        const stream = client.connection.stream;
        requireBinding(stream instanceof TLSSocket && stream.authorized && !stream.destroyed &&
          stream.servername === host && !checkServerIdentity(host,stream.getPeerCertificate()));
        return stream;
      }
      const client: Client = new Client({
        host,port:5432,database,user:login.user,
        ssl:{rejectUnauthorized:true,servername:host,minVersion:"TLSv1.2",checkServerIdentity},
        enableChannelBinding:true,
        application_name:"bd-sales-mandate",
        options:"-c search_path=pg_catalog",
        connectionTimeoutMillis:8000,query_timeout:6000,statement_timeout:5000,
        idle_in_transaction_session_timeout:30000,
        password:async () => {
          const peer = socket();
          const secret = await login.resolve(lifetime);
          requireBinding(socket() === peer && typeof secret === "string" && secret.length > 0);
          return secret;
        },
      });
      function destroy() {
        if (closed) return;
        closed = true;
        lifetime.removeEventListener("abort",destroy);
        client.connection.stream.destroy();
        void client.end().catch(() => undefined);
      }
      client.on("error",destroy);
      lifetime.addEventListener("abort",destroy,{once:true});
      try {
        live();
        await client.connect();
        const peer = socket();
        const check = () => requireBinding(socket() === peer);
        // No role change before matching the authenticated login and actual primary.
        const match = await client.query(`
          select 1 where session_user=current_user and session_user::regrole::oid=$1::oid
            and current_database()=$2 and current_setting('neon.project_id',true)=$3
            and current_setting('neon.branch_id',true)=$4 and not pg_is_in_recovery()
            and current_setting('search_path')='pg_catalog'
            and ($5::boolean=false or to_regrole($6)::oid=$7::oid)`,
          [expected[purpose].loginOid,database,pin.project,pin.branch,purpose==="registrar",role,expected.registrar.roleOid]);
        check();
        requireBinding(match.rows.length === 1);
        if (purpose === "registrar") {
          const result = await client.query('SET ROLE "' + role + '"');
          check();
          requireBinding(result.command === "SET");
        }
        return {
          get socket() { return socket(); },
          async command(sql) {
            check();
            const result = await client.query(sql);
            check();
            return result.command;
          },
          async query(sql,params) {
            check();
            const result = await client.query(sql,[...params]);
            check();
            return {rows:result.rows};
          },
          destroy,
        };
      } catch {
        destroy();
        throw new Error("BD_SALES_DIRECT_UNAVAILABLE");
      }
    },
  };
  return registerOnAssignedPrimary(expected,primary,stop,receipt);
}
