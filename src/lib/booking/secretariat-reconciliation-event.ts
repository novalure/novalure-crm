import "server-only";
import { createHash } from "node:crypto";

const ownershipProperty="String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureBooking";
const operationProperty="String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureOperation";
const object=(value:unknown):Record<string,unknown>|null=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
const digest=/^[a-f0-9]{64}$/;
function normalizedAddress(value:unknown):string|null {
  if(typeof value!=="string"||!value||value.length>254||!/^[!-~]+$/.test(value)||!/^([^@<>]+)@([^@<>]+)\.[^@<>]+$/.test(value))return null;
  return value.toLowerCase();
}
function graphUtc(value:unknown):string|null {
  const o=object(value);if(!o||o.timeZone!=="UTC"||typeof o.dateTime!=="string")return null;
  const raw=/[zZ]$/.test(o.dateTime)?o.dateTime:`${o.dateTime}Z`;
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw))return null;
  const date=new Date(raw);return Number.isFinite(date.valueOf())&&date.toISOString()===raw?raw:null;
}

/** Event comparison only. All expected facts, especially the organizer
 * address digest, must come from independently authenticated and locked CRM
 * records. A connection's label or a caller's asserted address is not proof
 * of the Graph organizer identity. This function performs no reconciliation. */
export function matchesSecretariatReconciliationEvent(event:unknown,expected:Readonly<{
  title:string;startsAt:string;endsAt:string;location:string;recipientHash:string;organizerHash:string;
  workspaceId:string;bookingId:string;operationId:string;calendarId:string;actualCalendarId:string;
}>):boolean {
  try {
    const e=object(event);if(!e||typeof e.id!=="string"||!e.id||e.isCancelled!==false||e.isOrganizer!==true||
      e.isAllDay!==false||e.type!=="singleInstance"||e.recurrence!==null||
      e.subject!==expected.title||graphUtc(e.start)!==expected.startsAt||graphUtc(e.end)!==expected.endsAt||
      object(e.location)?.displayName!==expected.location||e.isOnlineMeeting!==true||e.onlineMeetingProvider!=="teamsForBusiness"||
      !expected.calendarId||expected.actualCalendarId!==expected.calendarId||!digest.test(expected.recipientHash)||!digest.test(expected.organizerHash)||
      !Array.isArray(e.attendees)||e.attendees.length!==1||e["attendees@odata.nextLink"]!==undefined||
      !Array.isArray(e.singleValueExtendedProperties))return false;
    const place=object(e.location),addressValue=place?.address;
    if(addressValue!==undefined&&addressValue!==null){const address=object(addressValue);
      if(!address||Object.values(address).some(value=>value!==null&&value!==""))return false;}
    if(e.locations!==undefined&&(!Array.isArray(e.locations)||e.locations.length!==0))return false;
    const attendee=object(e.attendees[0]),recipient=normalizedAddress(object(attendee?.emailAddress)?.address);
    const organizer=normalizedAddress(object(object(e.organizer)?.emailAddress)?.address);
    if(!attendee||attendee.type!=="required"||!recipient||!organizer||
      createHash("sha256").update(recipient,"utf8").digest("hex")!==expected.recipientHash||
      createHash("sha256").update(organizer,"utf8").digest("hex")!==expected.organizerHash)return false;
    const properties=e.singleValueExtendedProperties.map(object);
    const own=properties.filter(p=>p?.id===ownershipProperty),operation=properties.filter(p=>p?.id===operationProperty);
    return own.length===1&&operation.length===1&&own[0]?.value===`${expected.workspaceId}:${expected.bookingId}`&&
      operation[0]?.value===expected.operationId;
  } catch{return false;}
}
