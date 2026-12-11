import {
  Pool,
  type PoolClient,
  type QueryResult,
  type QueryResultRow,
} from "@neondatabase/serverless";
import { getLocalTestPool } from "./local-test-transport";

export type TenantScope = Readonly<{
  actorId: string;
  workspaceId: string;
}>;

export type TenantTransaction = Readonly<{
  execute(query: string, params?: readonly unknown[]): Promise<void>;
  query<Row extends QueryResultRow = QueryResultRow>(
    query: string,
    params?: readonly unknown[],
  ): Promise<Row[]>;
  queryOne<Row extends QueryResultRow = QueryResultRow>(
    query: string,
    params?: readonly unknown[],
  ): Promise<Row | null>;
}>;

export type TenantPool = Readonly<{
  connect(): Promise<PoolClient>;
}>;

export type TenantTransactionOptions = Readonly<{
  /** A transaction-capable pool override for isolated tests. */
  pool?: TenantPool;
  /** Optional server-controlled statement/lock budget; cleared with the transaction. */
  statementTimeoutMs?: number;
  /** Optional bounded checkout for server-only operations using nested leases. */
  poolAcquireTimeoutMs?: number;
  /** Require an explicit COMMIT command acknowledgement for sensitive callers. */
  requireExplicitCommit?: boolean;
  /** Optional server-derived deadline, checked with the DB clock on both sides of COMMIT. */
  commitDeadline?: () => string;
}>;

