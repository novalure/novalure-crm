#!/usr/bin/env node
import { createHash, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { assertPackage4MigrationSources } from "./lib/shared-learning-package4-migration.mjs";
import { pathToFileURL } from "node:url";
import {
  assertConnectedDatabaseTarget,
  assertDatabaseTarget,
} from "./lib/infra-targets.mjs";
import { applyNeon061Compatibility } from "./lib/neon-061-compat.mjs";
import { applyMedia062Compatibility } from "./lib/media-062-compat.mjs";
import { applyCrm080Compatibility } from "./lib/crm-080-compat.mjs";
import { assertSharedBehaviorMigrationSources } from "./lib/shared-behavior-migration-contract.mjs";
import { createMigrationPool, resolveMigrationTransport } from "./lib/migration-pool.mjs";

const targetEnvFiles = Object.freeze({
  prod: ".env.production.local",
  test: ".env.local",
});

const baselineVersion = "041_schema_ledger_baseline";
const baselineNumber = 41;
const ledgerTable = "public.novalure_schema_migrations";
const lockKey = 941041;
const guardQueryTimeoutMs = 15_000;
const migrationClientTimeoutMs = 960_000;
// These independently shipped migrations already have immutable canonical ledger
// identities. This exception covers only their reviewed, unchanged source files.
const reviewedNumber108Checksums = new Map([
  ["108_knowledge_connected_assistant_quota", "4738538ac4a74bb571b1baf6b5c41583ba77e23d55acdec9489e8979189470aa"],
  ["108_universal_booking", "97c2ce591e021467262e1ed5b54485e985f9cb0004f0df52dd8caf77e6ab6b56"],
]);
const manualCutoverVersions = new Set([
  "214_regular_secretariat_booking_caller",
  "202_website_sales_ireland",
  "203_website_sales_machine",
  "204_website_sales_studio",
  "205_website_sales_lifecycle",
  "206_website_sales_operations",
  "207_website_sales_conversations",
  "208_website_sales_enablement",
  "209_website_sales_commerce",
  "210_website_sales_advisory",
  "212_mailbox_verified_microsoft_identity",
  "213_mailbox_contact_review",
  "057_bot_webhook_legacy_index_cutover",
  "060_tenant_rls_pilot_prepare",
  "061_validate_and_activate_tenant_rls_pilot",
  "062_private_media_contract_cutover",
  "065_notification_guard_search_path_hardening",
  "091_production_runtime_forced_rls_cutover",
  "092_crm_production_machine_identity",
  "093_crm_machine_internal_context",
  "095_form_tenant_isolation",
  "096_public_integration_gateway",
  "097_studio_sales_calendar_bridge",
  "098_studio_enquiry_handoff",
  "099_studio_enquiry_public_launch",
  "100_studio_enquiry_production",
  "115_shared_behavior_foundation",
  "116_shared_behavior_package2",
  "117_shared_behavior_package3",
  "118_shared_behavior_personal_runtime",
  "120_shared_behavior_package4",
  "108_universal_booking",
  "109_booking_setup_communications",
  "110_account_ui_language_preference",
  "111_booking_public_channels",
  "112_booking_production_activation",
  "113_meeting_reminder_admission",
  "114_customer_workspace_provisioning",
]);
const migrationDependencies = new Map([
  ["214_regular_secretariat_booking_caller", "111_booking_public_channels"],
  ["203_website_sales_machine", "202_website_sales_ireland"],
  ["204_website_sales_studio", "202_website_sales_ireland"],
  ["205_website_sales_lifecycle", ["203_website_sales_machine", "204_website_sales_studio"]],
  ["206_website_sales_operations", "205_website_sales_lifecycle"],
  ["207_website_sales_conversations", "206_website_sales_operations"],
  ["208_website_sales_enablement", "207_website_sales_conversations"],
  ["209_website_sales_commerce", "208_website_sales_enablement"],
  ["210_website_sales_advisory", "209_website_sales_commerce"],
  ["213_mailbox_contact_review", "212_mailbox_verified_microsoft_identity"],
  ["052_validate_property_inventory_tenant_guards", "049_property_inventory_tenant_guards"],
  ["057_bot_webhook_legacy_index_cutover", "048_bot_webhook_integrity"],
  ["061_validate_and_activate_tenant_rls_pilot", "060_tenant_rls_pilot_prepare"],
  ["062_private_media_contract_cutover", "051_private_media_access"],
  ["064_notification_provider_and_lead_assignee_integrity", "050_durable_job_leasing"],
  ["065_notification_guard_search_path_hardening", "064_notification_provider_and_lead_assignee_integrity"],
  ["066_oauth_state_workspace_user_guard", "053_oauth_state_integrity"],
  ["091_production_runtime_forced_rls_cutover", "090_property_media_delete_runtime"],
  ["092_crm_production_machine_identity", "091_production_runtime_forced_rls_cutover"],
  ["093_crm_machine_internal_context", "092_crm_production_machine_identity"],
  ["095_form_tenant_isolation", "094_website_sales_ingestion"],
  ["096_public_integration_gateway", "095_form_tenant_isolation"],
  ["097_studio_sales_calendar_bridge", "096_public_integration_gateway"],
  ["098_studio_enquiry_handoff", "097_studio_sales_calendar_bridge"],
  ["099_studio_enquiry_public_launch", "098_studio_enquiry_handoff"],
  ["100_studio_enquiry_production", "096_public_integration_gateway"],
  ["115_shared_behavior_foundation", "114_customer_workspace_provisioning"],
  ["116_shared_behavior_package2", "115_shared_behavior_foundation"],
  ["117_shared_behavior_package3", "116_shared_behavior_package2"],
  ["118_shared_behavior_personal_runtime", "117_shared_behavior_package3"],
  ["120_shared_behavior_package4", "119_shared_behavior_revocable_operation"],
  ["108_knowledge_connected_assistant_quota", "101_knowledge_center"],
  ["108_universal_booking", "106_crm_operational_readers"],
  ["109_booking_setup_communications", "108_universal_booking"],
  ["110_account_ui_language_preference", "109_booking_setup_communications"],
  ["111_booking_public_channels", "110_account_ui_language_preference"],
  ["112_booking_production_activation", "111_booking_public_channels"],
  ["113_meeting_reminder_admission", "112_booking_production_activation"],
  ["114_customer_workspace_provisioning", "108_knowledge_connected_assistant_quota"],
]);
const mailPredecessorDigests = new Map([
  ["167_crm_partner_cooperation", "ceb4c8924613a212a1d47f05f083e2482ebfa2e16a30294da7779a2e92a36963"],
  ["170_crm_personal_mailbox", "1cf5a164c6bcac6330b1839db01a9d5e53d75744c30fff819506cb274eb7624a"],
  ["182_personal_mailbox_sync", "fb69d00ea24df4eea3cf9bcc2e023deac8219d73fedd68c83bc63fd0bc531786"],
  ["212_mailbox_verified_microsoft_identity", "d1bdb3c4cc3a286366d0adcb846f2158fb2e62a3ce7f025622ba731044b38cf7"],
  ["213_mailbox_contact_review", "adec62fefd88336bd34c8dc697d5d812ea8bb5340b6b74145e54a8c3e7f4e4ec"],
]);
const mailDependencies = new Map([
  ["212_mailbox_verified_microsoft_identity", ["170_crm_personal_mailbox", "182_personal_mailbox_sync"]],
  ["213_mailbox_contact_review", ["167_crm_partner_cooperation", "170_crm_personal_mailbox", "182_personal_mailbox_sync", "212_mailbox_verified_microsoft_identity"]],
]);
const renamedMailVersions = new Map([
  ["212_mailbox_verified_microsoft_identity", "190_mailbox_verified_microsoft_identity"],
  ["213_mailbox_contact_review", "192_mailbox_contact_review"],
]);
const validCommands = new Set(["status", "dry-run", "up"]);
const validNeon061Profiles = new Set(["production", "qa", "rehearsal"]);
const validMedia062Profiles = new Set(["production", "rehearsal"]);
const validCrm080Profiles = new Set(["production", "rehearsal"]);
const bookingCutoverVersions = new Set([
  "108_universal_booking", "109_booking_setup_communications", "110_account_ui_language_preference",
  "111_booking_public_channels", "112_booking_production_activation", "113_meeting_reminder_admission",
]);

export function bookingProductionCutoverProfile({ enabled = false, command, only, allowManualCutover, target, env = process.env }) {
  const version = String(only || "").replace(/\.sql$/, "");
  if (!enabled) {
    if (target === "prod" && bookingCutoverVersions.has(version) && version !== "108_universal_booking") {
      throw new Error("Package 5 Auftrag 2 migrations are QA-only without --booking-production-cutover; booking production migrations require the explicit cutover mode.");
    }
    return null;
  }
  if (!["dry-run", "up"].includes(command) || !allowManualCutover || !bookingCutoverVersions.has(version)) {
    throw new Error("--booking-production-cutover requires dry-run or up, one explicit --only in 108-113, and --allow-manual-cutover.");
  }
  if (target !== "prod" || env.MIGRATION_TARGET !== "prod" || env.BOOKING_PRODUCTION_ENABLED !== "1") {
    throw new Error("--booking-production-cutover requires MIGRATION_TARGET=prod and BOOKING_PRODUCTION_ENABLED=1.");
  }
  const activationId = env.BOOKING_PRODUCTION_ACTIVATION_ID?.trim() || "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(activationId)) {
    throw new Error("--booking-production-cutover requires a valid BOOKING_PRODUCTION_ACTIVATION_ID.");
  }
  return Object.freeze({ mode: "booking-production-cutover-v1", activationId });
}

