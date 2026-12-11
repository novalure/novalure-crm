import assert from "node:assert/strict";
import test from "node:test";
import { prepareSecretariatRefreshReviewDisplay } from "../src/lib/booking/secretariat-refresh-review-display";
import { SecretariatRefreshReview } from "../src/components/secretariat-refresh-review";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const row={taskId:id(1),workspaceId:id(2),ownerUserId:id(3),connectionId:id(4),refreshAttemptId:id(5),
  purpose:"secretariat_booking_refresh_review",status:"open",createdAt:"2026-12-11T12:00:00.000Z"};
const viewer={workspaceId:row.workspaceId,userId:row.ownerUserId};

test("refresh review display accepts only the matching neutral open task",()=>{
  const task=prepareSecretariatRefreshReviewDisplay(row,viewer);assert.ok(Object.isFrozen(task));
  const rendered=JSON.stringify(SecretariatRefreshReview({row,viewer}));
  assert.match(rendered,/Kalenderverbindung prüfen/);assert.match(rendered,/interne Prüfung/);
  assert.doesNotMatch(rendered,/Tokenverlust|gesendet|eingewilligt|synthetic@example/);
  assert.equal(rendered.includes(row.connectionId),false);assert.equal(rendered.includes(row.refreshAttemptId),false);
});

test("refresh review display rejects other owners, workspaces, purposes and injected content",()=>{
  for(const [input,actualViewer] of [[row,{...viewer,userId:id(9)}],[row,{...viewer,workspaceId:id(9)}],
    [{...row,purpose:"crm_sales"},viewer],[{...row,status:"done"},viewer],
    [{...row,createdAt:"not-a-date"},viewer],[{...row,title:"caller supplied"},viewer],
    [{...row,refreshAttemptId:"invalid"},viewer]] as const)
    assert.throws(()=>prepareSecretariatRefreshReviewDisplay(input,actualViewer),/SECRETARIAT_REFRESH_REVIEW_UNAVAILABLE/);
});
