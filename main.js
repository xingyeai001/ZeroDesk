// Zero Desk —— 主进程 v2
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const store = require('./src/store');
const shortcuts = require('./src/shortcuts');
const icon = require('./src/icon');
const adopt = require('./src/adopt');
const launch = require('./src/launch');
const dragland = require('./src/dragland');

/* ---------------- 命令行维护入口 ----------------
 * 用法：Zero Desk.exe --write-lnk <输出.lnk> <target> <args> <icon|-> <cwd>
 * 为什么要有这条：手写 ShellLink 二进制时 Windows 只认 StringData（图标位置）
 * 却不认手搓的 LinkInfo/IDList（实测全部落到通用图标）。而 shell.writeShortcutLink
 * 走的就是系统同一套实现，写出来的 lnk 带完整 IDList，一定能被 Explorer 解析。
 * 只在显式带 --write-lnk 时走这里，写完立刻退出，不建窗口不进 GUI。
 */
(function cliWriteLnk() {
  // 两种形态：--write-lnk <参数...>（简单场景）
  //           --write-lnk-json <file>（参数走 JSON 文件——explorer.exe/shell: 这类
  //           内容出现在命令行上会被外部安全策略按 LOLBin 特征拦杀，实测 exit 127）
  //
  // 仅开发态可用，和 WIDGET_* 钩子同一道门：打包版要是也认这两个参数，
  // 任何本地进程都能拿 "Zero Desk.exe --write-lnk ..." 当快捷方式生成器使。
  if (app.isPackaged) return;
  const j = process.argv.indexOf('--write-lnk-json');
  if (j >= 0) {
    const file = process.argv[j + 1];
    try {
      const p = JSON.parse(fs.readFileSync(file, 'utf8'));
      const ok = shell.writeShortcutLink(p.out, 'replace', {
        target: p.target, args: p.args || '', cwd: p.cwd || '',
        icon: p.icon || p.target, iconIndex: 0
      });
      console.log(ok ? 'WRITE-LNK-OK' : 'WRITE-LNK-FAIL');
      process.exit(ok ? 0 : 1);
    } catch (e) {
      console.error('WRITE-LNK-ERROR', e.message);
      process.exit(1);
    }
  }
  const i = process.argv.indexOf('--write-lnk');
  if (i < 0) return;
  const [out, target, args, iconPath, cwd] = process.argv.slice(i + 1, i + 6);
  try {
    // 'replace' 在文件不存在时返回 false（shortcuts.write 同款坑）：新建必须用 'create'
    const op = fs.existsSync(out) ? 'replace' : 'create';
    const ok = shell.writeShortcutLink(out, op, {
      target, args: args || '', cwd: cwd || '',
      icon: iconPath && iconPath !== '-' ? iconPath : target,
      iconIndex: 0
    });
    console.log(ok ? 'WRITE-LNK-OK' : 'WRITE-LNK-FAIL');
    process.exit(ok ? 0 : 1);
  } catch (e) {
    console.error('WRITE-LNK-ERROR', e.message);
    process.exit(1);
  }
})();

// 固定一个干净的英文 userData 目录（默认会用中文 productName 当目录名）
app.setPath('userData', path.join(app.getPath('appData'), 'desktop-launcher'));

/* ---------------- 沙箱降级开关（白屏自愈用） ----------------
 * 现象：窗口能出来，但整片是材质底色，一个字都不显示。
 * 已查明的机制：渲染进程根本没有活下来 —— 进程表里只有 main/gpu/network，
 * 日志里一句 "Renderer process crashed"，从建窗到死亡不到 30ms。
 * 同一份代码、同一份 asar、同一个 Electron：开发版（electron.exe）完全正常，
 * 换成 electron-builder 打出来的 exe 就必崩；加 --no-sandbox 立刻正常。
 * 也就是说，是系统层（实测机器上开着卡巴斯基 + 内核隔离 HVCI）把这个 exe 的
 * 沙箱渲染进程拦死了，改配置、清缓存、重装都不解决问题。
 * 处理：真的连崩两次就认账，记为降级；下次启动自己带上 --no-sandbox。
 * 想再试一次沙箱（比如已经把安装目录加进杀软白名单）：
 *     "Zero Desk.exe" --reset-sandbox
 */
const CONFIG_FILE = path.join(app.getPath('userData'), 'config.json');

function readConfigFlag(key) {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))[key] === true; }
  catch (e) { return false; }   // 没配置/读坏了都按"没降级"处理
}

