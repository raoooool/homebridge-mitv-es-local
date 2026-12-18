'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = process.env.TEST_PLUGIN || path.resolve(__dirname, '..');
const { TvClient } = require(path.join(root, 'lib/client'));
const cfg = { ...require(path.join(root,'config.example.json')), enableRemote:true,
  enablePowerOff:true, dlnaPort:49152, volumeStep:5 };
function simulation() {
  const s={keys:[],actions:[],muted:false,level:35,media:'PLAYING'};
  s.fetch=async (url,init) => {
    const u=new URL(url);
    assert.equal(init.redirect,'error');
    if (u.port==='49152') {
      const action=init.headers.SOAPAction.split('#')[1].replace('"','');
      s.actions.push(action);
      if(action==='SetMute')s.muted=init.body.includes('<DesiredMute>1</DesiredMute>');
      if(action==='Pause')s.media='PAUSED_PLAYBACK';
      if(action==='Play')s.media='PLAYING';
      const data='<CurrentMute>'+Number(s.muted)+'</CurrentMute><CurrentTransportState>'+s.media+'</CurrentTransportState>';
      return new Response('<u:'+action+'Response>'+data+'</u:'+action+'Response>');
    }
    const q=u.searchParams;
    const key=q.get('keycode') || q.get('source');
    if (key) s.keys.push(key);
    if (!s.stuck && key==='volumeup')s.level+=5;
    if (!s.stuck && key==='volumedown')s.level-=5;
    return Response.json({status:0,data:{devicename:cfg.expectedName,volume:s.level,maxVolume:100}});
  };
  return s;
}
test('write protection applies to HDMI, power, volume, DLNA',async ()=>{
 const sim=simulation(), c=new TvClient({...cfg,enableRemote:false},sim.fetch);
 for (const fn of [()=>c.input(2),()=>c.powerOff(),()=>c.setVolume(50),()=>c.rendererAction('Mute'),()=>c.rendererAction('Play')]) await assert.rejects(fn);
 assert.deepEqual(sim.keys,[]);assert.deepEqual(sim.actions,[]);
});
test('power sends a single key even on double tap; unknown source refused',async ()=>{
 const sim=simulation(), c=new TvClient(cfg,sim.fetch);
 await Promise.all([c.powerOff(),c.powerOff()]);
 await assert.rejects(c.input(4)); await assert.rejects(c.input('2'));
 assert.deepEqual(sim.keys,['power']);
});
test('step volume to nearest reachable value, then restore it',async ()=>{
 const sim=simulation(), c=new TvClient(cfg,sim.fetch);
 await c.setVolume(24); assert.equal(sim.level,25);
 await c.setVolume(35); assert.equal(sim.level,35);
 assert.deepEqual(sim.keys,['volumedown','volumedown','volumeup','volumeup']);
});
test('no repeated volume key if TV did not move',async ()=>{
 const sim=simulation(), c=new TvClient(cfg,sim.fetch); sim.stuck=true;
 await assert.rejects(c.setVolume(80));assert.deepEqual(sim.keys,['volumeup']);
});
test('offline and identity mismatch have different meanings',async ()=>{
 const offline=new TvClient(cfg,async()=>{throw new DOMException('timeout','TimeoutError')});
 assert.equal(await offline.online(),false);
 const other=new TvClient(cfg,async()=>Response.json({status:0,data:{devicename:'Other TV'}}));
 await assert.rejects(other.online());await assert.rejects(other.powerOff());
});
test('real Homebridge types with simulated TV: HDMI, power, menu, mute, DLNA transport',
 {skip:!process.env.HB_HOME},async t=>{
 const sim=simulation();t.mock.method(globalThis,'fetch',sim.fetch);
 const {HomebridgeAPI}=await import(pathToFileURL(path.join(process.env.HB_HOME,'dist/api.js')));
 const api=new HomebridgeAPI();
 const {Service:S,Characteristic:C}=api.hap;
 let unit;
 t.after(()=>api.emit('shutdown'));
 api.on('registerPlatform',(_,P)=>new P({info(){},debug(){},error(e){assert.fail(e)}},cfg,api));
 api.on('publishExternalAccessories',a=>{unit=a[0]});
 require(root)(api);api.emit('didFinishLaunching');
 const tv=unit.getService(S.Television),sp=unit.getService(S.TelevisionSpeaker);
 const set=(service,key,value)=>service.getCharacteristic(key).handleSetRequest(value);
 assert.equal(unit.services.filter(s=>s.UUID===S.InputSource.UUID).length,3);
 await set(tv,C.Active,1);assert.deepEqual(sim.keys,[]);
 await set(tv,C.ActiveIdentifier,2);await set(tv,C.ActiveIdentifier,3);await set(tv,C.ActiveIdentifier,1);
 await set(tv,C.PowerModeSelection,0);
 assert.deepEqual(sim.keys,['HDMI1','HDMI2','home','menu']);
 await set(sp,C.Mute,true);assert.equal(await sp.getCharacteristic(C.Mute).handleGetRequest(),true);
 await set(sp,C.Mute,false);assert.equal(sim.muted,false);
 await set(tv,C.RemoteKey,11);assert.equal(sim.media,'PAUSED_PLAYBACK');
 await set(tv,C.RemoteKey,11);assert.equal(sim.media,'PLAYING');
 await set(tv,C.TargetMediaState,2);assert.equal(sim.actions.at(-1),'Stop');
 await set(tv,C.Active,0);assert.equal(sim.keys.at(-1),'power');
});

