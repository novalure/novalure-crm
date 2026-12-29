import { parseCallback, verifiedBody } from "@/lib/developer-callback/contract";
import { CallbackConflictError, enqueueCallback } from "@/lib/developer-callback/repository";
import { dispatchEnabled } from "@/lib/developer-callback/worker";
import { consumePublicSubmissionRateLimits } from "@/lib/db/public-submission-abuse-repository";

export const runtime = "nodejs";
const maxBytes = 16384;
const reply = (status: number) => Response.json({ accepted: status === 202 }, {
  status, headers: { "cache-control": "private, no-store" },
});

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== "production") return reply(404);
  if (request.headers.get("content-type") !== "application/json") return reply(415);
  if (Number(request.headers.get("content-length")) > maxBytes) return reply(413);
  const reader = request.body?.getReader();
  if (!reader) return reply(400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let raw: string;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { void reader.cancel().catch(() => undefined); return reply(413); }
      chunks.push(value);
    }
    raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch { return reply(400); }
  const now = Date.now();
  if (!verifiedBody(raw, request.headers, now)) return reply(401);
  const parsed = parseCallback(raw, now);
  if (!parsed) return reply(400);
  if (parsed.request.contactMethod === "ai" && !dispatchEnabled()) return reply(503);
  try {
    const rate = await consumePublicSubmissionRateLimits({
      policies: [{ keyHash: parsed.clientHash, limit: 5, windowSeconds: 3600 }],
    });
    if (!rate.allowed) return reply(429);
    await enqueueCallback(parsed.request);
    return reply(202);
  } catch (error) {
    return reply(error instanceof CallbackConflictError ? 409 : 503);
  }
}
