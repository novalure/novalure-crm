import "server-only";
import { z } from "zod";
import { crmPayloadDigest } from "@/lib/crm-command";
import { parseStudioFollowupOriginal } from "@/lib/studio-followup-contract";

// Shape and chain checks only. These references are not issued evidence. No
// persisted amendment, actor permission, verified selection or booking grant
// exists until a separately reviewed existing-CRM issuer and transaction gate
// lock and verify the corresponding source records. This module has no route,
// write, transport, signer or provider effect.
const id=z.uuid().refine(value=>value===value.toLowerCase());
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const version=z.number().int().positive().safe();
const instant=z.iso.datetime().refine(value=>{
  const parsed=new Date(value);
  return !value.startsWith("0000-")&&Number.isFinite(parsed.valueOf())&&parsed.toISOString()===value;
});
const timeZone=z.string().min(1).max(80).refine(value=>{
  try { new Intl.DateTimeFormat("en",{timeZone:value}); return true; } catch { return false; }
});
const original=z.strictObject({operationId:id,revision:version,payloadHash:digest,leadId:id,submissionId:id,acceptedAt:instant});
const schema=z.strictObject({
  contractVersion:z.literal("crm-secretariat-case-progress-v2"),
  workspaceId:id,projectId:id,original,followupReceiptId:id,followupCommandDigest:digest,
  expectedLeadVersion:version,progressVersion:version,previousProgressDigest:digest.nullable(),
  qualification:z.strictObject({evidenceId:id,evidenceVersion:version,evidenceDigest:digest}),
  selection:z.strictObject({evidenceId:id,evidenceVersion:version,evidenceDigest:digest,
    selectedStart:instant,selectedEnd:instant,timeZone,organizerId:id,targetContactId:id,recipientDigest:digest,
    provider:z.literal("microsoft"),connectionId:id,connectionRevision:version,calendarId:z.string().min(1).max(500)}),
}).refine(value=>value.selection.selectedEnd>value.selection.selectedStart &&
  (value.progressVersion===1?value.previousProgressDigest===null:value.previousProgressDigest!==null));

export type SecretariatCaseProgress=z.infer<typeof schema>;
const invalid=():never=>{throw new Error("SECRETARIAT_PROGRESS_INVALID");};

/** Freeze caller data; shape and UUIDs do not establish provenance or consent. */
export function parseSecretariatCaseProgress(raw:unknown):Readonly<SecretariatCaseProgress> {
  const parsed=schema.safeParse(raw);if(!parsed.success)return invalid();
  try { parseStudioFollowupOriginal(parsed.data.original); } catch { return invalid(); }
  return Object.freeze({...parsed.data,original:Object.freeze(parsed.data.original),
    qualification:Object.freeze(parsed.data.qualification),selection:Object.freeze(parsed.data.selection)});
}

/** Digest exact bounded references without exposing an address or secret. */
export function digestSecretariatCaseProgress(raw:unknown):string {
  return crmPayloadDigest(parseSecretariatCaseProgress(raw));
}

/** Check candidate revision continuity against an independently loaded prior
 * snapshot. Passing does not establish that either snapshot was persisted,
 * issued by an authorized actor, remains current, or authorizes a booking. */
export function assertSecretariatProgressTransition(previous:unknown,current:unknown):void {
  const before=parseSecretariatCaseProgress(previous),after=parseSecretariatCaseProgress(current);
  if(after.progressVersion!==before.progressVersion+1 || after.previousProgressDigest!==digestSecretariatCaseProgress(before) ||
    after.expectedLeadVersion<=before.expectedLeadVersion || after.workspaceId!==before.workspaceId || after.projectId!==before.projectId ||
    crmPayloadDigest(after.original)!==crmPayloadDigest(before.original) || after.followupReceiptId!==before.followupReceiptId ||
    after.followupCommandDigest!==before.followupCommandDigest || after.selection.organizerId!==before.selection.organizerId ||
    after.selection.targetContactId!==before.selection.targetContactId || after.selection.recipientDigest!==before.selection.recipientDigest ||
    after.selection.connectionId!==before.selection.connectionId || after.selection.connectionRevision!==before.selection.connectionRevision ||
    after.selection.calendarId!==before.selection.calendarId ||
    (after.qualification.evidenceId===before.qualification.evidenceId && after.qualification.evidenceVersion<before.qualification.evidenceVersion) ||
    (after.qualification.evidenceId===before.qualification.evidenceId && after.qualification.evidenceVersion===before.qualification.evidenceVersion &&
      after.qualification.evidenceDigest!==before.qualification.evidenceDigest) ||
    (after.selection.evidenceId===before.selection.evidenceId && after.selection.evidenceVersion<before.selection.evidenceVersion) ||
    (after.selection.evidenceId===before.selection.evidenceId && after.selection.evidenceVersion===before.selection.evidenceVersion &&
      crmPayloadDigest(after.selection)!==crmPayloadDigest(before.selection))) return invalid();
}
