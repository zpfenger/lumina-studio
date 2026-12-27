import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LatestSettingsSaver, type SettingsSaveState } from '../src/settings-save.ts';
const deferred = () => { let resolve!: () => void; let reject!: (error: Error) => void; const promise = new Promise<void>((ok,fail)=>{resolve=ok;reject=fail;}); return { promise,resolve,reject }; };
test('continuous changes are coalesced into the latest immutable snapshot', async () => {
  const writes: { color: string }[]=[]; const states: SettingsSaveState[]=[];
  const saver=new LatestSettingsSaver<{color:string}>(async value=>{writes.push(value);},state=>states.push(state),10000);
  const value={color:'red'}; saver.schedule(value); value.color='blue'; saver.schedule(value); value.color='green';
  await saver.flush(); assert.deepEqual(writes,[{color:'blue'}]); assert.equal(states.at(-1)!.status,'saved');
});
test('writes are serialized and a late older failure cannot overwrite the latest state', async () => {
  const writes: number[]=[]; const first=deferred(), second=deferred(); const states: SettingsSaveState[]=[];
  const saver=new LatestSettingsSaver<number>(value=>{writes.push(value);return value===1?first.promise:second.promise;},state=>states.push(state),10000);
  saver.schedule(1); const done=saver.flush(); saver.schedule(2); void saver.flush(); assert.deepEqual(writes,[1]);
  first.reject(new Error('old failure')); await Promise.resolve(); await Promise.resolve(); assert.deepEqual(writes,[1,2]); assert.ok(!states.some(state=>state.error==='old failure'));
  second.resolve(); await done; assert.equal(states.at(-1)!.status,'saved');
});
test('current save failures are observable, can be retried, and reset invalidates stale completion', async () => {
  let failure=true; const states:SettingsSaveState[]=[]; const saver=new LatestSettingsSaver<number>(async()=>{if(failure)throw new Error('offline');},state=>states.push(state),10000);
  saver.schedule(1); await saver.flush(); assert.deepEqual(states.at(-1),{status:'error',error:'offline'});
  failure=false; saver.schedule(1); await saver.flush(); assert.equal(states.at(-1)!.status,'saved');
  const late=deferred(); const other=new LatestSettingsSaver<number>(()=>late.promise,state=>states.push(state),10000); other.schedule(2); const done=other.flush(); other.reset(); late.resolve(); await done; assert.equal(states.at(-1)!.status,'idle');
});
test('reset prevents a late save callback from replacing imported settings', async () => {
  const response = deferred(); let local = 2;
  const saver = new LatestSettingsSaver<number>(async (value, isCurrent) => { await response.promise; if (isCurrent()) local = value; }, () => {}, 10000);
  saver.schedule(3); const done = saver.flush(); saver.reset(); local = 8;
  response.resolve(); await done; assert.equal(local, 8);
  saver.schedule(4); await saver.flush(); assert.equal(local, 4);
});
