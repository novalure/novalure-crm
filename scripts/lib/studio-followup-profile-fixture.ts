import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PoolClient } from "pg";
import type { AppSession } from "../../src/lib/auth/session";
import { getRolePermissions } from "../../src/lib/auth/permissions";
import { getProductRoleCapabilities } from "../../src/lib/product-model";
import { provisionWebsiteSalesServiceActor } from "../../src/lib/db/website-sales-service-actor-repository";
import { registerStudioServiceAccess, type StudioServiceRegistration } from "../../src/lib/db/studio-service-registration";
import type { TenantPool } from "../../src/lib/db/tenant-client";
import { startStudioSourceProfileFixture } from "./studio-source-profile-fixture";

const META = "crm_website_sales_metadata_owner", PURPOSE = "crm_website_sales_service_identity_owner";
const sql = (name: string) => readFile("migrations/staged/" + name + ".sql", "utf8");
const edges = async (c: PoolClient, role: string) => (await c.query(
  "select roleid,member,grantor,admin_option,inherit_option,set_option from pg_auth_members where roleid=$1::regrole order by member,grantor", [role])).rows;
type AuthorityClass = "STUDIO_READ" | "A1_HOST" | "A1_RECOVERY";
export type FollowupGrant = { delegationId: string; sourceGrantId?: string; sourceCredential?: string;
  authorityClass: AuthorityClass; signingKey: Readonly<{ publicKey: KeyObject; privateKey: KeyObject }>; input: StudioServiceRegistration };
export type FollowupReadGrant = FollowupGrant & { authorityClass: "STUDIO_READ"; sourceGrantId: string; sourceCredential: string };

/** Source definitions only. The existing disposable loopback fixture owns all
 * setup; no production installer, native Owner/MFA or A1 host PASS is implied. */
