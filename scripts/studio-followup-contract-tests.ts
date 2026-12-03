import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { assertStudioFollowupArtifactBinding, parseStudioFollowupA1Execution, parseStudioFollowupCommand, parseStudioFollowupEnvelope, parseStudioFollowupOriginal,
  studioFollowupCommandBytes, studioFollowupCommandDigest, studioFollowupContract, studioFollowupMachineContract, studioFollowupRequestHash,
  studioFollowupSemanticEffectKey, studioFollowupStableCorrelationId } from "../src/lib/studio-followup-contract";

function original() {
  return { operationId: randomUUID(), revision: 1, payloadHash: "a".repeat(64), leadId: randomUUID(),
    submissionId: randomUUID(), acceptedAt: "2026-12-03T10:00:00.123Z" };
}
function a1() {
  return { requestId: randomUUID(), sourceVersion: "1", packageDigest: "b".repeat(64), actionsDigest: "c".repeat(64),
    decisionId: randomUUID(), decisionVersion: "2", tenantId: randomUUID(), projectId: randomUUID(), missionId: randomUUID(),
    taskId: randomUUID(), attemptId: randomUUID(), coordinatorId: randomUUID(), reservationId: randomUUID(),
    leaseVersion: "3", registryVersion: "4", revision: "a".repeat(40), effectId: randomUUID(), targetId: randomUUID(), targetDigest: "1".repeat(64),
    artifactDigest: "2".repeat(64), fences: [{ resource: "CRM_OPERATION_LOCK", fence: "6" }] };
}
function execute(operation: "execute" | "reconcile" = "execute") {
  return { contractVersion: studioFollowupMachineContract, target: "studio", operation, request: {
    command: { contractVersion: studioFollowupContract, original: original(), expectedLeadVersion: 1,
      qualification: { outcome: "sufficient_for_internal_follow_up", summary: "SYNTHETIC internal follow-up only; budget remains unknown.",
        missingInformation: ["budget", "timeline"] } },
    execution: { sourceGrantId: randomUUID(), correlationId: randomUUID(), a1: a1() },
  } };
}
function read() {
  return { contractVersion: studioFollowupMachineContract, target: "studio", operation: "read", request: {
    command: { contractVersion: studioFollowupContract, original: original() },
    execution: { sourceGrantId: randomUUID(), correlationId: randomUUID() },
  } };
}
const invalid = { code: "STUDIO_FOLLOWUP_INVALID_REQUEST", status: 400 };

test("strict Studio follow-up read and execute/reconcile variants retain original facts and missing information", () => {
  const parsedRead = parseStudioFollowupEnvelope(read());
  assert.equal(parsedRead.operation, "read"); assert.equal("qualification" in parsedRead.request.command, false);
  for (const operation of ["execute", "reconcile"] as const) {
    const raw = execute(operation), parsed = parseStudioFollowupEnvelope(raw);
    assert.deepEqual(parsed, raw);
    assert.ok("qualification" in parsed.request.command);
    assert.deepEqual(parsed.request.command.qualification.missingInformation, ["budget", "timeline"],
      "Internal follow-up sufficiency never clears unknown facts or claims offer readiness");
  }
  const needs = execute(); needs.request.command.qualification.outcome = "needs_information";
  assert.equal(parseStudioFollowupEnvelope(needs).operation, "execute");
  const emptyMissing = execute(); emptyMissing.request.command.qualification.missingInformation = [];
  assert.equal(parseStudioFollowupEnvelope(emptyMissing).operation, "execute", "The parser adds no independent factual conclusion");
});

