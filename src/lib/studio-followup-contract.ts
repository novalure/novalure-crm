import { createHash } from "node:crypto";
import { CrmCommandError, crmPayloadDigest } from "./crm-command";

export const studioFollowupContract = "crm-studio-followup-v1" as const;
export const studioFollowupMachineContract = "website-sales-machine-v1" as const;
export const studioFollowupScopes = Object.freeze([
  "crm.studio.source.read", "crm.studio.intake.confirm", "crm.studio.followup.task",
] as const);
export const studioFollowupEffectDomain = "crm-studio-followup-v1:effect";
export const studioFollowupCorrelationDomain = "crm-studio-followup-v1:correlation";
// Same closed vocabulary as the existing Studio brief; these are missing facts,
// never a permission to replace the accepted original or invent its values.
export const studioFollowupMissingInformationKeys = Object.freeze([
  "goals", "projectType", "existingUrl", "company", "industry", "audience", "pages", "functions",
  "languages", "assets", "timeline", "budget", "name", "email", "phone", "contactMethod", "appointmentKind",
] as const);
export type StudioFollowupMissingInformationKey = typeof studioFollowupMissingInformationKeys[number];
export type StudioFollowupOriginal = Readonly<{
  operationId: string; revision: number; payloadHash: string; leadId: string; submissionId: string; acceptedAt: string;
}>;
export type StudioFollowupQualification = Readonly<{
  outcome: "needs_information" | "sufficient_for_internal_follow_up";
  summary: string; missingInformation: readonly StudioFollowupMissingInformationKey[];
}>;
export type StudioFollowupReadCommand = Readonly<{
  contractVersion: typeof studioFollowupContract; original: StudioFollowupOriginal;
}>;
export type StudioFollowupEffectCommand = Readonly<{
  contractVersion: typeof studioFollowupContract; original: StudioFollowupOriginal;
  expectedLeadVersion: number; qualification: StudioFollowupQualification;
}>;
export type StudioFollowupCommand = StudioFollowupReadCommand | StudioFollowupEffectCommand;
export type StudioFollowupScope = Readonly<{ workspaceId: string; projectId: string }>;
export type StudioFollowupQualificationFacts = Readonly<{
  values: Readonly<Partial<Record<StudioFollowupMissingInformationKey, string>>>;
  summary: string; openQuestions: readonly string[];
}>;
export type StudioFollowupReadData = Readonly<{
  workspaceId: string; projectId: string; original: StudioFollowupOriginal; leadVersion: number;
  qualificationFacts: StudioFollowupQualificationFacts;
}>;
export type StudioFollowupReceipt = Readonly<{
  workspaceId: string; projectId: string; original: StudioFollowupOriginal; receiptId: string; commandDigest: string;
  nextTaskId: string; leadVersion: number; replayed: boolean;
}>;
export const studioFollowupFenceResources = Object.freeze([
  "PRODUCTION_DEPLOY_LOCK", "DATABASE_MIGRATION_LOCK", "KEY_VAULT_MUTATION_LOCK",
  "CRITICAL_FILESET_WRITER_LOCK", "CRM_OPERATION_LOCK",
] as const);
export type StudioFollowupFenceResource = typeof studioFollowupFenceResources[number];

/** Existing #039 publication/decision and claim references, not bearer authority.
 * The parser proves shape only. The fenced host, real signer and receiver must
 * independently establish the live decision, claim, registry and fence state. */
export type StudioFollowupA1Execution = Readonly<{
  requestId: string; sourceVersion: string; packageDigest: string; actionsDigest: string;
  decisionId: string; decisionVersion: string;
  tenantId: string; projectId: string; missionId: string; taskId: string; attemptId: string;
  coordinatorId: string; reservationId: string;
  leaseVersion: string; registryVersion: string; revision: string;
  effectId: string; targetId: string; targetDigest: string; artifactDigest: string;
  fences: readonly Readonly<{ resource: StudioFollowupFenceResource; fence: string }>[];
}>;
export type StudioFollowupExecution = Readonly<{
  sourceGrantId: string; correlationId: string; a1: StudioFollowupA1Execution;
}>;
/** Facts must be readable before an A1 publication/decision exists. */
export type StudioFollowupReadExecution = Readonly<{ sourceGrantId: string; correlationId: string }>;
export type StudioFollowupEnvelope =
  | Readonly<{ contractVersion: typeof studioFollowupMachineContract; target: "studio"; operation: "read";
      request: Readonly<{ command: StudioFollowupReadCommand; execution: StudioFollowupReadExecution }> }>
  | Readonly<{ contractVersion: typeof studioFollowupMachineContract; target: "studio"; operation: "execute" | "reconcile";
      request: Readonly<{ command: StudioFollowupEffectCommand; execution: StudioFollowupExecution }> }>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex64 = /^[0-9a-f]{64}$/;
