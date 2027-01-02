import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function json(path) {
  return JSON.parse(await readFile(new URL(path, root), "utf8"));
}

test("Production source reconciliation manifest is exact and provenance-safe", async () => {
  const manifest = await json("config/u1-c03-production-source-manifest.json");
  assert.equal(manifest.productionDeployment.id, "dpl_ESYdRFQruH4CcsMnmrnBhZ5vQqah");
  assert.equal(manifest.productionDeployment.gitSha, null);
  assert.equal(manifest.productionOnlyCount, 43);
  assert.equal(manifest.productionOnly.length, 43);
  assert.equal(new Set(manifest.productionOnly.map(({ path }) => path)).size, 43);
  assert.equal(new Set(manifest.productionOnly.map(({ fileId }) => fileId)).size, 43);
  assert.equal(manifest.sourceRecovery.status, "COMPLETE");
  assert.equal(manifest.sourceRecovery.packageSha256, "973587963a98cee1e9e6133f3c23814304553fd67ac60352d4aad3c87fe210f4");
  assert.equal(manifest.sourceRecovery.filesVerified, 43);
});

test("environment manifest separates expected names from unverified remote parity", async () => {
  const manifest = await json("config/vercel-environment-manifest.json");
  const required = manifest.runtimeRequired.map(({ name }) => name);
  const runtimeForbidden = manifest.runtimeForbidden.map(({ name }) => name);
  assert.deepEqual(required, [...required].sort());
  assert.deepEqual(runtimeForbidden, [...runtimeForbidden].sort());
  assert.equal(new Set(required).size, required.length);
  assert.equal(new Set(runtimeForbidden).size, runtimeForbidden.length);
  assert.equal(required.some(name => runtimeForbidden.includes(name)), false);
  assert.deepEqual(runtimeForbidden, ["CRM_PUBLIC_FORM_LOOKUP_DATABASE_URL"]);
  assert.deepEqual(manifest.runtimeForbidden[0].targets, ["preview", "production"]);
  assert.equal(manifest.valueInspection, "FORBIDDEN");
  assert.equal(manifest.remoteComparison.valuesRead, false);
  assert.equal(manifest.remoteComparison.status, "PARTIAL");
  for (const name of manifest.forbiddenInProduction) {
    assert.ok(
      manifest.previewOnlyOrTestOnly.includes(name) || name === "NOVALURE_BOT_ALLOW_UNSIGNED_WEBHOOKS",
      `${name} must be explicitly classified`,
    );
  }

  const classified = new Set([
    ...manifest.runtimeRequired.map(({ name }) => name),
    ...manifest.runtimeForbidden.map(({ name }) => name),
    ...manifest.runtimeConditional.flatMap(({ names }) => names),
    ...manifest.databaseAliases.pooledAccepted,
    ...manifest.databaseAliases.unpooledAccepted,
    ...manifest.platformProvided,
    ...manifest.ciBuildFallbacks,
    ...manifest.buildGenerated,
    ...manifest.previewOnlyOrTestOnly,
    ...manifest.forbiddenInProduction,
  ]);
  const sourceFiles = (await readdir(new URL("src/", root), { recursive: true }))
    .filter(path => /\.(?:ts|tsx)$/.test(path));
  sourceFiles.push("next.config.ts");
  const directReferences = new Set();
  for (const path of sourceFiles) {
    const source = await readFile(new URL(path === "next.config.ts" ? path : `src/${path}`, root), "utf8");
    for (const match of source.matchAll(/process\.env(?:\.([A-Z0-9_]+)|\[['"]([A-Z0-9_]+)['"]\])/g)) {
      directReferences.add(match[1] ?? match[2]);
    }
  }
  assert.deepEqual(
    [...directReferences].filter(name => runtimeForbidden.includes(name)).sort(),
    [],
    "forbidden runtime variables must have no application reference",
  );
  assert.deepEqual(
    [...directReferences].filter(name => !classified.has(name)).sort(),
    [],
    "every directly referenced runtime/build variable must be classified",
  );
});

test("developer callback credentials and configuration remain conditional and server-only in production", async () => {
  const manifest = await json("config/vercel-environment-manifest.json");
  const expected = new Map([
    ["CRM_CALLBACK_DAILY_LIMIT", "configuration"],
    ["CRM_CALLBACK_MAX_COST_CENTS", "configuration"],
    ["CRM_CALLBACK_OWNER_ID", "configuration"],
    ["CRM_CALLBACK_PROJECT_ID", "configuration"],
    ["CRM_CALLBACK_WORKSPACE_ID", "configuration"],
    ["DEVELOPER_CALLBACK_VAPI_API_KEY", "secret"],
    ["DEVELOPER_CALLBACK_VAPI_ASSISTANT_ID", "configuration"],
    ["DEVELOPER_CALLBACK_VAPI_DE_ASSISTANT_ID", "configuration"],
    ["DEVELOPER_CALLBACK_VAPI_ES_ASSISTANT_ID", "configuration"],
    ["DEVELOPER_CALLBACK_VAPI_OUTPUT_ID", "configuration"],
    ["DEVELOPER_CALLBACK_VAPI_PHONE_NUMBER_ID", "configuration"],
    ["NOVALURE_AI_CALLBACK_ENABLED", "configuration"],
    ["NOVALURE_CALLBACK_SECRET", "secret"],
  ]);
  const groups = manifest.runtimeConditional.filter(({ feature }) => feature.startsWith("developer-callback-"));
  assert.deepEqual(groups.flatMap(({ names }) => names).sort(), [...expected.keys()].sort());
  for (const group of groups) {
    assert.equal(group.serverOnly, true);
    assert.deepEqual(group.targets, ["production"]);
    assert.equal(Object.hasOwn(group, "value"), false);
    for (const name of group.names) {
      assert.equal(group.kind, expected.get(name));
      assert.equal(manifest.runtimeRequired.some(entry => entry.name === name), false);
      assert.equal(manifest.platformProvided.includes(name), false);
      assert.equal(manifest.ciBuildFallbacks.includes(name), false);
    }
  }
});

test("commerce host configuration and credentials remain server-only conditional metadata", async () => {
  const manifest = await json("config/vercel-environment-manifest.json");
  const expected = new Map([
    ["CRM_WEBSITE_SALES_COMMERCE_EXECUTOR_DATABASE_URL", "secret"],
    ["CRM_WEBSITE_SALES_COMMERCE_HOST", "configuration"],
    ["CRM_WEBSITE_SALES_COMMERCE_SOURCE_KEYS", "secret"],
    ["CRM_WEBSITE_SALES_COMMERCE_WORKER_SECRET", "secret"],
    ["CRM_WEBSITE_SALES_DOCUSEAL_API_KEY", "secret"],
  ]);
  const groups = manifest.runtimeConditional.filter(({ feature }) => feature.startsWith("website-sales-commerce-"));
  assert.deepEqual(groups.flatMap(({ names }) => names).sort(), [...expected.keys()].sort());
  for (const group of groups) {
    assert.equal(group.serverOnly, true);
    assert.deepEqual(group.targets, ["production"]);
    assert.equal(Object.hasOwn(group, "value"), false);
    for (const name of group.names) {
      assert.equal(group.kind, expected.get(name));
      assert.equal(manifest.runtimeRequired.some(entry => entry.name === name), false);
      assert.equal(manifest.platformProvided.includes(name), false);
      assert.equal(manifest.ciBuildFallbacks.includes(name), false);
    }
  }
  // HOST is read through the injected environment parameter, outside the direct process.env scanner.
  const host = await readFile(new URL("src/lib/website-sales-commerce-host.ts", root), "utf8");
  assert.match(host, /env\.CRM_WEBSITE_SALES_COMMERCE_HOST/);
  assert.equal(manifest.valueInspection, "FORBIDDEN");
  assert.equal(manifest.remoteComparison.valuesRead, false);
  assert.equal(manifest.remoteComparison.status, "PARTIAL");
});

test("advisory host and AI bindings are production-only conditional metadata without release or provider authority", async () => {
  const manifest = await json("config/vercel-environment-manifest.json");
  const expected = new Map([
    ["CRM_WEBSITE_SALES_ADVISORY_AI", "configuration"],
    ["CRM_WEBSITE_SALES_ADVISORY_EXECUTOR_DATABASE_URL", "secret"],
    ["CRM_WEBSITE_SALES_ADVISORY_HOST", "configuration"],
    ["CRM_WEBSITE_SALES_ADVISORY_WORKER_SECRET", "secret"],
  ]);
  const groups = manifest.runtimeConditional.filter(({ feature }) => feature.startsWith("website-sales-advisory-"));
  assert.deepEqual(groups.flatMap(({ names }) => names).sort(), [...expected.keys()].sort());
  for (const group of groups) {
    assert.equal(group.serverOnly, true); assert.deepEqual(group.targets, ["production"]);
    assert.equal(Object.hasOwn(group, "value"), false);
    for (const name of group.names) {
      assert.equal(group.kind, expected.get(name));
      assert.equal(manifest.runtimeRequired.some(entry => entry.name === name), false);
      assert.equal(manifest.platformProvided.includes(name), false);
      assert.equal(manifest.ciBuildFallbacks.includes(name), false);
    }
  }
  assert.equal(manifest.valueInspection, "FORBIDDEN");
  assert.equal(manifest.remoteComparison.valuesRead, false);
  assert.equal(manifest.remoteComparison.status, "PARTIAL");
});
