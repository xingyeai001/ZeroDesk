// 主进程接口注册：界面通过 preload 调用到这里的每一个 handler。
//
// 所有接口都经过同一个入口（handle / listen），在那里统一做三件事：
//   1. 来源校验：只接受本程序自己窗口发来的调用
//   2. 参数校验：不合要求的直接拒绝，并留一行日志
//   3. 出错时返回明确结果，不让界面那头拿到一个莫名的异常
// 这里是整洁度和纵深防御，不是安全边界：界面本身只加载本地页面，
// 真正的隔离靠的是 contextIsolation + sandbox（见 window.js）。

const { app, shell, dialog, ipcMain, nativeImage } = require('electron');
const fs = require('fs');
const store = require('./store');
const shortcuts = require('./shortcuts');
const rt = require('./state');
const util = require('./util');
const desktopEntry = require('./desktop-entry');
const iconsCache = require('./icons-cache');
const trayMod = require('./tray');
const windowMod = require('./window');
const ser = require('./serialize');
const groups = require('./groups');
const apps = require('./apps');
const drag = require('./drag');
const backup = require('./backup');

/* ---------------- 参数与来源校验 ---------------- */
const MAX_NAME = 80;        // 分区名长度上限
const MAX_PATHS = 500;      // 一次最多加入多少个软件

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const shortId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const str = (v, max = 320) => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0');
const int = (v) => Number.isInteger(v);
const bool = (v) => typeof v === 'boolean';
const oneOf = (list, v) => list.includes(v);

// { groupId, path }：绝大多数软件条目接口都是这个形状
const groupPath = (p) => isObj(p) && shortId(p.groupId) && str(p.path);

// 每个接口的参数要求：合法返回 true
const RULES = {
  'group:create': (p) => isObj(p) && str(p.name, MAX_NAME) && (p.iconSrc === undefined || p.iconSrc === '' || str(p.iconSrc)),
  'group:rename': (p) => isObj(p) && shortId(p.id) && str(p.name, MAX_NAME),
  'group:delete': (p) => isObj(p) && shortId(p.id),
  'group:icon': shortId,
  'group:toDesktop': shortId,
  'group:switch': shortId,
  'group:restoreLnk': shortId,
  'group:revealLnk': str,
  'apps:add': shortId,
  'apps:addPaths': (p) => isObj(p) && shortId(p.groupId) && Array.isArray(p.paths)
    && p.paths.length > 0 && p.paths.length <= MAX_PATHS && p.paths.every((x) => str(x)),
  'apps:remove': groupPath,
  'apps:toDesktop': groupPath,
  'apps:icon': groupPath,
  'apps:nativeDrag': groupPath,
  'apps:launch': str,
  'apps:reveal': str,
  'apps:reorder': (p) => isObj(p) && shortId(p.groupId) && int(p.from) && p.from >= 0 && int(p.to) && p.to >= 0,
  'settings:set': isObj
};

/** 调用是不是本程序自己的窗口发来的 */
function fromOurWindow(e) {
  const w = rt.win;
  if (!w || w.isDestroyed()) return false;
  try { return !!e && e.sender === w.webContents; }
  catch (err) { return false; }
}

/** 统一入口：校验通过才调用真正的处理函数 */
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, payload) => {
    if (!fromOurWindow(e)) {
      console.warn(`[ipc] 拒绝了来源不明的调用：${channel}`);
      return { ok: false, msg: '来源不被允许' };
    }
    if (RULES[channel] && !RULES[channel](payload)) {
      console.warn(`[ipc] 参数不合法：${channel}`);
      return { ok: false, msg: '参数不合法' };
    }
    try {
      return await fn(e, payload);
    } catch (err) {
      console.error(`[ipc] 处理出错：${channel}`, err && (err.stack || err.message) || err);
      return { ok: false, msg: '操作失败：' + ((err && err.message) || err) };
    }
  });
}

/** 设置项只认这几个已知取值，其余的一律忽略 */
function cleanSettings(patch) {
  const out = {};
  if (oneOf(['system', 'dark', 'light'], patch.theme)) out.theme = patch.theme;
  if (oneOf(['solid', 'acrylic', 'mica'], patch.material)) out.material = patch.material;
  if (oneOf(['single', 'multi'], patch.entryMode)) out.entryMode = patch.entryMode;
  if (bool(patch.closeToTray)) out.closeToTray = patch.closeToTray;
  // 三态：true = 移到回收站，false = 留在桌面，null = 每次问
  if (patch.cleanDesktopOnAdd === null || bool(patch.cleanDesktopOnAdd)) out.cleanDesktopOnAdd = patch.cleanDesktopOnAdd;
  if (oneOf(['s', 'm', 'l'], patch.iconSize)) out.iconSize = patch.iconSize;
  return out;
}

