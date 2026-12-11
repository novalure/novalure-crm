import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { matchesSecretariatGraphBooking, secretariatGraphFacts } from "../src/lib/booking/secretariat-graph-facts";

const email=["SYNTHETIC",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
const context={workspaceId:"workspace",organizerId:"organizer",calendarId:"calendar",connectionId:"connection",connectionRevision:1,accountId:"account",
  bookingId:"booking",operationId:"operation",recipientEmail:email,recipientName:""};
const body={subject:"Synthetischer Termin",start:{dateTime:"2026-12-11T10:00:00.000",timeZone:"UTC"},end:{dateTime:"2026-12-11T10:30:00.000",timeZone:"UTC"},
  location:{displayName:""},singleValueExtendedProperties:[
    {id:"String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureBooking",value:"workspace:booking"},
    {id:"String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureOperation",value:"operation"}],
  attendees:[{emailAddress:{address:email,name:""},type:"required"}],
  transactionId:createHash("sha256").update("workspace:operation").digest("hex"),isOnlineMeeting:true,onlineMeetingProvider:"teamsForBusiness"};

test("facts bind the complete serialized Graph create and omit raw recipient",()=>{
  const facts=secretariatGraphFacts(JSON.stringify(body),context);
  assert.ok(Object.isFrozen(facts));assert.equal(facts.subject,body.subject);assert.equal(facts.start,`${body.start.dateTime}Z`);
  assert.equal(facts.recipientHash,createHash("sha256").update(email).digest("hex"));assert.equal(JSON.stringify(facts).includes(email),false);
});

test("extra Graph fields, attendees and changed ownership/operation fail closed",()=>{
  for(const changed of [{...body,body:{content:"extra"}},{...body,attendees:[...body.attendees,...body.attendees]},
    {...body,attendees:[{...body.attendees[0],type:"optional"}]},{...body,start:{...body.start,timeZone:"Europe/Vienna"}},
    {...body,singleValueExtendedProperties:[{...body.singleValueExtendedProperties[0],value:"other"},body.singleValueExtendedProperties[1]]},
    {...body,transactionId:"other"},{...body,onlineMeetingProvider:"other"}])
    assert.throws(()=>secretariatGraphFacts(JSON.stringify(changed),context),/SECRETARIAT_GRAPH_INVALID/);
  assert.throws(()=>secretariatGraphFacts(JSON.stringify(body),{...context,operationId:"other"}),/SECRETARIAT_GRAPH_INVALID/);
  assert.throws(()=>secretariatGraphFacts(JSON.stringify(body),{...context,recipientName:"name"}),/SECRETARIAT_GRAPH_INVALID/);
  assert.throws(()=>secretariatGraphFacts(JSON.stringify(body),{...context,accountId:null}),/SECRETARIAT_GRAPH_INVALID/);
});

test("the locked booking must match the actual Graph title, times, recipient and selected calendar",()=>{
  const facts=secretariatGraphFacts(JSON.stringify(body),context);
  const expected={...context,title:body.subject,startsAt:`${body.start.dateTime}Z`,endsAt:`${body.end.dateTime}Z`,
    kind:"teams",operationKind:"create",location:""};
  assert.equal(matchesSecretariatGraphBooking(facts,expected),true);
  for(const changed of [{title:"Anderer Titel"},{startsAt:"2026-12-11T10:01:00.000Z"},{endsAt:"2026-12-11T11:00:00.000Z"},
    {location:"Anderer Ort"},{organizerId:"other"},{calendarId:"other"},{connectionId:"other"},{connectionRevision:2},{accountId:"other"},{bookingId:"other"},{operationId:"other"},
    {recipientEmail:["OTHER",["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase()},{recipientName:"other"},{kind:"phone"},{operationKind:"cancel"}])
    assert.equal(matchesSecretariatGraphBooking(facts,{...expected,...changed}),false);
});
