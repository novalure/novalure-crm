import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { consumeInvitationClaim } from "../src/lib/booking/secretariat-invitation-claim.ts";

test("isolated create-only transport fences concurrent dispatch, revocation and lost replies", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "secretariat-claim-"));
  const digest = createHash("sha256").update("synthetic signed booking").digest("hex");
  function fixture() {
    const grant = randomUUID();
    const pathname = "secretariat/invitations/" + grant;
    const url = new URL("https://vercel.com/api/blob/");
    url.search = new URLSearchParams({ pathname, "vercel-blob-signature": "synthetic", "vercel-blob-delegation": "synthetic",
      "vercel-blob-valid-until": String(Date.now() + 30000), "vercel-blob-add-random-suffix": "false",
      "vercel-blob-allow-overwrite": "false" }).toString();
    const config = JSON.stringify({ binding: digest, url });
    const marker = path.join(dir, grant);
    async function put() {
      try { await (await open(marker, "wx")).close(); }
      catch (error) { if (error.code === "EEXIST") return new Response(null, { status: 409 }); throw error; }
      return Response.json({ pathname }, { status: 201 });
    }
    return { put, claim: (binding = digest, transport = put, expiry = Date.now() + 30000, authorize = async () => {}) =>
      consumeInvitationClaim(config, grant, binding, expiry, authorize, transport) };
  }
  try {
    const active = fixture();
    await assert.rejects(active.claim("0".repeat(64)));
    await assert.rejects(active.claim(digest, active.put, Date.now() - 1));
    let invitations = 0;
    const send = async () => { await active.claim(); invitations++; };
    const results = await Promise.allSettled([send(), send()]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(invitations, 1);
    await assert.rejects(send());
    const revoked = fixture();
    await revoked.put();
    await assert.rejects(revoked.claim());
    const uncertain = fixture();
    await assert.rejects(uncertain.claim(digest, async () => { await uncertain.put(); throw Error("lost reply"); }));
    await assert.rejects(uncertain.claim());
    const expiringSession = fixture();
    let sessionClock = 100;
    const authorize = async () => { if (sessionClock >= 101) throw Error("session expired"); };
    await authorize();
    let graphCalls = 0;
    async function confirm() {
      await expiringSession.claim(digest, async () => {
        const reply = await expiringSession.put();
        sessionClock = 101;
        return reply;
      }, Date.now() + 30000, authorize);
      graphCalls++;
    }
    await assert.rejects(confirm());
    sessionClock = 100;
    await assert.rejects(confirm());
    assert.equal(graphCalls, 0);
  } finally { await rm(dir, { recursive: true }); }
});
