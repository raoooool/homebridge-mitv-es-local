# Mi TV ES Local

Homebridge 插件，通过局域网操作一台小米电视 ES。电视作为独立 HomeKit 配件加入 iPhone「家庭」。无需小米账号或云端令牌。

**v0.3.1 · 实验版 · [MIT](LICENSE)**

## 功能与限制

| 功能 | Mi TV ES 验证结果 |
| --- | --- |
| 设备识别、音量读取、音量加减、主页 | 已通过电视本地接口验证 |
| 方向、确认、返回、菜单 | 已完成模拟按键测试，实际行为由电视界面决定 |
| HDMI 输入 | 真机接受大写 HDMI1 和 HDMI2。HDMI3 在测试固件上返回 404。首次操作可能弹出授权提示 |
| 关机或待机 | 可选单次电源键。测试机的网络接口随后离线，打开遥控器不会发送电源键 |
| 开机 | 已实测 Mac 内置蓝牙可唤醒一台 ES。需在宿主机运行配套助手，默认关闭 |
| 音量目标 | 按已配置步长取整，逐步发送加减键并回读。测试机每步为 5，DLNA 直接设置音量未生效 |
| 静音 | SmartShare DLNA 的读取、静音与解除在测试机上有效 |
| 投屏播放、暂停和停止 | 依赖电视的 DLNA AVTransport 服务。已验证状态读取和模拟指令，不保证控制本机视频应用 |

插件默认只读。在线只表示电视助手有响应，网络中断也可能显示为关闭。输入源反映本插件最近一次成功选择，实体遥控器切换后可能不同步。iPhone「家庭」及系统遥控器能显示哪些控件取决于系统版本。电视可能会要求在屏幕上同意局域网控制请求。

### 待机时的状态更新

启用关机或 Mac 唤醒后，插件在电视在线时每 30 秒检查一次。连续离线后，下次检查间隔依次延长到 1、2、4、5 分钟，最长 5 分钟。网络不通也可能被判断为离线。

用实体遥控器开机后，如果没有其他查询，「家庭」中的状态可能要等约 5 分钟才更新。「家庭」主动读取电源状态会即时查询（刚发出唤醒请求的 10 秒内沿用开机状态）。插件确认电视重新在线后恢复 30 秒间隔。通过插件开机后约 10.5 秒、关机后约 5 秒会单独确认一次。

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
2. 从 Homebridge 管理页备份配置。将生成的 `homebridge-mitv-es-local-0.3.1.tgz` 复制到 Homebridge 的持久化目录。
3. 在 Homebridge 环境中安装插件。以下示例适用于使用 `/homebridge` 的 Docker 镜像。保留安装包，便于重建容器后重新安装。

```sh
cd /homebridge
npm install --save --omit=dev --no-audit --no-fund --ignore-scripts ./homebridge-mitv-es-local-0.3.1.tgz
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
  "enableRemote": false,
  "hdmiInputs": 2,
  "inputSwitches": false,
  "enablePowerOff": false,
  "enableMacWake": false,
  "volumeStep": 0,
  "dlnaPort": 0
}
```

- `ip` 和 `expectedName` 是示例值。请分别换成电视的私有 IPv4 地址和接口返回的完整设备名。发送按键前会核对名称，以降低 IP 变化时误控其他设备的风险。
- `name` 是发布时的默认名称。「家庭」写回的电视名、输入源名称及可见性保存在 Homebridge 存储目录下的 `homebridge-mitv-es-local-<id>.json`。修改配置中的 `name` 可指定新的默认电视名。
- `id` 决定配件的稳定标识。配对后保持不变，修改 IP 时也无需更换。
- `enableRemote` 是控制总开关。只有同时开启 `enablePowerOff` 才允许单次电源键。使用前应确认实体遥控器可用。
- `enableMacWake` 需要同时打开 `enableRemote`。先阅读 [Mac 助手说明](mac/README.md)。该功能会响应系统发送的开机请求，打开 iPhone 遥控器也可能触发。
- `hdmiInputs` 是从 HDMI 1 开始连续显示的端口数，0 到 3。电视主页固定保留。旧版升级时请显式填入路数。
- `inputSwitches` 默认为 `false`。与 `enableRemote` 同时启用时，主网桥会添加「电视主页」「电视 HDMI 1」等独立开关。电视开机后点一下即可切换，开关随后自动复位。若「家庭」里没有输入源菜单，可在主网桥所在房间找这些开关。关闭本选项并重启会移除它们。
- `volumeStep` 设为测试机实际步长 5 或 10。设为 0 时只使用音量加减。请求超时或读数未按预期改变时停止调节。
- `dlnaPort` 为电视 SmartShare 公布的端口，测试机为 49152。填 0 关闭投屏和静音写入，此时仅以音量为零估算静音。

保存并重启 Homebridge。在 iPhone「家庭」中选择「添加配件」→「更多选项」，找到电视，用 Homebridge 为该配件显示的配对码完成配对。主网桥无需重新配对。若需遥控，将 `enableRemote` 改为 `true`，重启后尝试在控制中心的遥控器中选择电视。

**OrbStack 用户**，如果主网桥可见、电视不可见，请核对电视自己的 `_hap._tcp` 广播和端口。独立配件有自己的服务记录，可能需要另行转发到家庭网络。

## 开发和反馈

```sh
node --test test/*.test.js
```

模拟测试不向真实电视发送指令。完整测试还需把 `HB_HOME` 指向已安装的 Homebridge 包目录，未设置时会跳过集成测试。

```sh
HB_HOME=/path/to/node_modules/homebridge node --test test/*.test.js
```

欢迎提交兼容性反馈。请提供电视型号、固件版本、Homebridge 版本和脱敏后的错误信息。请勿上传完整配置、配对码、设备标识、真实 IP 或未脱敏日志。

卸载时，先从「家庭」中移除电视，停止该电视专属的广播转发，再移除 `MiTvEsLocal` 配置、卸载插件并重启 Homebridge。

本项目由社区独立维护，与小米及 Apple 无官方关联。
