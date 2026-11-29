import "server-only";

import type { BookingPublicationConfig } from "@/lib/booking/publication-types";
import type { TenantTransaction } from "@/lib/crm-command";
import { getPublicWebsiteForm } from "@/lib/db/form-repositories";

export type WebsiteChatActions = { enquiry: string | null; booking: string | null };

const formPath = /^\/forms\/([A-Za-z0-9_-]{1,160})\/([A-Za-z0-9_-]{1,160})$/u;
const bookingPath = /^\/appointments\/([a-z0-9][a-z0-9-]{10,79})$/u;

export function normalizeWebsiteChatAction(value: unknown, kind: keyof WebsiteChatActions): string | null {
  if (typeof value !== "string" || value.length > 400) return null;
  const path = value.trim().replace(/^https:\/\/www\.novalure-crm\.app(?=\/)/u, "");
  return (kind === "enquiry" ? formPath : bookingPath).test(path) ? path : null;
}

export function storedWebsiteChatActions(config: Record<string, unknown>): WebsiteChatActions {
  return { enquiry: normalizeWebsiteChatAction(config.chatEnquiryPath, "enquiry"),
    booking: normalizeWebsiteChatAction(config.chatBookingPath, "booking") };
}

/** Resolve only already published destinations; no chat content or visitor data is forwarded. */
export async function resolveWebsiteChatActions(tx: TenantTransaction, scope: {
  workspaceId: string; projectId: string | null;
}, actions: WebsiteChatActions, expectedFormId?: string): Promise<WebsiteChatActions & { enquiryFormId: string | null }> {
  let enquiry: string | null = null, booking: string | null = null;
  let enquiryFormId: string | null = null;
  const form = actions.enquiry && formPath.exec(actions.enquiry);
  if (form) {
    const lookup = await getPublicWebsiteForm({ workspacePublicKey: form[1], slug: form[2] }, { transaction: tx });
    if (lookup?.workspaceId === scope.workspaceId && lookup.projectId === scope.projectId &&
      (!expectedFormId || lookup.id === expectedFormId) && lookup.publicPath === actions.enquiry && lookup.form.crmTarget === "lead" &&
      lookup.form.template !== "newsletter" && !lookup.form.actions.followUpEmail && !lookup.form.actions.newsletterList) {
      // Hosted forms must still have their existing published registry entry.
      const active = await tx.queryOne<{ active: boolean }>(
        `select exists(select 1 from public.external_integrations where workspace_id=$1::uuid
          and project_id is not distinct from $2::uuid and form_id=$3::uuid and integration_type='public_form'
          and status='active' and configuration->>'legacyCompatibility'='true' and 'form.read'=any(capabilities)
          and 'form.submit'=any(capabilities)) as active`, [scope.workspaceId, scope.projectId, lookup.id]);
      if (active?.active) { enquiry = lookup.publicPath; enquiryFormId = lookup.id; }
    }
  }
  const appointment = actions.booking && bookingPath.exec(actions.booking);
  if (appointment) {
    const resolved = await tx.queryOne<{ publication: { workspaceId: string; config: BookingPublicationConfig } | null }>(
      "select public.booking_publication_lookup($1) as publication", [appointment[1]]);
    const publication = resolved?.publication;
    if (publication?.workspaceId === scope.workspaceId && publication.config.enabled === true &&
      publication.config.channels?.link === true && publication.config.publicId === appointment[1]) booking = actions.booking;
  }
  return { enquiry, booking, enquiryFormId };
}
