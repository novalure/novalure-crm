# Read-only workspace task agenda

`ListOpenTasks` extends the existing Production-only
`POST /api/integrations/evelyn/access` receiver and
`crm-workspace-task-access-v1` signature domain. It uses the same registered
service identity, workspace grant, receiver binding, nonce lifetime and current
membership checks as `CountOpenTasks`.

The request retains exactly these six fields: `contractVersion`, `operation`,
`correlationId`, `idempotencyKey`, `expectedVersion`, `patch`. The new operation
requires `expectedVersion: null` and an empty `patch`. The caller cannot supply
a workspace, actor, project, date, timezone or list limit.

The existing response envelope contains:

```ts
data: {
  asOf: string; // One database statement timestamp, ISO datetime.
  total: number; // All currently readable open tasks before the fixed limit.
  tasks: Array<{
    taskId: string;
    title: string; // At most 240 UTF-16 code units, without splitting a pair.
    dueDate: string | null; // YYYY-MM-DD in the CRM's Europe/Vienna timezone.
    priority: "Hoch" | "Mittel" | "Normal";
    urgencyReasons: Array<"overdue" | "due_today" | "high_priority">;
  }>;
}
```

At most eight tasks are returned, ordered by the existing due-date, priority and
stable task-ID convention. `total > tasks.length` means the list is incomplete;
consumers must disclose that limit and must not infer the urgency of omitted
tasks. There is no `truncated` response field. An empty `urgencyReasons` array is
valid for an open task that is neither overdue, due today nor high priority.

The server uses the existing `taskDueState` conversion and the shared daily
queue predicate. Reasons use the full original deadline and the common `asOf`;
the displayed date does not replace the deadline. Today and overdue remain
disjoint groups, date-only deadlines retain their local end-of-day convention,
and an invalid or absent deadline yields a null date. High priority can still
be a reason without a valid deadline.

Only `NOVALURE_INTERNAL` / `crm_sales`, open tasks and an enabled task module
qualify. The existing synthetic Website Sales exclusion is preserved. Project
reads use current `crm_project_access(..., false)`; projectless tasks require
the existing workspace-manager check. The canonical permission function
includes inherited workspace-manager authority. A false project permission row
alone does not revoke that authority. This change adds no grant, membership,
role or broader tenant access and does not change count/status/edit semantics.

The read records its normal immutable access event and consumes its nonce, but
does not mutate a task or create a business command receipt. Install the narrow
manual `migrations/staged/evelyn_workspace_task_list_access.sql` extension after
the existing workspace-task access stage and before deploying this receiver.
It extends only the event operation constraint under the existing metadata
owner. Do not edit or reinstall the already deployed original stage, register
new grants, or add this manual stage to the automatic migration inventory.

Use the existing Core profile tests for real isolated PostgreSQL, authorization,
scope, nonce, event and revocation coverage, and the existing daily queue tests
for date/priority behavior. Native target installation and protected release
evidence remain separate from those isolated component results.
