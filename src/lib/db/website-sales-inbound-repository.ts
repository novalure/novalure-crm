import { randomUUID } from "node:crypto";
import type { AppSession } from "../auth/session";
import { CrmCommandError, type TenantTransaction } from "../crm-command";

type Scope = { projectId: string; companyId: string; locationId: string };
export type WebsiteSalesInboundChain = { leadId: string; leadVersion: number; dealId: string | null };
function fail(code: string): never { throw new CrmCommandError(code, code, 409); }
/** Reuse the actual Studio-form lineage. Do not create a second acquisition lead for an existing enquiry. */
export async function lockWebsiteSalesInboundDeal(tx: TenantTransaction, session: AppSession, scope: Scope, contactId: string): Promise<WebsiteSalesInboundChain | null> {
  const leads = await tx.query<{ id: string; version: number; status: string }>(`select l.id,l.version,l.status from leads l where l.workspace_id=$1 and l.project_id=$2 and l.contact_id=$3
    and l.division='WEB_DESIGN' and l.data_classification='NOVALURE_INTERNAL' and l.data_purpose='crm_sales'
    and (l.source='Novalure Studio Form' or l.metadata ? 'studioEnquiry')
    and not exists(select 1 from crm_website_sales_workflows w where w.workspace_id=l.workspace_id and w.lead_id=l.id) order by l.id limit 2`,
  [session.workspaceId, scope.projectId, contactId]);
  if (leads.length > 1) fail("STUDIO_INBOUND_AMBIGUOUS");
  const lead = leads[0]; if (!lead) return null;
  if (["won", "lost", "disqualified", "gewonnen", "verloren", "abgelehnt", "geschlossen"].includes(lead.status.toLowerCase())) fail("STUDIO_INBOUND_TERMINAL");
  // Existing offers lock Deal → Contact → Lead; retain that order.
  const deals = await tx.query<{ id: string; organizationId: string | null; closedAt: string | null; terminal: boolean }>(`select d.id,d.organization_id as "organizationId",d.closed_at as "closedAt",
    exists(select 1 from crm_pipeline_stages s where s.workspace_id=d.workspace_id and s.project_id=d.project_id and s.name=d.stage and s.category in('won','lost','disqualified')) as terminal
    from deals d where d.workspace_id=$1 and d.project_id=$2 and d.contact_id=$3 and d.lead_id=$4 and d.division='WEB_DESIGN'
      and d.data_classification='NOVALURE_INTERNAL' and d.data_purpose='crm_sales' order by d.id limit 2 for update of d`, [session.workspaceId, scope.projectId, contactId, lead.id]);
  if (deals.length > 1) fail("STUDIO_INBOUND_AMBIGUOUS");
  const deal = deals[0];
  if (deal && (deal.organizationId !== null && deal.organizationId !== scope.companyId || deal.closedAt || deal.terminal)) fail("STUDIO_INBOUND_DEAL_CONFLICT");
  return { leadId: lead.id, leadVersion: Number(lead.version), dealId: deal?.id ?? null };
}
export async function attachWebsiteSalesInbound(tx: TenantTransaction, session: AppSession, scope: Scope, contactId: string, chain: WebsiteSalesInboundChain, provenance: string) {
  const lead = await tx.queryOne<{ id: string }>(`select l.id from leads l where l.workspace_id=$1 and l.project_id=$2 and l.id=$3 and l.contact_id=$4 and l.version=$5
    and not exists(select 1 from crm_website_sales_workflows w where w.workspace_id=l.workspace_id and w.lead_id=l.id) for update of l`,
  [session.workspaceId, scope.projectId, chain.leadId, contactId, chain.leadVersion]);
  if (!lead) fail("STUDIO_INBOUND_CHANGED");
  await tx.execute("update leads set metadata=metadata || $3::jsonb,version=version+1,updated_at=now() where workspace_id=$1 and id=$2", [session.workspaceId, chain.leadId, provenance]);
  if (chain.dealId) await tx.execute("update deals set organization_id=$3,metadata=metadata || $4::jsonb,version=version+1,updated_at=now() where workspace_id=$1 and id=$2", [session.workspaceId, chain.dealId, scope.companyId, provenance]);
}

