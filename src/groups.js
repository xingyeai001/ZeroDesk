// 分区的增删改、换图标。

const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const shortcuts = require('./shortcuts');
const icon = require('./icon');
const adopt = require('./adopt');
const rt = require('./state');
const util = require('./util');
const desktopEntry = require('./desktop-entry');
const trayMod = require('./tray');
const ser = require('./serialize');

/* ---------------- 分区操作 ---------------- */
function nameTaken(name, exceptId) {
  const n = name.toLowerCase();
  return store.get().groups.some((g) => g.id !== exceptId && g.name.toLowerCase() === n);
}

function createGroup(name, iconSrc) {
  const cfg = store.get();
  const clean = shortcuts.sanitizeName(name);
  if (!clean) return { ok: false, msg: '分区名不能为空' };
  if (nameTaken(clean)) return { ok: false, msg: `已经有叫「${clean}」的分区了` };
  // iconSrc 来自渲染层。只认"用户刚在系统对话框里亲手选的那个文件"，
  // 否则 renderer 一旦被攻破，就能让主进程把任意磁盘图片读成 ICO 再以 dataURL 吐回来。
  if (iconSrc && !rt.pickedImages.has(iconSrc)) {
    return { ok: false, msg: '图标必须通过「选择图标图片」按钮选取' };
  }

  const g = { id: store.newId(), name: clean, apps: [], createdAt: Date.now() };

  try {
    g.iconPath = iconSrc
      ? icon.imageToIco(iconSrc, `group-${g.id}`)
      : icon.makeDefaultGroupIco(g.name, g.id);
  } catch (e) {
    return { ok: false, msg: '图标处理失败：' + e.message };
  }

  // 单主入口模式：桌面不新增任何图标，分区只出现在窗口的标签栏里
  if (desktopEntry.entryMode() === 'multi') {
    try {
      const r = shortcuts.write(shortcuts.lnkPathFor(app.getPath('desktop'), g.name), {
        groupId: g.id, groupName: g.name, iconPath: g.iconPath
      });
      g.lnkPath = r.path;
    } catch (e) {
      // 桌面已有同名快捷方式（别人的），不覆盖。刚写出来的图标文件也就没人引用了，顺手清掉。
      if (g.iconPath && iconSrc) {
        try { fs.unlinkSync(g.iconPath); } catch (e2) { /* ignore */ }
        rt.fileDataCache.delete(g.iconPath);
      }
      return { ok: false, msg: e.message };
    }
  }

  cfg.groups.push(g);
  store.save();
  rt.pendingGroupId = g.id;
  trayMod.refreshTrayMenu();
  return { ok: true, state: ser.serializeState() };
}

/**
 * 桌面入口的真身到底在哪。
 *
 * 配置里的 `lnkPath` 只是一份缓存，用户随时可能在资源管理器里改名、搬走、删掉；
 * 一旦它和真实文件名对不上，任何"存在就改、不存在就建"的逻辑都会做出错误决定：
 * 桌面凭空多一个图标，旧的那个再没人引用 —— 用户看到的就是
 * "改个名又冒出一个，把原来那个删了，下次打开它又回来了"。
 * 所以以 `--group` 指纹在桌面上找出来的文件为准。
 */
function locateGroupLnk(g) {
  const desktop = app.getPath('desktop');
  const candidates = shortcuts.findAllByGroup(desktop, g.id);
  const pick = desktopEntry.pickBestLnk(candidates, g, desktop);
  return { desktop, candidates, pick };
}

/**
 * 用户明确要求"再给我建一个桌面入口"。
 * 与 repairShortcuts 的自动补建区分开：自动补建只在"从来没建成过"时做，
 * 这里则是用户在界面上主动点的，可以放心重写。
 */
