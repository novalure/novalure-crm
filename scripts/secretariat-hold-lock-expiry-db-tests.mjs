import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import path from 'node:path';

// Only the already preserved, synthetic replay DB is used. Both test
// transactions roll back; there are no provider calls or real credentials.
const require=createRequire(import.meta.url),{Client}=require('pg'),pgCtl=require('@embedded-postgres/windows-x64').pg_ctl;
const dir=path.resolve('.npm-cache/qa/sales-pg-Yq1OVO'),port=15439,database='synthetic_secretariat_hold_replay_20261211';
const options={host:'127.0.0.1',port,database,connectionTimeoutMillis:4000};
const run=args=>execFileSync(pgCtl,args,{stdio:'ignore',windowsHide:true});
let started=false,admin,locker,executor;
try {
  run(['-D',dir,'-l',path.join(dir,'postgres.log'),'-o',`-h 127.0.0.1 -p ${port}`,'-t','15','-w','start']);started=true;
  admin=new Client({...options,user:'qa_admin'});locker=new Client({...options,user:'qa_admin'});
  executor=new Client({...options,user:'novalure_secretariat_booking_executor'});
  await Promise.all([admin.connect(),locker.connect(),executor.connect()]);
  const found=await admin.query(`select g.id grant_id,g.principal_id,g.actor_user_id,g.workspace_id,g.hold_key,g.selected_start,
    d.decision_hash,s.id session_id,c.email,a.database_project,a.database_branch
    from crm_secretariat_booking_claim_bindings b join crm_secretariat_booking_pilot_grants g on g.id=b.grant_id
    join crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
    join booking_channel_sessions s on s.id=b.session_id join contacts c on c.id=g.target_contact_id and c.workspace_id=g.workspace_id
    cross join crm_studio_source_activation a where b.action='hold' and g.revoked_at is null
      and g.expires_at>clock_timestamp()+interval '10 seconds' and s.expires_at>clock_timestamp()+interval '10 seconds'
      and c.email like '%@example.invalid' group by g.id,d.decision_hash,s.id,c.email,a.database_project,a.database_branch`);
  assert.equal(found.rowCount,1,'one unexpired synthetic Hold required');const x=found.rows[0];
  const baseline=(await admin.query(`select (select count(*)::int from crm_secretariat_booking_claim_bindings where grant_id=$1) bindings,
    (select count(*)::int from booking_channel_operations where session_id=$2 and action='hold') operations,
    (select request_count from booking_channel_sessions where id=$2) requests,
    (select hold_count from booking_channel_sessions where id=$2) holds`,[x.grant_id,x.session_id])).rows[0];
  await locker.query('begin');await locker.query('select id from booking_channel_sessions where id=$1 for update',[x.session_id]);
  await executor.query('begin');await executor.query("set local lock_timeout='8s'");
  await executor.query("select set_config('neon.project_id',$1,true),set_config('neon.branch_id',$2,true),set_config('app.tenant_id',$3,true),set_config('app.actor_id',$4,true)",[x.database_project,x.database_branch,x.workspace_id,x.actor_user_id]);
  const pid=(await executor.query('select pg_backend_pid() pid')).rows[0].pid;
  const body=JSON.stringify({idempotencyKey:x.hold_key,recipientEmail:x.email.toLowerCase(),recipientName:'',startsAt:x.selected_start.toISOString()});
  const request=`{"action":"hold","body":${body}}`,expires=Math.floor(Date.now()/1000)+3;
  const pending=executor.query('select public.synthetic_test_hold($1,$2,$3,$4,$5,$6,$7,$8)',
    [x.principal_id,x.grant_id,x.decision_hash,x.session_id,randomUUID(),request,body,expires]).then(value=>({value}),error=>({error}));
  let waiting=false;
  for(let i=0;i<80;i++) {
    if((await admin.query("select wait_event_type='Lock' waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting){waiting=true;break;}
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.equal(waiting,true,'executor must actually wait on the held row');
  const waitMs=Math.max(0,expires*1000+300-Date.now());
  if(waitMs)await new Promise(resolve=>setTimeout(resolve,waitMs));
  await locker.query('rollback');
  assert.equal((await pending).error?.code,'42501','expired nonce must deny after lock wait');
  await executor.query('rollback');
  const after=(await admin.query(`select (select count(*)::int from crm_secretariat_booking_claim_bindings where grant_id=$1) bindings,
    (select count(*)::int from booking_channel_operations where session_id=$2 and action='hold') operations,
    (select request_count from booking_channel_sessions where id=$2) requests,
    (select hold_count from booking_channel_sessions where id=$2) holds`,[x.grant_id,x.session_id])).rows[0];
  assert.deepEqual(after,baseline,'expiry after lock wait must leave original synthetic evidence intact');
  console.log('PASS: synthetic Hold nonce expired while waiting on a real row lock; no additional operation, binding or counters');
} finally {
  for(const client of [executor,locker,admin])if(client){try{await client.query('rollback');}catch{}await client.end().catch(()=>{});}
  if(started)run(['-D',dir,'-m','fast','-t','15','-w','stop']);
}
