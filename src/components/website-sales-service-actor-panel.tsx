"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type { Project } from "@/lib/crm-types";
import { WebsiteSalesServiceProjectWritePanel } from "@/components/website-sales-service-project-write-panel";
import { getServiceProjectWritePending } from "@/lib/website-sales-service-project-write-client";
import { eligibleServiceActorScope, getServiceActorPending, provisionSalesServiceActor, reconcileSalesServiceActor,
  ServiceActorClientError, type ServiceActorFields, type ServiceActorScope } from "@/lib/website-sales-service-actor-client";

type Props = ServiceActorScope & { projects: Project[]; language: string };
export function WebsiteSalesServiceActorPanel({ workspaceId, actorId, sessionWorkspaceId, sessionRole, operatingModel,
  canManage, contextProjectId, projects, language }: Props) {
  const de = language === "de", id = useId();
  const scope = useMemo(() => ({ workspaceId, actorId, sessionWorkspaceId, sessionRole, operatingModel, canManage, contextProjectId }),
    [workspaceId, actorId, sessionWorkspaceId, sessionRole, operatingModel, canManage, contextProjectId]);
  const available = projects.filter(project => project.workspaceId === workspaceId && project.division === "WEB_DESIGN");
  const [draft, setDraft] = useState<ServiceActorFields>({ projectId: available.some(project => project.id === contextProjectId) ? contextProjectId! : "",
    email: "", name: "", authorityReference: "" });
  const pending = getServiceActorPending(scope);
  const [permissionBusy, setPermissionPending] = useState(false);
  const permissionPending = permissionBusy || Boolean(getServiceProjectWritePending(scope));
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<"saved" | "denied" | "unknown" | "notFound" | null>(null);
  const mounted = useRef(true), controller = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, [scope]);
  if (!eligibleServiceActorScope(scope)) return null;
  const value = pending?.fields ?? draft;
  const canSubmit = !working && !pending && !permissionPending && message !== "saved" && available.some(project => project.id === draft.projectId);
  const fieldClass = "min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-slate-950 disabled:bg-stone-100";
  const buttonClass = "min-h-11 rounded-md border border-stone-300 px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50";
  function change(field: keyof ServiceActorFields, next: string) {
    setDraft(current => ({ ...current, [field]: next })); setMessage(null);
  }
  async function run(reconcile: boolean) {
    if (working || controller.current || !eligibleServiceActorScope(scope) || !reconcile && !canSubmit) return;
    const active = new AbortController(); controller.current = active; setWorking(true); setMessage(null);
    try {
      const result = reconcile ? await reconcileSalesServiceActor(scope, active.signal) : await provisionSalesServiceActor(scope, draft, active.signal);
      if (mounted.current) setMessage(result ? "saved" : "notFound");
    } catch (error) {
      if (mounted.current) setMessage(error instanceof ServiceActorClientError && error.outcome === "DENIED" ? "denied" : "unknown");
    } finally {
      if (mounted.current) setWorking(false);
      if (controller.current === active) controller.current = null;
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void run(false); }
  const messages = de ? {
    saved: "Das nicht interaktive Dienstkonto ist bestätigt. Es hat ausschließlich Projekt-Leserechte; Workload und Maschinenfreigabe sind nicht eingerichtet.",
    denied: "Die Vorbereitung oder Berechtigung konnte nicht bestätigt werden. Es wurde keine erfolgreiche Anlage bestätigt.",
    unknown: "Der Ausgang ist ungeklärt. Nur den ursprünglichen Vorgang abgleichen; kein weiteres Konto anlegen.",
    notFound: "Noch keine bestätigte Anlage gefunden. Der ursprüngliche Vorgang bleibt gebunden; keine zweite Anlage starten.",
  } : {
    saved: "The non-interactive service account is confirmed. It has project read access only; no workload or machine grant is registered.",
    denied: "Preparation or authority could not be confirmed. No successful provisioning is confirmed.",
    unknown: "The outcome is unknown. Reconcile the original request; do not create another account.",
    notFound: "No committed provisioning found yet. The original request remains bound; do not start a second request.",
  };
  return <section className="min-w-0 space-y-4 rounded-lg border border-stone-200 bg-white p-5" aria-labelledby={id + "-title"} data-service-actor-provisioner>
    <div><h3 id={id + "-title"} className="text-lg font-semibold text-slate-950">{de ? "Sales-Dienstkonto" : "Sales service account"}</h3>
      <p className="mt-2 max-w-prose text-sm text-stone-600">{de ? "Eigenes Konto ohne interaktive Anmeldung. Es erhält nur Leserechte für ein bestehendes internes Webdesign-Projekt. Die aktuellen Owner- und Projektrechte werden beim Speichern erneut geprüft." : "A separate account without interactive sign-in. It receives read access to an existing internal Web Design project. Current Owner and project authority are rechecked when saving."}</p></div>
    {message ? <p role="status" className="rounded-md border border-stone-200 bg-stone-50 p-3 text-sm">{messages[message]}</p> : null}
    {pending?.state === "INVALID" || pending?.state === "SCOPE_CHANGED" ? <p role="alert" className="text-sm text-amber-900">{de
      ? "Ein ursprünglicher Vorgang ist nicht in diesem Kontext verfügbar. Zum ursprünglichen Konto-, Workspace- und Projektkontext zurückkehren; keine neue Anlage starten."
      : "An original request is unavailable in this context. Return to its original account, workspace and project context; do not start a new request."}</p> : null}
    <form onSubmit={submit} className="space-y-4">
      <fieldset disabled={working || Boolean(pending) || permissionPending} className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-1 text-sm font-medium" htmlFor={id + "-project"}>{de ? "Projekt" : "Project"}
          <select id={id + "-project"} required value={value.projectId} onChange={event => change("projectId", event.target.value)} className={fieldClass}>
            <option value="">{de ? "Vorhandenes Projekt wählen" : "Choose an existing project"}</option>
            {available.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select></label>
        <label className="grid gap-1 text-sm font-medium" htmlFor={id + "-email"}>{de ? "Neue Dienstadresse" : "New service address"}
          <input id={id + "-email"} required type="email" autoComplete="off" maxLength={254} value={value.email} onChange={event => change("email", event.target.value)} className={fieldClass} /></label>
        <label className="grid gap-1 text-sm font-medium" htmlFor={id + "-name"}>{de ? "Anzeigename" : "Display name"}
          <input id={id + "-name"} required minLength={2} maxLength={160} autoComplete="off" value={value.name} onChange={event => change("name", event.target.value)} className={fieldClass} /></label>
        <label className="grid gap-1 text-sm font-medium" htmlFor={id + "-authority"}>{de ? "Autoritätsreferenz" : "Authority reference"}
          <input id={id + "-authority"} required maxLength={200} autoComplete="off" value={value.authorityReference} onChange={event => change("authorityReference", event.target.value)} className={fieldClass} /></label>
      </fieldset>
      {!pending && !permissionPending ? <button type="submit" disabled={!canSubmit} className={buttonClass + " bg-slate-950 text-white"}>{working ? (de ? "Wird geprüft …" : "Checking …") : (de ? "Dienstkonto anlegen" : "Create service account")}</button> : null}
    </form>
    {pending ? <button type="button" className={buttonClass} disabled={working || pending.state !== "UNKNOWN"} onClick={() => void run(true)}>{de ? "Ursprünglichen Vorgang abgleichen" : "Reconcile original request"}</button> : null}
    <WebsiteSalesServiceProjectWritePanel {...scope} projects={projects} language={language}
      blockedByProvision={working || Boolean(pending)} onPendingChange={setPermissionPending} />
  </section>;
}