/** An accepted Studio transfer names its original Lead and Submission Deal; never search for a substitute. */
export async function lockWebsiteSalesStudioInbound(tx: TenantTransaction, session: AppSession, scope: Scope,
  contactId: string, leadId: string, submissionDealId: string | null): Promise<WebsiteSalesInboundChain> {
  const parameters = [session.workspaceId, scope.projectId, contactId, leadId];
  const lead = await tx.queryOne<{ version: number }>(`select l.version from leads l
    join projects p on p.workspace_id=l.workspace_id and p.id=l.project_id and p.division=l.division
    where l.workspace_id=$1 and l.project_id=$2 and l.contact_id=$3 and l.id=$4
      and l.data_classification='NOVALURE_INTERNAL' and l.data_purpose='crm_sales'
      and (l.source='Novalure Studio Form' or l.metadata ? 'studioEnquiry')
      and lower(l.status) not in ('won','lost','disqualified','gewonnen','verloren','abgelehnt','geschlossen')`, parameters);
  if (!lead) fail("STUDIO_INBOUND_LEAD_UNAVAILABLE");
  // Keep the offer writer's Deal -> Contact -> Lead order. Conflicting linked Deals are not adopted.
  const deals = await tx.query<{ id: string; organizationId: string | null; eligible: boolean; terminal: boolean }>(`select d.id,d.organization_id as "organizationId",
    (d.project_id=$2 and d.contact_id=$3 and d.division=p.division and d.data_classification='NOVALURE_INTERNAL'
      and d.data_purpose='crm_sales') as eligible,
    (d.closed_at is not null or exists(select 1 from crm_pipeline_stages s where s.workspace_id=d.workspace_id
      and s.project_id=d.project_id and s.name=d.stage and s.category in ('won','lost','disqualified'))) as terminal
    from deals d left join projects p on p.workspace_id=d.workspace_id and p.id=d.project_id
    where d.workspace_id=$1 and d.lead_id=$4 order by d.id limit 2 for update of d`, parameters);
  if (submissionDealId === null) {
    if (deals.length) fail("STUDIO_INBOUND_DEAL_CONFLICT");
    return { leadId, leadVersion: Number(lead.version), dealId: null };
  }
  if (deals.length !== 1) fail(deals.length ? "STUDIO_INBOUND_AMBIGUOUS" : "STUDIO_INBOUND_DEAL_UNAVAILABLE");
  const deal = deals[0]!;
  if (deal.id !== submissionDealId || !deal.eligible || deal.terminal ||
    deal.organizationId !== null && deal.organizationId !== scope.companyId) fail("STUDIO_INBOUND_DEAL_CONFLICT");
  return { leadId, leadVersion: Number(lead.version), dealId: deal.id };
}

export async function attachWebsiteSalesStudioInbound(tx: TenantTransaction, session: AppSession, scope: Scope,
  contactId: string, chain: WebsiteSalesInboundChain, provenance: string,
  qualifiedDeal: { name: string; stage: string; nextAction: string }): Promise<{ dealId: string }> {
  const lead = await tx.queryOne(`update leads l set metadata=l.metadata || $6::jsonb || jsonb_build_object('websiteSales',
      (case when jsonb_typeof(l.metadata->'websiteSales')='object' then l.metadata->'websiteSales' else '{}'::jsonb end) || ($6::jsonb->'websiteSales')),
      version=l.version+1,updated_at=now()
    where l.workspace_id=$1 and l.project_id=$2 and l.id=$3 and l.contact_id=$4 and l.version=$5
      and not exists(select 1 from crm_website_sales_workflows w where w.workspace_id=l.workspace_id and w.lead_id=l.id)
    returning l.id`, [session.workspaceId, scope.projectId, chain.leadId, contactId, chain.leadVersion, provenance]);
  if (!lead) fail("STUDIO_INBOUND_CHANGED");
  // The Lead claim serializes competing qualifications and FK-linked Deal inserts.
  await tx.query("select id from leads where workspace_id=$1 and id=$2 for update", [session.workspaceId, chain.leadId]);
  const deals = await tx.query<{ id: string }>("select id from deals where workspace_id=$1 and lead_id=$2 order by id limit 2", [session.workspaceId, chain.leadId]);
  if (chain.dealId === null ? deals.length !== 0 : deals.length !== 1 || deals[0]?.id !== chain.dealId) fail("STUDIO_INBOUND_DEAL_CONFLICT");
  if (chain.dealId === null) {
    const deal = await tx.queryOne<{ id: string }>(`insert into deals
      (id,workspace_id,project_id,contact_id,organization_id,owner_user_id,lead_id,division,name,stage,source,next_action,metadata)
      select $1,$2,p.id,$4,$5,$6,$7,p.division,$8,$9,'Novalure Studio Form',$10,$11::jsonb
      from projects p where p.workspace_id=$2 and p.id=$3 and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'
        and not exists(select 1 from deals d where d.workspace_id=$2 and d.lead_id=$7) returning id`,
    [randomUUID(), session.workspaceId, scope.projectId, contactId, scope.companyId, session.userId, chain.leadId,
      qualifiedDeal.name, qualifiedDeal.stage, qualifiedDeal.nextAction, provenance]);
    if (!deal) fail("STUDIO_INBOUND_DEAL_CONFLICT");
    return { dealId: deal.id };
  }
  const deal = await tx.queryOne(`update deals set organization_id=$6,metadata=metadata || $7::jsonb || jsonb_build_object('websiteSales',
      (case when jsonb_typeof(metadata->'websiteSales')='object' then metadata->'websiteSales' else '{}'::jsonb end) || ($7::jsonb->'websiteSales')),
      version=version+1,updated_at=now()
    where workspace_id=$1 and project_id=$2 and id=$3 and contact_id=$4 and lead_id=$5
      and (organization_id is null or organization_id=$6) returning id`,
  [session.workspaceId, scope.projectId, chain.dealId, contactId, chain.leadId, scope.companyId, provenance]);
  if (!deal) fail("STUDIO_INBOUND_CHANGED");
  return { dealId: chain.dealId };
}