export class TenantCommitDeadlineError extends Error {
  constructor(public readonly outcome:"EXPIRED"|"UNCONFIRMED") {super("Tenant commit deadline was not confirmed");}
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const transactionControlPattern =
  /^\s*(?:begin|commit|discard|end|prepare\s+transaction|release|reset|rollback|savepoint|set|start\s+transaction)\b/i;
const contextMutationPattern = /\bset_config\s*\(/i;

let tenantPool: Pool | null = null;
let tenantPoolDatabaseUrl = "";

function cleanDatabaseUrl(value: string | undefined) {
  if (!value) return "";

  const trimmed = value.trim().replace(/^['"]|['"]$/g, "");
  const prefixedUrl = trimmed.match(/^[A-Z0-9_]+=((?:postgres|postgresql):\/\/.+)$/i);

  return prefixedUrl?.[1] ?? trimmed;
}

function resolveTenantDatabaseUrl(env: NodeJS.ProcessEnv = process.env) {
  return (
    cleanDatabaseUrl(env.DATABASE_URL) ||
    cleanDatabaseUrl(env.POSTGRES_URL) ||
    cleanDatabaseUrl(env.POSTGRES_DATABASE_URL) ||
    cleanDatabaseUrl(env.POSTGRES_PRISMA_URL)
  );
}

async function getTenantPool(): Promise<TenantPool> {
  const databaseUrl = resolveTenantDatabaseUrl();
  const local = await getLocalTestPool(databaseUrl);
  if (local) return local as unknown as TenantPool;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not configured for tenant transactions");
  }

  if (tenantPool && tenantPoolDatabaseUrl !== databaseUrl) {
    throw new Error("Tenant database target changed after pool initialization");
  }

  if (!tenantPool) {
    tenantPool = new Pool({
      allowExitOnIdle: true,
      connectionString: databaseUrl,
      idleTimeoutMillis: 10_000,
      max: 5,
    });
    tenantPoolDatabaseUrl = databaseUrl;
  }

  return tenantPool;
}

function assertTenantScope(scope: TenantScope) {
  if (!uuidPattern.test(scope.workspaceId)) {
    throw new Error("A valid workspaceId is required for tenant queries");
  }
  if (!uuidPattern.test(scope.actorId)) {
    throw new Error("A valid actorId is required for tenant queries");
  }
}

function assertTenantStatement(query: string) {
  const trimmed = query.trim();
  if (!trimmed) throw new Error("Tenant query must not be empty");
  const withoutTrailingSemicolon = trimmed.replace(/;\s*$/, "");
  if (withoutTrailingSemicolon.includes(";")) {
    throw new Error("Tenant queries must contain exactly one SQL statement");
  }
  const withoutLeadingComments = withoutTrailingSemicolon
    .replace(/^(?:\s*--[^\n]*(?:\n|$)|\s*\/\*[\s\S]*?\*\/)+/, "")
    .trimStart();
  if (
    transactionControlPattern.test(withoutLeadingComments) ||
    contextMutationPattern.test(withoutLeadingComments)
  ) {
    throw new Error("Tenant queries cannot change transaction or tenant context");
  }
}

async function setAndVerifyTenantContext(client: PoolClient, scope: TenantScope) {
  const result = await client.query<{ actorId: string; workspaceId: string }>(
    `
      select
        set_config('app.tenant_id', $1, true) as "workspaceId",
        set_config('app.actor_id', $2, true) as "actorId"
    `,
    [scope.workspaceId, scope.actorId],
  );
  const context = result.rows[0];

  if (context?.workspaceId !== scope.workspaceId || context.actorId !== scope.actorId) {
    throw new Error("Tenant transaction context could not be verified");
  }
}

async function assertSafeTenantDatabaseRole(client: PoolClient) {
  const checked = await client.query<{ safe: boolean }>(`
    select (
      not runtime_role.rolsuper and not runtime_role.rolbypassrls
      and not runtime_role.rolcreatedb and not runtime_role.rolcreaterole and not runtime_role.rolreplication
      and pg_has_role(runtime_role.oid, 'novalure_tenant_app', 'USAGE')
      and not exists (
        select 1 from pg_class relation join pg_namespace schema on schema.oid=relation.relnamespace
        where schema.nspname='public' and relation.relrowsecurity and relation.relkind in ('r','p')
          and (relation.relowner=runtime_role.oid or pg_has_role(runtime_role.oid,relation.relowner,'MEMBER'))
      )
    ) as safe from pg_roles runtime_role where runtime_role.rolname=current_user
  `);
  if (checked.rows[0]?.safe !== true) throw new Error("Tenant database role is unsafe: a non-owner, non-privileged tenant runtime role is required");
}

function assertStatementBudget(options: TenantTransactionOptions) {
  if (options.poolAcquireTimeoutMs !== undefined &&
    (!Number.isSafeInteger(options.poolAcquireTimeoutMs) || options.poolAcquireTimeoutMs < 100 || options.poolAcquireTimeoutMs > 5000)) {
    throw new Error("Tenant pool acquire timeout must be between 100 and 5000 milliseconds");
  }
  if (options.statementTimeoutMs !== undefined &&
    (!Number.isSafeInteger(options.statementTimeoutMs) || options.statementTimeoutMs < 100 || options.statementTimeoutMs > 30_000)) {
    throw new Error("Tenant statement timeout must be an integer between 100 and 30000 milliseconds");
  }
}

async function acquireTenantClient(pool: TenantPool, timeoutMs?: number) {
  if (timeoutMs === undefined) return pool.connect();
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = pool.connect().then(client => {
    if (expired) { client.release(); throw new Error("TENANT_POOL_ACQUIRE_TIMEOUT"); }
    return client;
  });
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error("TENANT_POOL_ACQUIRE_TIMEOUT")); }, timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

async function setStatementBudget(client: PoolClient, options: TenantTransactionOptions) {
  if (options.statementTimeoutMs !== undefined) {
    await client.query("select set_config('statement_timeout',$1,true),set_config('lock_timeout',$1,true)", [String(options.statementTimeoutMs)]);
  }
}

/**
 * Runs every callback query on one checked-out connection and one transaction.
 * PostgreSQL transaction-local settings are cleared by COMMIT/ROLLBACK before
 * that connection is returned to the pool.
 */
export async function withTenantTransaction<Result>(
  scope: TenantScope,
  callback: (transaction: TenantTransaction) => Promise<Result>,
  options: TenantTransactionOptions = {},
) {
  assertTenantScope(scope);
  assertStatementBudget(options);
  const pool = options.pool ?? await getTenantPool();
  const client = await acquireTenantClient(pool, options.poolAcquireTimeoutMs);
  let active = false;
  let released = false;
  let commitAcknowledged = false;
  let queryFailure: unknown;
  let pendingQuery: Promise<unknown> = Promise.resolve();

  const runQuery = async <Row extends QueryResultRow>(
    query: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<Row>> => {
    if (!active) throw new Error("Tenant transaction is no longer active");
    assertTenantStatement(query);
    const scheduled = pendingQuery.then(async () => {
      if (!active) throw new Error("Tenant transaction is no longer active");
      if (queryFailure) throw queryFailure;
      return client.query<Row>(query, [...params]);
    });
    pendingQuery = scheduled.catch(() => undefined);
    try {
      return await scheduled;
    } catch (error) {
      queryFailure ??= error;
      throw error;
    }
  };

  const transaction: TenantTransaction = Object.freeze({
    async execute(query: string, params: readonly unknown[] = []) {
      await runQuery(query, params);
    },
    async query<Row extends QueryResultRow = QueryResultRow>(
      query: string,
      params: readonly unknown[] = [],
    ) {
      return (await runQuery<Row>(query, params)).rows;
    },
    async queryOne<Row extends QueryResultRow = QueryResultRow>(
      query: string,
      params: readonly unknown[] = [],
    ): Promise<Row | null> {
      return (await runQuery<Row>(query, params)).rows[0] ?? null;
    },
  });

  try {
    await assertSafeTenantDatabaseRole(client);
    await client.query("begin");
    await setStatementBudget(client, options);
    await setAndVerifyTenantContext(client, scope);
    active = true;
    const result = await callback(transaction);
    // Repositories may catch SQL failures. PostgreSQL then treats COMMIT as
    // ROLLBACK; never return a successful business result from an aborted tx.
    if (queryFailure) throw queryFailure;
    const deadline=options.commitDeadline?.();
    if(options.commitDeadline){
      if(typeof deadline!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(deadline)||
        !Number.isFinite(Date.parse(deadline))||new Date(deadline).toISOString()!==deadline)throw new Error("Tenant commit deadline is invalid");
      const before=await client.query<{valid:boolean}>("select clock_timestamp() < $1::timestamptz as valid",[deadline]);
      if(before.rows.length!==1||before.rows[0]?.valid!==true)throw new Error("Tenant commit deadline expired");
    }
    active = false;
    const committed = await client.query("commit");
    if (((options.requireExplicitCommit||options.commitDeadline) && committed.command !== "COMMIT") ||
        (committed.command && committed.command !== "COMMIT")) throw new Error("Tenant transaction did not confirm commit");
    commitAcknowledged=true;
    if(deadline!==undefined){
      let after:QueryResult<{valid:boolean}>;
      try {after=await client.query<{valid:boolean}>("select clock_timestamp() < $1::timestamptz as valid",[deadline]);}
      catch {throw new TenantCommitDeadlineError("UNCONFIRMED");}
      if(after.rows.length!==1||typeof after.rows[0]?.valid!=="boolean")throw new TenantCommitDeadlineError("UNCONFIRMED");
      if(!after.rows[0]!.valid)throw new TenantCommitDeadlineError("EXPIRED");
    }
    return result;
  } catch (error) {
    active = false;
    if(commitAcknowledged){
      if(error instanceof TenantCommitDeadlineError&&error.outcome==="UNCONFIRMED"){client.release(true);released=true;}
      throw error;
    }
    try {
      await client.query("rollback");
    } catch {
      client.release(true);
      released = true;
      throw error;
    }
    throw error;
  } finally {
    if (active) active = false;
    if (!released) client.release();
  }
}

export async function tenantQuery<Row extends QueryResultRow = QueryResultRow>(
  scope: TenantScope,
  query: string,
  params: readonly unknown[] = [],
  options: TenantTransactionOptions = {},
) {
  return withTenantTransaction(
    scope,
    (transaction) => transaction.query<Row>(query, params),
    options,
  );
}

/** Isolated authentication bootstrap; the same runtime-role checks apply before any SQL. */
export async function queryAuthenticationRows<Row extends QueryResultRow = QueryResultRow>(
  query: string, params: readonly unknown[] = [], options: TenantTransactionOptions = {},
): Promise<Row[]> {
  assertTenantStatement(query);
  assertStatementBudget(options);
  const pool = options.pool ?? await getTenantPool();
  const client = await pool.connect();
  let begun = false;
  let discarded = false;
  try {
    await assertSafeTenantDatabaseRole(client);
    await client.query("begin"); begun = true;
    await setStatementBudget(client, options);
    await client.query("select set_config('app.tenant_id','',true),set_config('app.actor_id','',true)");
    const rows = (await client.query<Row>(query, [...params])).rows;
    await client.query("commit"); begun = false;
    return rows;
  } catch (error) {
    if (begun) { try { await client.query("rollback"); } catch { client.release(true); discarded = true; begun = false; throw error; } }
    throw error;
  } finally { if (!discarded) client.release(); }
}
