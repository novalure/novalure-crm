/** Compare server-verified facts inside the receiver's existing transaction.
 * The caller authenticates the workload, locks its scoped registration and checks
 * the operation-specific policy. Never hydrate the registration from request JSON. */
export type DepartmentConnectionScope = Readonly<{
  departmentId: string;
  serviceActorId: string;
  workloadId: string;
  tenantId: string;
  projectId: string;
  operation: string;
  channel: string;
}>;

export type DepartmentConnectionRegistration = Readonly<{
  scope: DepartmentConnectionScope;
  registrationId: string;
  authorityReference: string;
  expiresAt: number;
  revokedAt: number | null;
}>;

const dimensions = [
  "departmentId", "serviceActorId", "workloadId", "tenantId", "projectId", "operation", "channel",
] as const;
const exactIdentifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;

export function matchesDepartmentConnection(
  registration: DepartmentConnectionRegistration | null,
  required: DepartmentConnectionScope,
  now = Date.now(),
): boolean {
  if (!registration || !registration.scope || !required || registration.revokedAt !== null ||
      !Number.isFinite(now) || !Number.isFinite(registration.expiresAt) || registration.expiresAt <= now ||
      typeof registration.registrationId !== "string" || !exactIdentifier.test(registration.registrationId) ||
      typeof registration.authorityReference !== "string" || !registration.authorityReference.trim()) return false;
  return dimensions.every(key => typeof required[key] === "string" && exactIdentifier.test(required[key]) &&
    required[key] === registration.scope[key]);
}