const decimal = /^[1-9][0-9]{0,17}$/;
const revisionHash = /^[0-9a-f]{40}$/;
const originalKeys = ["operationId", "revision", "payloadHash", "leadId", "submissionId", "acceptedAt"];
const a1Keys = ["requestId", "sourceVersion", "packageDigest", "actionsDigest", "decisionId", "decisionVersion",
  "tenantId", "projectId", "missionId", "taskId", "attemptId", "coordinatorId", "reservationId",
  "leaseVersion", "registryVersion", "revision",
  "effectId", "targetId", "targetDigest", "artifactDigest", "fences"];
function invalid(): never {
  throw new CrmCommandError("STUDIO_FOLLOWUP_INVALID_REQUEST", "Studio follow-up request is invalid", 400);
}
function exact(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some(key => typeof key !== "string" || !fields.includes(key))) return invalid();
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) return invalid();
  }
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) return invalid();
  return value;
}
function digest(value: unknown): string {
  if (typeof value !== "string" || !hex64.test(value)) return invalid();
  return value;
}
function version(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return invalid();
  return value;
}
function decimalVersion(value: unknown): string {
  if (typeof value !== "string" || !decimal.test(value)) return invalid();
  return value; // Never round a native BIGINT reference through Number.
}
export function parseStudioFollowupOriginal(value: unknown): StudioFollowupOriginal {
  const v = exact(value, originalKeys), acceptedAt = v.acceptedAt;
  if (typeof acceptedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(acceptedAt) ||
      !Number.isFinite(Date.parse(acceptedAt)) || new Date(acceptedAt).toISOString() !== acceptedAt) return invalid();
  const revision = version(v.revision);
  if (revision > 2_147_483_647) return invalid();
  return Object.freeze({ operationId: id(v.operationId), revision, payloadHash: digest(v.payloadHash),
    leadId: id(v.leadId), submissionId: id(v.submissionId), acceptedAt });
}
function qualification(value: unknown): StudioFollowupQualification {
  const v = exact(value, ["outcome", "summary", "missingInformation"]);
  if (v.outcome !== "needs_information" && v.outcome !== "sufficient_for_internal_follow_up") return invalid();
  if (typeof v.summary !== "string" || !v.summary.trim() || v.summary.length > 2000 ||
      !Array.isArray(v.missingInformation) || v.missingInformation.length > 16) return invalid();
  const missing: StudioFollowupMissingInformationKey[] = [];
  for (const key of v.missingInformation) {
    if (typeof key !== "string" || !studioFollowupMissingInformationKeys.some(allowed => allowed === key) ||
        missing.some(prior => prior === key)) return invalid();
    missing.push(key as StudioFollowupMissingInformationKey);
  }
  return Object.freeze({ outcome: v.outcome, summary: v.summary, missingInformation: Object.freeze(missing) });
}
export function parseStudioFollowupCommand(value: unknown): StudioFollowupCommand {
  if (!value || typeof value !== "object") return invalid();
  const effect = Object.hasOwn(value, "expectedLeadVersion") || Object.hasOwn(value, "qualification");
  const v = exact(value, effect
    ? ["contractVersion", "original", "expectedLeadVersion", "qualification"] : ["contractVersion", "original"]);
  if (v.contractVersion !== studioFollowupContract) return invalid();
  const original = parseStudioFollowupOriginal(v.original);
  return effect ? Object.freeze({ contractVersion: studioFollowupContract, original,
    expectedLeadVersion: version(v.expectedLeadVersion), qualification: qualification(v.qualification) })
    : Object.freeze({ contractVersion: studioFollowupContract, original });
}
export function parseStudioFollowupA1Execution(value: unknown): StudioFollowupA1Execution {
  const v = exact(value, a1Keys);
  if (!Array.isArray(v.fences) || v.fences.length < 1 || v.fences.length > 5 ||
      typeof v.revision !== "string" || !revisionHash.test(v.revision)) return invalid();
  const fences: Readonly<{ resource: StudioFollowupFenceResource; fence: string }>[] = [];
  for (const entry of v.fences) {
    const fence = exact(entry, ["resource", "fence"]);
    const resource = studioFollowupFenceResources.find(known => known === fence.resource);
    if (!resource || fences.some(prior => prior.resource === resource)) return invalid();
    fences.push(Object.freeze({ resource, fence: decimalVersion(fence.fence) }));
  }
  if (!fences.some(fence => fence.resource === "CRM_OPERATION_LOCK")) return invalid();
  return Object.freeze({
    requestId: id(v.requestId), sourceVersion: decimalVersion(v.sourceVersion), packageDigest: digest(v.packageDigest),
    actionsDigest: digest(v.actionsDigest), decisionId: id(v.decisionId), decisionVersion: decimalVersion(v.decisionVersion),
    tenantId: id(v.tenantId), projectId: id(v.projectId), missionId: id(v.missionId), taskId: id(v.taskId),
    attemptId: id(v.attemptId), coordinatorId: id(v.coordinatorId), reservationId: id(v.reservationId),
    leaseVersion: decimalVersion(v.leaseVersion), registryVersion: decimalVersion(v.registryVersion), revision: v.revision,
    effectId: id(v.effectId), targetId: id(v.targetId), targetDigest: digest(v.targetDigest), artifactDigest: digest(v.artifactDigest),
    fences: Object.freeze(fences),
  });
}
function execution(value: unknown): StudioFollowupExecution {
  const v = exact(value, ["sourceGrantId", "correlationId", "a1"]);
  return Object.freeze({ sourceGrantId: id(v.sourceGrantId), correlationId: id(v.correlationId), a1: parseStudioFollowupA1Execution(v.a1) });
}
function readExecution(value: unknown): StudioFollowupReadExecution {
  const v = exact(value, ["sourceGrantId", "correlationId"]);
  return Object.freeze({ sourceGrantId: id(v.sourceGrantId), correlationId: id(v.correlationId) });
}
export function parseStudioFollowupEnvelope(value: unknown): StudioFollowupEnvelope {
  const v = exact(value, ["contractVersion", "target", "operation", "request"]);
  if (v.contractVersion !== studioFollowupMachineContract || v.target !== "studio" ||
      (v.operation !== "read" && v.operation !== "execute" && v.operation !== "reconcile")) return invalid();
  const request = exact(v.request, ["command", "execution"]), command = parseStudioFollowupCommand(request.command);
  if (v.operation === "read") {
    if ("qualification" in command) return invalid();
    return Object.freeze({ contractVersion: studioFollowupMachineContract, target: "studio", operation: "read",
      request: Object.freeze({ command, execution: readExecution(request.execution) }) });
  }
  if (!("qualification" in command)) return invalid();
  return Object.freeze({ contractVersion: studioFollowupMachineContract, target: "studio", operation: v.operation,
    request: Object.freeze({ command, execution: execution(request.execution) }) });
}
/** Canonical JSON text; hash its UTF-8 bytes, never PostgreSQL JSONB formatting.
 * The strict parser already limits this tree to finite, acyclic JSON values.
 * Key sorting and serialization deliberately match crmPayloadDigest exactly. */
