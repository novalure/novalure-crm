import "server-only";
import { registerWithDirectPrimary } from "./bd-sales-direct";
import { scope } from "./bd-sales-mandate";

type Args = Parameters<typeof registerWithDirectPrimary>;
type Window = Readonly<{
  assignment: Args[0];
  custody: Args[1];
  stop: AbortSignal;
  receipt: Args[3];
}>;

// Private DBA process only. resolveWindow reads one existing protected
// assignment and owner receipt. Never accept role names, credentials or
// approval from request parameters. The database enforces durable uniqueness.
export function bindSalesMandateHost(resolveWindow: (expected: typeof scope) => Promise<Window>) {
  let used = false;
  return async function registerOnce() {
    if (used) throw new Error("BD_SALES_RECONCILE_ONLY");
    used = true;
    const {assignment,custody,stop,receipt} = await resolveWindow(scope);
    if (stop.aborted || !Number.isSafeInteger(assignment.expiresMs) ||
        assignment.expiresMs <= Date.now() || !(Date.parse(receipt.validUntil) > Date.now())) {
      throw new Error("BD_SALES_WINDOW_CLOSED");
    }
    return registerWithDirectPrimary(assignment,custody,stop,receipt);
  };
}
