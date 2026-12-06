# Zero Desk

**0 图标桌面。** 桌面上只留一个入口，双击打开全部分区；顶部标签栏切换分区，网格里双击启动软件。

把桌面上的快捷方式拖进网格：原件进回收站（随时可还原）、副本存进收纳盒，桌面就干净了。
exe 本体只做登记、不搬移，留在原处。

Windows 11 · Electron

---

## 它想解决什么

桌面图标越堆越多，找东西靠肉眼扫；分类文件夹又会破坏「桌面即入口」的手感。

Zero Desk 把「分区」搬到窗口里：桌面只剩一个图标，分区是顶部标签，软件是网格里的格子。收编快捷方式时原件不是复制而是移走（副本存在配置目录，随时可还原），所以桌面是真的干净，不是被挡住了。

## 功能

- **单一主入口**：桌面只有一个快捷方式，双击打开全部分区，分区在顶部标签栏里切换。早期"每分区一个图标"的老模式已冻结，停在老模式的老用户升级后会自动把分区图标收走（进回收站，可撤销）。
- **收编桌面图标**：快捷方式拖进窗口即可，原件进回收站、副本留存，右键可放回桌面；exe 只登记不动原件。
- **单击选中 / 双击启动**：跟着 Windows 的习惯走。
- **搜索与键盘**：顶栏输入即跨全部分区查找，方向键选择、回车启动，Esc 退出搜索；不在输入框时直接打字也能搜。
- **备份与还原**：设置里可以把配置和快捷方式整份导出成备份文件夹（附还原说明）；也能一键把所有快捷方式放回桌面。
- **分区管理**：新建、改名、换图标；删除时可选「把本区应用放回桌面」。
- **失效检测**：软件被卸载或路径变了，启动时弹提示卡问你要不要从收纳盒移除。
- **界面材质**：亚克力 / 云母（需 Win11 22H2+），不满足条件时诚实回退纯色，不做假 CSS 模拟。
- **无网络**：零请求、零遥测。所有数据在本机 `%APPDATA%\desktop-launcher\`。

## 下载安装（Windows 11）

不想折腾代码的话，直接用安装包：

**[⬇ 下载安装包（约 116 MB）](https://github.com/xingyeai001/ZeroDesk/releases/latest)**

1. 下载后双击安装，可以自己选安装目录（安装时只建开始菜单项，不往桌面丢图标）
2. 从开始菜单启动一次，之后桌面就会出现**唯一一个** Zero Desk 图标；原来散落的软件拖进窗口就收编了
3. 首次打开如果 Windows 弹「已保护你的电脑」，点**更多信息 → 仍要运行**——安装包没有买代码签名证书，这是正常的，不是报错

要求：Windows 11（亚克力/云母材质需要 22H2 及以上；系统不满足会自动回退成纯色，功能不受影响）。

## 打开是一片白？程序会自己绕开

少数机器上（实测是「卡巴斯基 + 内核隔离 HVCI」同时在跑），Chromium 给渲染进程建沙箱时会被系统层直接掐死：窗口出来了，但里面一个像素都没有，日志里只有一句 `Renderer process crashed`，退出码 `0x80000003`。跟配置、缓存、asar 都没关系，重装也一样——同一份代码用未打包的 `electron.exe` 跑完全正常。

从 0.2.2 起程序自己处理这件事：

1. 首屏没画出来就崩 → 先自动重载一次（偶发的显存/驱动抖动也能救回来）
2. 再崩 → 判定本机不允许沙箱渲染进程，写入配置并自动重启，重启后带 `--no-sandbox`
3. 之后每次启动都直接走降级模式，不会再让你看一次白屏

想让它**重新试回沙箱**（比如已经把安装目录加进了杀软白名单）：

```bash
"Zero Desk.exe" --reset-sandbox
```

排查用的现场记录都在 `%APPDATA%\desktop-launcher\main.log`，关键字：`[window:render-process-gone]`（含退出码）、`[window:did-fail-load]`、`[renderer:console]`、`[app:child-process-gone]`。

从 0.2.3 起，渲染进程首次崩溃时还会写一组 `[diag]` 开头的行：系统版本、是否打包、内核隔离（HVCI）状态、已注册的杀毒软件、常见安全软件是否在跑。如果你遇到白屏，把这几行贴出来就能直接看出是不是本机安全软件拦的。

## 从源码跑

需要 Node 20+。

```bash
npm install
npm start
```

首次运行会在配置目录建 `config.json` 和图标缓存，并在桌面生成 `Zero Desk.lnk`。

## 测试

```bash
npm test
```

单元测试加两组集成测试：一组启动不带窗口的开发版 Electron 读写真实的 `.lnk`，一组在隔离环境里启动整个应用、把各个接口走一遍。全部使用临时目录，不碰真实的桌面、回收站和配置。

> 如果你在终端启动时发现「没反应、窗口不出现」，检查环境里有没有 `ELECTRON_RUN_AS_NODE=1`——它会让 electron 变成纯 Node 进程。清掉即可。

## 打包

```bash
npm run dist:dir     # 绿色版 → dist/win-unpacked/
npm run dist:setup   # 安装包 → dist/ZeroDesk-Setup-<version>.exe
```

图标取自 `build/icon.ico`（9 档 PNG-in-ICO）。

## 发版

1. 把 `package.json` 的 `version` 改成新版本号
2. 推一个同名 tag，比如 `git tag v0.2.3 && git push origin v0.2.3`

GitHub Actions 会自动跑单元测试、在 Windows 上打安装包、算好 SHA256 并挂到 Release 上
（`.github/workflows/release.yml`）。tag 与 `package.json` 的版本不一致会直接失败。
平时推 main / 提 PR 也会跑单元测试（`.github/workflows/test.yml`）。

## 目录

```
main.js              启动流程：命令行入口、沙箱开关、单实例、初始化，以及把各模块组装起来
preload.js           预加载桥（contextIsolation）
renderer/
  index.html  app.js  style.css
