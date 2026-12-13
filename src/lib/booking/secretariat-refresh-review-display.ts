import "server-only";
import { z } from "zod";

const id=z.uuid().refine(value=>value===value.toLowerCase());
const instant=z.string().refine(value=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
  !value.startsWith("0000-")&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value);
const schema=z.strictObject({taskId:id,workspaceId:id,ownerUserId:id,connectionId:id,refreshAttemptId:id,
  purpose:z.literal("secretariat_booking_refresh_review"),status:z.literal("open"),createdAt:instant});

/** Shape and viewer consistency only. `raw` must come from a protected DB
 * port that independently joins and locks the actual task/attempt/connection;
 * `viewer` must come from the authenticated personal session. This function
 * authenticates neither and does not create, complete or authorize a task. */
export function prepareSecretariatRefreshReviewDisplay(raw:unknown,viewer:Readonly<{workspaceId:string;userId:string}>) {
  const parsed=schema.safeParse(raw);
  if(!parsed.success||parsed.data.workspaceId!==viewer.workspaceId||parsed.data.ownerUserId!==viewer.userId)
    throw new Error("SECRETARIAT_REFRESH_REVIEW_UNAVAILABLE");
  return Object.freeze({...parsed.data});
}
