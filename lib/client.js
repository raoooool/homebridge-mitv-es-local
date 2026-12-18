'use strict';
const { isIPv4 } = require('node:net');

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
  }

  async #read(path) {
    const res = await this.request(this.base + path, {
      signal: AbortSignal.timeout(1800), redirect: 'error', cache: 'no-store'
    });
    if (!res.ok) throw Error('HTTP ' + res.status);
    const body = await res.json();
    if (![0, '0'].includes(body?.status)) throw Error('电视未确认请求');
    return body.data;
  }

  async check() {
    const device = await this.#read('/request?action=isalive');
    if (device?.devicename !== this.expectedName) throw Error('电视设备名不匹配');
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

  async send(key) {
    if (!this.enabled || !keys.has(key)) throw Error('未允许该按键');
    await this.check();
    await this.#read('/controller?action=keyevent&keycode=' + key);
  }
}
module.exports = { TvClient };
