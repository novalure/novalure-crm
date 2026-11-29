#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  applyCommittedMigrationPlan,
  assertMigrationCommitted,
  assertBookingMigrationRuntimeRole,
  bookingProductionCutoverProfile,
  compatibilityProfileMatchesTarget,
  createMigrationPlanToken,
  createMigrationPlan,
  migrationExecutionProfile,
  isManualCutoverVersion,
  numberCollisions,
  reviewedNumber108Coexistence,
  resolveMigrationLedgerState,
  validateMigrationPlan,
} from "./db-migrate.mjs";
import { configureMigrationNeonTransport, createMigrationPool, resolveMigrationTransport } from "./lib/migration-pool.mjs";

const runner = await readFile(new URL("./db-migrate.mjs", import.meta.url), "utf8");
const workflow = await readFile(
  new URL("../.github/workflows/livegang-e2e.yml", import.meta.url),
  "utf8",
);
const qaManual057Workflow = await readFile(
  new URL("../.github/workflows/qa-manual-057-cutover.yml", import.meta.url),
  "utf8",
);
const [
  webhookExpand,
  webhookCutover,
  mediaExpand,
  mediaContract,
  providerExpand,
  providerCutover,
] = await Promise.all([
  readFile(new URL("../migrations/048_bot_webhook_integrity.sql", import.meta.url), "utf8"),
  readFile(new URL("../migrations/057_bot_webhook_legacy_index_cutover.sql", import.meta.url), "utf8"),
  readFile(new URL("../migrations/051_private_media_access.sql", import.meta.url), "utf8"),
  readFile(new URL("../migrations/062_private_media_contract_cutover.sql", import.meta.url), "utf8"),
  readFile(
    new URL("../migrations/064_notification_provider_and_lead_assignee_integrity.sql", import.meta.url),
    "utf8",
  ),
  readFile(
    new URL("../migrations/065_notification_guard_search_path_hardening.sql", import.meta.url),
    "utf8",
  ),
]);

function migration(version, checksum, overrides = {}) {
  return {
    checksum,
    file: `${version}.sql`,
    manualCutover: false,
    number: Number(version.slice(0, 3)),
    rollback: false,
    version,
    ...overrides,
  };
}

function ledgerRow(version, checksum) {
  return {
    checksum,
    number: Number(version.slice(0, 3)),
    version,
  };
}

const reviewed108 = await Promise.all([
  ["108_knowledge_connected_assistant_quota", "4738538ac4a74bb571b1baf6b5c41583ba77e23d55acdec9489e8979189470aa"],
  ["108_universal_booking", "97c2ce591e021467262e1ed5b54485e985f9cb0004f0df52dd8caf77e6ab6b56"],
].map(async ([version, expected]) => {
  const content = await readFile(new URL(`../migrations/${version}.sql`, import.meta.url), "utf8");
  const digest = createHash("sha256").update(content).digest("hex");
  assert.equal(digest, expected, `Immutable reviewed source hash: ${version}`);
  return migration(version, digest, { content, name: version.slice(4), path: `migrations/${version}.sql`,
    manualCutover: version === "108_universal_booking" });
}));

function reviewed108Fixture() {
  const predecessors = [migration("101_knowledge_center", "sha-101"), migration("106_crm_operational_readers", "sha-106")];
  return {
    quota: reviewed108[0], booking: reviewed108[1],
    migrations: [...predecessors, ...reviewed108],
    ledgerRows: predecessors.map((item) => ledgerRow(item.version, item.checksum)),
  };
}

function temporaryReviewed108Repository() {
  const cwd = mkdtempSync(join(tmpdir(), "novalure-reviewed-108-"));
  mkdirSync(join(cwd, "migrations"));
  for (const item of reviewed108) writeFileSync(join(cwd, item.path), item.content);
  execFileSync("git", ["init", "--quiet"], { cwd });
  execFileSync("git", ["add", ...reviewed108.map((item) => item.path)], { cwd });
  return cwd;
}

test("reviewed canonical 108 files upgrade safely in both existing-ledger orders", () => {
  for (const reversed of [false, true]) {
    const { quota, booking, ledgerRows, migrations: original } = reviewed108Fixture();
    const migrations = reversed ? [...original].reverse() : original;
    const productionLedger = [...ledgerRows, ledgerRow(quota.version, quota.checksum)];
    assert.throws(() => createMigrationPlan({ ledgerRows: productionLedger, migrations, only: booking.version }), /manual cutover/);
    const productionPlan = createMigrationPlan({ allowManualCutover: true, ledgerRows: productionLedger, migrations, only: booking.version });
    assert.deepEqual(productionPlan, [booking]);
    assert.doesNotThrow(() => validateMigrationPlan({ ledgerRows: productionLedger, migrations, plan: productionPlan }));
    assert.deepEqual(createMigrationPlan({ ledgerRows: productionLedger, migrations, only: "" }), [], "Booking remains manual");

    const qaLedger = [...ledgerRows, ledgerRow(booking.version, booking.checksum)];
    const qaPlan = createMigrationPlan({ ledgerRows: qaLedger, migrations, only: "" });
    assert.deepEqual(qaPlan, [quota]);
    assert.doesNotThrow(() => validateMigrationPlan({ ledgerRows: qaLedger, migrations, plan: qaPlan }));
    for (const initial of [productionLedger, qaLedger]) {
      assert.deepEqual(numberCollisions(initial, migrations), [], "Reviewed pair is not a status collision");
      const completed = [...initial, ledgerRow(initial === productionLedger ? booking.version : quota.version,
        initial === productionLedger ? booking.checksum : quota.checksum)];
      const plan = createMigrationPlan({ ledgerRows: completed, migrations, only: "" });
      assert.deepEqual(plan, []);
      assert.doesNotThrow(() => validateMigrationPlan({ ledgerRows: completed, migrations, plan }));
      assert.deepEqual(numberCollisions(completed, migrations), []);
      assert.equal(resolveMigrationLedgerState({ ledgerRows: completed, migrations }).appliedVersions.size, 4);
    }
  }
});

