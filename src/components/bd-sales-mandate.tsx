"use client";

import { useRef, useState } from "react";
import { csrfFetch } from "@/lib/security/csrf-client";

export function SalesMandate({actor,workspace,project,name}: {
  actor:string; workspace:string; project:string; name:string;
}) {
  const busy = useRef(false);
  const [message,setMessage] = useState("");
  const [until,setUntil] = useState("");
  const [approved,setApproved] = useState(false);
  async function issue() {
    if (busy.current || !approved) return;
    if (!(Date.parse(until)>Date.now())) { setApproved(false); setUntil(""); return; }
    const correlationId = crypto.randomUUID();
    busy.current=true;
    setMessage("Das CRM prüft das Mandat.");
    try {
      const result=await csrfFetch(new URL("/api/settings/access/bd-sales-mandate?workspaceId="+workspace,window.location.origin),{
        method:"POST",credentials:"same-origin",redirect:"error",cache:"no-store",
        headers:{"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID(),
          "X-Correlation-Id":correlationId,"X-Novalure-Expected-Actor":actor},
        body:JSON.stringify({operation:"bd-sales-v1.provision-pair",projectId:project,
          approvalMode:"crm-owner-mfa-v1",decision:"APPROVE",validUntil:new Date(until).toISOString()}),
      });
      if(!result.ok) throw new Error();
      const data=await result.json();
      if(typeof data.reference!=="string" || !/^[0-9a-f-]{36}$/.test(data.reference) ||
        typeof data.originalDigest!=="string" || !/^[a-f0-9]{64}$/.test(data.originalDigest) ||
        data.validUntil!==new Date(until).toISOString()) throw new Error();
      setMessage("Mandat gespeichert. Referenz "+data.reference+" · SHA-256 "+data.originalDigest);
    } catch {
      setMessage("Abschluss unklar. Bitte vor einer weiteren Freigabe die CRM-Quittung zu diesem Vorgang prüfen lassen. Vorgangsnummer " + correlationId);
    }
  }
  return <section aria-label="Mandat für den internen Vertrieb">
    <h3>Mandat für den internen Vertrieb</h3>
    <p>Für {name} sollen zwei getrennte technische Konten ohne persönliche Anmeldung eingerichtet werden.
      Nur der Sales-Empfänger darf in diesem Projekt lesen und Deals bearbeiten.
      Mit meiner MFA-bestätigten Sitzung erteile ich die einzige fachliche Freigabe. Das CRM prüft die Speicherung unabhängig. Es wird keine Aufgabe erstellt und keine Nachricht versendet.</p>
    <label>Gültig bis (Ortszeit, höchstens bis zum Sitzungsende)
      <input type="datetime-local" value={until} disabled={!!message}
        onChange={event=>{setUntil(event.target.value);setApproved(false);}} />
    </label>
    <label><input type="checkbox" checked={approved} disabled={!!message || !until}
      onChange={event=>setApproved(event.target.checked)} /> Ich bestätige diesen Umfang für {name}.</label>
    <button type="button" disabled={!approved || !!message} onClick={issue}>Mandat verbindlich freigeben</button>
    <p role="status" style={{overflowWrap:"anywhere"}}>{message}</p>
  </section>;
}
