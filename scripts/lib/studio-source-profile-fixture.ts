import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PoolClient } from "pg";
import { startServiceActorProfileFixture } from "./service-actor-profile-fixture";
import { LocalSalesPool } from "./local-sales-db.mjs";
import { closeLocalTestPool } from "../../src/lib/db/local-test-transport";
import { CRM_MACHINE_ISSUER, CRM_MACHINE_AUDIENCE, CRM_MACHINE_PROJECT_ID,
  CRM_MACHINE_OWNER_ID, CRM_MACHINE_SUBJECT, CRM_MACHINE_ENVIRONMENT } from "../../src/lib/crm-machine-auth";
import { studioEnquiryCrmProject } from "../../src/lib/studio-enquiry-contract";
import { websiteSalesWorkspaceId, websiteSalesFormId, websiteSalesActorId } from "../../src/lib/website-sales-ingestion";

const SETUP = "crm_workspace_setup_owner", CORE = "crm_autonomous_metadata_owner", META = "crm_website_sales_metadata_owner";
const sql = (name: string) => readFile(`migrations/staged/${name}.sql`, "utf8");
const edges = async (c: PoolClient, role: string) => (await c.query(
  "select roleid,member,grantor,admin_option,inherit_option,set_option from pg_auth_members where roleid=$1::regrole order by member,grantor", [role])).rows;
type SequenceLeaseObservation = {
  currentUser: string; sessionUser: string; functionOwner: string; tableOwner: string;
  acl: { grantor: string; grantee: string; privilege: string; grantable: boolean }[];
};
const sequenceLeaseObservation = async (c: PoolClient): Promise<SequenceLeaseObservation> => (await c.query(`
  select jsonb_build_object('currentUser',current_user::text,'sessionUser',session_user::text,
    'functionOwner',pg_get_userbyid(p.proowner)::text,'tableOwner',pg_get_userbyid(t.relowner)::text,
    'acl',(select jsonb_agg(jsonb_build_object('grantor',pg_get_userbyid(a.grantor)::text,
      'grantee',pg_get_userbyid(a.grantee)::text,'privilege',a.privilege_type,'grantable',a.is_grantable)
      order by a.grantor,a.grantee,a.privilege_type,a.is_grantable)
      from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a)) as observation
  from pg_proc p cross join pg_class t
  where p.oid='public.crm_studio_source_sequence()'::regprocedure
    and t.oid='public.studio_enquiry_transfers'::regclass`)).rows[0].observation;
// These values exercise the unchanged target guards only inside this existing
// disposable loopback database. They are not native Neon/provider evidence.
const target = { projectId: "misty-cloud-70835427", branchId: "br-spring-night-alyu48yp" };

export type StudioSourceGrant = {
  sourceGrantId: string; sourceCredential: string; expiresAt: string; workloadId: string;
  receiver: { origin: string; deploymentId: string; revision: string };
};
export type StudioSourceOwnerAdmission = { operationId: string; revision: number; payloadHash: string; expiresAt: string };

/** Compose original Settings/Core/Sales/Studio SQL on the existing isolated
 * Design-C fixture. This source is never a production installer or native proof. */