test("reviewed 108 coexistence rejects tampered canonical metadata and source content", () => {
  const { quota, booking, migrations, ledgerRows } = reviewed108Fixture();
  const existing = [...ledgerRows, ledgerRow(quota.version, quota.checksum)];
  for (const change of [
    { version: "108_universal_booking_alias" }, { name: "different_name" },
    { file: "108_booking.sql" }, { path: "migrations/108_booking.sql" },
    { checksum: "0".repeat(64) }, { content: `${booking.content}\n` },
  ]) {
    const changed = { ...booking, ...change };
    const local = migrations.map((item) => item === booking ? changed : item);
    assert.throws(() => validateMigrationPlan({ ledgerRows: existing, migrations: local, plan: [changed] }), /unreviewed number 108/);
    assert.equal(numberCollisions(existing, local).length, 1, "Status must not hide the unreviewed same-number pair");
  }
  assert.throws(() => validateMigrationPlan({ ledgerRows: existing, migrations: migrations.filter((item) => item !== quota), plan: [booking] }),
    /both canonical source files/);
});

test("reviewed 108 coexistence requires both physical canonical files to be unchanged and tracked", () => {
  const { quota, booking, migrations, ledgerRows } = reviewed108Fixture();
  const existing = [...ledgerRows, ledgerRow(quota.version, quota.checksum)];
  for (const damage of ["missing", "changed", "untracked"]) {
    const cwd = temporaryReviewed108Repository();
    try {
      assert.doesNotThrow(() => validateMigrationPlan({ cwd, ledgerRows: existing, migrations, plan: [booking] }));
      if (damage === "missing") rmSync(join(cwd, quota.path));
      if (damage === "changed") writeFileSync(join(cwd, quota.path), `${quota.content}\n`);
      if (damage === "untracked") execFileSync("git", ["rm", "--cached", "--quiet", quota.path], { cwd });
      assert.throws(() => validateMigrationPlan({ cwd, ledgerRows: existing, migrations, plan: [booking] }), /canonical source/);
      assert.equal(numberCollisions(existing, migrations, [], cwd).length, 1);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
});

test("reviewed 108 coexistence rejects unknown ledger names, numeric aliases and missing or wrong checksums", () => {
  const { quota, booking, migrations, ledgerRows } = reviewed108Fixture();
  for (const changed of [
    ledgerRow("108_knowledge_quota_alias", quota.checksum),
    ledgerRow("108", quota.checksum),
    ledgerRow(quota.version, null), ledgerRow(quota.version, ""),
    ledgerRow(quota.version, "0".repeat(64)),
    { ...ledgerRow(quota.version, quota.checksum), name: "wrong_name" },
  ]) {
    const existing = [...ledgerRows, changed];
    assert.throws(() => validateMigrationPlan({ ledgerRows: existing, migrations, plan: [booking] }),
      /unreviewed number 108|Checksum mismatch/);
    assert.equal(numberCollisions(existing, migrations).length, 1);
  }
});

test("reviewed 108 coexistence never permits a third source, ledger row or planned migration", () => {
  const { quota, booking, migrations, ledgerRows } = reviewed108Fixture();
  const third = migration("108_unreviewed_third", quota.checksum);
  const existing = [...ledgerRows, ledgerRow(quota.version, quota.checksum)];
  assert.throws(() => validateMigrationPlan({ ledgerRows: existing, migrations: [...migrations, third], plan: [booking] }), /no third 108/);
  const thirdLedger = [...existing, ledgerRow(third.version, third.checksum)];
  assert.throws(() => validateMigrationPlan({ ledgerRows: thirdLedger, migrations, plan: [booking] }), /unreviewed number 108/);
  assert.equal(numberCollisions(thirdLedger, migrations).length, 2, "Status reports every affected ledger row");
  assert.throws(() => validateMigrationPlan({ ledgerRows, migrations, plan: [third] }), /planned migration is not one of the reviewed/);
  assert.throws(() => validateMigrationPlan({ ledgerRows: existing, migrations: [...migrations, booking], plan: [] }), /no third 108/);
});

test("status collision reporting keeps unrelated unknown numeric collisions visible", () => {
  const local = migration("051_private_media_access", "sha-051");
  assert.deepEqual(numberCollisions([ledgerRow("051_unknown_legacy", "sha-051")], [local]),
    [{ ledger: "051_unknown_legacy", number: 51, codeVersions: [local.version] }]);
});

test("empty-ledger status only announces coexistence after the actual source pair is verified", () => {
  const { migrations, booking } = reviewed108Fixture();
  assert.equal(reviewedNumber108Coexistence({ ledgerRows: [], migrations }), true);
  for (const local of [
    migrations.filter((item) => item !== booking),
    migrations.map((item) => item === booking ? { ...item, checksum: "0".repeat(64) } : item),
    [...migrations, migration("108_unknown_third", booking.checksum)],
  ]) {
    assert.deepEqual(numberCollisions([], local), [], "There are no ledger rows to report as collisions");
    assert.equal(reviewedNumber108Coexistence({ ledgerRows: [], migrations: local }), false,
      "An empty collision list cannot establish a reviewed source pair");
  }
});

test("matching numeric 051/052/053 aliases count their canonical files as applied", () => {
  const migrations = [
    migration("049_property_inventory_tenant_guards", "sha-049"),
    migration("051_private_media_access", "sha-051"),
    migration("052_validate_property_inventory_tenant_guards", "sha-052"),
    migration("053_oauth_state_integrity", "sha-053"),
  ];
  const ledgerRows = [
    ledgerRow("049_property_inventory_tenant_guards", "sha-049"),
    ledgerRow("051", "sha-051"),
    ledgerRow("052", "sha-052"),
    ledgerRow("053", "sha-053"),
  ];

  const state = resolveMigrationLedgerState({ ledgerRows, migrations });
  assert.deepEqual(
    state.aliases.map(({ aliasVersion, migrationVersion }) => ({
      aliasVersion,
      migrationVersion,
    })),
    [
      { aliasVersion: "051", migrationVersion: "051_private_media_access" },
      {
        aliasVersion: "052",
        migrationVersion: "052_validate_property_inventory_tenant_guards",
      },
      { aliasVersion: "053", migrationVersion: "053_oauth_state_integrity" },
    ],
  );
  assert.deepEqual(createMigrationPlan({ ledgerRows, migrations, only: "" }), []);
});

test("numeric aliases fail closed on missing, mismatched, or ambiguous checksums", () => {
  const local = migration("051_private_media_access", "sha-051");

  assert.throws(
    () => resolveMigrationLedgerState({
      ledgerRows: [ledgerRow("051", null)],
      migrations: [local],
    }),
    /Missing checksum for legacy numeric alias 051/,
  );
  assert.throws(
    () => resolveMigrationLedgerState({
      ledgerRows: [ledgerRow("051", "different-sha")],
      migrations: [local],
    }),
    /Checksum mismatch for legacy numeric alias 051/,
  );
  assert.throws(
    () => resolveMigrationLedgerState({
      ledgerRows: [ledgerRow("051", "sha-051")],
      migrations: [
        local,
        migration("051_same_number_and_content", "sha-051"),
      ],
    }),
    /Ambiguous checksum for legacy numeric alias 051/,
  );
});

test("numeric aliases require one unambiguous ledger row and no canonical twin", () => {
  const local = migration("052_validate_property_inventory_tenant_guards", "sha-052");

  assert.throws(
    () => resolveMigrationLedgerState({
      ledgerRows: [ledgerRow("052", "sha-052"), ledgerRow("052", "sha-052")],
      migrations: [local],
    }),
    /expected exactly one ledger row, found 2/,
  );
  assert.throws(
    () => resolveMigrationLedgerState({
      ledgerRows: [
        ledgerRow("052", "sha-052"),
        ledgerRow("052_validate_property_inventory_tenant_guards", "sha-052"),
      ],
      migrations: [local],
    }),
    /Refusing parallel canonical and legacy alias rows for 052/,
  );
  assert.throws(
    () => resolveMigrationLedgerState({
      ledgerRows: [ledgerRow("052", "sha-052"), ledgerRow("052_legacy_name", "sha-052")],
      migrations: [local],
    }),
    /Ambiguous ledger number 052/,
  );
});

test("only exact three-digit aliases are accepted and other number collisions still block", () => {
  const local = migration("051_private_media_access", "sha-051");
  const ledgerRows = [ledgerRow("51", "sha-051")];
  const plan = createMigrationPlan({ ledgerRows, migrations: [local], only: "" });

  assert.deepEqual(plan, [local]);
  assert.throws(
    () => validateMigrationPlan({ ledgerRows, migrations: [local], plan }),
    /number 051 already exists in ledger as 51/,
  );
});

test("canonical checksum drift such as migration 049 cannot be bypassed as an alias", () => {
  const local = migration("049_property_inventory_tenant_guards", "local-sha");

  assert.throws(
    () => createMigrationPlan({
      ledgerRows: [ledgerRow("049_property_inventory_tenant_guards", "ledger-sha")],
      migrations: [local],
      only: "",
    }),
    /Checksum mismatch for 049_property_inventory_tenant_guards/,
  );
});

test("an explicit historical migration is covered by the 041 baseline and cannot rerun", () => {
  const historical = migration("034_property_department", "sha-034");
  const baseline = migration("041_schema_ledger_baseline", "sha-041");
  const ledgerRows = [ledgerRow("041_schema_ledger_baseline", "sha-041")];

  assert.deepEqual(
    createMigrationPlan({
      ledgerRows,
      migrations: [historical, baseline],
      only: "034_property_department",
    }),
    [],
  );
});

test("migration apply accepts only content committed byte-for-byte in HEAD", () => {
  const cwd = mkdtempSync(join(tmpdir(), "novalure-migration-commit-test-"));
  mkdirSync(join(cwd, "migrations"));
  execFileSync("git", ["init", "--quiet"], { cwd });
  execFileSync("git", ["config", "user.name", "Novalure QA"], { cwd });
  execFileSync("git", ["config", "user.email", "qa@example.invalid"], { cwd });

  const path = "migrations/065_example.sql";
  const committedContent = "select 1;\n";
  writeFileSync(join(cwd, path), committedContent);
  execFileSync("git", ["add", path], { cwd });
  execFileSync("git", ["commit", "--quiet", "-m", "baseline"], { cwd });

  const committed = migration("065_example", "unused", { path });
  committed.checksum = createHash("sha256").update(committedContent).digest("hex");
  assert.doesNotThrow(() => assertMigrationCommitted({ cwd, migration: committed }));

  writeFileSync(join(cwd, path), "select 2;\n");
  assert.throws(
    () => assertMigrationCommitted({ cwd, migration: committed }),
    /staged, worktree, or checksum drift/,
  );
  execFileSync("git", ["add", path], { cwd });
  assert.throws(
    () => assertMigrationCommitted({ cwd, migration: committed }),
    /staged, worktree, or checksum drift/,
  );

  const stagedOnlyPath = "migrations/066_staged_only.sql";
  writeFileSync(join(cwd, stagedOnlyPath), "select 3;\n");
  execFileSync("git", ["add", stagedOnlyPath], { cwd });
  const stagedOnly = migration("066_staged_only", "unused", { path: stagedOnlyPath });
  stagedOnly.checksum = createHash("sha256").update("select 3;\n").digest("hex");
  assert.throws(
    () => assertMigrationCommitted({ cwd, migration: stagedOnly }),
    /not committed in HEAD/,
  );
});

test("the entire migration plan is commit-verified before its first write", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "novalure-migration-plan-test-"));
  mkdirSync(join(cwd, "migrations"));
  execFileSync("git", ["init", "--quiet"], { cwd });
  execFileSync("git", ["config", "user.name", "Novalure QA"], { cwd });
  execFileSync("git", ["config", "user.email", "qa@example.invalid"], { cwd });

  const validPath = "migrations/065_valid.sql";
  const invalidPath = "migrations/066_staged_only.sql";
  const validContent = "select 1;\n";
  const invalidContent = "select 2;\n";
  writeFileSync(join(cwd, validPath), validContent);
  execFileSync("git", ["add", validPath], { cwd });
  execFileSync("git", ["commit", "--quiet", "-m", "baseline"], { cwd });
  writeFileSync(join(cwd, invalidPath), invalidContent);
  execFileSync("git", ["add", invalidPath], { cwd });

  const valid = migration("065_valid", createHash("sha256").update(validContent).digest("hex"), {
    path: validPath,
  });
  const invalid = migration(
    "066_staged_only",
    createHash("sha256").update(invalidContent).digest("hex"),
    { path: invalidPath },
  );
  const applied = [];

  await assert.rejects(
    () => applyCommittedMigrationPlan({
      apply: async (item) => applied.push(item.version),
      cwd,
      plan: [valid, invalid],
    }),
    /not committed in HEAD/,
  );
  assert.deepEqual(applied, []);
});

