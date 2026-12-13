import "server-only";
import type {SecretariatTestDecision} from "@/lib/booking/secretariat-decision-contract";
import {validateSecretariatOwnerContact} from "@/lib/booking/secretariat-owner-candidate";

/** Presentation only. Render exclusively from the authenticated no-store
 * owner read and bind `confirm` to a CSRF-protected server action that
 * revalidates the same bytes and personal MFA session. Not routed here. */
export function SecretariatOwnerDecision({candidate,recipientEmail,digest,confirm}:{
  candidate:Readonly<SecretariatTestDecision>;recipientEmail:string;digest:string;
  confirm:(data:FormData)=>Promise<void>;
}) {
  const checked=validateSecretariatOwnerContact({candidate,recipientEmail},{workspaceId:candidate.workspaceId,userId:candidate.ownerUserId,
    authIdentityId:candidate.ownerIdentityId,authSessionId:candidate.ownerSessionId},candidate.grantId);
  if(checked.digest!==digest)throw new Error("SECRETARIAT_CANDIDATE_UNAVAILABLE");
  candidate=checked.candidate;recipientEmail=checked.recipientEmail;
  const date=new Intl.DateTimeFormat("de-AT",{dateStyle:"full",timeStyle:"short",timeZone:candidate.timeZone});
  const start=date.format(new Date(candidate.selectedStart)),end=date.format(new Date(candidate.selectedEnd));
  return <section aria-labelledby="secretariat-test-title" className="mx-auto w-full max-w-2xl space-y-6 p-4 sm:p-6">
    <header className="space-y-2">
      <h1 id="secretariat-test-title" className="text-2xl font-semibold">Internen Termintest prüfen</h1>
      <p>Prüfe die Angaben für diesen internen Test, bevor du ihn bestätigst.</p>
    </header>
    <dl className="divide-y divide-slate-200 rounded-lg border border-slate-200">
      <div className="grid gap-1 p-4 sm:grid-cols-3"><dt>Testempfänger</dt><dd className="font-medium sm:col-span-2">{recipientEmail}</dd></div>
      <div className="grid gap-1 p-4 sm:grid-cols-3"><dt>Organisator</dt><dd className="font-medium sm:col-span-2">{candidate.organizerName}</dd></div>
      <div className="grid gap-1 p-4 sm:grid-cols-3"><dt>Termin</dt><dd className="font-medium sm:col-span-2">{start} bis {end}<span className="block font-normal">Zeitzone: {candidate.timeZone}</span></dd></div>
      <div className="grid gap-1 p-4 sm:grid-cols-3"><dt>Titel</dt><dd className="font-medium sm:col-span-2">{candidate.eventTitle}</dd></div>
      <div className="grid gap-1 p-4 sm:grid-cols-3"><dt>Art und Zweck</dt><dd className="font-medium sm:col-span-2">Microsoft Teams · interner Test</dd></div>
    </dl>
    <form action={confirm} className="space-y-5">
      <input type="hidden" name="candidate" value={JSON.stringify(candidate)}/>
      <input type="hidden" name="digest" value={digest}/>
      <label className="flex items-start gap-3">
        <input className="mt-1" type="checkbox" name="confirmTest" value="yes" required/>
        <span>Ich bestätige den angezeigten internen Test mit diesem Testempfänger.</span>
      </label>
      <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900">Test bestätigen</button>
    </form>
  </section>;
}
