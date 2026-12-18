# Mi TV ES Local

Homebridge 插件，通过局域网操作一台小米电视 ES。电视作为独立 HomeKit 配件加入 iPhone「家庭」。无需小米账号或云端令牌。

**v0.1.0 · 实验版 · [MIT](LICENSE)**

## 功能和验证范围

| 功能 | 验证情况 |
| --- | --- |
| 查询设备名称、读取音量 | 已在一台小米电视 ES 上通过 HTTP 接口验证 |
| 注册独立电视配件 | 已通过 Homebridge 2.5.1 离线 API 测试 |
| 方向、确认、返回、主页、菜单、音量加减 | 已用模拟电视测试请求，尚待真机遥控和 iPhone 配对验证 |
| 开关机、静音切换、直接设置音量、切换信号源 | 暂不支持 |

插件默认只读。在线表示电视的 HTTP 服务能响应，不能据此判断屏幕是否点亮。音量为零时插件将静音状态显示为开启，无法识别保留音量值的静音模式。

## 先确认电视是否支持

让电视开机，将运行 Homebridge 的设备接入同一可信局域网。把示例 IP 换成电视的地址，在 Homebridge 所在环境中运行以下两条只读命令。

```sh
TV_IP=192.168.50.80
curl --noproxy '*' --max-time 5 "http://${TV_IP}:6095/request?action=isalive"
curl --noproxy '*' --max-time 5 "http://${TV_IP}:6095/controller?action=getvolume"
```

第一条应返回 `status: 0` 和 `data.devicename`，第二条应返回 `data.volume` 和 `data.maxVolume`。不同固件的接口可能不同。该插件使用未加密的 HTTP 连接，仅适合可信网络。请勿将电视的 6095 端口开放到互联网。

## 安装

需要 Homebridge 2.5.1 或兼容的 2.x 版本，以及与 Homebridge 匹配的 Node.js 22.12+、24 或 26。

1. 下载本仓库源码并解压，在源码根目录运行 `npm pack --ignore-scripts`。
2. 从 Homebridge 管理页备份配置。将生成的 `homebridge-mitv-es-local-0.1.0.tgz` 复制到 Homebridge 的持久化目录。
3. 在 Homebridge 环境中安装插件。以下示例适用于使用 `/homebridge` 的 Docker 镜像。保留安装包，便于重建容器后重新安装。

```sh
cd /homebridge
npm install --save --omit=dev --no-audit --no-fund --ignore-scripts ./homebridge-mitv-es-local-0.1.0.tgz
```

## 配置和配对

在 Homebridge 插件设置中填写下列字段，或将 [配置示例](config.example.json) 添加到现有配置的 `platforms` 数组。不要覆盖整个配置文件。

```json
{
  "platform": "MiTvEsLocal",
  "name": "Mi TV ES",
  "id": "demo-tv",
  "ip": "192.168.50.80",
  "expectedName": "Demo TV",
  "enableRemote": false
}
```

- `ip` 和 `expectedName` 是示例值。请分别换成电视的私有 IPv4 地址和接口返回的完整设备名。发送按键前会核对名称，以降低 IP 变化时误控其他设备的风险。
- `id` 决定配件的稳定标识。配对后保持不变，修改 IP 时也无需更换。
- `enableRemote` 默认关闭。开启后仅允许预定义的遥控键，不会发出电源指令。

保存并重启 Homebridge。在 iPhone「家庭」中选择「添加配件」→「更多选项」，找到电视，用 Homebridge 为该配件显示的配对码完成配对。主网桥无需重新配对。若需遥控，将 `enableRemote` 改为 `true`，重启后尝试在控制中心的遥控器中选择电视。

**OrbStack 用户**，如果主网桥可见、电视不可见，请核对电视自己的 `_hap._tcp` 广播和端口。独立配件有自己的服务记录，可能需要另行转发到家庭网络。

## 开发和反馈

```sh
node --test test/*.test.js
```

模拟测试不向真实电视发送指令。完整测试还需把 `HB_HOME` 指向已安装的 Homebridge 包目录，未设置时会跳过一项集成测试。

```sh
HB_HOME=/path/to/node_modules/homebridge node --test test/*.test.js
```

欢迎提交兼容性反馈。请提供电视型号、固件版本、Homebridge 版本和脱敏后的错误信息。请勿上传完整配置、配对码、设备标识、真实 IP 或未脱敏日志。

卸载时，先从「家庭」中移除电视，停止该电视专属的广播转发，再移除 `MiTvEsLocal` 配置、卸载插件并重启 Homebridge。

本项目由社区独立维护，与小米及 Apple 无官方关联。
