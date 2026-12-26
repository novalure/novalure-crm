import assert from "node:assert/strict";
import test from "node:test";
import type { AppSession } from "../src/lib/auth/session";
import { getBookingAvailability,createBookingHold,confirmBooking,rescheduleBooking,cancelBooking,
  saveBookingRules,listBookingRecords,captureBookingRequest } from "../src/lib/booking/service";
import { BookingError } from "../src/lib/booking/types";

test("pilot entry points fail before DB, credential resolution or provider effects",async()=>{
  const session={} as AppSession,id="00000000-0000-4000-8000-000000000001";let database=0,resolution=0,provider=0,network=0;
  const original=globalThis.fetch;globalThis.fetch=async()=>{network++;throw new Error("unexpected network");};
  const options={secretariatPilotSessionId:id,
    pool:{connect:async()=>{database++;throw new Error("unexpected database");}},
    connectionResolver:async()=>{resolution++;throw new Error("unexpected connection");},
    providerFactory:async()=>{provider++;throw new Error("unexpected provider");}};
  try{
    const calls=[
      ()=>getBookingAvailability(session,{provider:"microsoft",kind:"teams",date:"2026-12-11"},options),
      ()=>createBookingHold(session,{provider:"microsoft",kind:"teams",startsAt:"2026-12-11T12:00:00.000Z",title:"Synthetic",idempotencyKey:id},options),

      ()=>rescheduleBooking(session,id,{startsAt:"2026-12-11T12:00:00.000Z",idempotencyKey:id},options),
      ()=>cancelBooking(session,id,{idempotencyKey:id},options),
      ()=>saveBookingRules(session,{rules:{}},options),
      ()=>listBookingRecords(session,options),
      ()=>captureBookingRequest(session,{provider:"microsoft",kind:"teams",requestedStartsAt:"2026-12-11T12:00:00.000Z",title:"Synthetic",idempotencyKey:id},options),
    ];
    await assert.rejects(confirmBooking(session,id,options),error=>error instanceof BookingError&&error.code==="SECRETARIAT_BOOKING_ADAPTER_FORBIDDEN");
    for(const call of calls)await assert.rejects(call(),error=>error instanceof BookingError&&error.code==="SECRETARIAT_REFRESH_GUARD_UNAVAILABLE");
    assert.deepEqual({database,resolution,provider,network},{database:0,resolution:0,provider:0,network:0});
  }finally{globalThis.fetch=original;}
});
