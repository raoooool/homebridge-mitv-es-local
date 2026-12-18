'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

// The host accepts one fixed action. Neither a command nor Bluetooth data crosses the mount.
class WakeRelay {
  constructor(storage, id) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id)) throw Error('固定标识无效');
    this.dir = path.join(storage, '.mitv-wake-' + id);
    this.last = 0;
  }

  request() {
    if (this.pending) return this.pending;
    if (Date.now() - this.last < 18000) return Promise.reject(Error('请稍后再尝试唤醒'));
    this.pending = this.send().finally(() => { this.pending = null; });
    return this.pending;
  }

  async send() {
    const session = (await fs.readFile(path.join(this.dir, 'ready'), 'utf8')).trim();
    if (!/^[a-f0-9]{32}$/.test(session)) throw Error('唤醒助手未就绪');
    const id = randomUUID();
    const request = path.join(this.dir, 'request');
    const tmp = request + '-' + id;
    const now = Date.now();
    await fs.writeFile(tmp, [session,id,now,'wake'].join(' '), {mode:0o600, flag:'wx'});
    await fs.rename(tmp, request);
    while (Date.now() - now < 4800) {
      await delay(100);
      let ack;
      try { ack = (await fs.readFile(path.join(this.dir,'ack'), 'utf8')).trim(); }
      catch (err) { if (err.code === 'ENOENT') continue; throw err; }
      if (ack === id + ' started') { this.last = Date.now(); return; }
      if (ack === id + ' failed') throw Error('Mac 未能启动蓝牙广播');
    }
    throw Error('Mac 唤醒助手未响应');
  }
}
module.exports = { WakeRelay };
