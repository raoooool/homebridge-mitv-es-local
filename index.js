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
    api.once('shutdown', () => {
      clearTimeout(this.timer);
      clearTimeout(this.powerTimer);
      clearInterval(this.poll);
    });
  }

  // External accessories are not restored from the bridge cache.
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
    tv.setCharacteristic(C.ConfiguredName, name)
      .setCharacteristic(C.SleepDiscoveryMode, C.SleepDiscoveryMode.NOT_DISCOVERABLE);

    const active = () => run(async () => (await client.online()) ? C.Active.ACTIVE : C.Active.INACTIVE);
    const refreshPower = async () => {
      try { tv.updateCharacteristic(C.Active, await active()); }
      catch { this.log.debug('暂时无法刷新电视状态'); }
    };
    tv.getCharacteristic(C.Active).onGet(active).onSet(async value => {
      if (value === C.Active.ACTIVE) {
        // iOS may call this when opening Remote. Never send a toggle here.
        if (await active() !== C.Active.ACTIVE) deny();
        return;
      }
      if (!client.powerEnabled || value !== C.Active.INACTIVE) deny();
      await run(() => client.powerOff());
      clearTimeout(this.powerTimer);
      this.powerTimer = setTimeout(refreshPower, 5000);
    });
    if (client.powerEnabled) this.poll = setInterval(refreshPower, 30000).unref();

    // HomeKit input IDs are stable. The ES does not report physical remote changes.
    const select = async value => {
      if (!client.enabled || !Number.isInteger(value) || value < 1 || value > client.hdmi + 1) deny();
      await run(() => client.input(value));
    };
    const current = tv.getCharacteristic(C.ActiveIdentifier).updateValue(1);
    current.onSet(select);
    for (let i = 0; i <= client.hdmi; i++) {
      const title = i ? 'HDMI ' + i : 'TV Home';
      const input = acc.addService(S.InputSource, title, i ? 'hdmi-' + i : 'local-tv');
      input.setCharacteristic(C.Identifier, i + 1)
        .setCharacteristic(C.ConfiguredName, title)
        .setCharacteristic(C.InputSourceType, i ? C.InputSourceType.HDMI : C.InputSourceType.HOME_SCREEN)
        .setCharacteristic(C.IsConfigured, C.IsConfigured.CONFIGURED)
        .setCharacteristic(C.CurrentVisibilityState, C.CurrentVisibilityState.SHOWN);
      tv.addLinkedService(input);
    }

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
    return acc;
  }
}
module.exports = api => api.registerPlatform(plugin, alias, MiTvPlatform);
