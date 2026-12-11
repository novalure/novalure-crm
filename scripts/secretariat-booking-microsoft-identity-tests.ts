import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { verifySecretariatBookingMicrosoftIdentity } from "../src/lib/booking/secretariat-booking-microsoft-identity";
import { getOAuthAuthorizationUrl } from "../src/lib/integrations/calendar-connections";
import { createSignedOAuthState, parseSignedOAuthState } from "../src/lib/integrations/calendar-oauth-state";

test("booking authorization carries the nonce from the signed state without changing scopes",()=>{
  const savedSecret=process.env.OAUTH_STATE_SECRET,savedClient=process.env.MICROSOFT_CLIENT_ID;
  process.env.OAUTH_STATE_SECRET="synthetic-state-secret-for-tests-only-32-bytes";process.env.MICROSOFT_CLIENT_ID=randomUUID();
  try{
    const state=createSignedOAuthState({provider:"microsoft",returnTo:"/booking",userId:randomUUID(),workspaceId:randomUUID()});
    const input={provider:"microsoft" as const,state:state.state,codeChallenge:state.codeChallenge,requestUrl:"https://example.invalid",trustedOrigin:"https://example.invalid",microsoftAuthority:"common"};
    const prior=new URL(getOAuthAuthorizationUrl(input));
    const booking=new URL(getOAuthAuthorizationUrl({...input,microsoftNonce:state.nonce}));
    assert.equal(booking.searchParams.get("nonce"),parseSignedOAuthState(state.state,"microsoft")?.nonce);
    assert.equal(booking.searchParams.get("scope"),prior.searchParams.get("scope"));
    assert.equal(prior.searchParams.has("nonce"),false);
    assert.throws(()=>getOAuthAuthorizationUrl({...input,microsoftNonce:"short"}),/nonce is invalid/);
  }finally{
    if(savedSecret===undefined)delete process.env.OAUTH_STATE_SECRET;else process.env.OAUTH_STATE_SECRET=savedSecret;
    if(savedClient===undefined)delete process.env.MICROSOFT_CLIENT_ID;else process.env.MICROSOFT_CLIENT_ID=savedClient;
  }
});

test("booking proof binds signed nonce and actual access-token account; refresh requires the same stored identity",async()=>{
  const {publicKey,privateKey}=await generateKeyPair("RS256",{modulusLength:2048});
  const tenant=randomUUID(),objectId=randomUUID(),clientId=randomUUID();
  const nonce="synthetic_booking_nonce_012345678901234567890123456789";
  const jwk={...await exportJWK(publicKey),kid:"synthetic-booking-key",use:"sig",issuer:"https://login.microsoftonline.com/{tenantid}/v2.0"};
  const issue=async(overrides:Record<string,unknown>={},audience=clientId)=>new SignJWT({tid:tenant,oid:objectId,nonce,ver:"2.0",...overrides})
    .setProtectedHeader({alg:"RS256",kid:"synthetic-booking-key"}).setAudience(audience)
    .setIssuer(`https://login.microsoftonline.com/${tenant}/v2.0`).setSubject("synthetic-booking-subject")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const idToken=await issue(),token="synthetic-booking-access-token";
  const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
  const savedFetch=globalThis.fetch,savedClient=process.env.MICROSOFT_CLIENT_ID,savedAuthority=process.env.BOOKING_MICROSOFT_AUTHORITY;
  let graphId=objectId,graphCalls=0,accessSeen="",keyWait:Promise<void>|undefined,onKeyRead:(()=>void)|undefined;
  process.env.MICROSOFT_CLIENT_ID=clientId;process.env.BOOKING_MICROSOFT_AUTHORITY=tenant;
  globalThis.fetch=async(url,init)=>{
    const target=new URL(String(url));
    if(target.hostname==="login.microsoftonline.com"){onKeyRead?.();if(keyWait)await keyWait;return Response.json({keys:[jwk]});}
    assert.equal(target.hostname,"graph.microsoft.com");assert.equal(target.pathname,"/v1.0/me");
    graphCalls++;accessSeen=new Headers(init?.headers).get("authorization")??"";
    return Response.json({id:graphId,mail:email});
  };
  try{
    const actual=await verifySecretariatBookingMicrosoftIdentity({flow:"authorization",idToken,accessToken:token,expectedNonce:nonce});
    assert.deepEqual(actual,{version:"booking-microsoft-oidc-v1",tenantId:tenant,objectId,subject:"synthetic-booking-subject"});
    assert.ok(Object.isFrozen(actual));assert.equal(accessSeen,`Bearer ${token}`);
    await verifySecretariatBookingMicrosoftIdentity({flow:"refresh",idToken,accessToken:token,expectedIdentity:actual});
    let release!:()=>void,entered!:()=>void;
    keyWait=new Promise<void>(resolve=>{release=resolve;});const keyEntered=new Promise<void>(resolve=>{entered=resolve;});onKeyRead=entered;
    const mutable={flow:"authorization" as const,idToken,accessToken:token,expectedNonce:nonce};
    const pending=verifySecretariatBookingMicrosoftIdentity(mutable);await keyEntered;
    mutable.accessToken="changed-after-start";mutable.expectedNonce="changed-after-start";release();
    await pending;keyWait=undefined;onKeyRead=undefined;assert.equal(accessSeen,`Bearer ${token}`);
    const count=graphCalls;
    for(const bad of [
      {flow:"authorization" as const,idToken,accessToken:token,expectedNonce:`${nonce}-wrong`},
      {flow:"authorization" as const,idToken:await issue({},randomUUID()),accessToken:token,expectedNonce:nonce},
      {flow:"authorization" as const,idToken:"",accessToken:token,expectedNonce:nonce},
      {flow:"refresh" as const,idToken,accessToken:token,expectedIdentity:{...actual,subject:"other-subject"}},
    ])await assert.rejects(verifySecretariatBookingMicrosoftIdentity(bad),/SECRETARIAT_BOOKING_IDENTITY_UNVERIFIED/);
    assert.equal(graphCalls,count,"invalid signed proof never reaches Graph");
    graphId=randomUUID();
    await assert.rejects(verifySecretariatBookingMicrosoftIdentity({flow:"authorization",idToken,accessToken:token,expectedNonce:nonce}),/SECRETARIAT_BOOKING_IDENTITY_UNVERIFIED/);
    graphId=objectId;process.env.BOOKING_MICROSOFT_AUTHORITY=randomUUID();
    await assert.rejects(verifySecretariatBookingMicrosoftIdentity({flow:"authorization",idToken,accessToken:token,expectedNonce:nonce}),/SECRETARIAT_BOOKING_IDENTITY_UNVERIFIED/);
    for(const generic of ["common","organizations","consumers"]){process.env.BOOKING_MICROSOFT_AUTHORITY=generic;
      await assert.rejects(verifySecretariatBookingMicrosoftIdentity({flow:"authorization",idToken,accessToken:token,expectedNonce:nonce}),/SECRETARIAT_BOOKING_IDENTITY_UNVERIFIED/);}
  }finally{
    globalThis.fetch=savedFetch;
    if(savedClient===undefined)delete process.env.MICROSOFT_CLIENT_ID;else process.env.MICROSOFT_CLIENT_ID=savedClient;
    if(savedAuthority===undefined)delete process.env.BOOKING_MICROSOFT_AUTHORITY;else process.env.BOOKING_MICROSOFT_AUTHORITY=savedAuthority;
  }
});
