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

// Private DBA caller. The enrollment, independent identity, and HTTP receipt
// come from three separate custodians, never from browser request arguments.
type Enrollment = Window["custody"]["enrolledPrimary"];
type Resolve = Window["custody"]["registrar"]["password"];
export function firstSalesRegistrar(
  pin: Enrollment, ownerActor: string, expiresMs: number, stop: AbortSignal,
  transportPassword: Resolve, observerPassword: Resolve,
) {
  const {project,branch,database,host,endpoint}=pin;
  if (project!=="misty-cloud-70835427" || branch!=="br-spring-night-alyu48yp" ||
      database!=="neondb" || endpoint!=="ep-wandering-union-alem0781" ||
      host!=="ep-wandering-union-alem0781.c-3.eu-central-1.aws.neon.tech" ||
      transportPassword===observerPassword || !Number.isSafeInteger(expiresMs) ||
      expiresMs>Date.now()+900000 || expiresMs>pin.expiresMs || pin.revoked.aborted ||
      stop.aborted || expiresMs<=Date.now()) throw new Error("BD_SALES_WINDOW_CLOSED");
  const assignment: Args[0]={project,branch,database,host,endpoint,ownerActor,expiresMs,
    registrar:{loginOid:"42270731",roleOid:"42270729"},
    observer:{loginOid:"42270733",roleOid:"42270733"}};
  const custody: Args[1]={enrolledPrimary:Object.freeze({...pin}),
    registrarRole:"bd_sales_registrar",
    registrar:{user:"bd_sales_register_transport",password:transportPassword},
    observer:{user:"bd_sales_observer",password:observerPassword}};
  let taken=false;
  return async (input: Window["receipt"]) => {
    if(taken)throw new Error("BD_SALES_RECONCILE_ONLY");
    taken=true;
    const {reference,originalDigest,validUntil}=input;
    const receipt=Object.freeze({reference,originalDigest,validUntil});
    const invoke=bindSalesMandateHost(async expected=>{
      if(expected!==scope || expected.registerGrant || expected.registerWorkload ||
         expected.createTask || expected.externalEffects)throw new Error("BD_SALES_SCOPE");
      return {assignment,custody,stop,receipt};
    });
    const report=await invoke();
    if(report.status!=="MANDATE_READ_BACK" || stop.aborted || pin.revoked.aborted ||
       expiresMs<=Date.now())throw new Error("BD_SALES_RECONCILE_ONLY");
    return Object.freeze({...receipt,ownerActor,workspaceId:scope.workspaceId,
      projectId:scope.projectId,status:report.status});
  };
}
