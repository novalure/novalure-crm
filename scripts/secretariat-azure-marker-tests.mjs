import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createAzurePilotMarker } from "../src/lib/booking/secretariat-azure-marker.ts";

test("Azure create-only transport binds destination and refuses collision or lost acknowledgement", async () => {
  const grant = randomUUID(), binding = "a".repeat(64), account = "syntheticaccount";
  const expiry = Date.now()+60_000, url = new URL("https://"+account+".blob.core.windows.net/secretariat-pilot/"+grant);
  url.search = new URLSearchParams({sp:"c",sr:"b",spr:"https",se:new Date(expiry).toISOString(),
    skoid:randomUUID(),sktid:randomUUID(),skt:"fixture",ske:"fixture",skv:"fixture",sv:"fixture",sks:"b",sig:"fixture"});
  let marker = false, calls = 0;
  const put = async (_, options) => {
    calls++;
    assert.equal(options.method,"PUT");
    assert.equal(options.headers["If-None-Match"],"*");
    assert.equal(options.headers["x-ms-blob-type"],"BlockBlob");
    assert.equal(options.body,binding);
    if (marker) return new Response(null,{status:412});
    marker = true;
    return new Response(null,{status:201,headers:{etag:'"synthetic"',"x-ms-request-id":randomUUID()}});
  };
  const claim = (target=url, send=put) => createAzurePilotMarker(account,grant,binding,target.href,expiry,send);
  for (const [key,value] of [["sp","cw"],["sp","cd"],["sr","c"],["spr","https,http"]]) {
    const invalid = new URL(url); invalid.searchParams.set(key,value); await assert.rejects(claim(invalid));
  }
  const wrong = new URL(url); wrong.hostname = "otheraccount.blob.core.windows.net"; await assert.rejects(claim(wrong));
  assert.equal(calls,0);
  const concurrent = await Promise.allSettled([claim(),claim()]);
  assert.equal(concurrent.filter(r=>r.status==="fulfilled").length,1);
  await assert.rejects(claim());
  marker = false;
  await assert.rejects(claim(url,async (...args)=>{await put(...args);throw Error("lost reply");}));
  assert.equal(calls,4);
  await assert.rejects(claim());
});
