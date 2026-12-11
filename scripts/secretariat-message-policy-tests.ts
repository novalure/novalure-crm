import assert from "node:assert/strict";
import test from "node:test";
import type { AppSession } from "../src/lib/auth/session";
import type { TenantTransaction } from "../src/lib/db/tenant-client";
import type { BookingRecord } from "../src/lib/booking/types";
import { crmMessageAllowedForBooking, syncBookingMessages } from "../src/lib/booking/messages";
import { defaultBookingCommunication } from "../src/lib/booking/templates";
import { bookingColumns, bookingMessagePolicyReadEnabled, readBooking } from "../src/lib/booking/repository";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const session={workspaceId:id(1),userId:id(2),workspaceName:"Synthetic",name:"Synthetic"} as AppSession;
const booking={id:id(3),workspaceId:id(1),organizerId:id(2),kind:"teams",provider:"microsoft",
  recipientEmail:"synthetic@example.invalid",recipientName:"",communicationLanguage:"en",state:"confirmed",
  startsAt:"2035-01-02T10:00:00.000Z",endsAt:"2035-01-02T10:30:00.000Z",messageVersion:0} as BookingRecord;

function transaction() {
  const statements:string[]=[];
  const tx={query:async(sql:string)=>sql.includes("booking_setup_sets") ? [{userId:null,kind:"*",travel:{},
      communication:{...defaultBookingCommunication,enabled:true},companyResets:{},revision:1}] : [],
    queryOne:async(sql:string)=>{statements.push(sql);if(sql.includes("workspace_users"))return {name:"Synthetic"};
      if(sql.includes("insert into booking_message_jobs"))return {id:id(4)};throw new Error("unexpected query");},
    execute:async(sql:string,params:unknown[])=>{statements.push(sql);if(sql.includes("update booking_reservations"))assert.ok(["pending","not_requested"].includes(String(params[5])));}} as unknown as TenantTransaction;
  return {tx,statements};
}

test("ordinary and old-schema bookings retain their existing message policy",()=>{
  for(const policy of [undefined,null,"ordinary"] as const)assert.equal(crmMessageAllowedForBooking({secretariatMessagePolicy:policy}),true);
  assert.equal(crmMessageAllowedForBooking({secretariatMessagePolicy:"outlook_only"}),false);
  assert.throws(()=>crmMessageAllowedForBooking({secretariatMessagePolicy:"unknown"} as never),/SECRETARIAT_MESSAGE_POLICY_INVALID/);
});

test("the marker read is off by default and the old booking projection remains unchanged",async()=>{
  assert.equal(bookingMessagePolicyReadEnabled({}),false);
  assert.equal(bookingMessagePolicyReadEnabled({SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED:"0"}),false);
  assert.equal(bookingMessagePolicyReadEnabled({SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED:"1"}),true);
  const saved=process.env.SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED;
  try {
    delete process.env.SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED;
    let sql="";const tx={queryOne:async(statement:string)=>{sql=statement;return booking;}} as unknown as TenantTransaction;
    await readBooking(tx,session,booking.id);
    assert.ok(sql.startsWith(`select ${bookingColumns} from booking_reservations`));
    assert.equal(sql.includes("to_jsonb(booking_reservations)"),false);
  } finally {if(saved===undefined)delete process.env.SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED;else process.env.SECRETARIAT_BOOKING_MESSAGE_POLICY_ENABLED=saved;}
});

test("a restricted booking never queues CRM messages across confirm, reschedule or cancellation",async()=>{
  const saved={node:process.env.NODE_ENV,vercel:process.env.VERCEL_ENV,messages:process.env.BOOKING_MESSAGES_ENABLED};
  Object.assign(process.env,{NODE_ENV:"test",VERCEL_ENV:"preview",BOOKING_MESSAGES_ENABLED:"1"});
  try {
    const cases:BookingRecord[]=[
      {...booking,secretariatMessagePolicy:"outlook_only"},
      {...booking,secretariatMessagePolicy:"outlook_only",startsAt:"2035-01-02T11:00:00.000Z",
        messageSnapshot:{state:"confirmed",startsAt:booking.startsAt,endsAt:booking.endsAt,recipientEmail:booking.recipientEmail}},
      {...booking,secretariatMessagePolicy:"outlook_only",state:"cancelled",
        messageSnapshot:{state:"confirmed",startsAt:booking.startsAt,endsAt:booking.endsAt,recipientEmail:booking.recipientEmail}},
    ];
    for(const after of cases) {
      const {tx,statements}=transaction();
      await syncBookingMessages(tx,session,booking,after,Date.parse("2035-01-01T00:00:00Z"));
      assert.equal(statements.some(sql=>sql.includes("insert into booking_message_jobs")),false);
      assert.ok(statements.some(sql=>sql.includes("update booking_reservations")));
    }
    const ordinary=transaction();
    await syncBookingMessages(ordinary.tx,session,booking,booking,Date.parse("2035-01-01T00:00:00Z"));
    assert.ok(ordinary.statements.some(sql=>sql.includes("insert into booking_message_jobs")));
  } finally {
    for(const [key,value] of [["NODE_ENV",saved.node],["VERCEL_ENV",saved.vercel],["BOOKING_MESSAGES_ENABLED",saved.messages]] as const)
      if(value===undefined)Reflect.deleteProperty(process.env,key);else Reflect.set(process.env,key,value);
  }
});
