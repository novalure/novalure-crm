"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Notice } from "@/components/ui/status";
import { Surface } from "@/components/ui/surface";
import { getWebsiteSalesCopy } from "@/lib/website-sales-copy";
import { DiscoveryClientError, discoveryPending, matchDiscovery, parseDiscoveryPreparation,
  recoverDiscovery, registerDiscovery, subscribeDiscoveryPending } from "@/lib/website-sales-discovery-client";
import type { WebsiteSalesDiscoveryCandidate, WebsiteSalesDiscoveryMatch, WebsiteSalesDiscoveryReceipt } from "@/lib/website-sales-discovery";

type Props = { workspaceId: string; actorId: string; projectId: string; language: string; canWrite: boolean; blocked: boolean;
  onRegistered: (receipt: WebsiteSalesDiscoveryReceipt) => void };
export function WebsiteSalesDiscoveryPanel({ workspaceId, actorId, projectId, language, canWrite, blocked, onRegistered }: Props) {
  const copy = getWebsiteSalesCopy(language).discovery, id = useId().replace(/:/g, "");
  const [candidate, setCandidate] = useState<WebsiteSalesDiscoveryCandidate | null>(null);
  const [match, setMatch] = useState<WebsiteSalesDiscoveryMatch | null>(null);
  const [original, setOriginal] = useState(() => discoveryPending(workspaceId, actorId));
  const [company, setCompany] = useState(""), [location, setLocation] = useState("");
  const [reason, setReason] = useState(""), [reviewed, setReviewed] = useState(false), [working, setWorking] = useState(false);
  const [message, setMessage] = useState<"invalidSource" | "denied" | "unknown" | "saved" | "notFound" | null>(null);
  const generation = useRef(0), mounted = useRef(true), controller = useRef<AbortController | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => subscribeDiscoveryPending(() => setOriginal(discoveryPending(workspaceId, actorId))), [workspaceId, actorId]);
  const source = original?.request?.candidate ?? candidate;
  const locations = match?.locations.filter(row => row.companyId === company) ?? [];
  const date = (value: string) => new Intl.DateTimeFormat(language === "de" ? "de-AT" : "en-IE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  function invalidate() { setMatch(null); setCompany(""); setLocation(""); setReason(""); setReviewed(false); setMessage(null); }
  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0], token = ++generation.current;
    controller.current?.abort(); invalidate(); setCandidate(null);
    if (!file) return;
    setWorking(true);
    try {
      if (file.size > 65_536) throw Error();
      const parsed = parseDiscoveryPreparation(await file.text());
      if (mounted.current && generation.current === token) setCandidate(parsed);
    } catch { if (mounted.current && generation.current === token) setMessage("invalidSource"); }
    finally { if (mounted.current && generation.current === token) setWorking(false); }
  }
  async function matchSource() {
    if (!candidate || original || working || blocked || !projectId) return;
    const token = ++generation.current; invalidate(); setWorking(true);
    controller.current?.abort(); controller.current = new AbortController();
    try {
      const result = await matchDiscovery(workspaceId, actorId, projectId, candidate, controller.current.signal);
      if (mounted.current && generation.current === token) setMatch(result);
    } catch { if (mounted.current && generation.current === token) setMessage("denied"); }
    finally { if (mounted.current && generation.current === token) setWorking(false); }
  }
  function saved(receipt: WebsiteSalesDiscoveryReceipt) {
    if (!mounted.current) return;
    setOriginal(null); setMessage("saved"); setMatch(null); setCandidate(null); setReviewed(false);
    onRegistered(receipt);
  }
  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!candidate || !match || !company || locations.length && !location || !reviewed || reason.trim().length < 10
      || !canWrite || blocked || working || original) return;
    setWorking(true); setMessage(null);
    try {
      saved(await registerDiscovery(workspaceId, actorId, projectId, candidate, match.matchDigest, {
        companyId: company === "new" ? null : company, locationId: location || null, createCompany: company === "new",
        contactId: null, createContact: false, reviewed: true, reason: reason.trim(),
      }));
    } catch (error) { if (mounted.current) setMessage(error instanceof DiscoveryClientError && error.outcome === "DENIED" ? "denied" : "unknown"); }
    finally { if (mounted.current) setWorking(false); }
  }
  async function recover(mode: "reconcile" | "retry") {
    if (working || original?.state === "IN_FLIGHT" || original?.recoveryError || mode === "retry" && (!canWrite || blocked)) return;
    setWorking(true); setMessage(null);
    try {
      const receipt = await recoverDiscovery(workspaceId, actorId, mode);
      if (receipt) saved(receipt); else if (mounted.current) setMessage("notFound");
    } catch { if (mounted.current) setMessage("unknown"); }
    finally { if (mounted.current) setWorking(false); }
  }
  return <Surface className="space-y-5" data-website-sales-discovery aria-labelledby={id + "-title"}>
    <div><h3 id={id + "-title"} className="text-lg font-semibold text-slate-950">{copy.title}</h3><p className="mt-2 max-w-prose text-sm text-stone-600">{copy.intro}</p></div>
    {message ? <Notice tone={message === "saved" ? "success" : "warning"} announce="polite">{copy[message]}</Notice> : null}
    {original ? <Notice tone="warning" announce="polite">
      <p>{original.recoveryError ? copy.recoveryInvalid : copy.unknown}</p>
      {!original.recoveryError ? <div className="mt-3 flex flex-wrap gap-3">
        <Button variant="secondary" disabled={working || original.state === "IN_FLIGHT"} onClick={() => void recover("reconcile")}>{copy.reconcile}</Button>
        {original.notFound ? <Button disabled={working || !canWrite || blocked} onClick={() => void recover("retry")}>{copy.retry}</Button> : null}
      </div> : null}
    </Notice> : <Field htmlFor={id + "-source"} label={copy.file} hint={copy.fileHint}>
      <Input id={id + "-source"} type="file" accept=".json,application/json" disabled={working || blocked || !projectId} onChange={event => void readFile(event)} className="min-h-11 w-full" />
    </Field>}
    {source ? <div className="space-y-4 rounded-lg border border-stone-200 p-4" data-discovery-source>
      <div><h4 className="font-semibold text-slate-950">{source.companyName}</h4><p className="mt-1 text-sm text-stone-700">{source.address} · {source.locationLabel} · {copy.ireland}</p>{source.domain ? <p className="mt-1 break-all text-sm">{source.domain}</p> : null}</div>
      <div className="space-y-3">{source.sourceReferences.map(reference => <details key={reference.sourceId} className="rounded border border-stone-200 p-3">
        <summary className="min-h-11 cursor-pointer break-words py-2 text-sm font-medium">{copy.source}: {new URL(reference.sourceUrl).hostname}</summary>
        <a href={reference.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center break-all text-sm text-blue-800 underline underline-offset-4">{copy.openSource}</a>
        <blockquote className="whitespace-pre-wrap break-words text-sm text-stone-700">{reference.quote}</blockquote>
        <p className="mt-2 text-xs text-stone-600">{copy.observed}: {date(reference.observedAt)} · {copy.expires}: {date(reference.validUntil)}</p>
      </details>)}</div>
      {!original ? <Button variant="secondary" disabled={working || blocked || !projectId} onClick={() => void matchSource()}>{working ? copy.working : copy.match}</Button> : null}
    </div> : null}
    {match && !original ? <form onSubmit={event => void register(event)} className="space-y-4" data-discovery-decision>
      <Notice>{match.status === "MATCH" ? copy.matched : match.status === "AMBIGUOUS" ? copy.ambiguous : copy.newCandidate}</Notice>
      {!canWrite ? <Notice>{copy.readOnly}</Notice> : null}
      <fieldset disabled={working || blocked || !canWrite} className="grid gap-4">
        <Field htmlFor={id + "-company"} label={copy.company} required>
          <Select id={id + "-company"} value={company} required className="min-h-11 w-full" onChange={event => { setCompany(event.target.value); setLocation(""); setReviewed(false); }}>
            <option value="">{copy.choose}</option>{match.companies.map(row => <option key={row.companyId} value={row.companyId}>{row.name}</option>)}
            {!match.companies.some(row => row.reasons.includes("EXACT_NORMALIZED_NAME")) ? <option value="new">{copy.createCompany}</option> : null}
          </Select>
        </Field>
        {company ? locations.length ? <Field htmlFor={id + "-location"} label={copy.location} required>
          <Select id={id + "-location"} value={location} required className="min-h-11 w-full" onChange={event => { setLocation(event.target.value); setReviewed(false); }}>
            <option value="">{copy.choose}</option>{locations.map(row => <option key={row.locationId} value={row.locationId}>{row.address}</option>)}
          </Select>
        </Field> : <p className="text-sm text-stone-700">{copy.newLocation}</p> : null}
        <Field htmlFor={id + "-reason"} label={copy.reason} required><Textarea id={id + "-reason"} value={reason} onChange={event => { setReason(event.target.value); setReviewed(false); }} required minLength={10} maxLength={1000} rows={3} className="w-full" /></Field>
        <label className="flex min-h-11 items-start gap-3 text-sm" htmlFor={id + "-reviewed"}>
          <input id={id + "-reviewed"} type="checkbox" required checked={reviewed} onChange={event => setReviewed(event.target.checked)} className="mt-1 size-5 shrink-0" /><span>{copy.reviewed}</span>
        </label>
        <Button type="submit" disabled={!company || Boolean(locations.length && !location) || !reviewed || reason.trim().length < 10} className="min-h-11 justify-self-start">{copy.register}</Button>
      </fieldset>
    </form> : null}
  </Surface>;
}