test("parsing snapshots nested input and returns readonly frozen plain DTOs", () => {
  const raw = execute(), parsed = parseStudioFollowupEnvelope(raw);
  if (parsed.operation === "read") throw new Error("Expected effect envelope");
  raw.request.command.original.payloadHash = "0".repeat(64);
  raw.request.command.qualification.missingInformation.push("goals");
  raw.request.execution.a1.fences[0]!.fence = "999";
  assert.equal(parsed.request.command.original.payloadHash, "a".repeat(64));
  assert.ok("qualification" in parsed.request.command);
  assert.deepEqual(parsed.request.command.qualification.missingInformation, ["budget", "timeline"]);
  assert.equal(parsed.request.execution.a1.fences[0]!.fence, "6");
  for (const value of [parsed, parsed.request, parsed.request.command, parsed.request.command.original,
    parsed.request.command.qualification, parsed.request.command.qualification.missingInformation,
    parsed.request.execution, parsed.request.execution.a1, parsed.request.execution.a1.fences, parsed.request.execution.a1.fences[0]]) {
    assert.equal(Object.isFrozen(value), true);
  }
});

test("read needs no A1 publication while execute and reconciliation require the complete A1 frame", () => {
  const raw = read(), parsed = parseStudioFollowupEnvelope(raw);
  assert.equal(parsed.operation, "read");
  assert.deepEqual(Object.keys(parsed.request.execution).sort(), ["correlationId", "sourceGrantId"]);
  assert.throws(() => parseStudioFollowupEnvelope({ ...raw, request: { ...raw.request,
    execution: { ...raw.request.execution, a1: a1() } } }), invalid, "Read never needs a dummy A1 decision");
  for (const operation of ["execute", "reconcile"] as const) {
    const effect = execute(operation);
    assert.throws(() => parseStudioFollowupEnvelope({ ...effect, request: { ...effect.request, execution: {
      sourceGrantId: effect.request.execution.sourceGrantId, correlationId: effect.request.execution.correlationId,
    } } }), invalid, operation);
  }
});

test("all layers reject caller-selected resources, synthetic/approval claims and self-referential digest fields", () => {
  const raw = execute(), request = raw.request, command = request.command, qualification = command.qualification;
  for (const key of ["workspaceId", "projectId", "formId", "contactId", "companyId", "locationId", "dealId", "taskOwnerId",
    "taskId", "task", "syntheticTest", "approved", "commandDigest", "requestHash", "packageDigest", "actionsDigest", "decisionId"]) {
    assert.throws(() => parseStudioFollowupEnvelope({ ...raw, [key]: randomUUID() }), invalid, "envelope " + key);
    assert.throws(() => parseStudioFollowupEnvelope({ ...raw, request: { ...request, [key]: randomUUID() } }), invalid, "request " + key);
    assert.throws(() => parseStudioFollowupCommand({ ...command, [key]: randomUUID() }), invalid, "command " + key);
    assert.throws(() => parseStudioFollowupCommand({ ...command, qualification: { ...qualification, [key]: true } }), invalid, "qualification " + key);
    assert.throws(() => parseStudioFollowupOriginal({ ...command.original, [key]: randomUUID() }), invalid, "original " + key);
  }
  assert.throws(() => parseStudioFollowupEnvelope({ ...raw, request: { ...request, execution: { ...request.execution, approved: true } } }), invalid);
  assert.throws(() => parseStudioFollowupA1Execution({ ...a1(), token: "SYNTHETIC-untrusted-token" }), invalid);
  assert.throws(() => parseStudioFollowupA1Execution({ ...a1(), packageBytes: "unneeded raw bytes" }), invalid);
  assert.throws(() => parseStudioFollowupA1Execution({ ...a1(), actionsBytes: "unneeded raw bytes" }), invalid);
});

test("original tuple requires canonical millisecond UTC, finite positive integers, UUIDs and lowercase SHA256", () => {
  const value = original();
  for (const acceptedAt of ["2026-12-03T10:00:00Z", "2026-12-03T11:00:00.123+01:00", "2026-02-30T10:00:00.123Z", "invalid"]) {
    assert.throws(() => parseStudioFollowupOriginal({ ...value, acceptedAt }), invalid);
  }
  for (const revision of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 2_147_483_648, "1"]) {
    assert.throws(() => parseStudioFollowupOriginal({ ...value, revision }), invalid);
  }
  for (const field of ["operationId", "leadId", "submissionId"]) {
    assert.throws(() => parseStudioFollowupOriginal({ ...value, [field]: "not-a-uuid" }), invalid);
  }
  for (const payloadHash of ["A".repeat(64), "a".repeat(63), "", 1]) {
    assert.throws(() => parseStudioFollowupOriginal({ ...value, payloadHash }), invalid);
  }
  const raw = execute();
  for (const expectedLeadVersion of [0, -1, NaN, Infinity, 1.5, "1"]) {
    assert.throws(() => parseStudioFollowupCommand({ ...raw.request.command, expectedLeadVersion }), invalid);
  }
});

