import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { startStudioFollowupProfileFixture } from "./lib/studio-followup-profile-fixture";

const META = "crm_website_sales_metadata_owner";
const readStage = (name: string) => readFile(`migrations/staged/studio_secretariat_booking_${name}.sql`, "utf8");
const edges = async (c: PoolClient) => (await c.query(
  "select roleid,member,grantor,admin_option,inherit_option,set_option from pg_auth_members where roleid=$1::regrole order by member,grantor", [META])).rows;

/** Synthetic, disposable loopback PostgreSQL only. A passing result says
 * nothing about an enabled booking path, a real calendar or production. */
test("staged secretariat booking remains denied in the isolated fixture", { timeout: 180_000 }, async t => {
  const f = await startStudioFollowupProfileFixture();
  try {
    // The existing fixture already installs booking migrations 108 and 109.
    // Apply the original 111 unmodified, like booking-channel-tests.ts.
    // The existing fixture's f.db.admin is its bootstrap superuser. Install
    // this original migration as the same non-superuser owner as 108/109 so
    // the staged owner guard tests the intended profile.
    const booking = await f.owner.connect();
    try {
      await booking.query("begin");
      await booking.query(await readFile("migrations/111_booking_public_channels.sql", "utf8"));
      await booking.query("commit");
    } catch (error) { await booking.query("rollback"); throw error; }
    finally { booking.release(); }

    const installer = await f.owner.connect();
    try {
      const beforeEdges = await edges(installer);
      const beforeSchema = (await installer.query("select nspacl from pg_namespace where nspname='public'")).rows[0].nspacl;
      const upstream = async () => (await installer.query(`select p.proowner,p.proacl,p.proconfig,pg_get_functiondef(p.oid) as definition
        from pg_proc p where p.oid='public.booking_channel_upstream_allowed(uuid)'::regprocedure`)).rows[0];
      const beforeUpstream = await upstream();
      for (const shouldCommit of [false, true]) {
        await installer.query("begin");
        await installer.query(`grant ${META} to neondb_owner with admin false,inherit false,set true granted by current_user`);
        await installer.query(await readStage("prepare"));
        await installer.query(`set local role ${META}`);
        await installer.query(await readStage("pilot"));
        await installer.query("reset role");
        if (!shouldCommit) {
          // A PUBLIC policy with the same name but different semantics must
          // never inherit the exception. Change it only inside a savepoint in
          // this disposable cluster, then restore it before the valid install.
          await installer.query("savepoint different_public_policy");
          await installer.query("alter policy web_expose_owner_read on public.contacts using (true)");
          await assert.rejects(installer.query(await readStage("finalize")), (error: unknown) =>
            typeof error === "object" && error !== null && "code" in error && error.code === "42501" &&
            "message" in error && error.message === "SECRETARIAT_BOOKING_PREEXISTING_ACL_OR_POLICY");
          await installer.query("rollback to savepoint different_public_policy");
        }
        await installer.query(await readStage("finalize"));
        await installer.query(`revoke ${META} from neondb_owner granted by current_user`);
        assert.deepEqual(await edges(installer), beforeEdges, "Temporary SET edge must be restored exactly");
        assert.deepEqual((await installer.query("select nspacl from pg_namespace where nspname='public'")).rows[0].nspacl,
          beforeSchema, "Temporary schema privileges must be restored exactly");
        assert.deepEqual(await upstream(), beforeUpstream, "Existing booking authorizer and ACL must be unchanged");
        await installer.query(shouldCommit ? "commit" : "rollback");
        if (!shouldCommit) assert.equal((await installer.query(
          "select to_regclass('public.crm_secretariat_booking_pilot_grants') as table_name")).rows[0].table_name, null,
        "Rollback must remove the staged tables");
      }
    } catch (error) { await installer.query("rollback"); throw error; }
    finally { installer.release(); }

    await t.test("new tables are empty, forced RLS applies and runtime access is absent", async () => {
      const tables = ["crm_secretariat_booking_pilot_grants", "crm_secretariat_booking_pilot_sessions"];
      for (const table of tables) {
        const row = (await f.owner.query(`select c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) as owner,
          has_table_privilege('novalure_app',c.oid,'SELECT,INSERT,UPDATE,DELETE') as app_access,
          has_table_privilege('novalure_tenant_app',c.oid,'SELECT,INSERT,UPDATE,DELETE') as tenant_access
          from pg_class c where c.oid=$1::regclass`, [`public.${table}`])).rows[0];
        assert.deepEqual(row, { relrowsecurity: true, relforcerowsecurity: true, owner: META, app_access: false, tenant_access: false });
        const count = await f.asMetadataOwner(async c => (await c.query(`select count(*)::int as n from public.${table}`)).rows[0].n);
        assert.equal(count, 0);
      }
    });

    await t.test("new pilot authorizers are not executable by runtime roles", async () => {
      for (const signature of ["crm_secretariat_booking_session_check(uuid)",
        "crm_secretariat_booking_check(uuid,uuid,text,uuid,uuid,timestamptz,uuid,text,uuid)",
        "crm_secretariat_booking_check_payload(uuid,text,uuid,uuid,timestamptz,text,text,date)"]) {
        const row = (await f.owner.query(`select pg_get_userbyid(p.proowner) as owner,p.prosecdef,
          has_function_privilege('novalure_app',p.oid,'EXECUTE') as app_access,
          has_function_privilege('novalure_tenant_app',p.oid,'EXECUTE') as tenant_access,
          exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            where a.grantee=0 and a.privilege_type='EXECUTE') as public_access
          from pg_proc p where p.oid=$1::regprocedure`, [`public.${signature}`])).rows[0];
        assert.deepEqual(row, { owner: META, prosecdef: true, app_access: false, tenant_access: false, public_access: false });
      }
      // Exercise the runtime session, in addition to catalog inspection. These
      // deliberately invalid invocations must be stopped at the EXECUTE ACL.
      for (const sql of ["select public.crm_secretariat_booking_session_check(null::uuid)",
        "select public.crm_secretariat_booking_check(null::uuid,null::uuid,null::text,null::uuid,null::uuid,null::timestamptz,null::uuid,null::text,null::uuid)",
        "select public.crm_secretariat_booking_check_payload(null::uuid,null::text,null::uuid,null::uuid,null::timestamptz,null::text,null::text,null::date)"]) {
        await assert.rejects(f.runtimePool.query(sql), (error: unknown) =>
          typeof error === "object" && error !== null && "code" in error && error.code === "42501");
      }
    });
  } finally { await f.stop(); }
});

// Deliberately no positive authority assertion: these staged functions remain
// hard-denied. A positive same-project and negative foreign-project test of the
// real new authority must be added after its complete host/fence exists.
