'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const root = process.env.TEST_PLUGIN || path.resolve(__dirname, '..');
const config = require(path.join(root, 'config.example.json'));
const manifest = require(path.join(root, 'package.json'));
const schema = require(path.join(root, 'config.schema.json'));
const register = require(root);
const hb = process.env.HB_HOME;

test('schema matches registered name and example', () => {
  register({registerPlatform(name, alias) {
    assert.equal(name, manifest.name);
    assert.equal(alias, config.platform);
    assert.equal(alias, schema.pluginAlias);
    assert.equal(config.enableRemote, false);
    for (const key of schema.schema.required) assert.ok(config[key]);
  }});
});

test('Homebridge API loads one external TV and dispatches remote actions offline',
  {skip: hb ? false : 'Set HB_HOME to the Homebridge package directory'}, async t => {
    const {HomebridgeAPI} = await import(pathToFileURL(path.join(hb, 'dist/api.js')));
    const calls = [];
    t.mock.method(globalThis, 'fetch', async url => {
      const u = new URL(url);
      assert.equal(u.port,'6095');
      calls.push(u.pathname + u.search);
      return Response.json({status:0, data: u.pathname === '/request'
        ? {devicename:config.expectedName} : {volume:35,maxVolume:100}});
    });
    const log = {info(){},debug(){},error(message){assert.fail(message);}};
    function load(cfg) {
      const api = new HomebridgeAPI();
      t.after(() => api.emit('shutdown'));
      let tv;
      api.on('registerPlatform', (_, Platform) => new Platform(log,cfg,api));
      api.on('publishExternalAccessories', items => {
        assert.equal(items.length,1);
        tv=items[0];
      });
      register(api);
      api.emit('didFinishLaunching');
      assert.equal(tv.category, api.hap.Categories.TELEVISION);
      return {tv, hap:api.hap};
    }
    const {tv, hap:{Service:S,Characteristic:C}} = load(config);
    assert.equal(await tv.getService(S.Television).getCharacteristic(C.Active).handleGetRequest(),1);
    assert.equal(await tv.getService(S.TelevisionSpeaker).getCharacteristic(C.Volume).handleGetRequest(),35);
    assert.equal(calls.at(-1),'/controller?action=getvolume');
    await assert.rejects(tv.getService(S.Television).getCharacteristic(C.RemoteKey).handleSetRequest(4));
    assert(!calls.some(p=>p.includes('keyevent')));
    const second=load({...config,enableRemote:true,ip:'192.168.10.9'}).tv;
    assert.equal(tv.UUID,second.UUID);
    const screen=second.getService(S.Television), speaker=second.getService(S.TelevisionSpeaker);
    for (const [key,cmd] of [[4,'up'],[5,'down'],[6,'left'],[7,'right'],[8,'enter'],[9,'back'],[10,'home'],[15,'menu']]) {
      await screen.getCharacteristic(C.RemoteKey).handleSetRequest(key);
      assert.equal(calls.at(-1),'/controller?action=keyevent&keycode='+cmd);
    }
    for (const [key,cmd] of [[0,'volumeup'],[1,'volumedown']]) {
      await speaker.getCharacteristic(C.VolumeSelector).handleSetRequest(key);
      assert.equal(calls.at(-1),'/controller?action=keyevent&keycode='+cmd);
    }
    await assert.rejects(screen.getCharacteristic(C.Active).handleSetRequest(0));
    await screen.getCharacteristic(C.Active).handleSetRequest(1);
    await assert.rejects(speaker.getCharacteristic(C.Mute).handleSetRequest(true));
    assert(!calls.some(p=>p.includes('power')));
});