test("qualification stays within the actual brief vocabulary and read cannot carry a write command", () => {
  const raw = execute(), command = raw.request.command;
  assert.throws(() => parseStudioFollowupCommand({ ...command, qualification: { ...command.qualification, summary: " ".repeat(20) } }), invalid);
  assert.throws(() => parseStudioFollowupCommand({ ...command, qualification: { ...command.qualification, summary: "x".repeat(2001) } }), invalid);
  for (const missingInformation of [["unknown"], ["budget", "budget"], Array(17).fill("goals"), [1], Array(1)]) {
    assert.throws(() => parseStudioFollowupCommand({ ...command, qualification: { ...command.qualification, missingInformation } }), invalid);
  }
  assert.throws(() => parseStudioFollowupEnvelope({ ...raw, operation: "read" }), invalid);
  assert.throws(() => parseStudioFollowupEnvelope({ ...read(), operation: "execute" }), invalid);
  assert.throws(() => parseStudioFollowupEnvelope({ ...read(), operation: "reconcile" }), invalid);
  assert.throws(() => parseStudioFollowupEnvelope({ ...raw, target: "workflow" }), invalid);
  assert.throws(() => parseStudioFollowupEnvelope({ ...raw, operation: "confirm" }), invalid);
  assert.throws(() => parseStudioFollowupEnvelope({ ...raw, request: { ...raw.request,
    command: { contractVersion: "website-sales-studio-api-v1", original: command.original } } }), invalid,
  "Existing Company-Studio commands are not reinterpreted as this new subbranch");
});

test("#039 versions remain exact strings and a unique native fence set must contain the CRM fence", () => {
  const value = a1(), large = { ...value, sourceVersion: "9007199254740993", leaseVersion: "9".repeat(18) };
  assert.equal(parseStudioFollowupA1Execution(large).sourceVersion, large.sourceVersion);
  assert.equal(parseStudioFollowupA1Execution(large).leaseVersion, large.leaseVersion);
  for (const field of ["sourceVersion", "decisionVersion", "leaseVersion", "registryVersion"]) {
    for (const version of [1, "0", "-1", "01", "1.5", "1e3", "", "9".repeat(19)]) {
      assert.throws(() => parseStudioFollowupA1Execution({ ...value, [field]: version }), invalid, field);
    }
  }
  for (const revision of ["1", "A".repeat(40), "a".repeat(39), 1]) {
    assert.throws(() => parseStudioFollowupA1Execution({ ...value, revision }), invalid);
  }
  for (const field of ["effectId", "targetId"]) {
    assert.throws(() => parseStudioFollowupA1Execution({ ...value, [field]: "unknown" }), invalid);
  }
  for (const field of ["targetDigest", "artifactDigest"]) {
    assert.throws(() => parseStudioFollowupA1Execution({ ...value, [field]: "B".repeat(64) }), invalid);
  }
  for (const fences of [[], [value.fences[0], value.fences[0]], [{ resource: "PRODUCTION_DEPLOY_LOCK", fence: "1" }],
    [{ resource: "CRM_OPERATION_LOCK", fence: 1 }], [{ resource: "CRM_OPERATION_LOCK", fence: "0" }],
    [{ resource: "CRM_OPERATION_LOCK", fence: "9".repeat(19) }]]) {
    assert.throws(() => parseStudioFollowupA1Execution({ ...value, fences }), invalid);
  }
  const completeSet = ["PRODUCTION_DEPLOY_LOCK", "DATABASE_MIGRATION_LOCK", "KEY_VAULT_MUTATION_LOCK",
    "CRITICAL_FILESET_WRITER_LOCK", "CRM_OPERATION_LOCK"].map(resource => ({ resource, fence: "7" }));
  assert.deepEqual(parseStudioFollowupA1Execution({ ...value, fences: completeSet }).fences, completeSet,
    "Other native fences are references, never additional CRM rights");
  assert.throws(() => parseStudioFollowupA1Execution({ ...value, masterplanDigest: "a".repeat(64) }), invalid);
  assert.throws(() => parseStudioFollowupA1Execution({ ...value, configDigest: "a".repeat(64) }), invalid);
  assert.throws(() => parseStudioFollowupA1Execution({ ...value, graphSha256: "a".repeat(64) }), invalid);
  // Structurally well-formed references still do not prove any live fence or decision.
  const foreign = { ...value, tenantId: randomUUID(), decisionId: randomUUID() };
  assert.deepEqual(parseStudioFollowupA1Execution(foreign), foreign);
});