src/
  state.js           各模块共享的运行时状态
  log.js             落盘日志（userData/main.log）
  ipc.js             接口注册：来源校验、参数校验
  window.js          主窗口、位置记忆、界面材质、白屏自愈
  tray.js            托盘与窗口唤起
  groups.js          分区的增删改
  apps.js            软件条目：加入、移除、放回桌面、启动
  drag.js            拖出窗口
  serialize.js       整理发给界面的数据
  desktop-entry.js   桌面入口：主入口、启动自愈、迁移
  adopt.js           收编与还原
  dragland.js        拖出窗口后怎么判定"落在了桌面上"
  shortcuts.js       .lnk 读写（Electron shell.writeShortcutLink）
  store.js           配置读写
  icon.js            图标提取：PE 资源 / UWP / ICO 封装 / 回收
  peicon.js          PE 资源段解析
  png.js             纯 JS PNG 编码（不依赖原生模块）
  launch.js          启动与失效识别
assets/              应用图标、托盘图标（4 档按 DPI）
build/               打包图标与图标工具
test/                测试（npm test）
```

## 几个不显然的实现决定

**`.lnk` 只能用 Electron 原生 API 写。** 手写 ShellLink 二进制（IDList / LinkInfo）Windows 不认，桌面上会显示成通用白纸图标。踩过。

**图标文件名带内容指纹。** `launcher-<md5前8>.ico`、`group-<id>-<时间戳>.ico`。Windows 图标缓存按路径索引，固定文件名覆盖内容的话，桌面永远显示旧图——「换了图标里外不一致」就是这么来的。

**主入口删了不自动复活。** 配置里记着 `mainLnk`，文件消失即视为用户主动删除，只在设置里给「重建桌面主入口」出口。偷偷长回来比消失更让人恼火。

**单入口模式下不写任何分区 `.lnk`。** 新建分区、改名、换图标、启动自愈全部跳过——分区只活在标签栏里。

## License

[MIT](LICENSE)
