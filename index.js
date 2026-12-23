'use strict';
const { WakeRelay } = require('./lib/wake');
const { Preferences } = require('./lib/preferences');
const { TvClient } = require('./lib/client');
const plugin = require('./package.json').name;
const alias = 'MiTvEsLocal';

class MiTvPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.api = api;
    this.config = config;
    this.cached = new Map();
    api.once('didFinishLaunching', () => {
      try {
        const tv = this.makeAccessory();
        api.publishExternalAccessories(plugin, [tv]);
        log.info('已提交独立电视配件，遥控按键' + (config.enableRemote === true ? '已启用' : '未启用'));
      } catch (error) {
        log.error('电视配件初始化失败：' + error.message);
      }
    });
    api.once('shutdown', () => {
      clearTimeout(this.timer);
      this.stopped = true;
      clearTimeout(this.powerTimer);
    });
  }

  // Only the optional switches live on the main bridge.
  configureAccessory(accessory) {
    if (accessory.context.inputSwitch === true) this.cached.set(accessory.UUID, accessory);
  }

  syncSwitches(count, select, current) {
    const { api, config } = this;
    const { Service: S, Characteristic: C, uuid, Categories } = api.hap;
    const added = [];
    for (let id = 1; id <= count; id++) {
      const title = id === 1 ? '电视主页' : '电视 HDMI ' + (id - 1);
      const key = uuid.generate(plugin + ':input:' + config.id + ':' + id);
      let acc = this.cached.get(key);
      if (!acc) {
        acc = new api.platformAccessory(title, key, Categories.SWITCH);
        acc.context.inputSwitch = true;
        acc.getService(S.AccessoryInformation)
          .setCharacteristic(C.Manufacturer, 'Xiaomi')
          .setCharacteristic(C.Model, 'Mi TV ES Input')
          .setCharacteristic(C.SerialNumber, 'MiTV-' + config.id + '-' + id);
        added.push(acc);
      }
      this.cached.delete(key);
      const service = acc.getService(S.Switch) || acc.addService(S.Switch, title);
      const on = service.getCharacteristic(C.On).updateValue(false);
      let reset;
      on.onGet(() => false).onSet(async value => {
        if (!value) return;
        await select(id);
        current.updateValue(id);
        clearTimeout(reset);
        reset = setTimeout(() => on.updateValue(false), 500).unref();
      });
    }
    if (this.cached.size) api.unregisterPlatformAccessories(plugin, alias, [...this.cached.values()]);
    if (added.length) api.registerPlatformAccessories(plugin, alias, added);
  }

  makeAccessory() {
    const { api, config } = this;
    const { Service: S, Characteristic: C, uuid, Categories, HAPStatus, HapStatusError } = api.hap;
    const { id, name } = config;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(id)) throw Error('固定标识无效');
    if (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 64) throw Error('配件名称为空或过长');
    const client = new TvClient(config);
    const preferences = new Preferences(api, config, this.log);
    const acc = new api.platformAccessory(name, uuid.generate(plugin + ':' + id), Categories.TELEVISION);
    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'Xiaomi')
      .setCharacteristic(C.Model, 'Mi TV ES')
      .setCharacteristic(C.SerialNumber, 'MiTV-' + id);

    const deny = () => { throw new HapStatusError(HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE); };
    const run = async action => {
      try { return await action(); }
      catch (err) {
        this.log.debug('电视通信失败 ' + err.message);
        throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      }
    };
    const send = key => !client.enabled || !key ? deny() : run(() => client.send(key));
    const remote = new Map([
      [C.RemoteKey.ARROW_UP, 'up'], [C.RemoteKey.ARROW_DOWN, 'down'],
      [C.RemoteKey.ARROW_LEFT, 'left'], [C.RemoteKey.ARROW_RIGHT, 'right'],
      [C.RemoteKey.SELECT, 'enter'], [C.RemoteKey.BACK, 'back'],
      [C.RemoteKey.EXIT, 'home'], [C.RemoteKey.INFORMATION, 'menu']
    ]);
    const tv = acc.addService(S.Television, name);
    tv.setPrimaryService(true);
    preferences.bindName(tv.getCharacteristic(C.ConfiguredName), 'tv', name);
    tv.setCharacteristic(C.SleepDiscoveryMode, C.SleepDiscoveryMode.NOT_DISCOVERABLE);

    const wake = client.enabled && config.enableMacWake === true
      ? new WakeRelay(api.user.storagePath(), id) : null;
    let startingUntil = 0;
    const active = async () => {
      if (Date.now() < startingUntil) return C.Active.ACTIVE;
      const online = await run(() => client.online());
      return online || Date.now() < startingUntil ? C.Active.ACTIVE : C.Active.INACTIVE;
    };
    // Only background checks back off. HomeKit reads still call active() directly.
    const normal = 30000;
    let interval = normal;
    const schedule = delay => {
      if (this.stopped) return;
      clearTimeout(this.powerTimer);
      const timer = this.powerTimer = setTimeout(async () => {
        try {
          const state = await active();
          // A power command, a fresh online read or shutdown supersedes this probe.
          if (this.stopped || this.powerTimer !== timer) return;
          interval = state === C.Active.ACTIVE ? normal : Math.min(interval * 2, 300000);
          tv.updateCharacteristic(C.Active, state);
        } catch { this.log.debug('暂时无法刷新电视状态'); }
        if (this.powerTimer === timer) schedule(interval);
      }, delay).unref();
    };
    const verifyPower = delay => {
      interval = normal;
      schedule(delay);
    };
    if (client.powerEnabled || wake) {
      client.onOnline = () => {
        // Any verified response, including an interactive remote key, ends standby.
        if (this.stopped || interval === normal) return;
        verifyPower(normal);
        tv.updateCharacteristic(C.Active, C.Active.ACTIVE);
      };
      schedule(normal);
    }
    tv.getCharacteristic(C.Active).onGet(active).onSet(async value => {
      if (value === C.Active.ACTIVE) {
        // iOS may call this when opening Remote. Never send a toggle here.
        if (await active() === C.Active.ACTIVE) return;
        if (!wake) deny();
        await run(() => wake.request());
        startingUntil = Date.now() + 10000;
        verifyPower(10500);
        this.log.info('Mac 已启动电视蓝牙唤醒广播');
        return;
      }
      if (!client.powerEnabled || value !== C.Active.INACTIVE) deny();
      await run(() => client.powerOff());
      startingUntil = 0;
      verifyPower(5000);
    });

    // HomeKit input IDs are stable. The ES does not report physical remote changes.
    const select = async value => {
      if (!client.enabled || !Number.isInteger(value) || value < 1 || value > client.hdmi + 1) deny();
      await run(() => client.input(value));
    };
    const current = tv.getCharacteristic(C.ActiveIdentifier).updateValue(1);
    current.onSet(select);
    const order = [];
    for (let i = 0; i <= client.hdmi; i++) {
      const title = i ? 'HDMI ' + i : 'TV Home';
      const input = acc.addService(S.InputSource, title, i ? 'hdmi-' + i : 'local-tv');
      preferences.bindName(input.getCharacteristic(C.ConfiguredName), 'input' + i, title);
      const visibilityKey = 'visibility' + i;
      const visibility = preferences.data[visibilityKey] === C.TargetVisibilityState.HIDDEN
        ? C.TargetVisibilityState.HIDDEN : C.TargetVisibilityState.SHOWN;
      input.setCharacteristic(C.Identifier, i + 1)
        .setCharacteristic(C.InputSourceType, i ? C.InputSourceType.HDMI : C.InputSourceType.HOME_SCREEN)
        .setCharacteristic(C.IsConfigured, C.IsConfigured.CONFIGURED)
        .setCharacteristic(C.CurrentVisibilityState, visibility);
      input.getCharacteristic(C.TargetVisibilityState).updateValue(visibility).onSet(value => {
        preferences.save(visibilityKey, value);
        input.updateCharacteristic(C.CurrentVisibilityState, value);
      });
      tv.addLinkedService(input);
      // TLV8 identifier records separated by empty type 0 records.
      if (i) order.push(0, 0);
      order.push(1, 1, i + 1);
    }

    tv.getCharacteristic(C.DisplayOrder).updateValue(Buffer.from(order).toString('base64'));

    const media = () => run(() => client.rendererAction('GetTransportInfo'));
    const playback = cmd => client.enabled && client.renderer ? run(() => client.rendererAction(cmd)) : deny();
    if (client.renderer) {
      const state = async () => {
        const s = await media();
        if (s === 'PLAYING') return C.CurrentMediaState.PLAY;
        if (s === 'PAUSED_PLAYBACK') return C.CurrentMediaState.PAUSE;
        if (s === 'TRANSITIONING') return C.CurrentMediaState.LOADING;
        return C.CurrentMediaState.STOP;
      };
      tv.getCharacteristic(C.CurrentMediaState).onGet(state);
      tv.getCharacteristic(C.TargetMediaState)
        .onGet(async () => Math.min(await state(), C.TargetMediaState.STOP))
        .onSet(value => {
          const cmd = ['Play', 'Pause', 'Stop'][value];
          return cmd ? playback(cmd) : deny();
        });
    }
    tv.getCharacteristic(C.RemoteKey).onSet(async key => {
      if (client.renderer && key === C.RemoteKey.PLAY_PAUSE) {
        const state = await media();
        if (state === 'PLAYING') return playback('Pause');
        if (state === 'PAUSED_PLAYBACK') return playback('Play');
        deny();
      }
      await send(remote.get(key));
      if (key === C.RemoteKey.EXIT) current.updateValue(1);
    });
    tv.getCharacteristic(C.PowerModeSelection).onSet(val =>
      send(val === C.PowerModeSelection.SHOW ? 'menu' : 'back'));

    const speaker = acc.addService(S.TelevisionSpeaker, 'TV Speaker');
    tv.addLinkedService(speaker);
    speaker.setCharacteristic(C.Active, C.Active.ACTIVE)
      .setCharacteristic(C.VolumeControlType, client.step ? C.VolumeControlType.ABSOLUTE : C.VolumeControlType.RELATIVE_WITH_CURRENT);
    const volume = () => run(() => client.volume());
    const muted = async () => client.renderer ? run(() => client.rendererAction('GetMute')) : (await volume()) === 0;
    const refresh = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(async () => {
        try {
          speaker.updateCharacteristic(C.Volume, await volume());
          speaker.updateCharacteristic(C.Mute, await muted());
        } catch { this.log.debug('暂时无法刷新音量'); }
      }, 400);
    };
    const level = speaker.getCharacteristic(C.Volume).onGet(volume);
    level.onSet(async value => {
      if (!client.enabled || !client.step) deny();
      try { await run(() => client.setVolume(value)); } finally { refresh(); }
    });
    speaker.getCharacteristic(C.Mute).onGet(muted).onSet(async value => {
      if (!client.enabled || !client.renderer) deny();
      await run(() => client.rendererAction(value ? 'Mute' : 'Unmute'));
      refresh();
    });
    speaker.getCharacteristic(C.VolumeSelector).onSet(async value => {
      const key = value === C.VolumeSelector.INCREMENT ? 'volumeup'
        : value === C.VolumeSelector.DECREMENT ? 'volumedown' : null;
      await send(key);
      refresh();
    });
    const switches = client.enabled && config.inputSwitches === true;
    this.syncSwitches(switches ? client.hdmi + 1 : 0, select, current);
    return acc;
  }
}
module.exports = api => api.registerPlatform(plugin, alias, MiTvPlatform);
