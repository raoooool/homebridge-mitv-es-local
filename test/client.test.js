'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TvClient } = require('../lib/client');
const config = require('../config.example.json');

function fixture(overrides = {}, options = {}) {
  const calls = [];
  const client = new TvClient({ ...config, ...overrides }, async (url, init) => {
    const path = new URL(url).searchParams;
    assert.equal(init.redirect, 'error');
    calls.push(path.get('keycode') || path.get('action'));
    const data = path.get('action') === 'isalive'
      ? { devicename: options.name ?? config.expectedName }
      : options.data ?? { volume: 35, maxVolume: 100 };
    return Response.json({ status: options.status ?? 0, data });
  });
  return { client, calls };
}

test('read volume from the ES endpoint after checking the name', async () => {
  const { client, calls } = fixture();
  assert.equal(await client.volume(), 35);
  assert.deepEqual(calls, ['isalive', 'getvolume']);
});
test('normalize volume, including 0', async () => {
  for (const [v, result] of [[0,0], ['4', 20], [20, 100]]) {
    assert.equal(await fixture({}, { data: { volume: v, maxVolume: 20 } }).client.volume(), result);
  }
});
test('invalid volume, nonzero response and HTTP 404 never become valid data', async () => {
  for (const data of [{}, {volume:null,maxVolume:1}, {volume:99,maxVolume:1}, {volume:0,maxVolume:0}]) {
    await assert.rejects(fixture({}, {data}).client.volume());
  }
  await assert.rejects(fixture({}, {status:1}).client.check());
  await assert.rejects(new TvClient(config, async () => new Response(null,{status:404})).check(), /404/);
});
test('reject addresses outside private IPv4 ranges', () => {
  for (const ip of ['127.0.0.1','172.32.0.1','example.com','192.168.50.10/path','8.8.8.8','169.254.1.1']) {
    assert.throws(() => fixture({ip}));
  }
});
test('config is read-only by default, including string true', async () => {
  for (const enableRemote of [undefined, false, 'true']) {
    const { client, calls } = fixture({enableRemote});
    await assert.rejects(client.send('up'));
    assert.deepEqual(calls, []);
  }
});
test('never send to an unexpected device', async () => {
  const {client, calls} = fixture({enableRemote:true}, {name:'Different'});
  await assert.rejects(client.send('enter'));
  assert.deepEqual(calls, ['isalive']);
});
test('restrict writes to a fixed set of remote keys', async () => {
  const {client, calls} = fixture({enableRemote:true});
  for (const key of ['power', 'mute', 'up&keycode=power', '']) await assert.rejects(client.send(key));
  await client.send('enter');
  assert.deepEqual(calls, ['isalive', 'enter']);
});