test("migration plan tokens bind commit, connected target, ledger and checksums", () => {
  const input = {
    connectedTarget: {
      branchId: "br-qa-1234",
      databaseName: "neondb",
      projectId: "project-qa-1234",
      roleName: "migration_owner",
      serverVersionNum: 170004,
      target: "test",
    },
    headCommit: "a".repeat(40),
    ledgerRows: [ledgerRow("041_schema_ledger_baseline", "sha-041")],
    plan: [migration("048_bot_webhook_integrity", "sha-048")],
  };
  const token = createMigrationPlanToken(input);

  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(createMigrationPlanToken(input), token);
  assert.notEqual(
    createMigrationPlanToken({ ...input, headCommit: "b".repeat(40) }),
    token,
  );
  assert.notEqual(
    createMigrationPlanToken({
      ...input,
      connectedTarget: { ...input.connectedTarget, branchId: "br-other-1234" },
    }),
    token,
  );
  assert.notEqual(
    createMigrationPlanToken({
      ...input,
      connectedTarget: { ...input.connectedTarget, serverVersionNum: 170005 },
    }),
    token,
  );
  assert.notEqual(
    createMigrationPlanToken({
      ...input,
      ledgerRows: [ledgerRow("041_schema_ledger_baseline", "changed")],
    }),
    token,
  );
  assert.notEqual(
    createMigrationPlanToken({
      ...input,
      plan: [migration("048_bot_webhook_integrity", "changed")],
    }),
    token,
  );
});

