import "server-only";
import { prepareSecretariatRefreshReviewDisplay } from "@/lib/booking/secretariat-refresh-review-display";

/** Unrouted presentation only. The server must supply a freshly authenticated
 * personal viewer and a protected, no-store DB result for this exact task. */
export function SecretariatRefreshReview({row,viewer,language="de"}:{row:unknown;viewer:Readonly<{workspaceId:string;userId:string}>;language?:"de"|"en"}) {
  const task=prepareSecretariatRefreshReviewDisplay(row,viewer),de=language==="de";
  return <section aria-labelledby="refresh-review-title" className="space-y-3 rounded-lg border border-slate-200 p-4">
    <h2 id="refresh-review-title" className="text-lg font-semibold">{de?"Kalenderverbindung prüfen":"Review calendar connection"}</h2>
    <p>{de?"Eine interne Prüfung des Verbindungszustands ist angefordert.":"An internal review of the connection state has been requested."}</p>
    <p className="text-sm text-slate-600">{de?"Erstellt:":"Created:"} <time dateTime={task.createdAt}>{task.createdAt}</time></p>
  </section>;
}