function restoreGroupLnk(id) {
  if (desktopEntry.entryMode() === 'single') {
    return { ok: false, msg: '现在是单一主入口模式，桌面只保留一个图标；需要分区图标请先在设置里切换模式' };
  }
  const g = store.get().groups.find((x) => x.id === id);
  if (!g) return { ok: false, msg: '分区不存在' };

  const desktop = app.getPath('desktop');
  try {
    const existing = desktopEntry.pickBestLnk(shortcuts.findAllByGroup(desktop, g.id), g, desktop);
    if (existing) {
      g.lnkPath = existing;
    } else {
      const r = shortcuts.write(shortcuts.lnkPathFor(desktop, g.name), {
        groupId: g.id, groupName: g.name, iconPath: g.iconPath
      });
      g.lnkPath = r.path;
    }
  } catch (e) {
    g.lnkError = e.message;
    store.save();
    return { ok: false, msg: e.message };
  }

  g.lnkError = '';
  store.save();
  const extras = shortcuts.findAllByGroup(desktop, g.id).filter((p) => !util.samePath(p, g.lnkPath));
  if (extras.length) desktopEntry.convergeLnks(extras).catch(() => {});
  return { ok: true, state: ser.serializeState() };
}

async function renameGroup(id, name) {
  const cfg = store.get();
  const g = cfg.groups.find((x) => x.id === id);
  if (!g) return { ok: false, msg: '分区不存在' };

  const clean = shortcuts.sanitizeName(name);
  if (!clean) return { ok: false, msg: '分区名不能为空' };
  if (clean === g.name) return { ok: true, state: ser.serializeState() };
  if (nameTaken(clean, id)) return { ok: false, msg: `已经有叫「${clean}」的分区了` };

  // 单主入口模式：桌面没有分区图标可改名，只改分区名（标签栏上的名字）
  if (desktopEntry.entryMode() === 'single') {
    g.name = clean;
    g.lnkPath = '';
    g.lnkError = '';
    store.save();
    trayMod.refreshTrayMenu();
    return { ok: true, state: ser.serializeState() };
  }

  const { desktop, candidates, pick } = locateGroupLnk(g);
  const newLnk = shortcuts.lnkPathFor(desktop, clean);

  let warn = '';
  try {
    if (pick) {
      // 认桌面上真实存在的那条来改名，而不是凭 g.lnkPath 猜
      console.log('[rename]', path.basename(pick), '→', path.basename(newLnk));
      const r = await shortcuts.rename(pick, newLnk, clean, g.id, g.iconPath);
      if (r && r.warn) warn = r.warn;
    } else if (!g.lnkPath) {
      // 从来没建成过（比如首建就被同名文件挡住）：顺手补上
      shortcuts.write(newLnk, { groupId: g.id, groupName: clean, iconPath: g.iconPath });
    } else {
      // 建成功过、现在桌面没有 = 用户删掉了。改名不该偷偷把它复活，
      // 保持"没有桌面入口"这个状态，只改分区名。
      warn = '桌面快捷方式已被删除';
    }
  } catch (e) {
    return { ok: false, msg: e.message };
  }

  g.name = clean;
  g.lnkPath = newLnk;
  g.lnkError = warn;
  store.save();

  // 搬家之后桌面上若还留着同分区的旧入口（历史错位攒下的），一并收敛。
  // 这步必须在 state 保存之后做：收敛失败也不能把改名结果回滚掉。
  const extras = shortcuts.findAllByGroup(desktop, g.id).filter((p) => !util.samePath(p, newLnk));
  if (extras.length) await desktopEntry.convergeLnks(extras);

  trayMod.refreshTrayMenu();
  if (warn) console.warn('[rename]', warn);
  return { ok: true, state: ser.serializeState(), warn };
}

