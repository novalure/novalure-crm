"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type { Project } from "@/lib/crm-types";
import { eligibleServiceActorScope, type ServiceActorScope } from "@/lib/website-sales-service-actor-client";
import { getServiceProjectWritePending, readServiceProjectPermission, reconcileServiceProjectWrite, setServiceProjectWrite,
  type ServiceProjectPermission } from "@/lib/website-sales-service-project-write-client";

type Props = ServiceActorScope & { projects: Project[]; language: string; blockedByProvision: boolean; onPendingChange: (pending: boolean) => void };
export function WebsiteSalesServiceProjectWritePanel({ projects, language, blockedByProvision, onPendingChange, ...input }: Props) {
  const { workspaceId, actorId, sessionWorkspaceId, sessionRole, operatingModel, canManage, contextProjectId } = input;
  const scope = useMemo(() => ({ workspaceId, actorId, sessionWorkspaceId, sessionRole, operatingModel, canManage, contextProjectId }),
    [workspaceId, actorId, sessionWorkspaceId, sessionRole, operatingModel, canManage, contextProjectId]);
  const de = language === "de", id = useId(), available = projects.filter(p => p.workspaceId === workspaceId && p.division === "WEB_DESIGN");
  const [projectId, selectProject] = useState(available.some(p => p.id === contextProjectId) ? contextProjectId! : "");
  const [serviceActorId, selectActor] = useState(""), [snapshot, setSnapshot] = useState<ServiceProjectPermission | null>(null);
  const [edit, setEdit] = useState(false), [authority, setAuthority] = useState(""), [reviewed, setReviewed] = useState(false);
  const pending = getServiceProjectWritePending(scope);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<"saved" | "unknown" | "notFound" | "denied" | null>(null);
  const mounted = useRef(true), controller = useRef<AbortController | null>(null);
  useEffect(() => { mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); }; }, [scope]);
  if (!eligibleServiceActorScope(scope)) return null;
  const field = "min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm disabled:bg-stone-100";
  const button = "min-h-11 rounded-md border border-stone-300 px-4 py-2 text-sm font-semibold disabled:opacity-50";
  async function run(mode: "read" | "set" | "reconcile") {
    if (controller.current || busy || blockedByProvision) return;
    const active = new AbortController(); controller.current = active; setBusy(true); setMessage(null); if (mode !== "read") onPendingChange(true);
    try {
      if (mode === "read") {
        if (!available.some(p => p.id === projectId)) return;
        const value = await readServiceProjectPermission(scope, { projectId, serviceActorId: serviceActorId.trim() }, active.signal);
        if (mounted.current) { setSnapshot(value); setEdit(value.canEditDeals); setAuthority(""); setReviewed(false); }
      } else {
        if (mode === "set" && (!snapshot || !reviewed || !authority.trim())) return;
        const value = mode === "reconcile" ? await reconcileServiceProjectWrite(scope, active.signal)
          : await setServiceProjectWrite(scope, { projectId: snapshot!.projectId, serviceActorId: snapshot!.serviceActorId,
            permissionId: snapshot!.permissionId, serviceAuthorityReference: snapshot!.serviceAuthorityReference,
            expectedPermissionVersion: snapshot!.version, canEditDeals: edit, authorityReference: authority }, active.signal);
        if (mounted.current) { setSnapshot(null); setReviewed(false); setMessage(value ? "saved" : "notFound"); }
      }
    } catch { if (mounted.current) { setSnapshot(null); setReviewed(false); setMessage(getServiceProjectWritePending(scope) ? "unknown" : "denied"); } }
    finally { if (mounted.current) { const next = getServiceProjectWritePending(scope); onPendingChange(Boolean(next)); setBusy(false); } if (controller.current === active) controller.current = null; }
  }
  function submit(e: FormEvent<HTMLFormElement>) { e.preventDefault(); void run("set"); }
  function invalidate() { setSnapshot(null); setReviewed(false); setMessage(null); }
  const messages = de ? {
    saved: "Die ursprüngliche Änderung ist bestätigt. Für weitere Rechte den aktuellen Stand erneut lesen. Keine Maschinenfreigabe wurde angelegt oder geändert.",
    unknown: "Der Ausgang ist ungeklärt. Nur den ursprünglichen Vorgang abgleichen; keine neue Änderung starten.",
    notFound: "Noch kein bestätigter Beleg. Das Original bleibt gebunden; keine neue Änderung starten.",
    denied: "Berechtigung oder aktuelles Dienstprofil konnte nicht bestätigt werden. Keine erfolgreiche Änderung bestätigt.",
  } : {
    saved: "The original change is confirmed. Read current state again before another change. No machine grant was created or changed.",
    unknown: "The outcome is unknown. Reconcile only the original request; do not start a new change.",
    notFound: "No committed receipt yet. The original remains bound; do not start a new change.",
    denied: "Current authority or service profile could not be confirmed. No successful change is confirmed.",
  };
  return <section className="space-y-4 rounded-lg border border-stone-200 p-4" aria-labelledby={id + "-title"}>
    <h4 id={id + "-title"} className="font-semibold">{de ? "Projekt-Schreibrecht für ein bestehendes Dienstkonto" : "Project write access for an existing service account"}</h4>
    <p className="text-sm text-stone-600">{de ? "Leserechte bleiben erhalten. Nur Bearbeiten kann ausdrücklich freigegeben oder widerrufen werden. Verschieben, Abschließen und Wiederöffnen bleiben gesperrt. Bestehende Maschinenfreigaben werden nicht erweitert; alte Schreibfreigaben müssen vor erneuter Aktivierung getrennt zurückgenommen sein." : "Read access is retained. Only editing can be explicitly granted or revoked. Moving, closing and reopening remain denied. Existing machine grants are not expanded; old write grants must be retired separately before reactivation."}</p>
    {message ? <p role="status" className="text-sm">{messages[message]}</p> : null}
    {pending?.state === "INVALID" || pending?.state === "SCOPE_CHANGED" ? <p role="alert" className="text-sm text-amber-900">{de ? "Zum ursprünglichen Konto-, Workspace- und Projektkontext zurückkehren. Beschädigte Originale über die Administration klären." : "Return to the original account, workspace and project context. Resolve damaged originals through administration."}</p> : null}
    <fieldset disabled={busy || Boolean(pending) || blockedByProvision} className="grid gap-3 sm:grid-cols-2">
      <label htmlFor={id + "-project"} className="grid gap-1 text-sm">{de ? "Vorhandenes Projekt" : "Existing project"}
        <select id={id + "-project"} className={field} value={projectId} onChange={e => { selectProject(e.target.value); invalidate(); }}>
          <option value="">{de ? "Projekt wählen" : "Choose project"}</option>{available.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
      <label htmlFor={id + "-actor"} className="grid gap-1 text-sm">{de ? "Bestätigte Dienstkonto-ID" : "Confirmed service member ID"}
        <input id={id + "-actor"} className={field} value={serviceActorId} autoComplete="off" onChange={e => { selectActor(e.target.value); invalidate(); }} /></label>
      <button type="button" className={button} disabled={!projectId || !serviceActorId.trim()} onClick={() => void run("read")}>{de ? "Aktuelles Dienstprofil lesen" : "Read current service profile"}</button>
    </fieldset>
    <form onSubmit={submit} className="space-y-3">
      <fieldset disabled={busy || Boolean(pending) || blockedByProvision || !snapshot} className="space-y-3">
        {snapshot ? <p className="text-sm">{de ? "Berechtigungsversion" : "Permission version"}: {snapshot.version} · {de ? "Dienstautorität" : "Service authority"}: {snapshot.serviceAuthorityReference}</p> : null}
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={edit} disabled={busy || Boolean(pending) || blockedByProvision || !snapshot || snapshot.memberStatus !== "active" && !edit} onChange={e => { setEdit(e.target.checked); setReviewed(false); }} />{de ? "Bearbeiten ausdrücklich erlauben" : "Explicitly allow editing"}</label>
        <label htmlFor={id + "-authority"} className="grid gap-1 text-sm">{de ? "Autorität für genau diese Rechteänderung" : "Authority for this exact permission change"}<input id={id + "-authority"} className={field} required maxLength={200} value={authority} autoComplete="off" onChange={e => { setAuthority(e.target.value); setReviewed(false); }} /></label>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" required checked={reviewed} onChange={e => setReviewed(e.target.checked)} />{de ? "Dienstkonto, Projekt, Version und gewählte Freigabe/Widerruf sind geprüft." : "Service member, project, version and selected grant/revocation are reviewed."}</label>
        {!pending ? <button type="submit" className={button} disabled={busy || !snapshot || !reviewed || !authority.trim()}>{de ? "Ausgewählte Berechtigung speichern" : "Save selected permission"}</button> : null}
      </fieldset>
    </form>
    {pending ? <button type="button" className={button} disabled={busy || pending.state !== "UNKNOWN"} onClick={() => void run("reconcile")}>{de ? "Ursprüngliche Rechteänderung abgleichen" : "Reconcile original permission change"}</button> : null}
  </section>;
}
