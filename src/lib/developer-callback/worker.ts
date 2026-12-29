import "server-only";
import { allowedWindows, type CallbackResult } from "./contract";
import { claimCallback, completeCallback, pendingCallbackCalls, recordCallbackCall } from "./repository";
import { pollVapiCall, startVapiCall, vapiConfigured } from "./vapi";
import { areQueueWorkersPaused } from "../cron/runtime";

export function canReconcile() {
  return process.env.VERCEL_ENV === "production" && vapiConfigured();
}

export function dispatchEnabled() {
  const maxCost = process.env.CRM_CALLBACK_MAX_COST_CENTS ?? "";
  const limit = process.env.CRM_CALLBACK_DAILY_LIMIT ?? "";
  return canReconcile() && !areQueueWorkersPaused() &&
    process.env.NOVALURE_AI_CALLBACK_ENABLED === "true" &&
    /^(?:all|[1-9]\d?|100)$/.test(limit) && maxCost === "600";
}

const production = {
  pendingCallbackCalls, completeCallback, pollVapiCall, claimCallback, recordCallbackCall, startVapiCall,
  dispatchEnabled, now: Date.now,
};

export async function processCallbacks(deps = production) {
  let completed = 0, started = 0, errors = 0;
  // Continue reconciling paid calls after turning off new submissions or outside office hours.
  const calls = await deps.pendingCallbackCalls(5);
  await Promise.all(calls.map(async ({ submissionId, callId, phone }) => {
    try {
      const result = await deps.pollVapiCall(callId, { phone });
      if (result) {
        await deps.completeCallback(submissionId, result, callId);
        completed++;
      }
    } catch { errors++; } // Reconcile on a later GET, never issue a second POST.
  }));

  const now = deps.now();
  // Leave room for the provider's scheduled start without crossing a window.
  const afterSetup = allowedWindows(now + 30_000);
  const windows = allowedWindows(now).filter(window => afterSetup.includes(window));
  if (!windows.length || !deps.dispatchEnabled()) return { started, completed, errors };
  const job = await deps.claimCallback(windows);
  if (!job) return { started, completed, errors };
  let callId: string;
  try {
    callId = await deps.startVapiCall(job.request);
    started++;
  } catch {
    const result: CallbackResult = { outcome: "unknown", note: "Versand unbestätigt. Vor weiterer Kontaktaufnahme manuell prüfen." };
    await deps.completeCallback(job.submissionId, result);
    return { started, completed, errors: errors + 1 };
  }
  // An uncertain COMMIT here leaves a protected claim for manual review.
  await deps.recordCallbackCall(job.submissionId, callId);
  return { started, completed, errors };
}
