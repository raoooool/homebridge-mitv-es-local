'use strict';
const { TvClient } = require('./lib/client');
const plugin = require('./package.json').name;
const alias = 'MiTvEsLocal';

class MiTvPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.api = api;
    this.config = config;
    api.once('didFinishLaunching', () => {
      try {
        const tv = this.makeAccessory();
        api.publishExternalAccessories(plugin, [tv]);
        log.info('已提交独立电视配件，遥控按键' + (config.enableRemote === true ? '已启用' : '未启用'));
      } catch (error) {
        log.error('电视配件初始化失败：' + error.message);
      }
    });
    api.once('shutdown', () => clearTimeout(this.timer));
  }

  // Homebridge publishes this as an external accessory, outside the bridge cache.
  configureAccessory() {}

  makeAccessory() {
    const { api, config } = this;
    const { Service: S, Characteristic: C, uuid, Categories, HAPStatus, HapStatusError } = api.hap;
    const { id, name } = config;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(id)) throw Error('固定标识无效');
    if (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 64) throw Error('配件名称为空或过长');
    const client = new TvClient(config);
    const acc = new api.platformAccessory(name, uuid.generate(plugin + ':' + id), Categories.TELEVISION);
    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'Xiaomi')
      .setCharacteristic(C.Model, 'Mi TV ES')
      .setCharacteristic(C.SerialNumber, 'MiTV-' + id);

    const deny = () => { throw new HapStatusError(HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE); };
    const read = async action => {
      try { return await action(); }
      catch { throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE); }
    };
    const send = key => !client.enabled || !key ? deny() : read(() => client.send(key));
    const remote = new Map([
      [C.RemoteKey.ARROW_UP, 'up'], [C.RemoteKey.ARROW_DOWN, 'down'],
      [C.RemoteKey.ARROW_LEFT, 'left'], [C.RemoteKey.ARROW_RIGHT, 'right'],
      [C.RemoteKey.SELECT, 'enter'], [C.RemoteKey.BACK, 'back'],
      [C.RemoteKey.EXIT, 'home'], [C.RemoteKey.INFORMATION, 'menu']
    ]);
    const tv = acc.addService(S.Television, name);
    tv.setPrimaryService(true);
    tv.setCharacteristic(C.ConfiguredName, name)
      .setCharacteristic(C.SleepDiscoveryMode, C.SleepDiscoveryMode.NOT_DISCOVERABLE);
    // The HTTP endpoint proves reachability only. Never send power on activation.
    const active = async () => { await read(() => client.check()); return C.Active.ACTIVE; };
    tv.getCharacteristic(C.Active).onGet(active).onSet(async value => {
      if (value !== C.Active.ACTIVE) deny();
      await active();
    });
    tv.getCharacteristic(C.ActiveIdentifier).updateValue(1).onSet(value => {
      if (value !== 1) deny();
    });
    tv.getCharacteristic(C.RemoteKey).onSet(value => send(remote.get(value)));
    const input = acc.addService(S.InputSource, 'TV', 'local-tv');
    input.setCharacteristic(C.Identifier, 1)
      .setCharacteristic(C.ConfiguredName, 'TV')
      .setCharacteristic(C.InputSourceType, C.InputSourceType.OTHER)
      .setCharacteristic(C.IsConfigured, C.IsConfigured.CONFIGURED);
    tv.addLinkedService(input);

    const speaker = acc.addService(S.TelevisionSpeaker, 'TV Speaker');
    tv.addLinkedService(speaker);
    speaker.setCharacteristic(C.Active, C.Active.ACTIVE)
      .setCharacteristic(C.VolumeControlType, C.VolumeControlType.RELATIVE_WITH_CURRENT);
    const volume = () => read(() => client.volume());
    speaker.getCharacteristic(C.Volume).onGet(volume).onSet(deny);
    speaker.getCharacteristic(C.Mute).onGet(async () => (await volume()) === 0).onSet(deny);
    speaker.getCharacteristic(C.VolumeSelector).onSet(async value => {
      const key = value === C.VolumeSelector.INCREMENT ? 'volumeup'
        : value === C.VolumeSelector.DECREMENT ? 'volumedown' : null;
      await send(key);
      clearTimeout(this.timer);
      this.timer = setTimeout(async () => {
        try {
          const n = await volume();
          speaker.updateCharacteristic(C.Volume, n).updateCharacteristic(C.Mute, n === 0);
        } catch { this.log.debug('暂时无法刷新音量'); }
      }, 400);
    });
    return acc;
  }
}

module.exports = api => api.registerPlatform(plugin, alias, MiTvPlatform);