test("business command digest excludes rotated transport/SOURCE/A1 references while full envelope hash includes them", () => {
  const raw = execute(), parsed = parseStudioFollowupEnvelope(raw), rotated = structuredClone(raw);
  rotated.request.execution.sourceGrantId = randomUUID();
  rotated.request.execution.correlationId = randomUUID();
  rotated.request.execution.a1.requestId = randomUUID();
  rotated.request.execution.a1.sourceVersion = "999";
  rotated.request.execution.a1.packageDigest = "0".repeat(64);
  rotated.request.execution.a1.actionsDigest = "1".repeat(64);
  rotated.request.execution.a1.decisionId = randomUUID();
  rotated.request.execution.a1.decisionVersion = "999";
  rotated.request.execution.a1.fences[0]!.fence = "999";
  rotated.request.execution.a1.effectId = randomUUID();
  rotated.request.execution.a1.targetId = randomUUID();
  rotated.request.execution.a1.targetDigest = "3".repeat(64);
  rotated.request.execution.a1.artifactDigest = "4".repeat(64);
  const fresh = parseStudioFollowupEnvelope(rotated);
  assert.equal(studioFollowupCommandDigest(parsed.request.command), crmPayloadDigest(raw.request.command));
  assert.equal(studioFollowupCommandDigest(fresh.request.command), studioFollowupCommandDigest(parsed.request.command));
  assert.notEqual(studioFollowupRequestHash(parsed), studioFollowupRequestHash(fresh));
  const reconciliation = parseStudioFollowupEnvelope({ ...rotated, operation: "reconcile" });
  assert.equal(studioFollowupCommandDigest(reconciliation.request.command), studioFollowupCommandDigest(parsed.request.command));
  assert.notEqual(studioFollowupRequestHash(reconciliation), studioFollowupRequestHash(fresh));
});

test("the explicit artifact helper binds exact command bytes without turning references into authority", () => {
  const value = execute(), command = parseStudioFollowupCommand(value.request.command);
  assert.ok("qualification" in command);
  const frame = parseStudioFollowupA1Execution({ ...value.request.execution.a1, artifactDigest: studioFollowupCommandDigest(command) });
  assert.doesNotThrow(() => assertStudioFollowupArtifactBinding(command, frame));
  const changed = parseStudioFollowupCommand({ ...value.request.command, expectedLeadVersion: 2 });
  assert.ok("qualification" in changed);
  assert.throws(() => assertStudioFollowupArtifactBinding(changed, frame),
    { code: "STUDIO_FOLLOWUP_ARTIFACT_MISMATCH", status: 409 });
  assert.throws(() => parseStudioFollowupA1Execution({ ...frame, commandDigest: frame.artifactDigest }), invalid,
    "The business digest is derived, never a self-referential client field");
});