export function studioFollowupCommandBytes(value: StudioFollowupCommand): string {
  function canonical(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(canonical);
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]));
    }
    return item;
  }
  return JSON.stringify(canonical(parseStudioFollowupCommand(value)));
}
export function studioFollowupCommandDigest(value: StudioFollowupCommand): string {
  return createHash("sha256").update(studioFollowupCommandBytes(value), "utf8").digest("hex");
}
export function studioFollowupRequestHash(value: StudioFollowupEnvelope): string {
  return crmPayloadDigest(parseStudioFollowupEnvelope(value));
}
/** Computational binding only, never proof that an A1 decision/fence is live. */
export function assertStudioFollowupArtifactBinding(command: StudioFollowupEffectCommand, a1: StudioFollowupA1Execution): void {
  const parsed = parseStudioFollowupCommand(command), frame = parseStudioFollowupA1Execution(a1);
  if (!("qualification" in parsed)) return invalid();
  if (studioFollowupCommandDigest(parsed) !== frame.artifactDigest) {
    throw new CrmCommandError("STUDIO_FOLLOWUP_ARTIFACT_MISMATCH", "Studio command differs from its A1 artifact", 409);
  }
}
function semanticUuid(domain: string, workspaceId: string, operationId: string): string {
  const hash = createHash("sha256").update([domain, id(workspaceId), id(operationId)].join(":")).digest("hex");
  const variant = ((parseInt(hash[16]!, 16) & 3) | 8).toString(16);
  return hash.slice(0, 8) + "-" + hash.slice(8, 12) + "-4" + hash.slice(13, 16) + "-" +
    variant + hash.slice(17, 20) + "-" + hash.slice(20, 32);
}
/** Server-only identity derivation from trusted canonical scope, not a grant. */
export function studioFollowupSemanticEffectKey(workspaceId: string, operationId: string): string {
  return semanticUuid(studioFollowupEffectDomain, workspaceId, operationId);
}
export function studioFollowupStableCorrelationId(workspaceId: string, operationId: string): string {
  return semanticUuid(studioFollowupCorrelationDomain, workspaceId, operationId);
}