export async function startStudioFollowupProfileFixture() {
  const f = await startStudioSourceProfileFixture();
  try {
    const coreProfile = async () => {
      // Each protected registry is read by its existing owner through the
      // fixture's finite lease, with the original grantor/SET edge restored.
      const core = await f.asAutonomousOwner(async client => (await client.query(`select jsonb_build_object(
        'workloads',(select jsonb_agg(to_jsonb(w) order by w.id) from crm_autonomous_workloads w),
        'grants',(select jsonb_agg(to_jsonb(g) order by g.id) from crm_autonomous_access_grants g),
        'functions',(select jsonb_agg(jsonb_build_array(p.oid,p.proowner,p.proacl,pg_get_functiondef(p.oid)) order by p.oid)
          from pg_proc p where p.proowner=to_regrole('crm_autonomous_metadata_owner')
            or p.proname in('crm_lock_workspace_setup','crm_update_workspace_setup')),
        'owners',(select jsonb_agg(jsonb_build_array(c.oid,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl) order by c.oid)
          from pg_class c where c.relname in('crm_autonomous_workloads','crm_autonomous_access_grants','crm_autonomous_access_events'))
        ) as profile`)).rows[0].profile);
      const legacySource = await f.asRole(META, async client => (await client.query(`select
        jsonb_agg(to_jsonb(s)-'principal_kind'-'studio_delegation_id' order by s.id) as profile
        from crm_studio_source_grants s where s.workload_id=$1`, [f.sourceWorkloadId])).rows[0].profile);
      return { ...core, legacySource };
    };
    const beforeCore = await coreProfile(), install = await f.owner.connect();
    try {
      const schemaAcl = (await install.query("select nspacl from pg_namespace where nspname='public'")).rows[0].nspacl;
      const originalEdges = new Map<string, Awaited<ReturnType<typeof edges>>>();
      for (const role of [PURPOSE, META]) originalEdges.set(role, await edges(install, role));
      await install.query("begin");
      for (const role of [PURPOSE, META]) {
        await install.query("grant " + role + " to neondb_owner with admin false,inherit false,set true granted by current_user");
        await install.query("grant create on schema public to " + role);
      }
      await install.query(await sql("studio_service_prepare"));
      await install.query("set local role " + PURPOSE);
      await install.query(await sql("studio_service_identity_runtime"));
      await install.query("reset role");
      await install.query("set local role " + META);
      await install.query(await sql("studio_service_registry_runtime"));
      await install.query("reset role");
      await install.query(await sql("studio_service_finalize"));
      await install.query(await sql("studio_followup_prepare"));
      await install.query("set local role " + META);
      await install.query(await sql("studio_followup_effect"));
      await install.query("reset role");
      for (const role of [PURPOSE, META]) {
        await install.query("revoke create on schema public from " + role);
        await install.query("revoke " + role + " from neondb_owner granted by current_user");
        assert.deepEqual(await edges(install, role), originalEdges.get(role), "Exact original grantor/ADMIN/SET/INHERIT edges restored");
      }
      assert.deepEqual((await install.query("select nspacl from pg_namespace where nspname='public'")).rows[0].nspacl, schemaAcl);
      await install.query("commit");
    } catch (error) { await install.query("rollback"); throw error; } finally { install.release(); }
    assert.deepEqual(await coreProfile(), beforeCore, "Existing Core rows, protected owners, settings and function ACLs survive installation");

    // Explicit QA setup of a current human Owner/MFA session. This tests the real
    // SQL/repository authorization, not a browser login or a forged runtime role.
    const sessionId = randomUUID();
    await f.db.admin.query(`insert into auth_sessions(id,token_hash,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,expires_at)
      values($1,$2,$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '1 hour')`,
    [sessionId, createHash("sha256").update(randomBytes(32)).digest("hex"), f.operator.authIdentityId, f.operator.userId, f.workspaceId]);
    const owner: AppSession = { authenticated: true, source: "cookie", userId: f.operator.userId, authIdentityId: f.operator.authIdentityId,
      authSessionId: sessionId, workspaceId: f.workspaceId, workspaceName: "SYNTHETIC Studio Owner", name: "SYNTHETIC Owner",
      email: f.operator.email, role: "owner", productRole: "platform_admin", permissions: getRolePermissions("owner"),
      productPermissions: getProductRoleCapabilities("platform_admin"), mfaVerifiedAt: new Date().toISOString() };
    const provisionInput = { operation: "provision" as const, projectId: f.studio.projectId,
      email: "studio-service-" + randomUUID() + "@example.invalid", name: "SYNTHETIC dedicated Studio service",
      authorityReference: "SYNTHETIC isolated Studio service purpose", idempotencyKey: randomUUID(), correlationId: randomUUID() };
    const provision = await provisionWebsiteSalesServiceActor(owner, provisionInput, { pool: f.runtimePool as unknown as TenantPool });
    assert.ok("data" in provision);
    const actor = provision.data as { id: string; authIdentityId: string; productRole: string; credentialState: string };
    assert.equal(actor.productRole, "project_sales_member"); assert.equal(actor.credentialState, "disabled");
    const purpose = (await f.db.admin.query(`select i.identity_purpose,i.credential_state,i.service_project_id,m.role,m.product_role,
      i.password_hash is null and i.mfa_secret_ciphertext is null as no_credentials,
      p.can_read,p.can_edit_deals,p.can_move_deals,p.can_close_deals,p.can_reopen_deals
      from auth_identities i join workspace_users m on m.auth_identity_id=i.id
      join project_pipeline_permissions p on p.workspace_id=m.workspace_id and p.user_id=m.id
      where m.id=$1 and p.project_id=$2`, [actor.id, f.studio.projectId])).rows[0];
    assert.deepEqual(purpose, { identity_purpose: "website_sales_service", credential_state: "disabled",
      service_project_id: f.studio.projectId, role: "agent", product_role: "project_sales_member", no_credentials: true,
      can_read: true, can_edit_deals: false, can_move_deals: false, can_close_deals: false, can_reopen_deals: false });
    const signers = { STUDIO_READ: generateKeyPairSync("ed25519"), A1_HOST: generateKeyPairSync("ed25519"),
      A1_RECOVERY: generateKeyPairSync("ed25519") }, principalId = randomUUID();
    assert.equal(new Set(Object.values(signers).map(pair => pair.publicKey.export({ format: "der", type: "spki" }).toString("base64url"))).size, 3);
    const principalExpiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const authorityReference = "SYNTHETIC existing fenced-host contract; no native A1 issuer attestation";
    const register = async (input: StudioServiceRegistration) => f.asRole(META, c => registerStudioServiceAccess(c, input));
    const delegation = async (options: { authorityClass?: AuthorityClass; scopes?: StudioServiceRegistration["scopes"]; expiresAt?: string;
      ownerTest?: { operationId: string; revision: number; payloadHash: string; expiresAt: string };
      sourceExpiresAt?: string } = {}): Promise<FollowupGrant> => {
      const sourceCredential = randomBytes(32).toString("base64url");
      const expiresAt = options.expiresAt ?? new Date(Date.now() + 1_800_000).toISOString();
      const authorityClass = options.authorityClass ?? "STUDIO_READ", signingKey = signers[authorityClass];
      const input: StudioServiceRegistration = { principalId, actorId: actor.id, delegationId: randomUUID(),
        authorityClass, publicKey: signingKey.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
        scopes: options.scopes ?? (authorityClass === "STUDIO_READ" ? ["crm.studio.source.read", "crm.studio.intake.confirm"]
          : authorityClass === "A1_HOST" ? ["crm.studio.intake.confirm", "crm.studio.followup.task"] : ["crm.studio.intake.confirm"]),
        receiverDeploymentId: f.receiver.deploymentId, receiverRevision: f.receiver.revision,
        authorityReference, principalExpiresAt, delegationExpiresAt: expiresAt,
        ...(authorityClass === "STUDIO_READ" ? { source: { id: randomUUID(), credentialHash: createHash("sha256").update(sourceCredential, "ascii").digest("hex"),
          expiresAt: options.sourceExpiresAt ?? expiresAt, ...(options.ownerTest ? { ownerTest: options.ownerTest } : {}) } } : {}) };
      await register(input);
      return { input, delegationId: input.delegationId, authorityClass, signingKey,
        ...(input.source ? { sourceGrantId: input.source.id, sourceCredential } : {}) };
    };
    const effectGrant = await delegation({ authorityClass: "A1_HOST" });
    const recoveryGrant = await delegation({ authorityClass: "A1_RECOVERY" });
    const asMetadataOwner = <T>(callback: (c: PoolClient) => Promise<T>) => f.asRole(META, callback);
    assert.deepEqual(await coreProfile(), beforeCore, "Studio provisioning adds no Core/P1 identity or grant");
    return { ...f, studioActor: actor, studioOwner: owner, provisionInput, provision, signers, principalId, effectGrant, recoveryGrant,
      principalExpiresAt, registerStudio: register, delegateStudio: delegation, asMetadataOwner, coreProfile, beforeCore };
  } catch (error) { await f.stop(); throw error; }
}