async function setGroupIcon(id) {
  const cfg = store.get();
  const g = cfg.groups.find((x) => x.id === id);
  if (!g) return { ok: false, msg: '分区不存在' };

  const r = await dialog.showOpenDialog(rt.win, {
    title: '选择分区图标',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'ico', 'webp'] }]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };

  try {
    // 文件名必须每次不同：Windows 图标缓存按「路径」缓存，固定名覆盖内容的话，
    // 桌面 lnk 虽然指对了文件，Explorer 仍然喂缓存的旧图 → 里外图标不一致。
    // 用带时间戳的新文件名逼它重新读图；旧的无主 .ico 由 gcIcons 统一回收。
    const ico = icon.imageToIco(r.filePaths[0], `group-${g.id}-${Date.now()}`);
    g.iconPath = ico;

    // 单主入口模式：桌面没有分区图标，换图标只影响标签栏
    if (desktopEntry.entryMode() === 'single') {
      store.save();
      return { ok: true, state: ser.serializeState() };
    }

    const { desktop, pick } = locateGroupLnk(g);
    if (pick) {
      shortcuts.update(pick, { groupId: g.id, groupName: g.name, iconPath: ico });
      g.lnkPath = pick;
    } else {
      const w = shortcuts.write(shortcuts.lnkPathFor(desktop, g.name), {
        groupId: g.id, groupName: g.name, iconPath: ico
      });
      g.lnkPath = w.path;
    }
    // 换图标不该在桌面上留下第二个图标：顺手把同分区的多余入口收敛掉
    const extras = shortcuts.findAllByGroup(desktop, g.id).filter((p) => !util.samePath(p, g.lnkPath));
    if (extras.length) await desktopEntry.convergeLnks(extras);
  } catch (e) {
    return { ok: false, msg: '设置图标失败：' + e.message };
  }

  store.save();
  return { ok: true, state: ser.serializeState() };
}

async function deleteGroup(id, removeLnk, appsBack) {
  const cfg = store.get();
  const i = cfg.groups.findIndex((x) => x.id === id);
  if (i < 0) return { ok: false, msg: '分区不存在' };

  const g = cfg.groups[i];

  // 用户明确选了「放回桌面」才做，且必须在 splice 之前：
  // 还原要用 g.apps，分区一删数组就没了。
  let restored = 0;
  let kept = 0;
  if (appsBack) {
    for (const a of g.apps) {
      const r = adopt.restoreToDesktop(a);
      if (r.ok) {
        restored++;
        console.log('[delete] 放回桌面:', r.name, r.existed ? '(本来就在)' : '');
      } else {
        // .exe 本体没有"桌面快捷方式"可还原；副本丢失的也过不去。都不算失败，但要记账。
        kept++;
        console.warn('[delete] 未能放回桌面:', a.name, '|', r.msg);
      }
    }
  }

  // 单主入口模式下分区本来就没有桌面图标，这一步自然什么都不做（findAllByGroup 为空），
  // 保留逻辑是为了用户切回多入口模式后行为依旧正确。
  if (removeLnk) {
    // 删"这个分区的桌面入口"，不是删"g.lnkPath 那一个文件"。
    // 历史重复图标就藏在 lnkPath 之外，只删记录里的那条等于永远删不干净。
    const desktop = app.getPath('desktop');
    const targets = new Set(shortcuts.findAllByGroup(desktop, g.id));
    if (g.lnkPath) targets.add(g.lnkPath);
    for (const p of targets) {
      if (!fs.existsSync(p)) continue;
      // 只删确认属于本分区的（--group 指纹），绝不因为路径相同就误删别人的
      if (!shortcuts.isOurs(p, g.id)) continue;
      try { await shortcuts.remove(p); } catch (e) { console.error('删除快捷方式失败', p, e.message); }
    }
    const left = shortcuts.findAllByGroup(desktop, g.id);
    if (left.length) console.warn('[delete] 仍有入口没删掉：', left.map((p) => path.basename(p)).join(', '));
  }

  cfg.groups.splice(i, 1);
  const next = cfg.groups[Math.min(i, cfg.groups.length - 1)];
  rt.pendingGroupId = next ? next.id : null;
  store.save();
  trayMod.refreshTrayMenu();
  return { ok: true, state: ser.serializeState(), restored, kept };
}

module.exports = {
  nameTaken,
  createGroup,
  locateGroupLnk,
  restoreGroupLnk,
  renameGroup,
  setGroupIcon,
  deleteGroup,
};
