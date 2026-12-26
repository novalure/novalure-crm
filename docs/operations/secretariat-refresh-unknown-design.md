# Secretariat booking: unconfirmed Microsoft refresh

Status: local design and staged experiments only. No stage in this document is
permission to install a migration, enable an endpoint, access a mailbox or call
Microsoft. The pilot provider remains closed. The existing general Booking
refresh flow is not yet protected by the staged attempt model.

A refresh can change provider state before the database confirms its token
write. A timeout, malformed response, process termination, database error or
lost commit acknowledgement after the request begins does not establish that
Microsoft did nothing. A later `invalid_grant` is not proof of no earlier
rotation. Never repeat the refresh or proceed to a booking solely because the
outcome is unknown.

The intended path is:

1. Authenticate a separately scoped workload and verify a purpose-specific
   start signature using its locked registry key. Lock the actual Microsoft
   connection, its revision and the previously recorded ciphertext digest.
   Create exactly one `PENDING` attempt per connection in a transaction. The
   attempt records the start grant, principal and source digest, not a token.
2. Obtain an explicit commit acknowledgement and check the returned deadline
   with the database clock. An unknown or expired commit is not a send permit.
   The signed request, a positive SQL result and a caller-supplied flag are not
   substitutes for a verified host or for that acknowledgement.
3. Only the protected host which owns that exact attempt may execute the one
   provider request. A successful result requires a separate qualified result
   authority: the actual response must be tied to the original request, current
   account and exact old and new credential values. A hash supplied by an
   arbitrary caller does not establish response provenance.
4. In one transaction, lock and recheck the attempt and connection, compare the
   old credential digest, save the actual new encrypted token/expiry/scopes,
   record the new credential evidence and transition to `RESOLVED`. A late
   validated response may resolve `REVIEW`; its original task ID is retained.
   Loss of this response or an unknown save commit leaves the case unresolved.
5. On a directly observed unknown result, or on an expired lease noticed by a
   qualified scanner, create one neutral internal review task and transition
   the attempt to `REVIEW` atomically. This does not claim that a token was lost
   or that a request reached Microsoft. `PENDING` and `REVIEW` both block a
   second attempt regardless of lease expiry or grant rotation. A process
   that crashed before sending may also require the same neutral review.

Isolated tests cover attempt transitions, the one-open constraint, a separate
start grant, a PENDING-start transaction, separate review grant/nonce and one
task/audit per attempt. The latest attempt schema includes additional source
fields; the start transaction has not been retested on that exact schema. A separate owner display
contract reads a bound open task and returns only neutral references; it is not
active. Test wrappers and in-memory removal of `NOT_QUALIFIED` are not release
evidence. The source Connection must remain bound to the exact workspace and
organizer without substituting the recovery service actor for that organizer.

Before a real pilot, all of these are still required:

- An isolated OIDC/signature-verifying host, independently provisioned keys,
  a non-oracular issuer and protected executor credentials. Database claims and
  injected callbacks alone do not authenticate the service.
- A confirmed-commit start integrated into the shared credential path, with
  consistent workspace/organizer/connection lock order and a durable gate
  covering Connection POST, PUT, booking, refresh and disconnect. Existing
  direct DB mutation and legacy paths must not bypass the gate.
- A separately qualified late-result/token-save path, including actual provider
  response provenance, commit-unknown handling and a current credential
  attestation. No retry or automatic `RESOLVED` on a caller assertion.
- A real, authenticated owner data source and no-store UI, with the session
  deadline checked before and after the confirmed read commit. A closed or
  missing task, owner/connection mismatch or expired session fails closed.
- Exact target ACL/RLS/trigger and runtime-role qualification, including proof
  that provider side effects and local transaction failures are handled. The
  proposed synchronous invalidation trigger can fail after Microsoft already
  rotated a token and is therefore not safe to activate merely from DB tests.
- Explicit administrative/privacy deletion and retention design. The staged
  immutable identity registry references the Connection without cascade and
  can block deletion; `NOT_QUALIFIED` must remain until that is resolved.
