# Mac 蓝牙唤醒助手

在一台小米电视 ES 上，米家开机时出现带有电视地址前缀的 128 位服务 UUID 和两字节短名称。Mac 使用 CoreBluetooth 广播相同的两个字段后，电视从待机恢复并亮屏。其他型号、地址或固件可能不适用。仅用于自己的电视。

该实验功能要求 Mac 在电视蓝牙范围内、已登录且保持唤醒。Homebridge 必须与 Mac 共享一个可写目录。使用本地受信任的插件，能写入该目录的程序也能请求开机。不会开网络端口，助手只对一台已配置的电视执行固定的广播操作。插件在 Mac 确认广播开始后临时显示已开机，约 10 秒后重新读取电视状态。打开系统遥控器也可能触发唤醒。

## 初次设置

以下命令需要 macOS 的命令行开发工具和 Python 3。在源码的 mac 目录中执行。先把示例地址换成电视局域网 MAC 的连续 12 个十六进制字符。请勿把个人配置、广播内容或日志提交到仓库。

```sh
umask 077
mkdir -p TVWake.app/Contents/MacOS tv-wake-local
cp Info.plist TVWake.app/Contents/
swiftc TVWake.swift -o TVWake.app/Contents/MacOS/TVWake
codesign --force --sign - TVWake.app
printf '%s' 'AABBCCDDEEFF' > tv-wake-local/target
open -n "$PWD/TVWake.app" --args learn
```

允许蓝牙权限。等到 `tv-wake-local/learn.txt` 出现 listening 后，让电视待机，等待约 12 秒，靠近 Mac 用米家开机。程序最多监听 5 分钟。匹配地址前缀并观察到五次相同结果后，将短名称和服务 UUID 存入仅当前用户可读写的 `tv-wake-local/television.json`，然后退出。该筛选仅适用于测试中看到的广播格式，不能验证发信方身份。请仅在受控环境下学习。日志仅含时间、广播结构与计数等诊断信息。

再次让电视待机，关闭米家，手动运行一次以下命令检查电视是否亮屏。程序会广播约 14 秒，然后退出。

```sh
open -n "$PWD/TVWake.app" --args wake
```

## 接入 Homebridge

将下方路径换成 Mac 上对应容器 /homebridge 的持久化目录，第二个参数换成插件配置中的固定 id。保持进程运行，按 Control-C 停止。无需登录项。

```sh
python3 relay.py /path/to/homebridge living-room "$PWD/TVWake.app"
```

在插件设置中开启 `enableMacWake` 和 `enableRemote` 并重启 Homebridge。助手不运行时，离线开机请求会失败，其他功能仍可使用。关闭 `enableMacWake` 并重启可以停用。若要撤销蓝牙权限，可在系统设置的隐私与安全性中管理。