export function migrationExecutionProfile({ bookingProduction = null, compatibility = null, hostFingerprint, runtimeRole, transport = "pg" }) {
  if (bookingProduction) return { ...bookingProduction, hostFingerprint, runtimeRole, transport };
  return transport === "pg" ? compatibility : { compatibility, transport };
}

export async function assertBookingMigrationRuntimeRole(client, runtimeRole) {
  if (!runtimeRole || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(runtimeRole)) {
    throw new Error("Booking production cutover requires the declared normal runtime role.");
  }
  const result = await client.query({ query_timeout: guardQueryTimeoutMs,
    text: "select rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls from pg_roles where rolname=$1",
    values: [runtimeRole] });
  const role = result.rows[0];
  if (!role || role.rolcanlogin !== true || ["rolsuper", "rolcreatedb", "rolcreaterole", "rolreplication", "rolbypassrls"].some(key => role[key] !== false)) {
    throw new Error("Booking production cutover requires an existing normal runtime role without elevated privileges.");
  }
}

export function compatibilityProfileMatchesTarget(profile, target) {
  if (!profile) return true;
  if (profile === "production") return target === "prod";
  if (profile === "qa" || profile === "rehearsal") return target === "test";
  return false;
}

function fail(message) {
  console.error(`[ERROR] ${message}`);
  process.exit(1);
}

