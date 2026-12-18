'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// The standalone TV is recreated at every launch, outside Homebridge's cache.
class Preferences {
  constructor(api, config, log) {
    this.file = path.join(api.user.storagePath(), 'homebridge-mitv-es-local-' + config.id + '.json');
    this.data = { baseName: config.name };
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        if (saved.baseName !== config.name) delete saved.tv;
        this.data = { ...saved, baseName: config.name };
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log.warn('无法读取电视偏好，暂时使用默认设置');
    }
  }

  save(key, value) {
    if (this.data[key] === value) return;
    const updated = { ...this.data, [key]: value };
    const tmp = this.file + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(updated), { flag: 'wx', mode: 0o600 });
    try {
      fs.renameSync(tmp, this.file);
      this.data = updated;
    } catch (err) {
      fs.unlinkSync(tmp);
      throw err;
    }
  }

  bindName(characteristic, key, fallback) {
    const valid = value => typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= 64;
    const saved = this.data[key];
    characteristic.updateValue(valid(saved) ? saved : fallback).onSet(value => {
      if (!valid(value)) throw Error('名称为空或过长');
      this.save(key, value);
    });
  }
}
module.exports = { Preferences };