const bookingVersions = ["108_universal_booking", "109_booking_setup_communications", "110_account_ui_language_preference",
  "111_booking_public_channels", "112_booking_production_activation", "113_meeting_reminder_admission"];
const bookingActivation = "11111111-2222-4333-8444-555555555555";
const bookingEnvironment = { MIGRATION_TARGET: "prod", BOOKING_PRODUCTION_ENABLED: "1", BOOKING_PRODUCTION_ACTIVATION_ID: bookingActivation };

test("booking production cutover requires explicit bounded scope and independent production activation", () => {
  const input = { enabled: true, command: "dry-run", allowManualCutover: true, target: "prod", env: bookingEnvironment };
  for (const version of bookingVersions) {
    for (const only of [version, `${version}.sql`]) {
      assert.deepEqual(bookingProductionCutoverProfile({ ...input, only }), { mode: "booking-production-cutover-v1", activationId: bookingActivation });
    }
  }
  for (const change of [{ only: "" }, { only: "107_other" }, { only: "114_other" }, { only: "108_wrong_name" },
    { only: "109_booking_setup_communications_rollback" }, { allowManualCutover: false }, { command: "status" },
    { target: "test" }, { env: { ...bookingEnvironment, MIGRATION_TARGET: "test" } },
    { env: { ...bookingEnvironment, BOOKING_PRODUCTION_ENABLED: "0" } },
    { env: { ...bookingEnvironment, BOOKING_PRODUCTION_ACTIVATION_ID: "" } },
    { env: { ...bookingEnvironment, BOOKING_PRODUCTION_ACTIVATION_ID: "not-an-activation" } }]) {
    assert.throws(() => bookingProductionCutoverProfile({ ...input, only: bookingVersions[1], ...change }));
  }
});

test("without the production mode, booking109-113 remain blocked in prod and QA keeps its existing path", () => {
  for (const version of bookingVersions.slice(1)) {
    for (const only of [version, `${version}.sql`]) {
      assert.throws(() => bookingProductionCutoverProfile({ target: "prod", only }), /QA-only without --booking-production-cutover/);
      assert.equal(bookingProductionCutoverProfile({ target: "test", only }), null);
    }
  }
});

