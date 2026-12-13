import "server-only";
import { createHash } from "node:crypto";

export type SecretariatGraphFacts=Readonly<{subject:string;start:string;end:string;timeZone:"UTC";location:string;
  recipientHash:string;recipientName:"";organizerId:string;calendarId:string;connectionId:string;connectionRevision:number;accountId:string;bookingMarker:string;operationId:string;
  transactionId:string;isOnlineMeeting:true;onlineMeetingProvider:"teamsForBusiness";attendeeCount:1}>;
const ownershipProperty="String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureBooking";
const operationProperty="String {f0c6c55b-2cda-4365-b7d6-b5d2cd8c6d75} Name NovalureOperation";
const object=(value:unknown):Record<string,unknown>|null=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
const exact=(value:Record<string,unknown>,keys:string[])=>Object.keys(value).sort().join("\0")===keys.slice().sort().join("\0");
const invalid=():never=>{throw new Error("SECRETARIAT_GRAPH_INVALID");};

/** Derive facts only from the actual serialized Graph POST and selected
 * connection. Nothing here authorizes a provider call; the locked database
 * and authenticated executor must still compare these facts before transport. */
export function secretariatGraphFacts(bodyText:string,context:Readonly<{workspaceId:string;organizerId:string;calendarId:string;
  connectionId:string;connectionRevision:number;accountId:string|null;bookingId:string;operationId:string;recipientEmail:string;recipientName:string}>):SecretariatGraphFacts {
  try {
    const root=object(JSON.parse(bodyText));
    if(!root||!exact(root,["subject","start","end","location","singleValueExtendedProperties","attendees","transactionId","isOnlineMeeting","onlineMeetingProvider"]))return invalid();
    const start=object(root.start),end=object(root.end),location=object(root.location);
    if(!start||!end||!location||!exact(start,["dateTime","timeZone"])||!exact(end,["dateTime","timeZone"])||!exact(location,["displayName"])||
      start.timeZone!=="UTC"||end.timeZone!=="UTC"||typeof start.dateTime!=="string"||typeof end.dateTime!=="string"||
      typeof root.subject!=="string"||!root.subject.trim()||root.subject!==root.subject.trim()||root.subject.length>200||
      typeof location.displayName!=="string"||root.isOnlineMeeting!==true||root.onlineMeetingProvider!=="teamsForBusiness"||
      !context.workspaceId||!context.organizerId||!context.calendarId||!context.connectionId||!context.accountId||
      !Number.isSafeInteger(context.connectionRevision)||context.connectionRevision<1||!context.bookingId||!context.operationId)return invalid();
    const startIso=`${start.dateTime}Z`,endIso=`${end.dateTime}Z`;
    if(new Date(startIso).toISOString()!==startIso||new Date(endIso).toISOString()!==endIso||startIso>=endIso)return invalid();
    if(!Array.isArray(root.singleValueExtendedProperties)||root.singleValueExtendedProperties.length!==2)return invalid();
    const properties=root.singleValueExtendedProperties.map(object);
    if(properties.some(p=>!p||!exact(p,["id","value"]))||
      properties[0]?.id!==ownershipProperty||properties[0]?.value!==`${context.workspaceId}:${context.bookingId}`||
      properties[1]?.id!==operationProperty||properties[1]?.value!==context.operationId)return invalid();
    const transactionId=createHash("sha256").update(`${context.workspaceId}:${context.operationId}`).digest("hex");
    if(root.transactionId!==transactionId||!Array.isArray(root.attendees)||root.attendees.length!==1)return invalid();
    const attendee=object(root.attendees[0]),address=object(attendee?.emailAddress);
    if(!attendee||!address||!exact(attendee,["emailAddress","type"])||!exact(address,["address","name"])||attendee.type!=="required"||
      typeof address.address!=="string"||!address.address||!/^[!-~]+$/.test(address.address)||address.address!==address.address.toLowerCase()||
      address.address!==context.recipientEmail||address.name!==""||context.recipientName!=="")return invalid();
    return Object.freeze({subject:root.subject,start:startIso,end:endIso,timeZone:"UTC",location:location.displayName,
      recipientHash:createHash("sha256").update(address.address,"utf8").digest("hex"),recipientName:"",organizerId:context.organizerId,
      calendarId:context.calendarId,connectionId:context.connectionId,connectionRevision:context.connectionRevision,accountId:context.accountId,
      bookingMarker:`${context.workspaceId}:${context.bookingId}`,operationId:context.operationId,
      transactionId,isOnlineMeeting:true,onlineMeetingProvider:"teamsForBusiness",attendeeCount:1});
  } catch {return invalid();}
}

/** Local consistency with a locked reservation, not decision/host authority. */
export function matchesSecretariatGraphBooking(facts:SecretariatGraphFacts|undefined,expected:Readonly<{
  workspaceId:string;organizerId:string;bookingId:string;operationId:string|null;calendarId:string;connectionId:string;connectionRevision:number;accountId:string|null;title:string;
  startsAt:string;endsAt:string;kind:string;operationKind:string|null;location:string;recipientEmail:string;recipientName:string;
}>):boolean {
  return !!facts&&expected.operationKind==="create"&&expected.kind==="teams"&&facts.subject===expected.title&&
    facts.start===expected.startsAt&&facts.end===expected.endsAt&&facts.location===expected.location&&
    facts.organizerId===expected.organizerId&&facts.calendarId===expected.calendarId&&facts.connectionId===expected.connectionId&&
    facts.connectionRevision===expected.connectionRevision&&facts.accountId===expected.accountId&&
    facts.bookingMarker===`${expected.workspaceId}:${expected.bookingId}`&&facts.operationId===expected.operationId&&
    facts.recipientHash===createHash("sha256").update(expected.recipientEmail,"utf8").digest("hex")&&facts.recipientName===expected.recipientName;
}