/* ---------------- 接口 ---------------- */
function registerIpc() {
  handle('state:get', () => ser.serializeState());

  handle('group:create', (e, p) => groups.createGroup(p.name, p.iconSrc));
  handle('group:rename', (e, p) => groups.renameGroup(p.id, p.name));
  handle('group:icon', (e, id) => groups.setGroupIcon(id));
  handle('group:delete', (e, p) => groups.deleteGroup(p.id, !!p.removeLnk, !!p.appsBack));

  handle('dialog:pickImage', async () => {
    const r = await dialog.showOpenDialog(rt.win, {
      title: '选择图标图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'ico', 'webp'] }]
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
    const p = r.filePaths[0];
    rt.pickedImages.clear();          // 只放行"这一次选中"的路径
    rt.pickedImages.add(p);
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) {
      return { ok: false, msg: '这个文件读不出来（webp 可能不被系统支持），请换 png' };
    }
    const prev = img.resize({ width: 96, height: 96 }).toDataURL();
    return { ok: true, path: p, preview: prev };
  });

  handle('apps:add', (e, groupId) => apps.onAppsAdd(e, groupId));
  handle('apps:addPaths', (e, p) => apps.onAppsAddPaths(e, p));
  handle('apps:remove', (e, p) => apps.onAppsRemove(e, p));
  handle('apps:toDesktop', (e, p) => apps.onAppToDesktop(e, p));
  handle('group:toDesktop', (e, id) => apps.onGroupToDesktop(e, id));
  handle('apps:launch', (e, p) => apps.onLaunch(e, p));
  handle('apps:reveal', (e, p) => {
    if (apps.isRegisteredPath(p) && fs.existsSync(p)) shell.showItemInFolder(p);
  });
  handle('apps:reorder', (e, p) => apps.onReorder(e, p));
  handle('apps:icon', (e, p) => apps.onAppIcon(e, p));

  // 拖出窗口：交给系统原生拖拽，落点就是松手的位置。
  // 这条用的是单向消息（界面不等返回值），所以单独写，但校验和其它接口一致。
  ipcMain.on('apps:nativeDrag', (e, p) => {
    if (!fromOurWindow(e) || !RULES['apps:nativeDrag'](p)) {
      console.warn('[ipc] 拖拽请求被拒绝（来源或参数不合法）');
      return;
    }
    // 异步（要等 1 秒左右确认文件到底落哪了），异常必须自己收掉，否则成为 unhandledRejection
    drag.onNativeDrag(e, p).catch((err) => {
      console.error('[drag] 处理失败', err && err.stack || err);
      if (rt.win && !rt.win.isDestroyed()) rt.win.webContents.send('apps:dragEnd', { ok: false, msg: '拖拽处理失败' });
    });
  });

  // 强制重抓所有图标：老版本在 collectApps 里误删过刚抓的缓存，用户手里可能全是字母块，
  // 有个一键入口就不用让他们删了重加
  handle('icons:refresh', async () => {
    const r = await iconsCache.warmIcons(true);
    return { ok: true, total: r.total, got: r.ok, state: ser.serializeState() };
  });
  handle('apps:cleanDesktopDupes', () => apps.cleanDesktopDupes());

  // 全部放回桌面：所有分区里"从桌面收来"的快捷方式一次性还回去（条目保留）
  handle('all:toDesktop', () => apps.onAllToDesktop());

  // 导出备份：选一个保存位置，把配置和所有快捷方式副本整份拷过去
  handle('backup:export', async () => {
    const r = await dialog.showOpenDialog(rt.win, {
      title: '选择备份保存位置',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
    const out = backup.exportBackup(app.getPath('userData'), r.filePaths[0]);
    if (out.ok) backup.remember(out.path);
    return out;
  });
  // 只打开"刚导出的那一个"，不接受任意路径
  handle('backup:open', () => {
    const p = backup.lastPath();
    if (!p || !fs.existsSync(p)) return { ok: false, msg: '还没有导出过备份' };
    shell.showItemInFolder(p);
    return { ok: true };
  });

  handle('group:switch', (e, id) => { rt.pendingGroupId = id; return true; });
  handle('group:revealLnk', (e, lnk) => {
    // 认的是"这个分区的入口"，不是"某一条记忆中的路径"：
    // 用户手动改过名之后，界面上那串旧路径点开只会报"找不到"。
    const known = !!lnk && fs.existsSync(lnk) && store.get().groups.some(
      (g) => util.samePath(g.lnkPath, lnk) || shortcuts.isOurs(lnk, g.id)
    );
    if (known) { shell.showItemInFolder(lnk); return { ok: true }; }
    return { ok: false, msg: '桌面上找不到这个快捷方式' };
  });

  handle('group:restoreLnk', (e, id) => groups.restoreGroupLnk(id));

  handle('settings:set', async (e, rawPatch) => {
    const patch = cleanSettings(rawPatch);
    const cfg = store.get();
    if (patch.theme) cfg.theme = patch.theme;
    let materialMsg = '';
    if (patch.material) {
      // 不支持的系统上诚实回退：设置存回 solid，并在返回值里告诉渲染层原因
      if (patch.material !== 'solid' && !windowMod.materialSupported()) {
        materialMsg = '系统不支持界面材质（需要 Win11 22H2 及以上），已保持纯色';
        cfg.material = 'solid';
      } else {
        cfg.material = patch.material;
      }
    }

    // 桌面入口模式切换：这不只是改个开关，桌面上真会有图标进出，必须当场落实并回报数量
    let entryMsg = '';
    let trashed = 0;
    if (patch.entryMode && patch.entryMode !== desktopEntry.entryMode()) {
      cfg.entryMode = patch.entryMode;
      store.save();
      if (patch.entryMode === 'single') {
        // 用户是主动切过来的：主入口必须马上在，否则桌面就真的空了
        trashed = await desktopEntry.trashAllGroupLnks('切换到单主入口');
        desktopEntry.ensureMainLnk(true);
        entryMsg = trashed
          ? `已把 ${trashed} 个分区图标移进回收站，桌面只留一个主入口`
          : '桌面只留一个主入口';
      } else {
        const n = desktopEntry.ensureGroupLnks();
        entryMsg = `已为 ${n} 个分区重建桌面图标`;
      }
      trayMod.refreshTrayMenu();
      store.save();
    }

    if (bool(patch.closeToTray)) cfg.closeToTray = patch.closeToTray;
    // 以前只收 boolean，于是用户一旦选了"记住"，就再也没法退回"每次问我"。
    if (patch.cleanDesktopOnAdd === null || bool(patch.cleanDesktopOnAdd)) {
      cfg.cleanDesktopOnAdd = patch.cleanDesktopOnAdd;
    }
    if (patch.iconSize) cfg.iconSize = patch.iconSize;
    store.save();
    if (patch.material) windowMod.applyMaterial();
    // 托盘图标只在"收托盘"模式下存在，退出模式下不该占着任务栏角落
    if (bool(patch.closeToTray)) {
      if (cfg.closeToTray && !rt.tray) {
        trayMod.createTray();
        // 托盘建不出来就退回"关闭即退出"：宁可少一个常驻功能，
        // 也不能让用户点 X 之后窗口消失、托盘没有、任务栏也没有。
        if (!rt.tray) { cfg.closeToTray = false; store.save(); }
      } else if (!cfg.closeToTray && rt.tray) {
        rt.tray.destroy();
        rt.tray = null;
      }
    }
    return {
      ok: true,
      state: ser.serializeState(),
      closeToTray: !!cfg.closeToTray,
      msg: materialMsg || entryMsg,
      entryMsg,
      trashed
    };
  });

  // 用户亲手点"重建桌面主入口"：这是明确的意图，可以跳过"删了就别复活"的克制
  handle('main:restoreLnk', () => {
    const r = desktopEntry.ensureMainLnk(true);
    return { ...r, state: ser.serializeState() };
  });

  handle('window:minimize', () => { if (rt.win) rt.win.minimize(); });
  handle('window:toggleMaximize', () => {
    if (!rt.win) return false;
    if (rt.win.isMaximized()) rt.win.unmaximize();
    else rt.win.maximize();
    return rt.win.isMaximized();
  });
  handle('window:close', () => {
    if (!rt.win) return;
    // 这份判断必须和 win.on('close') 保持一致：界面上的 X 走的是这条 IPC，
    // 不经过窗口的 close 事件。托盘不存在还 hide，就等于把用户关进
    // "任务栏没有、托盘没有、进程还活着"的死角。
    if (store.get().closeToTray && rt.tray) rt.win.hide();
    else { rt.quitting = true; app.quit(); }
  });
}

module.exports = {
  registerIpc,
};
