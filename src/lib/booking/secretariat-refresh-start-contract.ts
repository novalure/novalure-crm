import "server-only";
import {createHash} from "node:crypto";
import {z} from "zod";
import {crmPayloadDigest} from "@/lib/crm-command";

const id=z.uuid().refine(value=>value===value.toLowerCase());
const schema=z.strictObject({action:z.literal("refresh_start"),body:z.strictObject({
  startGrantId:id,connectionId:id,refreshAttemptId:id,connectionRevision:z.number().int().positive().safe(),
})});
export type SecretariatRefreshStartRequest=Readonly<{action:"refresh_start";body:Readonly<{
  startGrantId:string;connectionId:string;refreshAttemptId:string;connectionRevision:number;
}>}>;

/** References are not authorization, proof of a pending attempt or permission
 * to refresh. SQL must bind them to a separately issued, locked start grant. */
export function snapshotSecretariatRefreshStart(raw:unknown):SecretariatRefreshStartRequest {
  const parsed=schema.safeParse(raw);
  if(!parsed.success)throw new Error("SECRETARIAT_REFRESH_START_INVALID");
  return Object.freeze({action:parsed.data.action,body:Object.freeze(parsed.data.body)});
}
export function secretariatRefreshStartBytes(raw:unknown):Buffer {
  const value=snapshotSecretariatRefreshStart(raw);
  const bytes=Buffer.from(JSON.stringify({action:value.action,body:{connectionId:value.body.connectionId,
    connectionRevision:value.body.connectionRevision,refreshAttemptId:value.body.refreshAttemptId,startGrantId:value.body.startGrantId}}),"utf8");
  if(createHash("sha256").update(bytes).digest("hex")!==crmPayloadDigest(value))
    throw new Error("SECRETARIAT_REFRESH_START_CANONICALIZATION_INVALID");
  return bytes;
}
