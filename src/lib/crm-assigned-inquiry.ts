import "server-only";
import { createHash } from "node:crypto";
import { CRM_MACHINE_WORKSPACE_ID } from "./crm-machine-auth";
import type { AutonomousCrmRegistration } from "./crm-autonomous-registration";

export const inquiryPrefix = "property-inquiry-v1.";
export function inquiryAgent(inquiryId: string, listingId: string, unitId: string, developerId: string) {
  return inquiryPrefix + createHash("sha256").update([inquiryId,listingId,unitId,developerId].join("/").toLowerCase()).digest("hex");
}

export function inquiryRegistrationPin(input: AutonomousCrmRegistration) {
  const expiry = Date.parse(input.expiresAt ?? "");
  if (!Number.isSafeInteger(expiry) || expiry <= Date.now() || expiry > Date.now()+86400000 ||
      input.sourceProfile === "FRANZ_PERSONAL" || input.entity !== "BuyerLead" ||
      input.departmentId !== "REAL_ESTATE_OPERATIONS" || !/^property-inquiry-v1\.[a-f0-9]{64}$/.test(input.agentId) ||
      input.module?.contractVersion !== "crm-autonomous-access-v2" || input.module.lifecycleMode !== "EXISTING" ||
      input.module.parentGrantId != null || (input.module.delegationKind ?? "DEPARTMENT") !== "DEPARTMENT" ||
      Object.keys(input.module.relatedResources).length || input.module.writeFields.length ||
      input.module.readFields.length !== 1 || input.module.readFields[0] !== "type" ||
      input.scopes.length !== 1 || input.scopes[0] !== "crm.leads.read") throw new Error("INQUIRY_SCOPE_DENIED");
  return createHash("sha256").update([input.grantId,input.workloadId,CRM_MACHINE_WORKSPACE_ID,input.actorId,
    input.projectId,input.sourceId,input.taskId,input.agentId,input.publicKey,expiry].join("/")).digest("hex");
}

export const assignedInquirySql = `select l.type,l.version,l.updated_at as "updatedAt" from public.property_inquiries i
  join public.projects p on p.workspace_id=i.workspace_id and p.id=i.project_id
  join public.organizations o on o.workspace_id=i.workspace_id and o.id=p.developer_organization_id
    and (o.project_id is null or o.project_id=p.id) and o.type='Bauträger'
  join public.seller_listings s on s.id=i.property_id and s.workspace_id=i.workspace_id and s.project_id=i.project_id
  join public.property_units u on u.id=i.unit_id and u.workspace_id=i.workspace_id and u.project_id=i.project_id
  join public.leads l on l.id=i.lead_id and l.workspace_id=i.workspace_id and l.project_id=i.project_id
  where i.workspace_id=$1::uuid and i.project_id=$2::uuid and i.lead_id=$3::uuid
    and l.type='Käufer' and l.data_classification='NOVALURE_INTERNAL' and l.data_purpose='crm_sales'
    and i.contact_id=l.contact_id and s.mandate_ends_at>=current_date
    and i.status in ('routed','follow_up')
    and 'property-inquiry-v1.'||encode(sha256(convert_to(i.id::text||'/'||s.id::text||'/'||u.id::text||'/'||o.id::text,'UTF8')),'hex')=$4
  limit 2`;