function loadEnvFile(path) {
  if (!existsSync(path)) return;

  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const index = line.indexOf("=");
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    value = value.replace(/^['"]|['"]$/g, "");
    if (!process.env[key]) process.env[key] = value;
  }
}

function cleanDatabaseUrl(value) {
  if (!value) return "";

  const trimmed = value.trim().replace(/^['"]|['"]$/g, "");
  const prefixedUrl = trimmed.match(/^[A-Z0-9_]+=((?:postgres|postgresql):\/\/.+)$/i);

  return prefixedUrl?.[1] ?? trimmed;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args.find((arg) => !arg.startsWith("--"));
  const onlyArg = args.find((arg) => arg.startsWith("--only="));
  const planTokenFileArg = args.find((arg) => arg.startsWith("--plan-token-file="));
  const neon061ProfileArg = args.find((arg) => arg.startsWith("--neon-061-profile="));
  const media062ProfileArg = args.find((arg) => arg.startsWith("--media-062-profile="));
  const crm080ProfileArg = args.find((arg) => arg.startsWith("--crm-080-profile="));
  const allowManualCutover = args.includes("--allow-manual-cutover");
  const bookingProductionCutover = args.includes("--booking-production-cutover");

  if (!command || !validCommands.has(command)) {
    fail(`Command required: ${[...validCommands].join("|")}`);
  }

  if (allowManualCutover && args.filter(arg => arg.startsWith("--only=")).length !== 1) {
    fail("--allow-manual-cutover requires one explicit --only=<version>");
  }
  if (command === "up" && !planTokenFileArg) {
    fail("up requires --plan-token-file=<absolute path> produced by a prior dry-run");
  }
  if (command === "status" && planTokenFileArg) {
    fail("--plan-token-file is valid only for dry-run or up");
  }
  const neon061Profile = neon061ProfileArg
    ? neon061ProfileArg.slice("--neon-061-profile=".length).trim()
    : "";
  if (neon061Profile && !validNeon061Profiles.has(neon061Profile)) {
    fail(`--neon-061-profile must be one of: ${[...validNeon061Profiles].join("|")}`);
  }
  if (
    neon061Profile &&
    (!allowManualCutover || !onlyArg || !onlyArg.includes("061_validate_and_activate_tenant_rls_pilot"))
  ) {
    fail("--neon-061-profile requires the explicit 061 --only target and --allow-manual-cutover");
  }
  const media062Profile = media062ProfileArg
    ? media062ProfileArg.slice("--media-062-profile=".length).trim()
    : "";
  if (media062Profile && !validMedia062Profiles.has(media062Profile)) {
    fail(`--media-062-profile must be one of: ${[...validMedia062Profiles].join("|")}`);
  }
  if (
    media062Profile &&
    (!allowManualCutover || !onlyArg || !onlyArg.includes("062_private_media_contract_cutover"))
  ) {
    fail("--media-062-profile requires the explicit 062 --only target and --allow-manual-cutover");
  }
  if (media062Profile && neon061Profile) fail("Select only one compatibility execution profile.");
  const crm080Profile = crm080ProfileArg
    ? crm080ProfileArg.slice("--crm-080-profile=".length).trim()
    : "";
  if (crm080Profile && !validCrm080Profiles.has(crm080Profile)) {
    fail(`--crm-080-profile must be one of: ${[...validCrm080Profiles].join("|")}`);
  }
  if (crm080Profile && (!onlyArg || onlyArg.slice("--only=".length).trim() !== "080_crm_command_safety")) {
    fail("--crm-080-profile requires the explicit 080 --only target");
  }
  if ([crm080Profile, media062Profile, neon061Profile].filter(Boolean).length > 1) fail("Select only one compatibility execution profile.");

  return {
    allowManualCutover,
    bookingProductionCutover,
    command,
    crm080Profile,
    media062Profile,
    neon061Profile,
    only: onlyArg ? onlyArg.slice("--only=".length).trim() : "",
    planTokenFile: planTokenFileArg
      ? planTokenFileArg.slice("--plan-token-file=".length).trim()
      : "",
  };
}

function resolvePlanTokenFile(path) {
  if (!path || !isAbsolute(path)) {
    throw new Error("Migration plan token file must use an absolute path outside the repository.");
  }
  const normalized = resolve(path);
  const repositoryRelative = relative(process.cwd(), normalized);
  if (
    repositoryRelative === "" ||
    (repositoryRelative !== ".." && !repositoryRelative.startsWith(`..${sep}`))
  ) {
    throw new Error("Migration plan token file must be outside the repository.");
  }
  return normalized;
}

function resolveTarget() {
  const targetName = process.env.MIGRATION_TARGET;
  if (!targetName || !(targetName in targetEnvFiles)) {
    fail("MIGRATION_TARGET must be explicitly set to 'test' or 'prod'");
  }

  loadEnvFile(join(process.cwd(), targetEnvFiles[targetName]));

  const databaseUrl =
    cleanDatabaseUrl(process.env.MIGRATION_DATABASE_URL);

  if (!databaseUrl) fail("MIGRATION_DATABASE_URL is missing");

  let verifiedTarget;
  try {
    verifiedTarget = assertDatabaseTarget({
      connectionMode: "direct",
      databaseUrl,
      purpose: "schema migration",
      target: targetName,
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : "Database target verification failed");
  }

  const hostFingerprint = createHash("sha256")
    .update(verifiedTarget.host)
    .digest("hex")
    .slice(0, 16);
  console.log(`Active DB host fingerprint: sha256:${hostFingerprint}`);
  console.log(`Active target: ${targetName}`);
  console.log("Active project identity verified");

  return { databaseUrl, hostFingerprint, name: targetName };
}

function normalizeSqlContent(content) {
  return content.replace(/\r\n/g, "\n");
}

function checksum(content) {
  return createHash("sha256").update(normalizeSqlContent(content)).digest("hex");
}

function assertMigrationFileTracked(gitPath) {
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", gitPath], { stdio: "ignore" });
  } catch {
    fail(`Refusing migration file that is not tracked by git: ${gitPath}`);
  }
}

function readGitObjectHash(cwd, revision) {
  return execFileSync("git", ["rev-parse", revision], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

export function assertMigrationCommitted({ cwd = process.cwd(), migration }) {
  let headHash;
  try {
    headHash = readGitObjectHash(cwd, `HEAD:${migration.path}`);
  } catch {
    throw new Error(`Refusing migration that is not committed in HEAD: ${migration.path}`);
  }

  let indexHash;
  try {
    indexHash = readGitObjectHash(cwd, `:${migration.path}`);
  } catch {
    throw new Error(`Refusing migration missing from the git index: ${migration.path}`);
  }

  const worktreeHash = execFileSync("git", ["hash-object", migration.path], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const headContent = execFileSync("git", ["show", `HEAD:${migration.path}`], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const headChecksum = checksum(headContent);

  if (indexHash !== headHash || worktreeHash !== headHash || headChecksum !== migration.checksum) {
    throw new Error(
      `Refusing migration with staged, worktree, or checksum drift from HEAD: ${migration.path}`,
    );
  }
}

export function assertMigrationPlanCommitted({ cwd = process.cwd(), plan }) {
  for (const migration of plan) assertMigrationCommitted({ cwd, migration });
}

export function assertRepositoryCommitted({ cwd = process.cwd() } = {}) {
  const status = execFileSync(
    "git",
    ["status", "--porcelain=v1", "--untracked-files=all"],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  if (status.trim()) {
    throw new Error("Refusing migration from a dirty repository; use a reviewed clean commit.");
  }
  return readGitObjectHash(cwd, "HEAD");
}

export async function applyCommittedMigrationPlan({ apply, cwd = process.cwd(), plan }) {
  assertMigrationPlanCommitted({ cwd, plan });
  for (const migration of plan) await apply(migration);
}

export function createMigrationPlanToken({ connectedTarget, executionProfile = null, headCommit, ledgerRows, plan }) {
  const payload = {
    connectedTarget: {
      branchId: connectedTarget.branchId,
      databaseName: connectedTarget.databaseName,
      projectId: connectedTarget.projectId,
      roleName: connectedTarget.roleName,
      serverVersionNum: connectedTarget.serverVersionNum,
      target: connectedTarget.target,
    },
    format: "novalure-migration-plan-v1",
    executionProfile,
    headCommit,
    ledger: ledgerRows
      .map((row) => ({ checksum: row.checksum ?? null, version: row.version }))
      .sort((left, right) => left.version.localeCompare(right.version)),
    plan: plan.map((migration) => ({
      checksum: migration.checksum,
      version: migration.version,
    })),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function writeMigrationPlanToken(path, token) {
  const targetPath = resolvePlanTokenFile(path);
  writeFileSync(targetPath, `${token}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
}

function consumeMigrationPlanToken(path, expectedToken) {
  const targetPath = resolvePlanTokenFile(path);
  const pathStat = lstatSync(targetPath);
  if (!pathStat.isFile() || pathStat.size < 64 || pathStat.size > 128) {
    throw new Error("Migration plan token path must be a small regular file.");
  }
  const descriptor = openSync(
    targetPath,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  );
  let suppliedToken = "";
  try {
    const descriptorStat = fstatSync(descriptor);
    if (
      !descriptorStat.isFile() ||
      descriptorStat.dev !== pathStat.dev ||
      descriptorStat.ino !== pathStat.ino ||
      descriptorStat.size < 64 ||
      descriptorStat.size > 128
    ) {
      throw new Error("Migration plan token file changed before it could be verified.");
    }
    const buffer = Buffer.alloc(129);
    const bytesRead = readSync(descriptor, buffer, 0, buffer.length, 0);
    if (bytesRead > 128) {
      throw new Error("Migration plan token file is larger than allowed.");
    }
    suppliedToken = buffer.subarray(0, bytesRead).toString("utf8").trim();
  } finally {
    closeSync(descriptor);
  }
  if (!/^[a-f0-9]{64}$/.test(suppliedToken)) {
    throw new Error("Migration plan token is missing or malformed.");
  }
  if (!timingSafeEqual(Buffer.from(suppliedToken, "hex"), Buffer.from(expectedToken, "hex"))) {
    throw new Error("Migration plan token does not match the current commit, target, ledger, or plan.");
  }
}

export function isManualCutoverVersion(version) { return manualCutoverVersions.has(version); }

function readMigrations() {
  const migrationsDir = join(process.cwd(), "migrations");
  if (readdirSync(migrationsDir).includes("120_shared_behavior_package4.sql")) assertPackage4MigrationSources(process.cwd());
  if (readdirSync(migrationsDir).some(file => /^11[5-8]_shared_behavior_/.test(file)))
    assertSharedBehaviorMigrationSources({ cwd: process.cwd() });

  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => {
      const match = file.match(/^(\d{3})_(.+)\.sql$/);
      if (!match) fail(`Invalid migration filename: ${file}`);

      const version = file.replace(/\.sql$/, "");
      const content = readFileSync(join(migrationsDir, file), "utf8");
      const gitPath = `migrations/${file}`;
      assertMigrationFileTracked(gitPath);

      return {
        content,
        checksum: checksum(content),
        file,
        manualCutover: isManualCutoverVersion(version),
        name: match[2],
        number: Number(match[1]),
        path: gitPath,
        rollback: version.endsWith("_rollback"),
        version,
      };
    })
    .sort((left, right) => left.number - right.number || left.file.localeCompare(right.file));
}

async function ledgerExists(client) {
  const result = await client.query({
    query_timeout: guardQueryTimeoutMs,
    text: `
    select to_regclass($1) as "tableName"
  `,
    values: [ledgerTable],
  });
  return Boolean(result.rows[0]?.tableName);
}

async function readLedger(client) {
  if (!(await ledgerExists(client))) return { exists: false, rows: [] };

  const result = await client.query({
    query_timeout: guardQueryTimeoutMs,
    text: `
    select version, name, checksum, applied_at as "appliedAt"
    from public.novalure_schema_migrations
    order by version asc
  `,
  });

  return {
    exists: true,
    rows: result.rows.map((row) => ({
      appliedAt: row.appliedAt,
      checksum: row.checksum,
      name: row.name,
      number: Number(String(row.version).slice(0, 3)),
      version: row.version,
    })),
  };
}

export function resolveMigrationLedgerState({ ledgerRows, migrations }) {
  const runnable = migrations.filter((migration) => !migration.rollback);
  const migrationsByNumber = new Map();
  const appliedVersions = new Set();
  const aliases = [];

  for (const migration of runnable) {
    if (!migrationsByNumber.has(migration.number)) migrationsByNumber.set(migration.number, []);
    migrationsByNumber.get(migration.number).push(migration);

    const canonicalRows = ledgerRows.filter((row) => row.version === migration.version);
    if (canonicalRows.length > 1) {
      throw new Error(`Ambiguous canonical ledger rows for ${migration.version}`);
    }

    const canonicalRow = canonicalRows[0];
    if (!canonicalRow) continue;
    if (canonicalRow.checksum && canonicalRow.checksum !== migration.checksum) {
      throw new Error(
        `Checksum mismatch for ${migration.version}: ledger ${canonicalRow.checksum}, file ${migration.checksum}`,
      );
    }
    appliedVersions.add(migration.version);
  }

  for (const [number, candidates] of migrationsByNumber) {
    const aliasVersion = String(number).padStart(3, "0");
    const numericAliasRows = ledgerRows.filter(
      (row) => /^\d{3}$/.test(String(row.version)) && row.version === aliasVersion,
    );
    if (!numericAliasRows.length) continue;
    if (numericAliasRows.length !== 1) {
      throw new Error(
        `Ambiguous legacy numeric alias ${aliasVersion}: expected exactly one ledger row, found ${numericAliasRows.length}`,
      );
    }

    const parallelCanonicalRows = ledgerRows.filter((row) =>
      candidates.some((migration) => migration.version === row.version),
    );
    if (parallelCanonicalRows.length) {
      throw new Error(
        `Refusing parallel canonical and legacy alias rows for ${aliasVersion}: ${parallelCanonicalRows.map((row) => row.version).join(", ")}`,
      );
    }

    const sameNumberRows = ledgerRows.filter((row) => row.number === number);
    if (sameNumberRows.length !== 1) {
      throw new Error(
        `Ambiguous ledger number ${aliasVersion}: legacy alias exists alongside ${sameNumberRows.filter((row) => row.version !== aliasVersion).map((row) => row.version).join(", ") || "another ledger row"}`,
      );
    }

    const aliasRow = numericAliasRows[0];
    if (!aliasRow.checksum) {
      throw new Error(`Missing checksum for legacy numeric alias ${aliasVersion}`);
    }

    const checksumMatches = candidates.filter(
      (migration) => migration.checksum === aliasRow.checksum,
    );
    if (!checksumMatches.length) {
      throw new Error(
        `Checksum mismatch for legacy numeric alias ${aliasVersion}: ledger ${aliasRow.checksum} does not match a local migration with that number`,
      );
    }
    if (checksumMatches.length !== 1) {
      throw new Error(
        `Ambiguous checksum for legacy numeric alias ${aliasVersion}: matches ${checksumMatches.map((migration) => migration.version).join(", ")}`,
      );
    }

    const migration = checksumMatches[0];
    appliedVersions.add(migration.version);
    aliases.push({
      aliasVersion,
      checksum: aliasRow.checksum,
      migrationVersion: migration.version,
    });
  }

  for (const [version, dependency] of migrationDependencies) {
    const requiredVersions = Array.isArray(dependency) ? dependency : [dependency];
    for (const requiredVersion of requiredVersions) {
      if (appliedVersions.has(version) && !appliedVersions.has(requiredVersion)) {
        throw new Error(
          `Invalid migration ledger: ${version} is applied without required predecessor ${requiredVersion}`,
        );
      }
    }
  }

  return { aliases, appliedVersions };
}

function checkedMigrationLedgerState(args) {
  try {
    return resolveMigrationLedgerState(args);
  } catch (error) {
    fail(error instanceof Error ? error.message : "Migration ledger verification failed");
  }
}

function hasNumber108Coexistence(ledgerRows, migrations) {
  return new Set([...ledgerRows, ...migrations.filter((migration) => !migration.rollback)]
    .filter((entry) => entry.number === 108).map((entry) => entry.version)).size > 1;
}

function assertReviewedNumber108Coexistence({ ledgerRows, migrations, cwd }) {
  const candidates = migrations.filter((migration) => !migration.rollback && migration.number === 108);
  const refuse = (reason) => {
    throw new Error(`Refusing unreviewed number 108 coexistence: ${reason}`);
  };
  if (candidates.length !== 2 || new Set(candidates.map((candidate) => candidate.version)).size !== 2) {
    refuse("both canonical source files, and no third 108 migration, are required");
  }
  for (const candidate of candidates) {
    const expected = reviewedNumber108Checksums.get(candidate.version);
    const file = `${candidate.version}.sql`;
    const path = `migrations/${file}`;
    if (!expected || candidate.checksum !== expected || candidate.file !== file || candidate.path !== path ||
        candidate.name !== candidate.version.slice(4)) {
      refuse(`unexpected canonical name, checksum, or path for ${candidate.version}`);
    }
    try {
      const sourcePath = join(cwd, path);
      if (!lstatSync(sourcePath).isFile()) refuse(`canonical source is not a regular file: ${path}`);
      const content = readFileSync(sourcePath, "utf8");
      if (createHash("sha256").update(content).digest("hex") !== expected || candidate.content !== content) {
        refuse(`canonical source checksum drift: ${path}`);
      }
      execFileSync("git", ["ls-files", "--error-unmatch", path], { cwd, stdio: "ignore" });
    } catch (error) {
      refuse(`canonical source must exist, match its reviewed hash, and be git tracked: ${path} (${error.message})`);
    }
  }
  for (const row of ledgerRows.filter((entry) => entry.number === 108)) {
    const expected = reviewedNumber108Checksums.get(row.version);
    if (!expected || row.checksum !== expected || (row.name != null && row.name !== row.version.slice(4))) {
      refuse(`unexpected canonical ledger name or missing/mismatched checksum for ${row.version}`);
    }
  }
}

export function reviewedNumber108Coexistence({ ledgerRows, migrations, cwd = process.cwd() }) {
  if (!hasNumber108Coexistence(ledgerRows, migrations)) return false;
  try {
    assertReviewedNumber108Coexistence({ ledgerRows, migrations, cwd });
    return true;
  } catch {
    return false;
  }
}

export function numberCollisions(ledgerRows, migrations, aliases = [], cwd = process.cwd()) {
  const migrationsByNumber = new Map();
  const verifiedAliasVersions = new Set(aliases.map((alias) => alias.aliasVersion));
  const unreviewed108 = hasNumber108Coexistence(ledgerRows, migrations) &&
    !reviewedNumber108Coexistence({ ledgerRows, migrations, cwd });
  for (const migration of migrations) {
    if (migration.rollback) continue;
    if (!migrationsByNumber.has(migration.number)) migrationsByNumber.set(migration.number, []);
    migrationsByNumber.get(migration.number).push(migration.version);
  }

  return ledgerRows.flatMap((row) => {
    const codeVersions = migrationsByNumber.get(row.number) ?? [];
    if (row.number === 108 && unreviewed108) {
      return [{ ledger: row.version, number: row.number, codeVersions }];
    }
    if (
      !codeVersions.length ||
      codeVersions.includes(row.version) ||
      verifiedAliasVersions.has(row.version)
    ) return [];
    return [{ ledger: row.version, number: row.number, codeVersions }];
  });
}

function assertMailSource({ version, migrations, cwd, context }) {
  const expected = mailPredecessorDigests.get(version);
  if (!expected) throw new Error(`Refusing ${context}: unpinned mail source ${version}`);
  const candidates = migrations.filter((migration) => migration.version === version && !migration.rollback);
  const source = candidates[0];
  const file = `${version}.sql`;
  const path = `migrations/${file}`;
  if (candidates.length !== 1 || source.file !== file || source.path !== path ||
      source.name !== version.slice(4) || source.checksum !== expected ||
      typeof source.content !== "string" || checksum(source.content) !== expected) {
    throw new Error(`Refusing ${context}: required source ${version} is missing or unverifiable`);
  }
  try {
    const directory = join(cwd, "migrations");
    const sourcePath = join(directory, file);
    if (!lstatSync(directory).isDirectory() || !lstatSync(sourcePath).isFile() ||
        checksum(readFileSync(sourcePath, "utf8")) !== expected) throw new Error("source mismatch");
  } catch {
    throw new Error(`Refusing ${context}: required source ${version} is missing or unverifiable`);
  }
}

function assertMailSourceAndLedger({ version, ledgerRows, migrations, cwd, context }) {
  assertMailSource({ version, migrations, cwd, context });
  const expected = mailPredecessorDigests.get(version);
  const rows = ledgerRows.filter((row) => String(row.version).slice(0, 3) === version.slice(0, 3));
  if (rows.length !== 1 || ![version, version.slice(0, 3)].includes(rows[0].version) ||
      typeof rows[0].checksum !== "string" || !/^[a-f0-9]{64}$/.test(rows[0].checksum) || rows[0].checksum !== expected) {
    throw new Error(`Refusing ${context}: ${version} has no exact checksummed ledger identity`);
  }
}

function assertMailLineage({ ledgerRows, migrations, plan, cwd }) {
  // Do not let a NULL checksum turn an applied new mail version into an
  // apparently successful empty plan, even if its source is missing.
  const selected = new Map(plan.map((item) => [item.version, item]));
  for (const version of renamedMailVersions.keys()) {
    if (ledgerRows.some((row) => row.version === version || row.version === version.slice(0, 3))) {
      assertMailSourceAndLedger({ version, ledgerRows, migrations, cwd, context: `applied migration ${version}` });
      if (!selected.has(version)) selected.set(version, migrations.find((item) => item.version === version));
    }
  }
  for (const planned of selected.values()) {
    const oldVersion = renamedMailVersions.get(planned.version);
    if (oldVersion) {
      const historical = ledgerRows.filter((row) => row.version === oldVersion || row.version === oldVersion.slice(0, 3));
      if (historical.length) {
        throw new Error(`Refusing migration ${planned.version}: historical mail identity or numeric alias ${oldVersion} requires reconciliation before a rename`);
      }
      assertMailSource({ version: planned.version, migrations, cwd, context: `migration ${planned.version}` });
      const expected = mailPredecessorDigests.get(planned.version);
      if (planned.file !== `${planned.version}.sql` || planned.path !== `migrations/${planned.version}.sql` ||
          planned.name !== planned.version.slice(4) || planned.checksum !== expected ||
          typeof planned.content !== "string" || checksum(planned.content) !== expected) {
        throw new Error(`Refusing migration ${planned.version}: planned source differs from the pinned source`);
      }
    }
    for (const predecessor of mailDependencies.get(planned.version) ?? []) {
      assertMailSourceAndLedger({ version: predecessor, ledgerRows, migrations, cwd, context: `migration ${planned.version}` });
    }
  }
}

export function createMigrationPlan({ allowManualCutover, ledgerRows, migrations, only, cwd = process.cwd() }) {
  const { appliedVersions } = resolveMigrationLedgerState({ ledgerRows, migrations });
  const hasBaseline = appliedVersions.has(baselineVersion);
  const runnable = migrations.filter((migration) => !migration.rollback);

  if (only) {
    const migration = runnable.find((candidate) => candidate.version === only || candidate.file === only);
    if (!migration) throw new Error(`--only migration not found: ${only}`);
    if (hasBaseline && migration.number < baselineNumber) return [];
    if (migration.manualCutover && !allowManualCutover) {
      throw new Error(
        `Refusing manual cutover migration ${migration.version}: repeat with both --only and --allow-manual-cutover after its documented gates pass`,
      );
    }
    const dependency = migrationDependencies.get(migration.version);
    const requiredMigrations = Array.isArray(dependency) ? dependency : dependency ? [dependency] : [];
    for (const requiredMigration of requiredMigrations) if (!appliedVersions.has(requiredMigration)) {
      throw new Error(
        `Refusing migration ${migration.version}: required predecessor ${requiredMigration} is not checksummed in the ledger`,
      );
    }
    const plan = appliedVersions.has(migration.version) ? [] : [migration];
    assertMailLineage({ ledgerRows, migrations, plan, cwd });
    return plan;
  }

  const plan = runnable.filter((migration) => {
    // Standard QA up/dry-run never selects manual cutovers, including 095.
    // Migration 095 requires its separate --only and --allow-manual-cutover plan.
    if (migration.manualCutover) return false;
    if (appliedVersions.has(migration.version)) return false;
    if (hasBaseline && migration.number < baselineNumber) return false;
    if (!hasBaseline && migration.number < baselineNumber) return false;
    return true;
  });
  assertMailLineage({ ledgerRows, migrations, plan, cwd });
  return plan;
}

function plannedMigrations(args) {
  try {
    return createMigrationPlan(args);
  } catch (error) {
    fail(error instanceof Error ? error.message : "Migration plan verification failed");
  }
}

export function validateMigrationPlan({ ledgerRows, migrations, plan, cwd = process.cwd() }) {
  resolveMigrationLedgerState({ ledgerRows, migrations });
  assertMailLineage({ ledgerRows, migrations, plan, cwd });
  const reviewed108 = hasNumber108Coexistence(ledgerRows, [...migrations, ...plan]);
  if (reviewed108) {
    assertReviewedNumber108Coexistence({ ledgerRows, migrations, cwd });
    if (plan.some((migration) => migration.number === 108 && !migrations.includes(migration))) {
      throw new Error("Refusing unreviewed number 108 coexistence: planned migration is not one of the reviewed local files");
    }
  }

  for (const migration of plan) {
    const conflictingRows = ledgerRows.filter(
      (row) => row.number === migration.number && row.version !== migration.version,
    );
    if (conflictingRows.length && !(migration.number === 108 && reviewed108)) {
      throw new Error(
        `Refusing migration ${migration.version}: number ${String(migration.number).padStart(3, "0")} already exists in ledger as ${conflictingRows.map((row) => row.version).join(", ")}`,
      );
    }
  }
}

function assertChecksumSafety(args) {
  try {
    validateMigrationPlan(args);
  } catch (error) {
    fail(error instanceof Error ? error.message : "Migration checksum verification failed");
  }
}

function printStatus({ ledger, migrations, plan }) {
  const { aliases, appliedVersions } = checkedMigrationLedgerState({
    ledgerRows: ledger.rows,
    migrations,
  });
  const hasBaseline = appliedVersions.has(baselineVersion);
  const collisions = numberCollisions(ledger.rows, migrations, aliases);
  const legacyWithoutChecksum = ledger.rows.filter((row) => !row.checksum);

  console.log(`Ledger table: ${ledger.exists ? "present" : "missing"}`);
  console.log(`Baseline ${baselineVersion}: ${hasBaseline ? "present" : "missing"}`);
  console.log(`Migration files: ${migrations.length}`);
  console.log(`Ledger rows: ${ledger.rows.length}`);
  console.log(`Legacy ledger rows without checksum: ${legacyWithoutChecksum.length}`);
  if (reviewedNumber108Coexistence({ ledgerRows: ledger.rows, migrations })) {
    console.log("Reviewed canonical number 108 coexistence: 108_knowledge_connected_assistant_quota + 108_universal_booking (exact source and ledger checksums verified)");
  }

  console.log("Verified legacy numeric aliases:");
  if (!aliases.length) {
    console.log("  - none");
  } else {
    for (const alias of aliases) {
      console.log(`  - ${alias.aliasVersion} -> ${alias.migrationVersion} ${alias.checksum}`);
    }
  }

  if (collisions.length) {
    console.log("Number collisions / ledger-only legacy rows:");
    for (const collision of collisions) {
      console.log(
        `  - ${String(collision.number).padStart(3, "0")}: ledger=${collision.ledger}; code=${collision.codeVersions.join(", ")}`,
      );
    }
  }

  if (legacyWithoutChecksum.length) {
    console.log("Legacy rows without checksum, tolerated but not treated as verified file checksums:");
    for (const row of legacyWithoutChecksum) {
      console.log(`  - ${row.version}`);
    }
  }

  console.log("Planned migrations:");
  if (!plan.length) {
    console.log("  - none");
  } else {
    for (const migration of plan) {
      console.log(`  - ${migration.version} ${migration.checksum} ${migration.path}`);
    }
  }

  const pendingManualCutovers = migrations.filter(
    (migration) => migration.manualCutover && !appliedVersions.has(migration.version),
  );
  console.log("Pending manual cutover migrations (never included automatically):");
  if (!pendingManualCutovers.length) {
    console.log("  - none");
  } else {
    for (const migration of pendingManualCutovers) {
      console.log(`  - ${migration.version} ${migration.checksum} ${migration.path}`);
    }
  }

  if (hasBaseline) {
    const covered = migrations.filter(
      (migration) =>
        !migration.rollback &&
        migration.number < baselineNumber &&
        !appliedVersions.has(migration.version),
    ).length;
    console.log(`Historical migrations covered by baseline, not ledgered individually: ${covered}`);
  }
}

async function applyMigration(client, migration, context = {}) {
  console.log(`Applying ${migration.path}`);
  await client.query("begin");
  try {
    await client.query("set local search_path = public");
    if (migration.version === "080_crm_command_safety" && context.crm080Profile) {
      await applyCrm080Compatibility({
        client,
        executionContext: { headCommit: context.headCommit, planDigest: context.planToken },
        executionProfile: context.crm080Profile,
        sql: migration.content,
        target: {
          branchId: context.connectedTarget.branchId,
          databaseName: context.connectedTarget.databaseName,
          projectId: context.connectedTarget.projectId,
          runtimeRole: context.runtimeRole,
        },
      });
    } else if (migration.version === "062_private_media_contract_cutover" && context.media062Profile) {
      await applyMedia062Compatibility({
        client,
        executionContext: { headCommit: context.headCommit, planDigest: context.planToken },
        executionProfile: context.media062Profile,
        sql: migration.content,
        target: {
          branchId: context.connectedTarget.branchId,
          databaseName: context.connectedTarget.databaseName,
          projectId: context.connectedTarget.projectId,
          runtimeRole: context.runtimeRole,
        },
      });
    } else if (
      migration.version === "061_validate_and_activate_tenant_rls_pilot" &&
      context.neon061Profile
    ) {
      await applyNeon061Compatibility({
        client,
        executionContext: {
          headCommit: context.headCommit,
          planDigest: context.planToken,
        },
        executionProfile: context.neon061Profile,
        sql: migration.content,
        target: {
          branchId: context.connectedTarget.branchId,
          databaseName: context.connectedTarget.databaseName,
          projectId: context.connectedTarget.projectId,
          runtimeRole: context.runtimeRole,
        },
      });
    } else {
      await client.query({ query_timeout: migrationClientTimeoutMs, text: migration.content });
    }
    await client.query(
      `
      insert into public.novalure_schema_migrations (version, name, checksum)
      values ($1, $2, $3)
    `,
      [migration.version, migration.name, migration.checksum],
    );
    await client.query("commit");
    console.log(`Applied ${migration.path}`);
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

async function main() {
  const { allowManualCutover, bookingProductionCutover, command, crm080Profile, media062Profile, neon061Profile, only, planTokenFile } = parseArgs(process.argv);
  const target = resolveTarget();
  const bookingProduction = bookingProductionCutoverProfile({ enabled: bookingProductionCutover, command,
    only, allowManualCutover, target: target.name });
  const transport = resolveMigrationTransport();
  const migrations = readMigrations();
  let headCommit = readGitObjectHash(process.cwd(), "HEAD");
  if (command === "dry-run" || command === "up") {
    headCommit = assertRepositoryCommitted();
    assertMigrationPlanCommitted({
      plan: migrations.filter((migration) => !migration.rollback),
    });
  }
  const pool = createMigrationPool({ databaseUrl: target.databaseUrl, target: target.name, options: {
    connectionTimeoutMillis: 10_000,
    idle_in_transaction_session_timeout: 60_000,
    query_timeout: migrationClientTimeoutMs,
  } });
  const client = await pool.connect();

  try {
    const connectedTarget = await assertConnectedDatabaseTarget({
      client,
      connectionMode: "direct",
      minimumServerVersionNum: 170000,
      purpose: "schema migration",
      target: target.name,
    });
    console.log("Connected database fingerprint verified");
    if (![neon061Profile, media062Profile, crm080Profile]
      .every((profile) => compatibilityProfileMatchesTarget(profile, target.name))) {
      throw new Error("The selected compatibility execution profile does not match MIGRATION_TARGET.");
    }
    const runtimeRole = process.env[
      target.name === "prod"
        ? "NOVALURE_PRODUCTION_DATABASE_ROLE"
        : "NOVALURE_QA_DATABASE_ROLE"
    ];
    if ((neon061Profile || media062Profile || crm080Profile) && !runtimeRole) {
      throw new Error("The selected compatibility execution profile requires the declared runtime role.");
    }
    if (bookingProduction) await assertBookingMigrationRuntimeRole(client, runtimeRole);
    await client.query({
      query_timeout: guardQueryTimeoutMs,
      text: "set search_path = public",
    });
    const searchPath = await client.query({
      query_timeout: guardQueryTimeoutMs,
      text: `select
         current_setting('search_path') as "searchPath",
         current_schema() as "currentSchema"`,
    });
    if (
      searchPath.rows[0]?.searchPath !== "public" ||
      searchPath.rows[0]?.currentSchema !== "public"
    ) {
      throw new Error("Schema migration search_path verification failed.");
    }

    let hasLock = false;
    if (command === "up") {
      await client.query({ query_timeout: guardQueryTimeoutMs, text: "set lock_timeout = '5s'" });
      await client.query({ query_timeout: guardQueryTimeoutMs, text: "set statement_timeout = '14min'" });
      await client.query({ query_timeout: guardQueryTimeoutMs, text: "set transaction_timeout = '15min'" });
      const lock = await client.query({
        query_timeout: guardQueryTimeoutMs,
        text: 'select pg_try_advisory_lock($1) as "acquired"',
        values: [lockKey],
      });
      if (lock.rows[0]?.acquired !== true) {
        throw new Error("Another schema migration holds the advisory lock; no change was made.");
      }
      hasLock = true;
    }

    const ledger = await readLedger(client);
    const plan = plannedMigrations({ allowManualCutover, ledgerRows: ledger.rows, migrations, only });
    assertChecksumSafety({ ledgerRows: ledger.rows, migrations, plan });
    const planToken = createMigrationPlanToken({
      connectedTarget,
      executionProfile: migrationExecutionProfile({ bookingProduction, hostFingerprint: target.hostFingerprint, runtimeRole, transport,
        compatibility: neon061Profile || (media062Profile ? `media-062:${media062Profile}` : null) || (crm080Profile ? `crm-080:${crm080Profile}` : null) }),
      headCommit,
      ledgerRows: ledger.rows,
      plan,
    });

    try {
      if (command === "status" || command === "dry-run") {
        printStatus({ ledger, migrations, plan });
        if (command === "dry-run") {
          if (planTokenFile) writeMigrationPlanToken(planTokenFile, planToken);
          console.log(`Migration plan token: sha256:${planToken}`);
          console.log("Dry run only: no migration executed.");
        }
        process.exitCode = 0;
      } else {
        consumeMigrationPlanToken(planTokenFile, planToken);
        if (!plan.length) {
          console.log("No pending migrations.");
        } else {
          await applyCommittedMigrationPlan({
            apply: (migration) => applyMigration(client, migration, {
              connectedTarget,
              crm080Profile,
              headCommit,
              media062Profile,
              neon061Profile,
              planToken,
              runtimeRole,
            }),
            plan,
          });
        }

        const nextLedger = await readLedger(client);
        const nextPlan = plannedMigrations({ ledgerRows: nextLedger.rows, migrations, only: "" });
        printStatus({ ledger: nextLedger, migrations, plan: nextPlan });
      }
    } finally {
      if (hasLock) {
        await client.query({
          query_timeout: guardQueryTimeoutMs,
          text: "select pg_advisory_unlock($1)",
          values: [lockKey],
        });
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
