'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {setImmediate: flush} = require('node:timers/promises');
const root = process.env.TEST_PLUGIN || path.resolve(__dirname,'..');
const cfg = require(path.join(root,'config.example.json'));
const hb = process.env.HB_HOME;

async function setup(t, overrides={}) {
  const {HomebridgeAPI} = await import(pathToFileURL(path.join(hb,'dist/api.js')));
  const api = new HomebridgeAPI();
  const calls = [];
  const state = {online:false};
  t.mock.method(globalThis,'fetch',async url=>{
    const query = new URL(url).searchParams;
    calls.push(query.get('keycode') || query.get('action'));
    if (state.block) await state.block;
    if (!state.online) throw new DOMException('offline','TimeoutError');
    return Response.json({status:0,data:{devicename:cfg.expectedName}});
  });
  let tv;
  api.on('registerPlatform',(_,P)=>new P({info(){},debug(){},error(e){assert.fail(e)}},
    {...cfg,enableRemote:true,enablePowerOff:true,...overrides},api));
  api.on('publishExternalAccessories',items=>{tv=items[0].getService(api.hap.Service.Television);});
  require(root)(api);
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1700000000000});
  api.emit('didFinishLaunching');
  t.after(()=>api.emit('shutdown'));
  const advance = async ms => {t.mock.timers.tick(ms); await flush();};
  const next = async ms => {
    const n = calls.length;
    await advance(ms-1);
    assert.equal(calls.length,n,'no early check');
    await advance(1);
    assert.deepEqual(calls.slice(n),['isalive'],'only one scheduled probe');
  };
  const power=tv.getCharacteristic(api.hap.Characteristic.Active);
  return {advance,next,calls,state,power,api};
}

test('standby backs off to five minutes, then recovers at 30 seconds',{skip:!hb}, async t=>{
  const {next,calls,state,power}=await setup(t);
  for(const ms of [30000,60000,120000,240000,300000]) await next(ms);
  assert.equal(power.value,0);
  state.online=true;
  await next(300000);
  assert.equal(power.value,1);
  await next(30000);
  assert.equal(calls.length,7);
});

test('HomeKit queries bypass standby and restore normal checks on success',{skip:!hb}, async t=>{
  const {next,calls,state,power}=await setup(t);
  await next(30000);
  await next(60000);
  assert.equal(await power.handleGetRequest(),0);
  state.online=true;
  assert.equal(await power.handleGetRequest(),1);
  assert.equal(calls.length,4);
  await next(30000);
});

test('power commands replace backoff with one short verification',{skip:!hb},async t=>{
  const {WakeRelay}=require(path.join(root,'lib/wake'));
  let wakes=0;
  t.mock.method(WakeRelay.prototype,'request',async()=>{wakes++;});
  const {next,calls,state,power}=await setup(t,{enableMacWake:true});
  await next(30000);
  await power.handleSetRequest(1);
  assert.equal(wakes,1);
  state.online=true;
  await next(10500);
  await power.handleSetRequest(0);
  assert.equal(calls.at(-1),'power');
  state.online=false;
  await next(5000);
  await next(60000);
  assert.equal(calls.filter(x=>x==='power').length,1);
});

test('shutdown during a probe does not restart polling',{skip:!hb},async t=>{
  const {api,calls,advance,state}=await setup(t);
  let release;
  state.block=new Promise(resolve=>{release=resolve;});
  await advance(30000);
  api.emit('shutdown');
  release();
  await flush();
  await advance(600000);
  assert.deepEqual(calls,['isalive']);
});

test('no scheduled checks without power features',{skip:!hb},async t=>{
  const {calls,advance}=await setup(t,{enablePowerOff:false});
  await advance(600000);
  assert.deepEqual(calls,[]);
});
