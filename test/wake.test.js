'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {pathToFileURL} = require('node:url');
const root = process.env.TEST_PLUGIN || path.resolve(__dirname,'..');
const cfg = require(path.join(root,'config.example.json'));
const {WakeRelay} = require(path.join(root,'lib/wake'));

function setup(t) {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(),'mitv-helper-'));
  const dir = path.join(storage,'.mitv-wake-'+cfg.id);
  fs.mkdirSync(dir);
  t.after(()=>fs.rmSync(storage,{recursive:true,force:true}));
  const request = path.join(dir,'request');
  const session = '1'.repeat(32);
  const serve = status => {
    fs.writeFileSync(path.join(dir,'ready'),session);
    const timer=setInterval(()=>{
      if (!fs.existsSync(request)) return;
      const [key,nonce,ts,verb]=fs.readFileSync(request,'utf8').split(' ');
      assert.equal(key,session);
      assert.equal(verb,'wake');
      assert.ok(Math.abs(Date.now()-Number(ts)) < 3500);
      fs.writeFileSync(path.join(dir,'ack'),nonce+' '+status);
      clearInterval(timer);
    },15);
    t.after(()=>clearInterval(timer));
  };
  return {storage,dir,request,serve};
}

test('wake requires a live helper and a matching acknowledgement, with debounce', async t=>{
  const {storage,request,serve}=setup(t);
  const wake = new WakeRelay(storage,cfg.id);
  await assert.rejects(wake.request(),{code:'ENOENT'});
  assert.ok(!fs.existsSync(request));
  serve('started');
  const first=wake.request();
  assert.equal(wake.request(),first);
  await first;
  await assert.rejects(wake.request(),/稍后/);
  assert.throws(()=>new WakeRelay(storage,'../bad'));
});

test('failed advertising is not acknowledged as success',async t=>{
  const {storage,serve}=setup(t);
  serve('failed');
  await assert.rejects(new WakeRelay(storage,cfg.id).request(),/广播/);
});

test('HomeKit Active wakes offline TV only when enabled, never sends power toggle',
  {skip:!process.env.HB_HOME},async t=>{
    const {storage,request,serve}=setup(t);
    let online=true;
    let wrong=false;
    t.mock.method(globalThis,'fetch',async url=>{
      assert.equal(new URL(url).search,'?action=isalive');
      if (!online) throw new DOMException('timeout','TimeoutError');
      return Response.json({status:0,data:{devicename:wrong?'Other':cfg.expectedName}});
    });
    const {HomebridgeAPI}=await import(pathToFileURL(path.join(process.env.HB_HOME,'dist/api.js')));
    function launch(options) {
      const api=new HomebridgeAPI();
      api.user={storagePath:()=>storage};
      let power;
      api.on('registerPlatform',(_,P)=>new P({info(){},debug(){},error(e){assert.fail(e)}},{...cfg,...options},api));
      api.on('publishExternalAccessories',a=>{
        power=a[0].getService(api.hap.Service.Television).getCharacteristic(api.hap.Characteristic.Active);
      });
      require(root)(api);
      api.emit('didFinishLaunching');
      t.after(()=>api.emit('shutdown'));
      return power;
    }
    const active=launch({enableMacWake:true,enableRemote:true});
    await active.handleSetRequest(1);
    wrong=true;
    await assert.rejects(active.handleSetRequest(1));
    wrong=false;
    online=false;
    await assert.rejects(launch({enableMacWake:true}).handleSetRequest(1));
    await assert.rejects(launch({enableRemote:true}).handleSetRequest(1));
    assert.equal(fs.existsSync(request),false);
    serve('started');
    await active.handleSetRequest(1);
    assert.equal(await active.handleGetRequest(),1);
    const first=fs.readFileSync(request,'utf8');
    await active.handleSetRequest(1);
    assert.equal(fs.readFileSync(request,'utf8'),first);
  });
