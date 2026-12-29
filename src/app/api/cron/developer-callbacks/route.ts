import { areQueueWorkersPaused, isCronAuthorized } from "@/lib/cron/runtime";
import { processCallbacks } from "@/lib/developer-callback/worker";
import { vapiConfigured } from "@/lib/developer-callback/vapi";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (request.method !== "GET" || new URL(request.url).search || !process.env.CRON_SECRET?.trim() ||
      !isCronAuthorized(request)) return Response.json({ ok: false }, { status: 401 });
  if (process.env.VERCEL_ENV !== "production" || areQueueWorkersPaused() || !vapiConfigured()) {
    return Response.json({ ok: true, paused: true });
  }
  try {
    const result = await processCallbacks();
    return Response.json({ ...result, ok: result.errors === 0 }, { status: result.errors ? 503 : 200 });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
