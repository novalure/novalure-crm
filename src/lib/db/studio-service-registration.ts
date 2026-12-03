import "server-only";
import { createPublicKey } from "node:crypto";
import { assertCrmUuid, crmPayloadDigest } from "../crm-command";
import { CRM_MACHINE_ISSUER, CRM_MACHINE_AUDIENCE, CRM_MACHINE_PROJECT_ID, CRM_MACHINE_OWNER_ID,
  CRM_MACHINE_SUBJECT, CRM_MACHINE_ENVIRONMENT } from "../crm-machine-auth";
import { studioEnquiryCrmProject, studioEnquiryProject } from "../studio-enquiry-contract";
import { websiteSalesWorkspaceId, websiteSalesFormId } from "../website-sales-ingestion";

export const studioServiceIdentity = "EVELYN_STUDIO_INTAKE_INTERNAL_IDENTITY";
export const studioServiceScopes = ["crm.studio.source.read", "crm.studio.intake.confirm", "crm.studio.followup.task"] as const;
export type StudioServiceScope = typeof studioServiceScopes[number];
export const studioServiceAuthorityClasses = ["STUDIO_READ", "A1_HOST", "A1_RECOVERY"] as const;
export type StudioServiceAuthorityClass = typeof studioServiceAuthorityClasses[number];
type Connection = { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
export type StudioServiceRegistration = Readonly<{
  principalId: string; actorId: string; delegationId: string; publicKey: string; scopes: readonly StudioServiceScope[];
  authorityClass: StudioServiceAuthorityClass;
  receiverDeploymentId: string; receiverRevision: string; authorityReference: string;
  principalExpiresAt: string; delegationExpiresAt: string;
  source?: Readonly<{ id: string; credentialHash: string; expiresAt: string;
    ownerTest?: Readonly<{ operationId: string; revision: number; payloadHash: string; expiresAt: string }> }>;
}>;
const instant = (value: string) => {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value || Date.parse(value) <= Date.now()) {
    throw new Error("STUDIO_REGISTRATION_CURRENT_EXPIRY_REQUIRED");
  }
  return value;
};
const observedInstant = (value: unknown) => value instanceof Date ? value.toISOString() : value === null ? null : new Date(String(value)).toISOString();
function exact(row: Record<string, unknown> | undefined, wanted: Record<string, unknown>, code: string) {
  if (!row || Object.keys(wanted).some(key => crmPayloadDigest(row[key]) !== crmPayloadDigest(wanted[key]))) throw new Error(code);
}

/** Host-only existing Sales metadata-owner operation. Does not provision an
 * actor, open a role lease, fetch a key, change Core, or accept a runtime caller. */
