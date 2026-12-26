import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import {matchesSecretariatReconciliationEvent} from "../src/lib/booking/secretariat-reconciliation-event";

const address=(name:string)=>[name,["EXAMPLE","INVALID"].join(".")].join("@").toLowerCase();
const recipient=address("RECIPIENT"),organizer=address("ORGANIZER"),hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const expected={title:"Synthetischer Termin",startsAt:"2026-12-11T10:00:00.000Z",endsAt:"2026-12-11T10:30:00.000Z",location:"",
  recipientHash:hash(recipient),organizerHash:hash(organizer),workspaceId:"workspace",bookingId:"booking",operationId:"operation",calendarId:"calendar",actualCalendarId:"calendar"};
const event={id:"synthetic-event",isCancelled:false,isOrganizer:true,isAllDay:false,type:"singleInstance",recurrence:null,subject:expected.title,
  start:{dateTime:"2026-12-11T10:00:00.000",timeZone:"UTC"},end:{dateTime:"2026-12-11T10:30:00.000",timeZone:"UTC"},
  location:{displayName:""},isOnlineMeeting:true,onlineMeetingProvider:"teamsForBusiness",
  organizer:{emailAddress:{address:organizer}},attendees:[{type:"required",emailAddress:{address:recipient}}],
  singleValueExtendedProperties:[{id:"String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureBooking",value:"workspace:booking"},
    {id:"String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureOperation",value:"operation"}]};

test("a candidate event matches only the full separately supplied bound facts",()=>{
  assert.equal(matchesSecretariatReconciliationEvent(event,expected),true);
  for(const changed of [{subject:"Anderer Titel"},{start:{...event.start,dateTime:"2026-12-11T10:01:00.000"}},
    {end:{...event.end,dateTime:"2026-12-11T11:00:00.000"}},{organizer:{emailAddress:{address:address("OTHER")}}},
    {attendees:[{type:"required",emailAddress:{address:address("OTHER")}}]},{attendees:[...event.attendees,...event.attendees]},
    {"attendees@odata.nextLink":"synthetic-next"},{isOrganizer:false},{isCancelled:true},{isAllDay:true},{type:"occurrence"},
    {recurrence:{pattern:"synthetic"}},{locations:[{displayName:"other"}]},{onlineMeetingProvider:"other"},
    {singleValueExtendedProperties:[event.singleValueExtendedProperties[0]]},{start:{...event.start,timeZone:"other"}},
    {location:{displayName:"other"}},{location:{displayName:"",address:{street:"synthetic"}}},{id:""}])
    assert.equal(matchesSecretariatReconciliationEvent({...event,...changed},expected),false);
  assert.equal(matchesSecretariatReconciliationEvent(event,{...expected,actualCalendarId:"other"}),false);
  assert.equal(matchesSecretariatReconciliationEvent(event,{...expected,organizerHash:""}),false);
});
