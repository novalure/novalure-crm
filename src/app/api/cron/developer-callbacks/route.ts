import { areQueueWorkersPaused, createCronRun, isCronAuthorized } from "@/lib/cron/runtime";
import { canReconcile, processCallbacks } from "@/lib/developer-callback/worker";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (request.method !== "GET" || new URL(request.url).search || !process.env.CRON_SECRET?.trim() ||
      !isCronAuthorized(request)) return Response.json({ ok: false }, { status: 401 });
  if (areQueueWorkersPaused() || !canReconcile()) {
    return Response.json({ ok: true, paused: true });
  }
  const run = createCronRun({ route: "developer-callbacks" });
  const headers = { "x-cron-run-id": run.runId, "cache-control": "no-store" };
  try {
    const result = await processCallbacks();
    return Response.json({ ...result, ok: result.errors === 0 }, { status: result.errors ? 503 : 200, headers });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