test('display order, visibility and optional input switches on the paired bridge',
  {skip:!process.env.HB_HOME}, async t => {
    const sim = simulation();
    t.mock.method(globalThis, 'fetch', sim.fetch);
    const {HomebridgeAPI} = await import(pathToFileURL(path.join(process.env.HB_HOME, 'dist/api.js')));
    const fs = require('node:fs');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tv-pref-'));
    t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
    function launch(config, cached = []) {
      const api = new HomebridgeAPI();
      api.user = {storagePath: () => dir};
      const result = {added: [], removed: [], hap: api.hap};
      t.after(() => api.emit('shutdown'));
      api.on('registerPlatform', (_, Platform) => {
        const platform = new Platform({info(){}, debug(){}, error(e){assert.fail(e)}}, config, api);
        cached.forEach(a => platform.configureAccessory(a));
      });
      api.on('publishExternalAccessories', items => { result.tv = items[0]; });
      api.on('registerPlatformAccessories', items => result.added.push(...items));
      api.on('unregisterPlatformAccessories', items => result.removed.push(...items));
      require(root)(api);
      api.emit('didFinishLaunching');
      return result;
    }
    const original = launch(cfg);
    assert.equal(original.added.length, 0);
    const enabled = {...cfg, inputSwitches: true};
    const {tv, added, hap:{Service:S, Characteristic:C}} = launch(enabled);
    assert.equal(tv.UUID, original.tv.UUID);
    assert.deepEqual(added.map(a => a.displayName), ['电视主页','电视 HDMI 1','电视 HDMI 2']);
    const screen = tv.getService(S.Television);
    const current = screen.getCharacteristic(C.ActiveIdentifier);
    const order = screen.getCharacteristic(C.DisplayOrder).value;
    assert.deepEqual([...Buffer.from(order,'base64')], [1,1,1,0,0,1,1,2,0,0,1,1,3]);
    for (const input of tv.services.filter(s => s.UUID === S.InputSource.UUID)) {
      assert.ok(screen.linkedServices.includes(input));
      const target = input.getCharacteristic(C.TargetVisibilityState);
      assert.equal(target.value, 0);
      for (const value of [1,0]) {
        await target.handleSetRequest(value);
        assert.equal(input.getCharacteristic(C.CurrentVisibilityState).value, value);
      }
    }
    const switches = added.map(a => a.getService(S.Switch).getCharacteristic(C.On));
    for (const i of [1,2,0]) {
      await switches[i].handleSetRequest(false);
      await switches[i].handleSetRequest(true);
      assert.equal(current.value, i + 1);
    }
    assert.deepEqual(sim.keys,['HDMI1','HDMI2','home']);
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.ok(switches.every(c => c.value === false));
    const restored = launch({...enabled, hdmiInputs:1}, added);
    assert.equal(restored.added.length, 0);
    assert.deepEqual(restored.removed.map(a => a.UUID), [added[2].UUID]);
    await switches[1].handleSetRequest(true);
    assert.equal(restored.tv.getService(S.Television).getCharacteristic(C.ActiveIdentifier).value, 2);
    const disabled = launch({...enabled,enableRemote:false}, added.slice(0,2));
    assert.equal(disabled.added.length, 0);
    assert.equal(disabled.removed.length, 2);

    const hdmi = tv.services.find(s => s.subtype === 'hdmi-1');
    await screen.getCharacteristic(C.ConfiguredName).handleSetRequest('客厅电视');
    await hdmi.getCharacteristic(C.ConfiguredName).handleSetRequest('游戏机');
    await hdmi.getCharacteristic(C.TargetVisibilityState).handleSetRequest(1);
    const native = launch({...enabled, inputSwitches:false}, added);
    assert.equal(native.removed.length, 3);
    assert.equal(native.added.length, 0);
    assert.equal(native.tv.UUID, original.tv.UUID);
    assert.equal(native.tv.getService(S.Television).getCharacteristic(C.ConfiguredName).value, '客厅电视');
    const input = native.tv.services.find(s => s.subtype === 'hdmi-1');
    assert.equal(input.getCharacteristic(C.ConfiguredName).value, '游戏机');
    assert.equal(input.getCharacteristic(C.CurrentVisibilityState).value, 1);
    assert.equal(input.getCharacteristic(C.TargetVisibilityState).value, 1);
    const edited = launch({...cfg, name:'新名称'}).tv;
    assert.equal(edited.getService(S.Television).getCharacteristic(C.ConfiguredName).value, '新名称');
    assert.equal(edited.UUID, original.tv.UUID);
    assert.equal(edited.services.find(s => s.subtype === 'hdmi-1').getCharacteristic(C.ConfiguredName).value, '游戏机');
  });
