// DBA-only module. Never import into a route. No credentials in argv/env.
// Called by the protected operator with a distinct issuer and independently
// enrolled database, existing identity custodians and signed release record.
import "server-only";
import type { Client } from "pg";
import { firstSalesRegistrar } from "../src/lib/db/bd-sales-host";
import { assertRegistrarEnded, issueFirstPair } from "./crm-bd-sales-install.mjs";

type Args = Parameters<typeof firstSalesRegistrar>;
type Receipt = Parameters<ReturnType<typeof firstSalesRegistrar>>[0];
type Proof = Readonly<{
  state:"PAIR_CATALOG_CONFIRMED";
  project:string;branch:string;ws:string;target:string;baseline:string;
  xid:string;pid:number;install:string;inverse:string;catalog:string;
}>;
type Window = Readonly<{
  enrolled:Args[0];ownerActor:string;expiresMs:number;stop:AbortSignal;
  registrarPassword:Args[4];observerPassword:Args[5];
  freshDirectAdmin:()=>Promise<Client>;
  verifiedInstall:Proof;
  // Returns the SHA256 of the exclusive durable pre-commit record, read back independently.
  persist:(record:unknown)=>Promise<string>;
  // Separate supervisor must hold the original identity and deadline;
  // closing access must work even when this process has exited.
  verifyShutdown:(transportOid:number,observerOid:number,end:number)=>Promise<void>;
}>;

export function bindFirstInternalPair(w:Window){
  let used=false;
  const {freshDirectAdmin,verifiedInstall,ownerActor,persist,stop,expiresMs,enrolled}=w;
  return async (input:Receipt)=>{
    if(used)throw new Error("BD_SALES_RECONCILE_ONLY");
    used=true;
    const receipt=Object.freeze({...input});
    const until=Math.min(expiresMs,Date.parse(receipt.validUntil));
    if(stop.aborted||enrolled.revoked.aborted||until<=Date.now()+60000||
      !Number.isSafeInteger(until)||until>Date.now()+900000||enrolled.expiresMs<until)
      throw new Error("BD_SALES_WINDOW_CLOSED");
    await w.verifyShutdown(42270731,42270733,until-30000);
    const registerOnce=firstSalesRegistrar(enrolled,ownerActor,until-30000,stop,
      w.registrarPassword,w.observerPassword);
    const result=await issueFirstPair({
      openAdmin:freshDirectAdmin,proof:verifiedInstall,receipt,registerOnce,until,persist,
      signal:AbortSignal.any([enrolled.revoked,stop,AbortSignal.timeout(until-Date.now())]),
    });
    if(result.state!=="PAIR_READ_BACK"||result.taskCreated!==false||
       result.grantRegistered!==false||stop.aborted||enrolled.revoked.aborted||Date.now()>=until)
      throw new Error("BD_SALES_RECONCILE_ONLY");
    await assertRegistrarEnded(await freshDirectAdmin());
    return result;
  };
}
