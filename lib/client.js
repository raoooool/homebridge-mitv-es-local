'use strict';
const { isIPv4 } = require('node:net');

const { Renderer } = require('./dlna');
const { setTimeout: delay } = require('node:timers/promises');
const keys = new Set(['up', 'down', 'left', 'right', 'enter', 'back', 'home', 'menu', 'volumeup', 'volumedown']);

function privateAddress(ip) {
  if (typeof ip !== 'string' || !isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

class TvClient {
  constructor(config, request = globalThis.fetch) {
    if (!privateAddress(config.ip)) throw Error('请填写电视的私有 IPv4 地址');
    if (typeof config.expectedName !== 'string' || !config.expectedName.trim()) throw Error('请填写电视助手设备名');
    this.base = 'http://' + config.ip + ':6095';
    this.expectedName = config.expectedName;
    this.enabled = config.enableRemote === true;
    this.request = request;
    this.powerEnabled = this.enabled && config.enablePowerOff === true;
    this.hdmi = config.hdmiInputs ?? 0;
    if (![0, 1, 2, 3].includes(this.hdmi)) throw Error('HDMI 路数无效');
    if (config.dlnaPort) this.renderer = new Renderer(config.ip, config.dlnaPort, request);
    this.step = config.volumeStep ?? 0;
    if (![0, 5, 10].includes(this.step)) throw Error('音量步长无效');
    this.lastPower = 0;
    this.adjustment = 0;
  }

  async #read(path, timeout = 1800) {
    const res = await this.request(this.base + path, {
      signal: AbortSignal.timeout(timeout), redirect: 'error', cache: 'no-store'
    });
    if (!res.ok) throw Error('HTTP ' + res.status);
    const body = await res.json();
    if (![0, '0'].includes(body?.status)) throw Error('电视未确认请求');
    return body.data;
  }

  async check() {
    const device = await this.#read('/request?action=isalive');
    if (device?.devicename !== this.expectedName) throw Error('电视设备名不匹配');
    this.onOnline?.();
  }

  async online() {
    try { await this.check(); return true; }
    catch (err) {
      if (err.name === 'TimeoutError' || ['EHOSTUNREACH', 'ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH'].includes(err.cause?.code)) return false;
      throw err;
    }
  }

  async volume() {
    await this.check();
    const data = await this.#read('/controller?action=getvolume');
    const v = data?.volume, max = data?.maxVolume;
    if (![v, max].every(n => typeof n === 'number' || (typeof n === 'string' && /^\d+$/.test(n)))) {
      throw Error('音量数据缺失');
    }
    if (!(Number(max) > 0 && Number(v) >= 0 && Number(v) <= Number(max))) throw Error('音量超出范围');
    return Math.round(100 * Number(v) / Number(max));
  }

  async input(id) {
    if (!this.enabled || !Number.isInteger(id) || id < 1 || id > this.hdmi + 1) throw Error('输入源不可用');
    if (id === 1) return this.send('home');
    await this.check();
    await this.#read('/controller?action=changesource&source=HDMI' + (id - 1), 6000);
  }

  async powerOff() {
    if (!this.powerEnabled) throw Error('未允许电源键');
    if (!(await this.online())) return;
    // The command toggles power on some firmware. Never retry or send it to wake.
    if (Date.now() - this.lastPower < 12000) return;
    this.lastPower = Date.now();
    this.adjustment++;
    await this.#read('/controller?action=keyevent&keycode=power', 3000);
  }

  async rendererAction(key) {
    if (!this.renderer || (!this.enabled && !['GetMute', 'GetTransportInfo'].includes(key))) {
      throw Error('未允许该投屏操作');
    }
    await this.check();
    return this.renderer.run(key);
  }

  async setVolume(target) {
    if (!this.enabled || !this.step || !Number.isInteger(target) || target < 0 || target > 100) throw Error('音量设置不可用');
    const generation = ++this.adjustment;
    const goal = Math.round(target / this.step) * this.step;
    const deadline = Date.now() + 7200;
    let current = await this.volume();
    for (let i = 0; i < 100 / this.step && current !== goal; i++) {
      if (generation !== this.adjustment) return;
      if (Date.now() >= deadline) throw Error('调节音量超时');
      const up = goal > current;
      await this.#read('/controller?action=keyevent&keycode=' + (up ? 'volumeup' : 'volumedown'));
      // Each step is followed by a new identity and volume check. Stop on stalls or overshoot.
      await delay(160);
      let next = await this.volume();
      if (generation !== this.adjustment) return;
      if (next === current) { await delay(240); next = await this.volume(); }
      if (generation !== this.adjustment) return;
      if (up ? next <= current || next > goal : next >= current || next < goal) throw Error('音量变化与预期不符');
      current = next;
    }
    if (current !== goal) throw Error('未达到目标音量');
  }

  async send(key) {
    if (!this.enabled || !keys.has(key)) throw Error('未允许该按键');
    if (key.startsWith('volume')) this.adjustment++;
    await this.check();
    await this.#read('/controller?action=keyevent&keycode=' + key);
  }
}
module.exports = { TvClient };
