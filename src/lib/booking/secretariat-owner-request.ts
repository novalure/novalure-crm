import "server-only";

/** Require the exact JSON serialization produced by the client. A duplicate
 * property, alternate escape or noncanonical representation is rejected at
 * every object depth before any field is interpreted. */
export function parseSecretariatOwnerRequest(text:string):unknown {
  if(typeof text!=="string"||Buffer.byteLength(text,"utf8")>32_768)throw new Error("SECRETARIAT_OWNER_REQUEST_INVALID");
  try {const value:unknown=JSON.parse(text);
    if(JSON.stringify(value)!==text)throw new Error("invalid");
    return value;
  } catch {throw new Error("SECRETARIAT_OWNER_REQUEST_INVALID");}
}