test("all booking migrations stay manual and require the exact checksummed predecessor", () => {
  const actualManual = new Set([...runner.match(/const manualCutoverVersions = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([^"]+)"/g)].map(match => match[1]));
  const versions = ["106_crm_operational_readers", ...bookingVersions];
  const migrations = versions.map(version => migration(version, `sha-${version}`, { manualCutover: actualManual.has(version) }));
  for (let index = 1; index < versions.length; index++) {
    assert.equal(actualManual.has(versions[index]), true);
    const ledgerRows = migrations.slice(0, index).map(item => ledgerRow(item.version, item.checksum));
    assert.deepEqual(createMigrationPlan({ ledgerRows, migrations, only: "" }), []);
    assert.throws(() => createMigrationPlan({ ledgerRows, migrations, only: versions[index] }), /Refusing manual cutover/);
    assert.throws(() => createMigrationPlan({ allowManualCutover: true, ledgerRows: ledgerRows.slice(0, -1), migrations, only: versions[index] }), /required predecessor/);
    assert.deepEqual(createMigrationPlan({ allowManualCutover: true, ledgerRows, migrations, only: versions[index] }), [migrations[index]]);
  }
});

test("plan tokens distinguish booking activation, transport, mode and declared runtime role", () => {
  const base = { connectedTarget: { branchId: "br-synthetic", databaseName: "neondb", projectId: "synthetic-project",
    roleName: "migration_owner", serverVersionNum: 170011, target: "prod" }, headCommit: "a".repeat(40), ledgerRows: [], plan: [] };
  const bookingProduction = bookingProductionCutoverProfile({ enabled: true, command: "dry-run", only: bookingVersions[0],
    allowManualCutover: true, target: "prod", env: bookingEnvironment });
  const profile = migrationExecutionProfile({ bookingProduction, hostFingerprint: "host-one", runtimeRole: "novalure_app", transport: "neon-websocket" });
  const token = createMigrationPlanToken({ ...base, executionProfile: profile });
  for (const change of [{ activationId: "22222222-2222-4333-8444-555555555555" }, { transport: "pg" }, { mode: "other" }, { hostFingerprint: "host-two" }, { runtimeRole: "other_runtime" }]) {
    assert.notEqual(createMigrationPlanToken({ ...base, executionProfile: { ...profile, ...change } }), token);
  }
  assert.notEqual(createMigrationPlanToken(base), token);
  assert.equal(migrationExecutionProfile({ compatibility: "qa" }), "qa", "Existing native profiles retain their token representation");
});

test("booking production cutover verifies an existing nonprivileged application runtime role", async () => {
  const ordinary = { rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false };
  const calls = [];
  const client = { query: async query => { calls.push(query); return { rows: [ordinary] }; } };
  await assertBookingMigrationRuntimeRole(client, "novalure_app");
  assert.deepEqual(calls[0].values, ["novalure_app"]);
  await assert.rejects(assertBookingMigrationRuntimeRole(client, ""), /declared normal runtime role/);
  for (const key of ["rolsuper", "rolcreatedb", "rolcreaterole", "rolreplication", "rolbypassrls"]) {
    await assert.rejects(assertBookingMigrationRuntimeRole({ query: async () => ({ rows: [{ ...ordinary, [key]: true }] }) }, "novalure_app"), /without elevated privileges/);
  }
  await assert.rejects(assertBookingMigrationRuntimeRole({ query: async () => ({ rows: [] }) }, "missing"), /existing normal runtime role/);
});

function migrationPoolEnvironment() {
  return { NOVALURE_PRODUCTION_MIGRATION_DATABASE_HOST: "ep-synthetic-production.eu-central-1.aws.neon.tech",
    NOVALURE_PRODUCTION_PROJECT_ID: "synthetic-project", NEON_PROJECT_ID: "synthetic-project", HTTPS_PROXY: "http://proxy.invalid:8080" };
}

test("native migration transport stays default and both drivers reject wrong targets before pool construction", () => {
  const env = migrationPoolEnvironment(), databaseUrl = `postgresql://synthetic_owner@${env.NOVALURE_PRODUCTION_MIGRATION_DATABASE_HOST}/neondb`;
  const constructed = [];
  class NativePool { constructor(options) { constructed.push({ driver: "pg", options }); } }
  class NeonPool { constructor(options) { constructed.push({ driver: "neon-websocket", options }); } }
  let configured = 0;
  const dependencies = { NativePool, NeonPool, configureNeonTransport: () => { configured++; } };
  assert.equal(resolveMigrationTransport({}), "pg");
  createMigrationPool({ databaseUrl, target: "prod", env, options: { query_timeout: 960000 } }, dependencies);
  assert.equal(constructed[0].driver, "pg"); assert.equal(configured, 0);
  assert.equal(constructed[0].options.connectionString, databaseUrl);
  for (const transport of ["pg", "neon-websocket"]) {
    const scoped = { ...env, MIGRATION_TRANSPORT: transport };
    assert.throws(() => createMigrationPool({ databaseUrl: databaseUrl.replace("ep-synthetic-production", "ep-foreign"), target: "prod", env: scoped }, dependencies), /active database host/);
    assert.throws(() => createMigrationPool({ databaseUrl, target: "prod", env: { ...scoped, NEON_PROJECT_ID: "foreign-project" } }, dependencies), /active Neon project/);
  }
  assert.equal(constructed.length, 1); assert.equal(configured, 0);
  assert.throws(() => createMigrationPool({ databaseUrl, target: "prod", env: { ...env, MIGRATION_TRANSPORT: "unexpected" } }, dependencies), /MIGRATION_TRANSPORT/);
  createMigrationPool({ databaseUrl, target: "prod", env: { ...env, MIGRATION_TRANSPORT: "neon-websocket" } }, dependencies);
  assert.equal(constructed.at(-1).driver, "neon-websocket"); assert.equal(configured, 1);
});

test("explicit WebSocket transport enforces WSS, HTTPS proxy and verified default plus system CAs", () => {
  const constructions = [], certificateKinds = [];
  class Socket { constructor(address, protocols, options) { constructions.push({ address, protocols, options }); } }
  class Agent { constructor(proxy) { this.proxy = proxy; } }
  const config = {};
  const dependencies = { WebSocket: Socket, HttpsProxyAgent: Agent, neonConfig: config,
    getCACertificates: kind => { certificateKinds.push(kind); return [`synthetic-${kind}-ca`]; } };
  for (const HTTPS_PROXY of [undefined, "", "ftp://proxy.invalid", "not-a-proxy"]) {
    assert.throws(() => configureMigrationNeonTransport({ HTTPS_PROXY }, dependencies), /requires a valid HTTPS_PROXY/);
  }
  configureMigrationNeonTransport({ HTTPS_PROXY: "http://proxy.invalid:8080" }, dependencies);
  assert.equal(config.useSecureWebSocket, true);
  new config.webSocketConstructor("wss://ep-synthetic.neon.tech/v2", [], { rejectUnauthorized: false, ca: ["untrusted"], agent: "other" });
  assert.deepEqual(certificateKinds, ["default", "system"]);
  const { options } = constructions[0];
  assert.equal(options.rejectUnauthorized, true);
  assert.deepEqual(options.ca, ["synthetic-default-ca", "synthetic-system-ca"]);
  assert(options.agent instanceof Agent);
  assert.equal(options.agent.proxy, "http://proxy.invalid:8080");
});

test("060 and 061 remain manual even when alias handling is active", () => {
  const migrations = [
    migration("060_tenant_rls_pilot_prepare", "sha-060", { manualCutover: true }),
    migration("061_validate_and_activate_tenant_rls_pilot", "sha-061", {
      manualCutover: true,
    }),
  ];

  assert.deepEqual(createMigrationPlan({ ledgerRows: [], migrations, only: "" }), []);
  assert.throws(
    () => createMigrationPlan({
      ledgerRows: [],
      migrations,
      only: "060_tenant_rls_pilot_prepare",
    }),
    /Refusing manual cutover migration 060_tenant_rls_pilot_prepare/,
  );
  assert.deepEqual(
    createMigrationPlan({
      allowManualCutover: true,
      ledgerRows: [],
      migrations,
      only: "060_tenant_rls_pilot_prepare",
    }),
    [migrations[0]],
  );
  assert.throws(
    () => createMigrationPlan({
      allowManualCutover: true,
      ledgerRows: [],
      migrations,
      only: "061_validate_and_activate_tenant_rls_pilot",
    }),
    /required predecessor 060_tenant_rls_pilot_prepare is not checksummed in the ledger/,
  );
  assert.deepEqual(
    createMigrationPlan({
      allowManualCutover: true,
      ledgerRows: [ledgerRow("060_tenant_rls_pilot_prepare", "sha-060")],
      migrations,
      only: "061_validate_and_activate_tenant_rls_pilot",
    }),
    [migrations[1]],
  );
});

test("standard QA includes 094 but never applies pending manual 095 or 096", () => {
  const migrations = [
    migration("094_website_sales_ingestion", "sha-094"),
    migration("095_form_tenant_isolation", "sha-095", { manualCutover: true }),
    migration("096_public_integration_gateway", "sha-096", { manualCutover: true }),
  ];
  assert.deepEqual(
    createMigrationPlan({ ledgerRows: [], migrations, only: "" }),
    [migrations[0]],
  );
  const ledgerRows = [ledgerRow("094_website_sales_ingestion", "sha-094")];
  assert.deepEqual(createMigrationPlan({ ledgerRows, migrations, only: "" }), []);
  assert.throws(
    () => createMigrationPlan({ ledgerRows, migrations, only: "095_form_tenant_isolation" }),
    /Refusing manual cutover migration 095_form_tenant_isolation/,
  );
  assert.deepEqual(
    createMigrationPlan({ allowManualCutover: true, ledgerRows, migrations, only: "095_form_tenant_isolation" }),
    [migrations[1]],
  );
  assert.throws(
    () => createMigrationPlan({
      allowManualCutover: true,
      ledgerRows,
      migrations,
      only: "096_public_integration_gateway",
    }),
    /required predecessor 095_form_tenant_isolation/,
  );
  assert.deepEqual(
    createMigrationPlan({
      allowManualCutover: true,
      ledgerRows: [...ledgerRows, ledgerRow("095_form_tenant_isolation", "sha-095")],
      migrations,
      only: "096_public_integration_gateway",
    }),
    [migrations[2]],
  );
});

test("connected-assistant quota requires the checksummed Knowledge Center predecessor", () => {
  const migrations = [migration("101_knowledge_center", "sha-101"), migration("108_knowledge_connected_assistant_quota", "sha-108")];
  assert.throws(() => createMigrationPlan({ ledgerRows: [], migrations, only: migrations[1].version }), /required predecessor 101_knowledge_center/);
  const ledgerRows = [ledgerRow("101_knowledge_center", "sha-101")];
  assert.deepEqual(createMigrationPlan({ ledgerRows, migrations, only: migrations[1].version }), [migrations[1]]);
  assert.deepEqual(createMigrationPlan({ ledgerRows: [...ledgerRows, ledgerRow(migrations[1].version, "sha-108")], migrations, only: "" }), []);
});

test("customer provisioning stays manual and requires the checksummed assistant quota predecessor", () => {
  const knowledge = migration("101_knowledge_center", "sha-101");
  const quota = migration("108_knowledge_connected_assistant_quota", "sha-108");
  const provisioner = migration("114_customer_workspace_provisioning", "sha-114", { manualCutover: true });
  const migrations = [knowledge, quota, provisioner];
  const ledgerRows = [ledgerRow(knowledge.version, knowledge.checksum), ledgerRow(quota.version, quota.checksum)];
  assert.deepEqual(createMigrationPlan({ ledgerRows, migrations, only: "" }), []);
  assert.throws(() => createMigrationPlan({ ledgerRows, migrations, only: provisioner.version }), /manual cutover/);
  assert.throws(() => createMigrationPlan({ allowManualCutover: true, ledgerRows: [], migrations, only: provisioner.version }), /required predecessor 108_knowledge_connected_assistant_quota/);
  assert.deepEqual(createMigrationPlan({ allowManualCutover: true, ledgerRows, migrations, only: provisioner.version }), [provisioner]);
});

test("quota 108 permits the 107 gap and coexists with the independent account-language migration", () => {
  const knowledge = migration("101_knowledge_center", "sha-101");
  const language = migration("107_account_ui_language_preference", "sha-language-107");
  const quota = migration("108_knowledge_connected_assistant_quota", "sha-quota-108");
  const knowledgeLedger = [ledgerRow(knowledge.version, knowledge.checksum)];

  for (const { migrations, ledgerRows, expected } of [
    { migrations: [knowledge, quota], ledgerRows: knowledgeLedger, expected: [quota] },
    { migrations: [knowledge, language, quota], ledgerRows: knowledgeLedger, expected: [language, quota] },
    { migrations: [knowledge, language, quota], ledgerRows: [...knowledgeLedger, ledgerRow(language.version, language.checksum)], expected: [quota] },
  ]) {
    const plan = createMigrationPlan({ ledgerRows, migrations, only: "" });
    assert.deepEqual(plan, expected);
    assert.doesNotThrow(() => validateMigrationPlan({ ledgerRows, migrations, plan }));
    const explicitPlan = createMigrationPlan({ ledgerRows, migrations, only: quota.version });
    assert.deepEqual(explicitPlan, [quota]);
    assert.doesNotThrow(() => validateMigrationPlan({ ledgerRows, migrations, plan: explicitPlan }));
  }
});

test("legacy-breaking release contracts are isolated from automatic expand migrations", () => {
  assert.doesNotMatch(webhookExpand, /drop index if exists bot_channel_webhooks_workspace_message_uidx/);
  assert.match(webhookCutover, /drop index if exists bot_channel_webhooks_workspace_message_uidx/);

  assert.doesNotMatch(mediaExpand, /set public_token = null/);
  assert.doesNotMatch(mediaExpand, /set url = '\/api\/media\/files\/' \|\| id::text/);
  assert.doesNotMatch(mediaExpand, /media_assets_public_token_cleartext_check/);
  assert.match(mediaContract, /set public_token = null/);
  assert.match(mediaContract, /media_assets_public_token_cleartext_check/);
  assert.match(mediaContract, /legacy public token has no durable share/);

  assert.doesNotMatch(providerExpand, /create trigger google_notification_job_target_guard/);
  assert.doesNotMatch(providerExpand, /leads_qualifying_requires_assignee_check/);
  assert.match(providerCutover, /create trigger google_notification_job_target_guard/);
  assert.match(providerCutover, /create trigger teams_notification_job_target_guard/);
  assert.match(providerCutover, /leads_qualifying_requires_assignee_check[\s\S]*not valid/i);
});

test("Website Sales schema requires explicit cutovers and the checksummed 202 predecessor", () => {
  const versions = ['202_website_sales_ireland', '203_website_sales_machine', '204_website_sales_studio'];
  const migrations = versions.map(version => migration(version, 'sha-' + version, { manualCutover: isManualCutoverVersion(version) }));
  const baseline = [ledgerRow('041_schema_ledger_baseline', 'baseline')];
  assert.ok(migrations.every(item => item.manualCutover));
  assert.deepEqual(createMigrationPlan({ ledgerRows: baseline, migrations, only: '' }), []);
  for (const item of migrations) {
    assert.throws(() => createMigrationPlan({ ledgerRows: baseline, migrations, only: item.version }), /Refusing manual cutover/);
  }
  assert.deepEqual(createMigrationPlan({ allowManualCutover: true, ledgerRows: baseline, migrations, only: versions[0] }), [migrations[0]]);
  for (const item of migrations.slice(1)) {
    assert.throws(() => createMigrationPlan({ allowManualCutover: true, ledgerRows: baseline, migrations, only: item.version }), /required predecessor 202_website_sales_ireland/);
    const ledgerRows = [...baseline, ledgerRow(versions[0], migrations[0].checksum)];
    assert.deepEqual(createMigrationPlan({ allowManualCutover: true, ledgerRows, migrations, only: item.version }), [item]);
  }
});

test("Website Sales family cutovers cannot run automatically or bypass their checksummed predecessor chain", () => {
  const versions = ['202_website_sales_ireland', '203_website_sales_machine', '204_website_sales_studio',
    '205_website_sales_lifecycle', '206_website_sales_operations', '207_website_sales_conversations',
    '208_website_sales_enablement', '209_website_sales_commerce', '210_website_sales_advisory'];
  const migrations = versions.map(version => migration(version, 'sha-' + version, { manualCutover: isManualCutoverVersion(version) }));
  const baseline = [ledgerRow('041_schema_ledger_baseline', 'baseline')];
  assert.deepEqual(createMigrationPlan({ ledgerRows: baseline, migrations, only: '' }), []);
  for (let index = 3; index < migrations.length; index++) {
    const item = migrations[index];
    const predecessors = migrations.slice(0, index).map(row => ledgerRow(row.version, row.checksum));
    assert.throws(() => createMigrationPlan({ ledgerRows: [...baseline, ...predecessors], migrations, only: item.version }), /Refusing manual cutover/);
    assert.throws(() => createMigrationPlan({ allowManualCutover: true, ledgerRows: baseline, migrations, only: item.version }), /required predecessor/);
    const corrupt = predecessors.map((row, position) => position === predecessors.length - 1 ? { ...row, checksum: 'wrong-checksum' } : row);
    assert.throws(() => createMigrationPlan({ allowManualCutover: true, ledgerRows: [...baseline, ...corrupt], migrations, only: item.version }), /checksum/i);
    assert.deepEqual(createMigrationPlan({ allowManualCutover: true, ledgerRows: [...baseline, ...predecessors], migrations, only: item.version }), [item]);
  }
});

test("Studio Production selects only explicit 100 on 096; default plans cannot activate Preview or calendar migrations", () => {
  const actualManual=new Set([...runner.match(/const manualCutoverVersions = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([^"]+)"/g)].map(match=>match[1]));
  const versions=["097_studio_sales_calendar_bridge","098_studio_enquiry_handoff","099_studio_enquiry_public_launch","100_studio_enquiry_production"];
  const predecessors=["094_website_sales_ingestion","095_form_tenant_isolation","096_public_integration_gateway"];
  const migrations=[...predecessors.map(version=>migration(version,"sha-"+version,{manualCutover:actualManual.has(version)})),
    ...versions.map(version=>migration(version,"sha-"+version,{manualCutover:actualManual.has(version)}))];
  const ledgerRows=[ledgerRow("041_schema_ledger_baseline","baseline"),...predecessors.map(version=>ledgerRow(version,"sha-"+version))];
  assert.deepEqual(createMigrationPlan({ledgerRows,migrations,only:""}),[]);
  assert.throws(()=>createMigrationPlan({ledgerRows,migrations,only:versions[3]}),/Refusing manual cutover/);
  assert.deepEqual(createMigrationPlan({allowManualCutover:true,ledgerRows,migrations,only:versions[3]}),[migrations.at(-1)]);
  assert.throws(()=>createMigrationPlan({allowManualCutover:true,ledgerRows:ledgerRows.slice(0,-1),migrations,only:versions[3]}),/required predecessor 096_public_integration_gateway/);
});

test("explicit automatic migrations require their checksummed predecessors", () => {
  const migrations = [
    migration("049_property_inventory_tenant_guards", "sha-049"),
    migration("050_durable_job_leasing", "sha-050"),
    migration("052_validate_property_inventory_tenant_guards", "sha-052"),
    migration("053_oauth_state_integrity", "sha-053"),
    migration("064_notification_provider_and_lead_assignee_integrity", "sha-064"),
    migration("065_notification_guard_search_path_hardening", "sha-065", {
      manualCutover: true,
    }),
    migration("066_oauth_state_workspace_user_guard", "sha-066"),
    migration("090_property_media_delete_runtime", "sha-090"),
    migration("091_production_runtime_forced_rls_cutover", "sha-091", {
      manualCutover: true,
    }),
    migration("092_crm_production_machine_identity", "sha-092", {
      manualCutover: true,
    }),
  ];

  assert.throws(
    () => createMigrationPlan({
      ledgerRows: [],
      migrations,
      only: "052_validate_property_inventory_tenant_guards",
    }),
    /required predecessor 049_property_inventory_tenant_guards/,
  );
  assert.throws(
    () => createMigrationPlan({
      ledgerRows: [],
      migrations,
      only: "064_notification_provider_and_lead_assignee_integrity",
    }),
    /required predecessor 050_durable_job_leasing/,
  );
  assert.deepEqual(
    createMigrationPlan({
      ledgerRows: [
        ledgerRow("049_property_inventory_tenant_guards", "sha-049"),
        ledgerRow("050_durable_job_leasing", "sha-050"),
      ],
      migrations,
      only: "052_validate_property_inventory_tenant_guards",
    }),
    [migrations[2]],
  );
  assert.throws(
    () => createMigrationPlan({
      allowManualCutover: true,
      ledgerRows: [ledgerRow("050_durable_job_leasing", "sha-050")],
      migrations,
      only: "065_notification_guard_search_path_hardening",
    }),
    /required predecessor 064_notification_provider_and_lead_assignee_integrity/,
  );
  assert.throws(
    () => createMigrationPlan({
      ledgerRows: [],
      migrations,
      only: "066_oauth_state_workspace_user_guard",
    }),
    /required predecessor 053_oauth_state_integrity/,
  );
  assert.throws(
    () => createMigrationPlan({
      allowManualCutover: true,
      ledgerRows: [ledgerRow("090_property_media_delete_runtime", "sha-090")],
      migrations,
      only: "092_crm_production_machine_identity",
    }),
    /required predecessor 091_production_runtime_forced_rls_cutover/,
  );
  assert.deepEqual(
    createMigrationPlan({
      allowManualCutover: true,
      ledgerRows: [
        ledgerRow("090_property_media_delete_runtime", "sha-090"),
        ledgerRow("091_production_runtime_forced_rls_cutover", "sha-091"),
      ],
      migrations,
      only: "092_crm_production_machine_identity",
    }),
    [migrations.at(-1)],
  );
  assert.throws(
    () => resolveMigrationLedgerState({
      ledgerRows: [ledgerRow("052_validate_property_inventory_tenant_guards", "sha-052")],
      migrations,
    }),
    /Invalid migration ledger: 052_validate_property_inventory_tenant_guards is applied without required predecessor 049_property_inventory_tenant_guards/,
  );
});

test("automatic migration plans exclude every release cutover phase", () => {
  assert.match(runner, /manualCutoverVersions = new Set\(\[/);
  assert.match(runner, /"057_bot_webhook_legacy_index_cutover"/);
  assert.match(runner, /"060_tenant_rls_pilot_prepare"/);
  assert.match(runner, /"061_validate_and_activate_tenant_rls_pilot"/);
  assert.match(runner, /"062_private_media_contract_cutover"/);
  assert.match(runner, /"065_notification_guard_search_path_hardening"/);
  assert.match(runner, /"091_production_runtime_forced_rls_cutover"/);
  assert.match(runner, /"092_crm_production_machine_identity"/);
  assert.match(runner, /"095_form_tenant_isolation"/);
  assert.match(runner, /"096_public_integration_gateway"/);
  assert.match(runner, /if \(migration\.manualCutover\) return false/);
});

test("a manual cutover requires a single explicit version and opt-in flag", () => {
  assert.match(runner, /--allow-manual-cutover requires one explicit --only=<version>/);
  assert.match(runner, /migration\.manualCutover && !allowManualCutover/);
  assert.match(runner, /Refusing manual cutover migration/);
  assert.match(runner, /never included automatically/);
});

test("compatibility profiles bind production only to prod and QA or rehearsal only to test", () => {
  assert.equal(compatibilityProfileMatchesTarget("", "test"), true);
  assert.equal(compatibilityProfileMatchesTarget("production", "prod"), true);
  assert.equal(compatibilityProfileMatchesTarget("production", "test"), false);
  assert.equal(compatibilityProfileMatchesTarget("qa", "test"), true);
  assert.equal(compatibilityProfileMatchesTarget("rehearsal", "test"), true);
  assert.equal(compatibilityProfileMatchesTarget("qa", "prod"), false);
  assert.equal(compatibilityProfileMatchesTarget("rehearsal", "prod"), false);
  assert.equal(compatibilityProfileMatchesTarget("unexpected", "test"), false);
});

test("QA migration CI previews before apply and keeps manual tenant cutovers excluded", () => {
  const previewIndex = workflow.indexOf("node scripts/db-migrate.mjs dry-run");
  const applyIndex = workflow.indexOf("node scripts/db-migrate.mjs up");
  assert.ok(previewIndex > 0, "QA CI must contain a read-only migration preview");
  assert.ok(applyIndex > previewIndex, "QA CI must preview the checksummed plan before applying it");
  assert.match(workflow, /dry-run --plan-token-file="\$MIGRATION_PLAN_TOKEN_FILE"/);
  assert.match(workflow, /up --plan-token-file="\$MIGRATION_PLAN_TOKEN_FILE"/);
  assert.match(runner, /pg_try_advisory_lock/);
  assert.match(runner, /set lock_timeout = '5s'/);
  assert.match(runner, /set statement_timeout = '14min'/);
  assert.match(runner, /set transaction_timeout = '15min'/);
  assert.match(runner, /connectionTimeoutMillis:\s*10_000/);
  assert.match(runner, /migrationClientTimeoutMs = 960_000/);
  assert.match(runner, /idle_in_transaction_session_timeout:\s*60_000/);
  assert.match(runner, /set search_path = public/);
  assert.match(runner, /set local search_path = public/);
  assert.match(runner, /public\.novalure_schema_migrations/);
  assert.match(runner, /O_NOFOLLOW/);
  assert.match(runner, /pathStat\.isFile\(\)/);
  assert.doesNotMatch(runner, /unlinkSync/);
  assert.match(runner, /up requires --plan-token-file/);
  const automaticSteps = workflow.slice(workflow.indexOf("Preview checksummed QA migration plan"), workflow.indexOf("Preview explicit form isolation QA cutover"));
  assert.doesNotMatch(automaticSteps, /--allow-manual-cutover/);
  assert.match(workflow, /Preview explicit form isolation QA cutover[\s\S]*dry-run --only=095_form_tenant_isolation --allow-manual-cutover[\s\S]*Apply explicit form isolation QA cutover[\s\S]*up --only=095_form_tenant_isolation --allow-manual-cutover/);
  assert.match(workflow, /Preview explicit external integration gateway QA cutover[\s\S]*dry-run --only=096_public_integration_gateway --allow-manual-cutover[\s\S]*Apply explicit external integration gateway QA cutover[\s\S]*up --only=096_public_integration_gateway --allow-manual-cutover/);
  assert.match(workflow, /Apply explicit external integration gateway QA cutover[\s\S]*Verify gateway runtime binding and retired lookup identity[\s\S]*qa-bind-public-form-lookup\.mjs/);
  assert.match(workflow, /Verify final cleanup preserves canonical Growth seeds[\s\S]*Revoke and verify retired lookup identity after Candidate cleanup[\s\S]*qa-revoke-public-form-lookup\.mjs/);
  assert.ok(
    workflow.indexOf("up --only=095_form_tenant_isolation")
      < workflow.indexOf("dry-run --only=096_public_integration_gateway"),
    "QA CI must apply 095 before previewing 096",
  );
});

test("the dedicated QA 057 cutover is explicit, isolated, and checksummed", () => {
  assert.match(qaManual057Workflow, /confirm_057_cutover/);
  assert.match(qaManual057Workflow, /APPLY_057_QA/);
  assert.match(qaManual057Workflow, /environment: novalure-qa/);
  assert.match(qaManual057Workflow, /MIGRATION_TARGET: test/);
  assert.match(qaManual057Workflow, /dry-run --only=057_bot_webhook_legacy_index_cutover --allow-manual-cutover/);
  assert.match(qaManual057Workflow, /up --only=057_bot_webhook_legacy_index_cutover --allow-manual-cutover/);
  assert.doesNotMatch(qaManual057Workflow, /MIGRATION_TARGET: prod/);
});

test("QA secrets are step-scoped behind install and all third-party actions are SHA pinned", () => {
  const qaJob = workflow.slice(workflow.indexOf("  qa-e2e:"));
  const jobEnv = qaJob.match(/\n    env:\n([\s\S]*?)\n    steps:/)?.[1] ?? "";
  assert.doesNotMatch(jobEnv, /secrets\./);
  assert.match(qaJob, /environment: \$\{\{ inputs\.qa_profile == 'isolated-candidate' && 'novalure-qa-candidate' \|\| 'novalure-qa' \}\}/);
  assert.ok(
    qaJob.indexOf("Install dependencies from lockfile") < qaJob.indexOf("secrets.NOVALURE_QA_DATABASE_URL"),
    "QA secrets must not be exposed to checkout, setup, or npm lifecycle scripts",
  );

  const actionReferences = [...workflow.matchAll(/uses:\s+([^\s#]+)/g)].map((match) => match[1]);
  assert.ok(actionReferences.length >= 7);
  for (const reference of actionReferences) {
    assert.match(reference, /@[0-9a-f]{40}$/, `${reference} must use a full commit SHA`);
  }
});
