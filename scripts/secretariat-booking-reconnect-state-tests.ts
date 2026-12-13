import assert from "node:assert/strict";
import test from "node:test";
import { createSignedOAuthState, parseSignedOAuthState } from "../src/lib/integrations/calendar-oauth-state";
import { createSecretariatReconnectState, matchSecretariatReconnectState } from "../src/lib/booking/secretariat-booking-reconnect-state";
import { GET as legacyOAuthCallback } from "../src/app/api/meetings/oauth/[provider]/callback/route";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const personal={workspaceId:id(1),userId:id(2),authIdentityId:id(3),authSessionId:id(4)};

test("pilot reconnect state binds purpose, workspace, user, identity and personal session",()=>{
  const previous=process.env.OAUTH_STATE_SECRET;process.env.OAUTH_STATE_SECRET="synthetic-state-secret-for-tests-only-32-bytes";
  try{
    const state=createSecretariatReconnectState(personal),matched=matchSecretariatReconnectState(state.state,personal);
    assert.deepEqual(matched,{nonce:state.nonce,workspaceId:personal.workspaceId,userId:personal.userId});
    assert.ok(Object.isFrozen(matched));
    for(const field of ["workspaceId","userId","authIdentityId","authSessionId"] as const)
      assert.equal(matchSecretariatReconnectState(state.state,{...personal,[field]:id(9)}),null);
    assert.equal(matchSecretariatReconnectState(`${state.state}x`,personal),null);
    const ordinary=createSignedOAuthState({provider:"microsoft",returnTo:"/booking",workspaceId:personal.workspaceId,userId:personal.userId});
    assert.equal(matchSecretariatReconnectState(ordinary.state,personal),null);
    assert.equal(parseSignedOAuthState(ordinary.state,"microsoft")?.reconnectBinding,undefined);
    assert.throws(()=>createSecretariatReconnectState({...personal,authSessionId:"not-an-id"}),/SECRETARIAT_RECONNECT_STATE_INVALID/);
  }finally{if(previous===undefined)delete process.env.OAUTH_STATE_SECRET;else process.env.OAUTH_STATE_SECRET=previous;}
});

test("pilot reconnect state cannot fall through to the ordinary OAuth callback",async()=>{
  const previous=process.env.OAUTH_STATE_SECRET;process.env.OAUTH_STATE_SECRET="synthetic-state-secret-for-tests-only-32-bytes";
  try{
    const state=createSecretariatReconnectState(personal);
    const url=new URL("https://example.invalid/api/meetings/oauth/microsoft/callback");url.searchParams.set("state",state.state);
    const result=await legacyOAuthCallback(new Request(url),{params:Promise.resolve({provider:"microsoft"})});
    assert.equal(result.status,404);assert.match(result.headers.get("cache-control")??"",/no-store/);
  }finally{if(previous===undefined)delete process.env.OAUTH_STATE_SECRET;else process.env.OAUTH_STATE_SECRET=previous;}
});
