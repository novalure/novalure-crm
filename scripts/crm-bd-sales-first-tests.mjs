import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,unlink,rmdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {pairReceiptStore,issueFirstPair} from './crm-bd-sales-install.mjs';

test('Private precommit receipt rejects extra fields and different bytes for the same operation',async()=>{
 const folder=await realpath(await mkdtemp(join(tmpdir(),'crm-pair-receipt-')));
 const id='a'.repeat(32),file=join(folder,id+'.RETURN.json');
 const persist=pairReceiptStore(folder,id);
 const sample={state:'PENDING_COMMIT',action:'RETURN',xid:'11',pid:42,reference:'synthetic',
  catalog:'b'.repeat(64),workload_actor_id:'worker',recipient_id:'recipient'};
 try{
  await assert.rejects(persist({...sample,extra:'rejected'}));
  const first=await persist(sample);
  await assert.rejects(persist({...sample,xid:'12'}),{code:'EEXIST'});
  assert.equal(first,createHash('sha256').update(await readFile(file)).digest('hex'));
 }finally{
  await unlink(file).catch(e=>{if(e.code!=='ENOENT')throw e});
  await rmdir(folder);
 }
});

test('Do not open a primary for a receipt from a different target',async()=>{
 let connected=false;
 await assert.rejects(issueFirstPair({proof:{project:'other'},openAdmin:()=>{connected=true}}),/PAIR_INSTALL_HOLD/);
 assert.equal(connected,false);
});