test("canonical UTF-8 command bytes match the existing CRM digest under key reordering and Unicode facts", () => {
  const raw = execute().request.command;
  raw.qualification.summary = "SYNTHETIC Grüße aus Wien, 東京\nMissing budget remains visible.";
  const reordered = { qualification: { summary: raw.qualification.summary, outcome: raw.qualification.outcome,
    missingInformation: raw.qualification.missingInformation }, expectedLeadVersion: raw.expectedLeadVersion,
    original: { acceptedAt: raw.original.acceptedAt, submissionId: raw.original.submissionId, leadId: raw.original.leadId,
      payloadHash: raw.original.payloadHash, revision: raw.original.revision, operationId: raw.original.operationId },
    contractVersion: raw.contractVersion };
  const command = parseStudioFollowupCommand(raw), bytes = studioFollowupCommandBytes(command);
  assert.equal(bytes, studioFollowupCommandBytes(parseStudioFollowupCommand(reordered)));
  assert.deepEqual(JSON.parse(bytes), raw);
  assert.equal(createHash("sha256").update(bytes, "utf8").digest("hex"), crmPayloadDigest(raw));
  assert.equal(studioFollowupCommandDigest(command), crmPayloadDigest(raw));
  assert.equal(studioFollowupCommandBytes(parseStudioFollowupCommand(read().request.command)).includes("qualification"), false);
  const envelope = parseStudioFollowupEnvelope(execute());
  if (envelope.operation === "read") throw new Error("Expected effect envelope");
  const rotated = parseStudioFollowupEnvelope({ ...envelope, operation: "reconcile", request: { ...envelope.request,
    execution: { ...envelope.request.execution, sourceGrantId: randomUUID(), a1: { ...envelope.request.execution.a1, decisionId: randomUUID() } } } });
  assert.equal(studioFollowupCommandBytes(envelope.request.command), studioFollowupCommandBytes(rotated.request.command));
});

test("changed business bytes conflict at one stable semantic effect identity instead of yielding a new effect key", () => {
  const raw = execute(), command = parseStudioFollowupCommand(raw.request.command), changed = structuredClone(raw.request.command);
  changed.qualification.summary = "Changed SYNTHETIC business conclusion";
  const workspaceId = randomUUID(), effect = studioFollowupSemanticEffectKey(workspaceId, command.original.operationId);
  assert.notEqual(studioFollowupCommandDigest(command), studioFollowupCommandDigest(parseStudioFollowupCommand(changed)));
  assert.equal(studioFollowupSemanticEffectKey(workspaceId, changed.original.operationId), effect);
  changed.original.payloadHash = "0".repeat(64);
  assert.notEqual(studioFollowupCommandDigest(command), studioFollowupCommandDigest(parseStudioFollowupCommand(changed)));
  assert.equal(studioFollowupSemanticEffectKey(workspaceId, changed.original.operationId), effect);
  const correlation = studioFollowupStableCorrelationId(workspaceId, command.original.operationId);
  for (const value of [effect, correlation]) assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(effect, correlation);
  assert.equal(studioFollowupStableCorrelationId(workspaceId, command.original.operationId), correlation);
  assert.notEqual(studioFollowupSemanticEffectKey(randomUUID(), command.original.operationId), effect);
  assert.notEqual(studioFollowupSemanticEffectKey(workspaceId, randomUUID()), effect);
  assert.throws(() => studioFollowupSemanticEffectKey("unknown-tenant", command.original.operationId), invalid);
});

test("non-JSON objects, accessors and self references cannot become signed DTOs", () => {
  const value = original(), cyclic = { ...value, self: {} };
  cyclic.self = cyclic;
  assert.throws(() => parseStudioFollowupOriginal(cyclic), invalid);
  assert.throws(() => parseStudioFollowupOriginal(new Date()), invalid);
  assert.throws(() => parseStudioFollowupOriginal(Object.assign(Object.create({ foreign: true }), value)), invalid);
  const accessor = { ...value };
  Object.defineProperty(accessor, "operationId", { enumerable: true, get: () => { throw new Error("Must not evaluate accessor"); } });
  assert.throws(() => parseStudioFollowupOriginal(accessor), invalid);
  assert.throws(() => parseStudioFollowupOriginal({ ...value, [Symbol("hidden")]: true }), invalid);
});