if (process.argv.includes('--reset-sandbox')) {
  try {
    const cfgRaw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    cfgRaw.sandboxDisabled = false;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfgRaw, null, 2), 'utf8');
    console.log('[sandbox] 已清除降级标记，本次按正常（沙箱）模式启动');
  } catch (e) { console.log('[sandbox] 没有可清理的降级标记'); }
}

const SANDBOX_DISABLED = readConfigFlag('sandboxDisabled');
// 必须赶在 app ready 之前追加，之后再改就无效了
if (SANDBOX_DISABLED) app.commandLine.appendSwitch('no-sandbox');

const log = require('./src/log');   // 落盘日志：require 即生效（接管 console），必须比其它模块早
const rt = require('./src/state');
const desktopEntry = require('./src/desktop-entry');
const iconsCache = require('./src/icons-cache');
const trayMod = require('./src/tray');
const windowMod = require('./src/window');
const apps = require('./src/apps');
const ipcMod = require('./src/ipc');

// 仅开发态：把 userData / 桌面重定向到临时目录。
// 自动化测试要能反复建分区、删快捷方式，绝不能拿用户真实的桌面当试验场。
if (!app.isPackaged) {
  if (process.env.DL_USERDATA) app.setPath('userData', process.env.DL_USERDATA);
  if (process.env.DL_DESKTOP) app.setPath('desktop', process.env.DL_DESKTOP);
}

/* ---------------- 启动参数 ---------------- */
function parseGroupArg(argv) {
  for (const a of argv) {
    if (typeof a === 'string') {
      const m = /^--group=(.+)$/.exec(a);
      if (m) return m[1];
    }
  }
  return null;
}

/* ---------------- 单实例 ---------------- */
const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  // 已经有实例在跑：把分区参数交给它，自己退出
  app.quit();
} else {
  rt.pendingGroupId = parseGroupArg(process.argv);

  app.on('second-instance', (event, argv) => {
    const gid = parseGroupArg(argv);
    if (gid) rt.pendingGroupId = gid;
    console.log('[second-instance] 收到唤起请求，group =', gid || '(无)');
    if (rt.quitting) return;            // 正在退出：别把半死的窗口再拽出来

    // 窗口可能还不存在（首启没建完）或已经销毁（退出途中）。以前这里直接跳过，
    // 结果就是"双击了桌面图标，什么都没发生"。重建一个承接这次唤起。
    if (!rt.win || rt.win.isDestroyed()) {
      try { windowMod.createWindow(); } catch (e) { console.error('[second-instance] 重建窗口失败', e); }
      return;
    }
    if (rt.win.isMinimized()) rt.win.restore();
    rt.win.show();
    rt.win.focus();
    if (gid) trayMod.sendGroupSwitch(gid);
  });

  app.whenReady().then(bootstrap).catch((e) => {
    // 启动阶段任何一步抛错，以前都会被 promise 吞掉，表现成"双击没反应"
    console.error('[启动失败]', e);
    try {
      dialog.showErrorBox('启动失败', `${e && (e.stack || e.message) || e}\n\n日志：${log.LOG_FILE}`);
    } catch (e2) { /* 对话框都弹不出来就只能靠日志了 */ }
  });

  process.on('uncaughtException', (e) => console.error('[uncaught]', e));
  process.on('unhandledRejection', (e) => console.error('[未处理的 Promise]', e));

  // GPU / 网络 / 工具进程被杀：不一定是界面白屏的直接原因，但排障时能对上时间线
  app.on('child-process-gone', (e, details) => {
    const dt = details || {};
    console.error(`[app:child-process-gone] type=${dt.type} reason=${dt.reason} exitCode=${dt.exitCode}`);
  });
}