export async function startStudioSourceProfileFixture() {
  const f = await startServiceActorProfileFixture();
  let runtimePool: InstanceType<typeof LocalSalesPool> | undefined;
  let stopping: Promise<void> | undefined;
  try {
    assert.equal(f.db.database, "neondb");
    let originalTables = (await f.owner.query("select oid from pg_class where relnamespace='public'::regnamespace and relkind='r' order by oid")).rows.map((r: { oid: number }) => r.oid);
    let originalFunctions = (await f.owner.query("select oid from pg_proc where pronamespace='public'::regnamespace and prokind in('f','p') order by oid")).rows.map((r: { oid: number }) => r.oid);
    // Ignore only the explicitly new metadata-role capabilities. All original
    // owners/RLS, runtime ACLs and existing function bodies stay comparable.
    const originalProfile = async (c: PoolClient, excludedRoles: string[]) => (await c.query(`select jsonb_build_object(
      'tables',(select jsonb_agg(jsonb_build_array(oid,relowner,relrowsecurity,relforcerowsecurity) order by oid) from pg_class where oid=any($1::oid[])),
      'tableAcl',(select jsonb_agg(to_jsonb(x) order by oid,grantor,grantee,privilege_type) from(
        select c.oid,a.* from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
        left join pg_roles r on r.oid=a.grantee where c.oid=any($1::oid[]) and coalesce(r.rolname,'PUBLIC')<>all($3::text[])) x),
      'columnAcl',(select jsonb_agg(to_jsonb(x) order by attrelid,attnum,grantor,grantee,privilege_type) from(
        select a.attrelid,a.attnum,g.* from pg_attribute a cross join lateral aclexplode(nullif(a.attacl,'{}'::aclitem[])) g
        left join pg_roles r on r.oid=g.grantee where a.attrelid=any($1::oid[]) and coalesce(r.rolname,'PUBLIC')<>all($3::text[])) x),
      'functions',(select jsonb_agg(jsonb_build_array(p.oid,p.proowner,pg_get_functiondef(p.oid)) order by p.oid) from pg_proc p where p.oid=any($2::oid[])),
      'functionAcl',(select jsonb_agg(to_jsonb(x) order by oid,grantor,grantee,privilege_type) from(
        select p.oid,a.* from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        left join pg_roles r on r.oid=a.grantee where p.oid=any($2::oid[]) and coalesce(r.rolname,'PUBLIC')<>all($3::text[])) x)
      ) as profile`, [originalTables, originalFunctions, excludedRoles])).rows[0].profile;
    const installer = await f.owner.connect();
    let beforeCore: unknown;
    try {
      beforeCore = await originalProfile(installer, [SETUP, CORE]);
      await installer.query("begin");
      await installer.query("set local createrole_self_grant=''");
      await installer.query(await sql("workspace_setup_owner"));
      const setupEdges = await edges(installer, SETUP);
      await installer.query(`grant create on schema public to ${SETUP}`);
      await installer.query(`grant ${SETUP} to neondb_owner with admin false,inherit false,set true granted by current_user`);
      await installer.query(`set local role ${SETUP}`);
      await installer.query(await sql("workspace_setup_runtime"));
      await installer.query("reset role");
      await installer.query(`revoke create on schema public from ${SETUP}`);
      await installer.query(`revoke ${SETUP} from neondb_owner granted by current_user`);
      assert.deepEqual(await edges(installer, SETUP), setupEdges);
      await installer.query(await sql("evelyn_autonomous_core_prepare"));
      const coreEdges = await edges(installer, CORE);
      await installer.query(`grant create on schema public to ${CORE}`);
      await installer.query(`grant ${CORE} to neondb_owner with admin false,inherit false,set true granted by current_user`);
      await installer.query(`set local role ${CORE}`);
      for (const stage of ["access", "personal_source", "modules", "business_authority", "nonexecution"]) {
        await installer.query(await sql(`evelyn_autonomous_${stage}`));
      }
      await installer.query("reset role");
      await installer.query(await sql("evelyn_autonomous_core_finalize"));
      await installer.query(`revoke create on schema public from ${CORE}`);
      await installer.query(`revoke ${CORE} from neondb_owner granted by current_user`);
      assert.deepEqual(await edges(installer, CORE), coreEdges);
      assert.deepEqual(await originalProfile(installer, [SETUP, CORE]), beforeCore);
      await installer.query("commit");
    } catch (error) { await installer.query("rollback"); throw error; } finally { installer.release(); }

    // Include the newly installed Settings/Core objects in the Studio preservation check.
    originalTables = (await f.owner.query("select oid from pg_class where relnamespace='public'::regnamespace and relkind='r' order by oid")).rows.map((r: { oid: number }) => r.oid);
    originalFunctions = (await f.owner.query("select oid from pg_proc where pronamespace='public'::regnamespace and prokind in('f','p') order by oid")).rows.map((r: { oid: number }) => r.oid);
    const stage = await f.owner.connect();
    let sequenceLeaseGranted!: SequenceLeaseObservation, sequenceLeaseRevoked!: SequenceLeaseObservation;
    try {
      const before = await originalProfile(stage, []);
      const metaEdges = await edges(stage, META);
      const schemaAcl = (await stage.query("select nspacl from pg_namespace where nspname='public'")).rows[0].nspacl;
      await stage.query("begin");
      await stage.query(`grant ${META} to neondb_owner with admin false,inherit false,set true granted by current_user`);
      await stage.query(await sql("studio_owner_test_proof"));
      await stage.query(await sql("evelyn_studio_source_prepare"));
      await stage.query(`grant create on schema public to ${META}`);
      await stage.query(`set local role ${META}`);
      await stage.query(await sql("evelyn_studio_source"));
      sequenceLeaseGranted = await sequenceLeaseObservation(stage);
      await stage.query("reset role");
      await stage.query(await sql("evelyn_studio_source_finalize"));
      sequenceLeaseRevoked = await sequenceLeaseObservation(stage);
      await stage.query(`revoke create on schema public from ${META}`);
      await stage.query(`revoke ${META} from neondb_owner granted by current_user`);
      assert.deepEqual(await edges(stage, META), metaEdges);
      assert.deepEqual((await stage.query("select nspacl from pg_namespace where nspname='public'")).rows[0].nspacl, schemaAcl);
      assert.deepEqual(await originalProfile(stage, []), before);
      await stage.query("commit");
    } catch (error) { await stage.query("rollback"); throw error; } finally { stage.release(); }

    const studio = { workspaceId: websiteSalesWorkspaceId, projectId: studioEnquiryCrmProject, formId: websiteSalesFormId, actorId: websiteSalesActorId };
    // 092-094 already create these fixed canonical synthetic-fixture resources.
    const canonical = (await f.owner.query(`select p.id,p.workspace_id,p.division,p.data_classification,p.data_purpose,
      a.status,a.role,a.product_role,f.id as form_id,f.status as form_status from projects p
      join workspace_users a on a.workspace_id=p.workspace_id and a.id=$3
      join forms f on f.workspace_id=p.workspace_id and f.project_id=p.id and f.id=$4
      where p.workspace_id=$1 and p.id=$2`, [studio.workspaceId, studio.projectId, studio.actorId, studio.formId])).rows;
    assert.equal(canonical.length, 1);
    assert.deepEqual(canonical[0], { id: studio.projectId, workspace_id: studio.workspaceId, division: "REAL_ESTATE_GROWTH",
      data_classification: "NOVALURE_INTERNAL", data_purpose: "crm_sales", status: "active", role: "agent", product_role: "novalure_operator",
      form_id: studio.formId, form_status: "aktiv" });
    // Identity-only SOURCE setup preserves the canonical project's existing permissions.
    const sourceWorkloadId = randomUUID();
    const asAutonomousOwner = async <T>(callback: (client: PoolClient) => Promise<T>): Promise<T> => {
      const c = await f.owner.connect();
      const before = await edges(c, CORE);
      try {
        await c.query(`grant ${CORE} to neondb_owner with admin false,inherit false,set true granted by current_user`);
        await c.query(`set role ${CORE}`);
        return await callback(c); // The isolated identity seed owns its transaction; no product registrar is supplied.
      } finally {
        await c.query("rollback"); await c.query("reset role");
        await c.query(`revoke ${CORE} from neondb_owner granted by current_user`);
        assert.deepEqual(await edges(c, CORE), before); c.release();
      }
    };
    // Fixture-only identity descriptor: not a product registrar or business grant.
    const sourceIdentity = {
      workloadId: sourceWorkloadId, workloadActorId: studio.actorId,
      authorityReference: "SYNTHETIC isolated Studio SOURCE principal",
    };
    await asAutonomousOwner(async c => {
      try {
        await c.query("begin");
        const owner = (await c.query(`select count(*)=2 and bool_and(c.relowner=r.oid) as owns_registration,
          r.rolsuper,r.rolbypassrls,r.rolcanlogin,current_user as registrar,session_user as session_actor
          from pg_roles r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
          where r.rolname=current_user and n.nspname='public'
            and c.relname in ('crm_autonomous_workloads','crm_autonomous_access_grants')
          group by r.rolsuper,r.rolbypassrls,r.rolcanlogin`)).rows[0];
        assert.deepEqual(owner, { owns_registration: true, rolsuper: false, rolbypassrls: false, rolcanlogin: false,
          registrar: CORE, session_actor: "neondb_owner" });
        await c.query(`insert into crm_autonomous_workloads(id,identity_id,workspace_id,actor_user_id,issuer,audience,
          project_id,owner_id,subject,environment,authority_reference)
          values($1,'EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY',$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [sourceWorkloadId, studio.workspaceId, studio.actorId, CRM_MACHINE_ISSUER, CRM_MACHINE_AUDIENCE,
          CRM_MACHINE_PROJECT_ID, CRM_MACHINE_OWNER_ID, CRM_MACHINE_SUBJECT, CRM_MACHINE_ENVIRONMENT,
          sourceIdentity.authorityReference]);
        const identities = (await c.query(`select w.id,w.identity_id,w.workspace_id,w.actor_user_id,w.issuer,w.audience,
          w.project_id,w.owner_id,w.subject,w.environment,w.authority_reference,w.not_before,
          w.not_before<=clock_timestamp() as started,w.expires_at,w.revoked_at,w.disabled,w.kill_switch_active,
          to_jsonb(w)->>'custom_environment_id' as custom_environment_id
          from crm_autonomous_workloads w where w.id=$1`, [sourceWorkloadId])).rows;
        assert.equal(identities.length, 1);
        const { not_before: notBefore, ...identity } = identities[0];
        assert.ok(notBefore instanceof Date && Number.isFinite(notBefore.valueOf()));
        assert.deepEqual(identity, { id: sourceWorkloadId, identity_id: "EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY",
          workspace_id: studio.workspaceId, actor_user_id: studio.actorId, issuer: CRM_MACHINE_ISSUER,
          audience: CRM_MACHINE_AUDIENCE, project_id: CRM_MACHINE_PROJECT_ID, owner_id: CRM_MACHINE_OWNER_ID,
          subject: CRM_MACHINE_SUBJECT, environment: CRM_MACHINE_ENVIRONMENT,
          authority_reference: sourceIdentity.authorityReference, started: true, expires_at: null,
          revoked_at: null, disabled: false, kill_switch_active: false, custom_environment_id: null });
        assert.equal((await c.query("select count(*)::int as n from crm_autonomous_access_grants")).rows[0].n, 0,
          "SOURCE identity must not create a Core business access grant");
        await c.query("commit");
      } catch (error) { await c.query("rollback"); throw error; }
    });
    const receiver = { origin: "https://novalure-synthetic-novalure.vercel.app", deploymentId: "dpl_StudioSourceSynthetic", revision: "a".repeat(40) };
    const runtimeDatabaseUrl = `postgresql://novalure_app@127.0.0.1:${f.db.port}/neondb`;
    runtimePool = new LocalSalesPool({ host: "127.0.0.1", port: f.db.port, database: "neondb", user: "novalure_app", max: 8,
      options: `-c neon.project_id=${target.projectId} -c neon.branch_id=${target.branchId}` });
    const runtimeIdentity = (await runtimePool.query("select current_user,session_user from pg_roles where rolname=current_user")).rows[0];
    assert.deepEqual(runtimeIdentity, { current_user: "novalure_app", session_user: "novalure_app" });
    const sourceOperator = <T>(callback: (c: PoolClient) => Promise<T>) => f.asRole(META, async c => {
      try {
        await c.query("begin");
        await c.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true)", [target.projectId, target.branchId]);
        const result = await callback(c);
        await c.query("commit");
        return result;
      } catch (error) { await c.query("rollback"); throw error; }
    });
    const registerSource = async (input: { expiresAt?: string; ownerTest?: StudioSourceOwnerAdmission } = {}): Promise<StudioSourceGrant> => {
      const grant = { sourceGrantId: randomUUID(), sourceCredential: randomBytes(32).toString("base64url"),
        expiresAt: input.expiresAt ?? new Date(Date.now() + 3_600_000).toISOString(), workloadId: sourceWorkloadId, receiver };
      await sourceOperator(async c => {
        const activation = (await c.query("select count(*)::int as n from crm_studio_source_activation")).rows[0].n;
        if (activation === 0) await c.query("insert into crm_studio_source_activation(profile,database_project,database_branch,starts_after,activated_at,cursor_key) values('production','','',0,clock_timestamp(),$1)", [Buffer.alloc(32)]);
        else assert.equal(activation, 1);
        await c.query(`insert into crm_studio_source_grants(id,profile,workload_id,workspace_id,crm_project_id,receiver_project,
          deployment_id,revision,credential_hash,authority_reference,expires_at,owner_test_operation_id,owner_test_revision,owner_test_payload_hash,owner_test_expires_at)
          values($1,'production',$2,$3,$4,'prj_R32Okl6AHijTohvuKmryuTLjWMsk',$5,$6,$7,'SYNTHETIC isolated Source grant',$8,$9,$10,$11,$12)`,
        [grant.sourceGrantId, sourceWorkloadId, studio.workspaceId, studio.projectId, receiver.deploymentId, receiver.revision,
          createHash("sha256").update(grant.sourceCredential, "ascii").digest("hex"), grant.expiresAt,
          input.ownerTest?.operationId ?? null, input.ownerTest?.revision ?? null, input.ownerTest?.payloadHash ?? null, input.ownerTest?.expiresAt ?? null]);
      });
      return grant;
    };
    const source = await registerSource(); // Activation precedes every new accepted test intake.
    const admitOwnerTest = (input: StudioSourceOwnerAdmission) => registerSource({ ownerTest: input });
    const revokeSource = (grantId = source.sourceGrantId) => sourceOperator(async c => {
      const result = await c.query("update crm_studio_source_grants set revoked_at=clock_timestamp() where id=$1 and workload_id=$2 and revoked_at is null returning id", [grantId, sourceWorkloadId]);
      assert.equal(result.rowCount, 1);
    });
    const stop = () => stopping ??= (async () => {
      try { await closeLocalTestPool(); }
      finally { try { await runtimePool!.end(); } finally { await f.stop(); } }
    })();
    return { ...f, studio, runtimePool, runtimeDatabaseUrl, receiver, sourceWorkloadId, sourceIdentity,
      sourceGrantId: source.sourceGrantId, sourceCredential: source.sourceCredential, registerSource, admitOwnerTest, revokeSource,
      sequenceLeaseEvidence: { granted: sequenceLeaseGranted, revoked: sequenceLeaseRevoked },
      asAutonomousOwner, observedCoreScope: { settingsPresent: true, taskPresent: true, scope: "isolated combined original-source fixture only" }, stop };
  } catch (error) {
    try { await runtimePool?.end(); } finally { await f.stop(); }
    throw error;
  }
}