export async function registerStudioServiceAccess(connection: Connection, request: StudioServiceRegistration) {
  const input = structuredClone(request);
  for (const id of [input.principalId, input.actorId, input.delegationId]) assertCrmUuid(id);
  const key = createPublicKey({ key: Buffer.from(input.publicKey, "base64url"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519" || key.export({ format: "der", type: "spki" }).toString("base64url") !== input.publicKey ||
    input.publicKey.length !== 59 || !input.scopes.length || new Set(input.scopes).size !== input.scopes.length ||
    input.scopes.some(scope => !(studioServiceScopes as readonly string[]).includes(scope)) ||
    !/^dpl_[A-Za-z0-9]+$/.test(input.receiverDeploymentId) || !/^[a-f0-9]{40}$/.test(input.receiverRevision) ||
    typeof input.authorityReference !== "string" || !input.authorityReference.trim() || input.authorityReference.length > 200) {
    throw new Error("STUDIO_REGISTRATION_INVALID");
  }
  const scopes = [...input.scopes].sort();
  const expectedScopes = input.authorityClass === "A1_HOST" ? ["crm.studio.intake.confirm", "crm.studio.followup.task"].sort()
    : input.authorityClass === "A1_RECOVERY" ? ["crm.studio.intake.confirm"] : null;
  if (!(studioServiceAuthorityClasses as readonly string[]).includes(input.authorityClass) ||
    (input.authorityClass === "STUDIO_READ" && scopes.some(scope => scope !== "crm.studio.source.read" && scope !== "crm.studio.intake.confirm")) ||
    (expectedScopes && crmPayloadDigest(scopes) !== crmPayloadDigest(expectedScopes))) {
    throw new Error("STUDIO_REGISTRATION_AUTHORITY_SCOPE_DENIED");
  }
  instant(input.principalExpiresAt); instant(input.delegationExpiresAt);
  if (Date.parse(input.delegationExpiresAt) > Date.parse(input.principalExpiresAt)) throw new Error("STUDIO_DELEGATION_EXPIRY_DENIED");
  if (input.source) {
    assertCrmUuid(input.source.id); instant(input.source.expiresAt);
    if (input.authorityClass !== "STUDIO_READ" || !scopes.includes("crm.studio.source.read") || !/^[a-f0-9]{64}$/.test(input.source.credentialHash) ||
      Date.parse(input.source.expiresAt) > Date.parse(input.delegationExpiresAt)) throw new Error("STUDIO_SOURCE_REGISTRATION_INVALID");
    if (input.source.ownerTest) {
      const ownerTest = input.source.ownerTest;
      assertCrmUuid(ownerTest.operationId); instant(ownerTest.expiresAt);
      if (!Number.isSafeInteger(ownerTest.revision) || ownerTest.revision < 1 || ownerTest.revision > 2147483647 ||
        !/^[a-f0-9]{64}$/.test(ownerTest.payloadHash) || Date.parse(ownerTest.expiresAt) > Date.parse(input.source.expiresAt)) {
        throw new Error("STUDIO_SOURCE_OWNER_ADMISSION_INVALID");
      }
    }
  }
  await connection.query("begin isolation level read committed");
  try {
    const owner = (await connection.query(`select current_user as registrar,current_user<>session_user as leased,
      not(r.rolcanlogin or r.rolinherit or r.rolsuper or r.rolbypassrls or r.rolcreatedb or r.rolcreaterole or r.rolreplication) as safe,
      (select count(*)=3 and bool_and(c.relowner=r.oid) from pg_class c where c.oid in(
        'public.crm_studio_service_principals'::regclass,'public.crm_studio_service_delegations'::regclass,'public.crm_studio_source_grants'::regclass)) as owns_registry
      from pg_roles r where r.rolname=current_user`)).rows[0];
    exact(owner, { registrar: "crm_website_sales_metadata_owner", leased: true, safe: true, owns_registry: true }, "STUDIO_BOOTSTRAP_OWNER_REQUIRED");
    const actor = (await connection.query("select public.crm_studio_service_actor_matches($1::uuid,$2::uuid,$3::uuid,true) as allowed",
      [websiteSalesWorkspaceId, input.actorId, studioEnquiryCrmProject])).rows[0];
    if (actor?.allowed !== true) throw new Error("STUDIO_PURPOSE_BOUND_ACTOR_REQUIRED");
    await connection.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`crm-studio-service-registration:${studioServiceIdentity}`]);
    await connection.query(`insert into public.crm_studio_service_principals(id,identity_id,workspace_id,actor_user_id,issuer,audience,
      project_id,owner_id,subject,environment,authority_reference,expires_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict(id) do nothing`,
    [input.principalId, studioServiceIdentity, websiteSalesWorkspaceId, input.actorId, CRM_MACHINE_ISSUER, CRM_MACHINE_AUDIENCE,
      CRM_MACHINE_PROJECT_ID, CRM_MACHINE_OWNER_ID, CRM_MACHINE_SUBJECT, CRM_MACHINE_ENVIRONMENT, input.authorityReference, input.principalExpiresAt]);
    const principal = (await connection.query(`select p.*,not_before<=clock_timestamp() and expires_at>clock_timestamp() as active_now
      from public.crm_studio_service_principals p where id=$1`, [input.principalId])).rows[0];
    exact(principal && { ...principal, expires_at: observedInstant(principal.expires_at) }, { id: input.principalId,
      identity_id: studioServiceIdentity, workspace_id: websiteSalesWorkspaceId, actor_user_id: input.actorId,
      issuer: CRM_MACHINE_ISSUER, audience: CRM_MACHINE_AUDIENCE, project_id: CRM_MACHINE_PROJECT_ID, owner_id: CRM_MACHINE_OWNER_ID,
      subject: CRM_MACHINE_SUBJECT, environment: CRM_MACHINE_ENVIRONMENT, authority_reference: input.authorityReference,
      expires_at: input.principalExpiresAt, disabled: false, kill_switch_active: false, revoked_at: null, active_now: true }, "STUDIO_PRINCIPAL_CONFLICT");
    await connection.query(`insert into public.crm_studio_service_delegations(id,workload_id,workspace_id,actor_user_id,project_id,form_id,
      scopes,delegation_public_key,receiver_project,receiver_deployment_id,receiver_revision,effect_authority_class,authority_reference,expires_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict(id) do nothing`,
    [input.delegationId, input.principalId, websiteSalesWorkspaceId, input.actorId, studioEnquiryCrmProject, websiteSalesFormId,
      scopes, input.publicKey, studioEnquiryProject, input.receiverDeploymentId, input.receiverRevision, input.authorityClass, input.authorityReference, input.delegationExpiresAt]);
    const delegation = (await connection.query(`select d.*,not_before<=clock_timestamp() and expires_at>clock_timestamp() as active_now
      from public.crm_studio_service_delegations d where id=$1`, [input.delegationId])).rows[0];
    exact(delegation && { ...delegation, expires_at: observedInstant(delegation.expires_at) }, { id: input.delegationId,
      workload_id: input.principalId, workspace_id: websiteSalesWorkspaceId, actor_user_id: input.actorId, project_id: studioEnquiryCrmProject,
      form_id: websiteSalesFormId, scopes, delegation_public_key: input.publicKey, receiver_project: studioEnquiryProject,
      receiver_deployment_id: input.receiverDeploymentId, receiver_revision: input.receiverRevision, effect_authority_class: input.authorityClass,
      authority_reference: input.authorityReference, expires_at: input.delegationExpiresAt, disabled: false, revoked_at: null, active_now: true }, "STUDIO_DELEGATION_CONFLICT");
    if (input.source) {
      const source = input.source;
      await connection.query(`insert into public.crm_studio_source_grants(id,profile,workload_id,workspace_id,crm_project_id,receiver_project,
        deployment_id,revision,credential_hash,authority_reference,expires_at,owner_test_operation_id,owner_test_revision,owner_test_payload_hash,
        owner_test_expires_at,principal_kind,studio_delegation_id)
        values($1,'production',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'STUDIO_SERVICE',$15) on conflict(id) do nothing`,
      [source.id, input.principalId, websiteSalesWorkspaceId, studioEnquiryCrmProject, studioEnquiryProject,
        input.receiverDeploymentId, input.receiverRevision, source.credentialHash, input.authorityReference, source.expiresAt,
        source.ownerTest?.operationId ?? null, source.ownerTest?.revision ?? null, source.ownerTest?.payloadHash ?? null,
        source.ownerTest?.expiresAt ?? null, input.delegationId]);
      const saved = (await connection.query("select * from public.crm_studio_source_grants where id=$1", [source.id])).rows[0];
      exact(saved && { ...saved, expires_at: observedInstant(saved.expires_at), owner_test_expires_at: observedInstant(saved.owner_test_expires_at) },
        { id: source.id, profile: "production", workload_id: input.principalId, workspace_id: websiteSalesWorkspaceId,
          crm_project_id: studioEnquiryCrmProject, receiver_project: studioEnquiryProject, deployment_id: input.receiverDeploymentId,
          revision: input.receiverRevision, credential_hash: source.credentialHash, authority_reference: input.authorityReference,
          expires_at: source.expiresAt, owner_test_operation_id: source.ownerTest?.operationId ?? null,
          owner_test_revision: source.ownerTest?.revision ?? null, owner_test_payload_hash: source.ownerTest?.payloadHash ?? null,
          owner_test_expires_at: source.ownerTest?.expiresAt ?? null, revoked_at: null, principal_kind: "STUDIO_SERVICE",
          studio_delegation_id: input.delegationId }, "STUDIO_SOURCE_GRANT_CONFLICT");
    }
    await connection.query("commit");
    return Object.freeze({ status: "REGISTERED" as const, principalId: input.principalId, delegationId: input.delegationId, authorityClass: input.authorityClass,
      ...(input.source ? { sourceGrantId: input.source.id } : {}), workspaceId: websiteSalesWorkspaceId,
      projectId: studioEnquiryCrmProject, formId: websiteSalesFormId });
  } catch (error) { await connection.query("rollback"); throw error; }
}