/* ---------------- 初始化 ---------------- */
function bootstrap() {
  app.setAppUserModelId('com.zerodesk.app');

  store.init();
  icon.init(app.getPath('userData'));
  adopt.init(app.getPath('userData'));
  iconsCache.loadIconCache();
  console.log('[bootstrap] 数据层就绪，分区数 =', store.get().groups.length);

  // 配置里存了材质但系统不支持：归一回 solid，让渲染层的半透明皮肤与真实能力一致。
  // 用户在设置里再选亚克力/云母时会得到明确提示，而不是看到"假毛玻璃"。
  if ((store.get().material || 'solid') !== 'solid' && !windowMod.materialSupported()) {
    console.log('[bootstrap] 系统不支持界面材质，材质设置归一为 solid');
    store.get().material = 'solid';
    store.save();
  }

  bootstrapFirstRun();      // 首启必须有分区，否则首屏是空的
  windowMod.createWindow();
  console.log('[bootstrap] 窗口已创建');
  if (store.get().closeToTray) trayMod.createTray();
  ipcMod.registerIpc();

  // 自愈 / 迁移 / 图标预热都是同步磁盘操作，软件越多越慢。
  // 先让窗口出来，这些等首屏渲染完再补，别挤在冷启动的关键路径上。
  setImmediate(async () => {
    if (rt.quitting) return;
    let migrated = 0;
    try {
      // 改名前的老入口先正名，否则后面的迁移/自愈都还在按旧名字打转
      await desktopEntry.migrateMainLnkName();
      if (rt.quitting) return;
      // 先做一次性迁移：老版本留在桌面的那堆分区图标要收走，之后 repair 才不会
      // 把它们当成"该有的入口"又认领回来。
      migrated = await desktopEntry.migrateEntryMode();
      if (rt.quitting) return;
    } catch (e) { console.error('[bootstrap:migrate]', e); }

    try {
      desktopEntry.repairShortcuts();
      iconsCache.migrateAdoptOldApps();
      iconsCache.gcIconFiles();
      iconsCache.warmIcons();
    } catch (e) { console.error('[bootstrap:deferred]', e); }

    // 界面已经开着了，得当面告诉用户桌面发生了什么，别让图标"自己消失"
    if (migrated && rt.win && !rt.win.isDestroyed()) {
      rt.win.webContents.send('entry:migrated', { moved: migrated });
    }

    // 配置读坏过：明说，不要假装一切正常
    const broken = store.getBrokenBackup && store.getBrokenBackup();
    if (broken && rt.win && !rt.win.isDestroyed()) {
      dialog.showMessageBox(rt.win, {
        type: 'warning',
        title: '配置曾损坏',
        message: '上次的配置文件读不出来，已经存了一份备份。',
        detail: `备份位置：\n${broken}\n\n当前是空配置。如果原来的分区很重要，把备份文件发我，可以手工恢复。`,
        buttons: ['知道了']
      });
    }

    // 收纳目录不正常：副本落在临时目录（会被系统清掉），或者干脆建不出来（条目只能
    // 直接指向原文件）。这不能只在日志里留一行 —— 用户看到的是"加进去了"，
    // 实际重启后可能是一格子"找不到"。每次启动都说，直到目录恢复为止。
    const adoptStatus = adopt.status();
    if (adoptStatus !== 'ok' && rt.win && !rt.win.isDestroyed()) {
      const where = adoptStatus === 'temp'
        ? `快捷方式副本现在存在临时目录里：\n${adopt.getAdoptDir()}\n\n临时目录会被系统清理，清理后分区里的快捷方式会全部失效。`
        : '快捷方式副本目录建不出来，现在加进来的快捷方式只会直接指向原文件，原文件一移动就失效。';
      dialog.showMessageBox(rt.win, {
        type: 'warning',
        title: '快捷方式收纳目录不可用',
        message: '程序还能用，但这次收编的快捷方式不保险。',
        detail: `${where}\n\n建议检查这个目录是否可写，或把它从安全软件的防护里排除：\n${app.getPath('userData')}`,
        buttons: ['知道了']
      }).catch(() => { /* 窗口已经关了就不打扰 */ });
    }
  });
}

function bootstrapFirstRun() {
  const cfg = store.get();
  if (cfg.inited) return;
  // 老版本升级上来的：已经有分区了，直接标记初始化过，不再补建
  if (cfg.groups.length) { cfg.inited = true; store.save(); return; }

  const g = {
    id: store.newId(),
    name: '我的软件',
    apps: [],
    createdAt: Date.now()
  };
  try {
    g.iconPath = icon.makeDefaultGroupIco(g.name, g.id);
  } catch (e) { console.error('默认图标生成失败', e); }

  // 单主入口模式不往桌面撒图标；分区只活在窗口的标签栏里
  if (desktopEntry.entryMode() === 'multi') {
    try {
      const r = shortcuts.write(shortcuts.lnkPathFor(app.getPath('desktop'), g.name), {
        groupId: g.id, groupName: g.name, iconPath: g.iconPath
      });
      g.lnkPath = r.path;
    } catch (e) {
      g.lnkPath = '';
      g.lnkError = e.message;
      console.error('创建桌面快捷方式失败：', e.message);
    }
  }

  cfg.groups.push(g);
  cfg.inited = true;
  store.save();
}
