import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";

/** Fixed-purpose digest only: no caller is authenticated, no write is made,
 * and possession of a digest is not a reconnect attestation. */
const domain="booking-microsoft-reconnect-write-v1\0";
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
function wellFormed(value:string):boolean {
  for(let i=0;i<value.length;i++){
    const c=value.charCodeAt(i);
    if(c===0)return false;
    if(c>=0xd800&&c<=0xdbff){const next=value.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))return false;}
    else if(c>=0xdc00&&c<=0xdfff)return false;
  }
  return true;
}
const text=(max:number)=>z.string().refine(value=>wellFormed(value)&&Buffer.byteLength(value,"utf8")<=max);
const nonempty=(max:number)=>text(max).refine(value=>value.length>0);
const calendar=z.object({id:nonempty(8192),name:text(2000),canRead:z.boolean(),canWrite:z.boolean(),
  teamsSupported:z.boolean(),meetSupported:z.boolean(),protectedReadOnly:z.boolean()}).strict();
const instant=z.string().refine(value=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
  !value.startsWith("0000-")&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value);
const schema=z.object({
  workspaceId:uuid,userId:uuid,connectionId:uuid,provider:z.literal("microsoft"),status:z.literal("connected"),
  accountId:z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  accountLabel:nonempty(2048),encryptedTokens:nonempty(131072),expiresAt:instant,
  scopes:z.array(nonempty(2048)).max(256),calendars:z.array(calendar).max(2000),
  writeCalendarId:nonempty(8192).nullable(),conflictCalendarIds:z.array(nonempty(8192)).max(2000),
  errorCode:text(2048).nullable(),revision:z.number().int().safe().positive(),
}).strict();

/* Byte format: UTF-8 domain including NUL, then fixed-order fields. A text is
 * ASCII 's' + unsigned 32-bit big-endian byte length + exact UTF-8 bytes;
 * null is 'n'; booleans are 't'/'f'; arrays are 'a' + unsigned 32-bit
 * big-endian count. Revision is its unsigned canonical decimal text. Calendar
 * fields use the schema's fixed order. No Unicode normalization or array sort.
 * The complete frame, including domain and tags, may not exceed 1 MiB.
 * SQL must validate the exact same shape, UTC millisecond precision and bounds.
 * created_at/updated_at are server-maintained metadata, not this write payload. */
export function digestSecretariatBookingReconnectWrite(input:unknown):string {
  try {
    const value=schema.parse(input),hash=createHash("sha256");let size=0;
    const add=(data:string|Buffer)=>{size+=typeof data==="string"?Buffer.byteLength(data,"utf8"):data.length;
      if(size>1_048_576)throw new Error("frame too large");hash.update(data);};
    add(domain);
    const count=(n:number)=>{const bytes=Buffer.allocUnsafe(4);bytes.writeUInt32BE(n);add(bytes);};
    const str=(s:string)=>{const bytes=Buffer.from(s,"utf8");add("s");count(bytes.length);add(bytes);};
    const nullable=(s:string|null)=>{if(s===null)add("n");else str(s);};
    const bool=(v:boolean)=>add(v?"t":"f");
    const list=(values:readonly string[])=>{add("a");count(values.length);for(const item of values)str(item);};
    for(const field of [value.workspaceId,value.userId,value.connectionId,value.provider,value.status,value.accountId,
      value.accountLabel,value.encryptedTokens,value.expiresAt])str(field);
    list(value.scopes);add("a");count(value.calendars.length);
    for(const item of value.calendars){str(item.id);str(item.name);bool(item.canRead);bool(item.canWrite);
      bool(item.teamsSupported);bool(item.meetSupported);bool(item.protectedReadOnly);}
    nullable(value.writeCalendarId);list(value.conflictCalendarIds);nullable(value.errorCode);str(String(value.revision));
    return hash.digest("hex");
  }catch{throw new Error("SECRETARIAT_RECONNECT_WRITE_INVALID");}
}
