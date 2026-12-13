import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getProductRoleCapabilities, productRoles } from "../src/lib/product-model";
import { getRolePermissions } from "../src/lib/auth/permissions";

test("draft Organizer role allowlist matches current internal calendar capabilities", () => {
  const actual=productRoles.filter(role=>{
    const capabilities=getProductRoleCapabilities(role);
    return capabilities.includes("calendar:manage")&&capabilities.includes("novalure:internal");
  }).sort();
  for(const file of ["studio_secretariat_booking_organizer_gate.sql"]){
    const sql=readFileSync(`migrations/staged/${file}`,"utf8");
    const match=sql.match(/u\.product_role in\(([^)]+)\)/);
    assert.ok(match, file);
    const sqlRoles=[...match[1].matchAll(/'([^']+)'/g)].map(value=>value[1]).sort();
    assert.deepEqual(sqlRoles,actual, file);
  }
  for(const role of ["owner","admin","agent"] as const)assert.ok(getRolePermissions(role).includes("crm:write"));
});
