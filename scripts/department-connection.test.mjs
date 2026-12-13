import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesDepartmentConnection } from "../src/lib/department-connection.ts";

test("exact registered operation and channel only", () => {
  const scope = { departmentId: "SUPPORT", serviceActorId: "actor-1", workloadId: "worker-1",
    tenantId: "tenant-1", projectId: "project-1", operation: "read", channel: "internal" };
  const registration = { scope, registrationId: "reg-1", authorityReference: "decision-1", expiresAt: 200, revokedAt: null };
  assert.equal(matchesDepartmentConnection(registration, scope, 100), true);
  assert.equal(matchesDepartmentConnection(null, scope, 100), false);
  for (const key of Object.keys(scope)) {
    assert.equal(matchesDepartmentConnection(registration, { ...scope, [key]: "other" }, 100), false, key);
    const wildcard = { ...scope, [key]: "*" };
    assert.equal(matchesDepartmentConnection({ ...registration, scope: wildcard }, wildcard, 100), false, key);
  }
  assert.equal(matchesDepartmentConnection({ ...registration, revokedAt: 90 }, scope, 100), false);
  assert.equal(matchesDepartmentConnection(registration, scope, 200), false);
  assert.equal(matchesDepartmentConnection({ ...registration, authorityReference: "" }, scope, 100), false);
});
