'use strict';

// Only the two services exposed by the ES SmartShare renderer are used.
// All URLs and SOAP values come from a fixed allowlist, never from TV metadata.
const actions = {
  GetMute: ['RenderingControl', '<Channel>Master</Channel>'],
  Mute: ['RenderingControl', '<Channel>Master</Channel><DesiredMute>1</DesiredMute>', 'SetMute'],
  Unmute: ['RenderingControl', '<Channel>Master</Channel><DesiredMute>0</DesiredMute>', 'SetMute'],
  GetTransportInfo: ['AVTransport', ''],
  Play: ['AVTransport', '<Speed>1</Speed>'],
  Pause: ['AVTransport', ''],
  Stop: ['AVTransport', '']
};

class Renderer {
  constructor(ip, port, request) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('DLNA 端口无效');
    this.base = 'http://' + ip + ':' + port + '/smartshare/render/_urn:schemas-upnp-org:service:';
    this.request = request;
  }

  async run(key) {
    if (!Object.hasOwn(actions, key)) throw Error('不支持的投屏操作');
    const [service, params, action = key] = actions[key];
    const ns = 'urn:schemas-upnp-org:service:' + service + ':1';
    const body = '<?xml version="1.0" encoding="utf-8"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      '<s:Body><u:' + action + ' xmlns:u="' + ns + '"><InstanceID>0</InstanceID>' +
      params + '</u:' + action + '></s:Body></s:Envelope>';
    const response = await this.request(this.base + service + '_control', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1800),
      headers: {'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: '"' + ns + '#' + action + '"'},
      body
    });
    if (!response.ok) throw Error('DLNA HTTP ' + response.status);
    const text = await response.text();
    if (!text.includes(action + 'Response') || text.includes(':Fault')) throw Error('电视未确认 DLNA 操作');
    if (key === 'GetMute') {
      const value = text.match(/<(?:\w+:)?CurrentMute>\s*(0|1|true|false)\s*</i)?.[1];
      if (!value) throw Error('电视未返回静音状态');
      return /^(1|true)$/i.test(value);
    }
    if (key === 'GetTransportInfo') {
      const state = text.match(/<(?:\w+:)?CurrentTransportState>\s*([A-Z_]+)\s*</)?.[1];
      if (!state) throw Error('电视未返回投屏状态');
      return state;
    }
  }
}
module.exports = { Renderer };
