// 软件条目：加入、移除、放回桌面、排序、启动。

const { app, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');
const shortcuts = require('./shortcuts');
const icon = require('./icon');
const adopt = require('./adopt');
const launch = require('./launch');
const rt = require('./state');
const util = require('./util');
const iconsCache = require('./icons-cache');
const trayMod = require('./tray');
const ser = require('./serialize');

/* ---------------- 软件操作 ---------------- */
/**
 * 把一批文件变成分区条目。
 * @returns {Promise<{apps: object[], failed: string[]}>}
 *   apps   = 新条目
 *   failed = 没能存下副本的快捷方式：条目直接指向了原文件（见 adopt.isDegraded）
 */
async function collectApps(paths) {
  const list = (paths || []).filter((p) => p && fs.existsSync(p) && /\.(exe|lnk|url)$/i.test(p));

  // 一次拖 20 个文件时，串行 await 就是 20 次 getFileIcon 排队；并发一下快一个量级
  const CONCURRENCY = 6;
  const out = [];
  const failed = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const p = list[cursor++];
      // 快捷方式先收养一份副本到自己的目录：
      // 这样之后桌面上那个图标删掉，分区里这条依然能点开，不会跟着失效。
      const stored = adopt.adopt(p);
      // 副本没落盘，条目退化成直接指向原文件。记下来：调用方据此保留桌面原件，并告诉用户
      if (adopt.isDegraded(p, stored)) failed.push(p);
      if (!rt.iconMem[stored]) {
        try {
          const data = await icon.appIconDataURL(stored);
          if (data) rt.iconMem[stored] = data;
        } catch (e) { /* 取不到就用占位 */ }
      }
      out.push({
        name: path.basename(p).replace(/\.(exe|lnk|url)$/i, ''),
        path: stored,
        // 记住原件在哪，将来"放回桌面"才能用原名还原
        orig: stored !== p ? p : '',
        // 只有从桌面收来的才谈得上"还回桌面"；
        // 从开始菜单/别处收来的，还回去会莫名其妙在桌面多出个图标
        fromDesktop: stored !== p ? adopt.isOnDesktop(p) : false
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));

  // 必须把它们自己的 path 传进去：这几条此刻还没进 store，见 saveIconCache 的注释
  iconsCache.saveIconCache(out.map((a) => a.path));
  return { apps: out, failed };
}

/**
 * 收编出了状况时给用户看的一句话；一切正常返回空串。
 * 只写日志不够：界面显示"已添加"，实际条目指向的是随时会没的文件，用户无从察觉。
 */
function adoptionWarn(failed) {
  const msgs = [];
  const n = (failed || []).length;
  if (n) {
    msgs.push(`有 ${n} 个快捷方式没能存下副本，程序会直接指向原文件（原文件已保留，没有收走）。`);
  }
  if (adopt.status() === 'temp') {
    msgs.push('快捷方式的收纳目录不可用，这次的副本存在临时目录里，可能被系统清理。');
  }
  return msgs.join(' ');
}

/**
 * 加完软件后，问一句要不要把桌面上的原件移走。
 * 首次询问会提供"记住选择"；之后的决定存在 settings.cleanDesktopOnAdd。
 */
async function maybeCleanDesktop(sources) {
  const cfg = store.get();
  // 只收"已经被收编成副本"的桌面原件。正被条目直接引用的（收编失败的退化形态）不能收，
  // 判定和理由都在 adopt.cleanableSources 里。
  const onDesktop = adopt.cleanableSources(sources, { isReferenced: isRegisteredPath });
  if (!onDesktop.length) return 0;

  let decision = cfg.cleanDesktopOnAdd;

  if (decision !== true && decision !== false) {
    // 窗口已经关了（收进托盘或正在退出）就别弹模态框：它会挂在一个看不见的窗口上，
    // 用户等半天没反应，还以为卡死了。这次不清理，下次再加东西时照常问。
    if (rt.quitting || !rt.win || rt.win.isDestroyed() || !rt.win.isVisible()) return 0;
    const r = await dialog.showMessageBox(rt.win, {
      type: 'question',
      buttons: ['移到回收站', '留在桌面'],
      defaultId: 0,
      cancelId: 1,
      title: '桌面图标怎么处理',
      message: `这 ${onDesktop.length} 个快捷方式已经加进分区了，要不要顺手从桌面移走？`,
      detail: '只移动桌面上的快捷方式，软件本体不受影响；移走的进回收站，随时能还原。',
      checkboxLabel: '记住我的选择，以后不再问',
      checkboxChecked: false
    });
    decision = r.response === 0;
    if (r.checkboxChecked) { cfg.cleanDesktopOnAdd = decision; store.save(); }
  }

  if (!decision) return 0;

  let moved = 0;
  for (const p of onDesktop) {
    try { await shell.trashItem(p); moved++; }
    catch (err) { console.error('[clean] 移走失败', p, err.message); }
  }
  return moved;
}

/**
 * 把"已经在分区里"的桌面快捷方式收走（进回收站）。
 *
 * 存在的理由：用户可能先把一堆软件拖进分区（当时选择"留在桌面"），
 * 事后再想清干净时，一条条对着删根本分不清哪个已经收过了。
 *
 * 判定要保守 —— 只认两种死死的对应关系：
 *   1) 桌面这条 .lnk/.url 的内容和 shortcuts/ 里某个副本一模一样（sha1 相同）
 *   2) 解析出来的 target + args 与分区里某条相同
 * 任何一条对不上就不动它。宁可少删，不能把用户桌面搞乱。
 */
async function cleanDesktopDupes() {
  const adoptDir = adopt.getAdoptDir();
  if (!adoptDir) return { ok: false, msg: '快捷方式副本目录不可用，无法比对' };

  const byHash = new Set();
  const byTarget = new Set();
  let files = [];
  try { files = fs.readdirSync(adoptDir); } catch (e) { return { ok: false, msg: '读不到副本目录' }; }
  for (const f of files) {
    if (!/\.(lnk|url)$/i.test(f)) continue;
    const p = path.join(adoptDir, f);
    try { byHash.add(crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')); } catch (e) { /* 跳过 */ }
    if (/\.lnk$/i.test(p)) {
      const s = shortcuts.read(p);
      if (s && s.target) byTarget.add(path.normalize(s.target).toLowerCase() + '|' + (s.args || ''));
    }
  }

  // 用户桌面 + 公共桌面两处都要扫。
  // 公共桌面（C:\Users\Public\Desktop）装的大多是 C 盘软件：Edge、NVIDIA App、
  // 卡巴斯基、Epic、Creative App。只扫用户桌面的话，这些永远收不走，
  // 用户就会觉得"分区里明明有，桌面上还赖着一个"。
  const desktops = [];
  try { desktops.push({ dir: app.getPath('desktop'), label: '桌面' }); } catch (e) { /* 没有就算了 */ }
  const pubDir = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
  if (fs.existsSync(pubDir) && !desktops.some((d) => util.samePath(d.dir, pubDir))) {
    desktops.push({ dir: pubDir, label: '公共桌面' });
  }

  const groupLnks = store.get().groups.map((g) => g.lnkPath).filter(Boolean);
  const dupes = [];
  let readable = 0;

  for (const { dir, label } of desktops) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { continue; }
    readable++;
    for (const f of names) {
      if (!/\.(lnk|url)$/i.test(f)) continue;
      const full = path.join(dir, f);
      if (groupLnks.some((p) => util.samePath(p, full))) continue;   // 分区自己的入口，绝不动

      let hit = false;
      try { hit = byHash.has(crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex')); } catch (e) { /* 读不了就不动 */ }
      if (!hit && /\.lnk$/i.test(full)) {
        const s = shortcuts.read(full);
        if (s && s.target) hit = byTarget.has(path.normalize(s.target).toLowerCase() + '|' + (s.args || ''));
      }
      if (hit) dupes.push({ path: full, name: f, public: label === '公共桌面' });
    }
  }

  if (!readable) return { ok: false, msg: '读不到桌面目录' };
  if (!dupes.length) return { ok: true, moved: 0, names: [], publicMoved: 0 };

  let moved = 0;
  let publicMoved = 0;
  const done = [];
  for (const d of dupes) {
    try {
      await shell.trashItem(d.path);
      moved++;
      if (d.public) publicMoved++;
      done.push(d.name);
    } catch (e) {
      console.error('[cleanDupes] 移走失败', d.path, e.message);
    }
  }
  console.log('[cleanDupes] 收走', moved, '个重复快捷方式（公共桌面', publicMoved, '个）:', done.join(', '));
  return { ok: true, moved, names: done, publicMoved };
}
async function onAppsAdd(e, groupId) {
  const g = store.findGroup(groupId);
  if (!g) return { ok: false, msg: '分区不存在' };

  const r = await dialog.showOpenDialog(rt.win, {
    title: '选择要加入分区的程序',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '程序 / 快捷方式', extensions: ['exe', 'lnk', 'url'] },
      { name: '全部文件', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };

  const collected = await collectApps(r.filePaths);
  let n = 0;
  collected.apps.forEach((a) => {
    // 同一份快捷方式再拖一次时，副本文件名可能已经变了（.lnk 内容带时间戳），
    // 只比 path 挡不住；再按「原件在哪」比一次，免得同一个软件多出一个格子。
    if (g.apps.some((x) => x.path.toLowerCase() === a.path.toLowerCase()
      || (a.orig && x.orig && x.orig.toLowerCase() === a.orig.toLowerCase()))) return;
    g.apps.push(a);
    n++;
  });
  store.save();
  trayMod.refreshTrayMenu();          // 托盘菜单里的「分区名 (N)」计数要跟着变
  const state = ser.serializeState();
  // 问询对话框可能停在那儿很久，别把 IPC 响应挂住（挂住时界面看起来像卡死）
  setImmediate(() => {
    if (rt.quitting) return;
    maybeCleanDesktop(r.filePaths).catch((e) => console.error('[clean]', e));
  });
  return { ok: true, added: n, moved: 0, state, warn: adoptionWarn(collected.failed) };
}

async function onAppsAddPaths(e, payload) {
  const { groupId, paths } = payload;
  // 拖入时落在哪个格子上就插到那个位置（-1 = 追加到末尾）
  const at = Number.isInteger(payload.at) && payload.at >= 0 ? payload.at : -1;
  const g = store.findGroup(groupId);
  if (!g) return { ok: false, msg: '分区不存在' };

  const collected = await collectApps(paths || []);
  let n = 0;
  let ins = at;
  collected.apps.forEach((a) => {
    // 同一份快捷方式再拖一次时，副本文件名可能已经变了（.lnk 内容带时间戳），
    // 只比 path 挡不住；再按「原件在哪」比一次，免得同一个软件多出一个格子。
    if (g.apps.some((x) => x.path.toLowerCase() === a.path.toLowerCase()
      || (a.orig && x.orig && x.orig.toLowerCase() === a.orig.toLowerCase()))) return;
    if (ins >= 0) {
      g.apps.splice(Math.min(ins, g.apps.length), 0, a);
      ins++;
    } else {
      g.apps.push(a);
    }
    n++;
  });
  store.save();
  trayMod.refreshTrayMenu();
  const state = ser.serializeState();
  setImmediate(() => {
    if (rt.quitting) return;
    maybeCleanDesktop(paths || []).catch((e) => console.error('[clean]', e));
  });
  return { ok: true, added: n, moved: 0, state, warn: adoptionWarn(collected.failed) };
}

async function onAppsRemove(e, { groupId, path: p, silent }) {
  const g = store.findGroup(groupId);
  if (!g) return { ok: false, msg: '分区不存在' };
  const a = g.apps.find((x) => x.path === p);
  if (!a) return { ok: false, msg: '这个程序不在分区里' };

  // 只有在「桌面上也早就没有了」的情况下"移除"才等于彻底消失，这时必须问一句。
  // 桌面上还有的话直接移除，不打扰。
  const adopted = adopt.isShortcut(p) && adopt.isAdopted(p);
  const onDesktopNow = !!(a.orig && fs.existsSync(a.orig));
  // 只在"确实来自桌面、且桌面上现在没有"时才问。fromDesktop 由 collectApps 写入，
  // 老数据在 migrateAdoptOldApps 里按 orig 路径补判（严格 true，不做宽松兜底）。
  const fromDesktop = a.fromDesktop === true;
  // silent：界面已经用自己的卡片问过了（比如"找不到这个软件，要移除吗"），
  // 这里再弹一次系统对话框就是重复打扰。而且那种场景下软件本体都没了，
  // 把失效快捷方式"放回桌面"纯属添乱，直接移除才是对的。
  const risky = adopted && fromDesktop && !onDesktopNow && !silent;

  let restored = '';

  if (risky) {
    const r = await dialog.showMessageBox(rt.win, {
      type: 'question',
      title: '移除前确认',
      message: `「${a.name}」桌面上已经没有图标了。`,
      detail: '移除后，快捷方式只剩启动器里的这一份副本。要不要先把它放回桌面？',
      buttons: ['放回桌面并移除', '只移除', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (r.response === 2) return { ok: false, canceled: true };
    if (r.response === 0) {
      const rr = adopt.restoreToDesktop(a);
      // 放回失败就别删了：用户点的是"放回桌面并移除"，只做到一半等于骗他。
      if (!rr.ok) {
        return { ok: false, msg: '放回桌面失败，已取消移除：' + (rr.msg || ''), state: ser.serializeState() };
      }
      if (!rr.existed) restored = rr.name;
    }
  }

  g.apps = g.apps.filter((x) => x.path !== p);
  store.save();
  trayMod.refreshTrayMenu();
  return { ok: true, restored, state: ser.serializeState() };
}

/** 整个分区一键"全部放回桌面" */
function onGroupToDesktop(e, groupId) {
  const g = store.findGroup(groupId);
  if (!g) return { ok: false, msg: '分区不存在' };
  let added = 0, existed = 0, fail = 0, skipped = 0;
  g.apps.forEach((a) => {
    if (!adopt.isShortcut(a.path) || !adopt.isAdopted(a.path)) return;
    // 不是从桌面收来的（比如开始菜单），"还回去"只会在桌面凭空多一个图标
    if (a.fromDesktop !== true) { skipped++; return; }
    const r = adopt.restoreToDesktop(a);
    if (!r.ok) fail++;
    else if (r.existed) existed++;
    else added++;
  });
  return { ok: true, added, existed, fail, skipped };
}

/**
 * 全部分区的"全部放回桌面"。
 * 与分区级那一步的判据完全一致：只还"从桌面收来、副本还在收纳盒里"的；
 * 分区里的条目全部保留，桌面上重新出现图标。
 */
function onAllToDesktop() {
  let added = 0, existed = 0, fail = 0, skipped = 0;
  store.get().groups.forEach((g) => g.apps.forEach((a) => {
    if (!adopt.isShortcut(a.path) || !adopt.isAdopted(a.path) || a.fromDesktop !== true) { skipped++; return; }
    const r = adopt.restoreToDesktop(a);
    if (!r.ok) fail++;
    else if (r.existed) existed++;
    else added++;
  }));
  return { ok: true, added, existed, fail, skipped };
}

/** 右键「放回桌面」：把副本按原名复制回桌面（条目保留，桌面和分区同时可用） */
function onAppToDesktop(e, { groupId, path: p }) {
  const g = store.findGroup(groupId);
  if (!g) return { ok: false, msg: '分区不存在' };
  const a = g.apps.find((x) => x.path === p);
  if (!a) return { ok: false, msg: '这个程序不在分区里' };
  if (a.fromDesktop !== true) {
    return { ok: false, msg: '这个快捷方式不是从桌面收来的，放回桌面没有意义' };
  }
  return adopt.restoreToDesktop(a);
}

function onReorder(e, { groupId, from, to }) {
  const g = store.findGroup(groupId);
  if (!g) return { ok: false, msg: '分区不存在' };
  if (from < 0 || from >= g.apps.length || to < 0 || to >= g.apps.length) {
    return { ok: false, msg: '位置无效' };
  }
  const [it] = g.apps.splice(from, 1);
  g.apps.splice(to, 0, it);
  store.save();
  return { ok: true, state: ser.serializeState() };
}
async function onAppIcon(e, { groupId, path: p }) {

  const g = store.findGroup(groupId);
  if (!g) return { ok: false, msg: '分区不存在' };
  const a = g.apps.find((x) => x.path === p);
  if (!a) return { ok: false, msg: '这个程序不在分区里' };

  const r = await dialog.showOpenDialog(rt.win, {
    title: '为「' + a.name + '」选择图标',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'ico', 'webp'] }]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };

  try {
    const tag = 'app-' + crypto.createHash('md5').update(p).digest('hex').slice(0, 10);
    a.iconFile = icon.imageToPngFile(r.filePaths[0], tag);
  } catch (err) {
    return { ok: false, msg: '图标处理失败：' + err.message };
  }

  // 回写快捷方式本体：拖出功能落地到桌面的就是这份 .lnk，
  // 不同步 IconLocation 的话，桌面显示旧图标、分区显示新图标（里外不一致）。
  let warn = '';
  if (/\.lnk$/i.test(a.path || '')) {
    try {
      // 同分组图标：文件名带时间戳，绕开 Windows 图标缓存（固定名覆盖 = 桌面永远显示旧图）
      const icoPath = icon.imageToIco(a.iconFile, path.basename(a.iconFile, '.png') + '-' + Date.now());
      const old = shell.readShortcutLink(a.path);   // 原样保留 target/args/cwd
      const ok = shell.writeShortcutLink(a.path, 'replace', {
        target: old.target,
        args: old.args || '',
        cwd: old.cwd || '',
        icon: icoPath,
        iconIndex: 0,
      });
      if (!ok) warn = '快捷方式图标未同步';
    } catch (err) {
      // 个别怪格式 lnk 读不出来（如某些 UWP），换图标本身不受影响，只是桌面那头维持原样
      warn = '快捷方式图标未同步（' + err.message.slice(0, 40) + '）';
    }
  }
  store.save();
  return { ok: true, state: ser.serializeState(), warn };
}

/** 这个路径是不是登记在某个分区里的？用来挡住 launch / reveal 的任意路径调用 */
function isRegisteredPath(p) {
  if (!p || typeof p !== 'string') return false;
  const low = path.normalize(p).toLowerCase();
  return store.get().groups.some(
    (g) => g.apps.some((a) => path.normalize(a.path || '').toLowerCase() === low)
  );
}

async function onLaunch(e, p) {
  if (!p) return { ok: false, msg: '路径为空' };
  // 渲染层只能启动"分区里登记过的"东西。产品语义本来就是启动器，
  // 但把这条链收窄之后，就算 renderer 哪天被 XSS 攻破也跑不了任意文件。
  if (!isRegisteredPath(p)) {
    console.warn('[launch] 拒绝未登记路径:', p);
    return { ok: false, msg: '这个路径不在任何分区里，已拒绝启动' };
  }
  // 交给 launch 模块分流：.url（Steam 游戏）、UWP 的 .lnk、普通 exe 各自有各自的打开方式，
  // 统一用 shell.openPath 会有一批直接返回 "Failed to open path"。
  const r = await launch.open(p);
  const base = path.basename(p);
  if (r.ok) {
    console.log('[launch] ok', base, '|', r.method || '', r.warn ? '(' + r.warn + ')' : '');
  } else {
    // 以前失败只 toast 一下、不落盘，事后完全无法复盘"哪个软件打不开、为什么"
    console.error('[launch] 失败', base, '|', r.msg);
  }
  return r;
}

module.exports = {
  onAllToDesktop,
  collectApps,
  adoptionWarn,
  maybeCleanDesktop,
  cleanDesktopDupes,
  onAppsAdd,
  onAppsAddPaths,
  onAppsRemove,
  onGroupToDesktop,
  onAppToDesktop,
  onReorder,
  onAppIcon,
  isRegisteredPath,
  onLaunch,
};
