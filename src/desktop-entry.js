// 桌面入口：主入口快捷方式、启动自愈与迁移。
// 这里是全项目最常碰用户桌面文件的代码，改动前先读函数注释里的来龙去脉。
//
// "每分区一个桌面图标"的老模式已冻结：这里不再给分区建图标，只在启动时把残留收走。

const { app, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const shortcuts = require('./shortcuts');
const icon = require('./icon');
const util = require('./util');

/* ---------------- 补建失败过的快捷方式 ---------------- */
/**
 * 启动自愈：保证桌面上那个唯一入口在、且指向当前这份程序。
 *
 * 打包后 process.execPath 会从 electron.exe 变成 app.exe，桌面存量 .lnk 的 target
 * 会指向旧路径，双击直接失效。所以每次启动都要校验 target 和图标，过期就就地重写。
 *
 * 但"重写"要克制，见 needTargetFix()：另一份**活着的**安装建的 lnk 不抢，
 * 否则 portable 版和安装版会互相把桌面图标改来改去，每次启动都全量重写一遍。
 *
 * 顺带清理老模式的残留：带 --group 的分区图标一律收走（进回收站，可撤销）。
 * 现在只有单入口，从旧备份恢复回来的分区图标也不该在桌面上赖着。
 */
function repairShortcuts() {
  const cfg = store.get();
  const desktop = app.getPath('desktop');
  const lnkIndex = scanDesktopLnkIndex(desktop);

  const leftovers = [];
  lnkIndex.forEach((list, gid) => {
    const known = cfg.groups.some((g) => g.id === gid);
    list.forEach((p) => { if (known || shortcuts.isOurs(p)) leftovers.push(p); });
  });
  if (leftovers.length) convergeLnks(leftovers).catch(() => {});

  let changed = false;
  cfg.groups.forEach((g) => {
    if (!g.lnkPath) return;
    if (!fs.existsSync(g.lnkPath) || !util.samePath(path.dirname(g.lnkPath), desktop)) {
      g.lnkPath = '';
      g.lnkError = '';
      changed = true;
    }
  });
  if (changed) store.save();

  ensureMainLnk();
}

/**
 * 扫一遍桌面，按 .lnk 里的 --group 指纹分组。
 * 只读 shell.readShortcutLink，不碰文件内容；解析不出来的（损坏的、别人的）直接跳过。
 */
function scanDesktopLnkIndex(desktop) {
  const idx = new Map();
  let names = [];
  try { names = fs.readdirSync(desktop); } catch (e) { return idx; }
  for (const f of names) {
    if (!/\.lnk$/i.test(f)) continue;
    const full = path.join(desktop, f);
    const s = shortcuts.read(full);
    if (!s) continue;
    const m = /--group=([^\s"]+)/.exec(s.args || '');
    if (!m) continue;
    if (!idx.has(m[1])) idx.set(m[1], []);
    idx.get(m[1]).push(full);
  }
  return idx;
}

/** 把多余的分区入口送进回收站（可撤销，绝不永久删除） */
async function convergeLnks(paths) {
  let n = 0;
  for (const p of paths) {
    try {
      await shell.trashItem(p);
      n++;
      console.log('[converge] 多余入口已进回收站:', path.basename(p));
    } catch (e) {
      // Shell 偶尔会回报 "Operation was aborted"，但文件其实已经被移走了
      // （连着删多个 .lnk 时尤其常见）。以文件是否还在为准，别把成功报成失败。
      if (!fs.existsSync(p)) {
        n++;
        console.log('[converge] 已移除（回收站回报中止，但文件确实没了）:', path.basename(p));
      } else {
        console.error('[converge] 清理失败:', p, e.message);
      }
    }
  }
  return n;
}

/* ---------------- 桌面入口：单主入口（唯一模式） ----------------
 *
 * 桌面上只有本程序一个图标。双击它 → 窗口打开 → 顶部标签栏就是全部分区。
 * "0 图标桌面"的语义就靠这个：桌面不再被一堆分区 .lnk 占满。
 *
 * 早期版本还有一种"每分区一个桌面图标"的老模式，已经冻结（见 migrateLegacyMulti）。
 */
const MAIN_LNK_NAME = 'Zero Desk';

/**
 * 产品改名前的老名字。桌面入口还叫这些名字时，启动会自动换成新名字
 * （旧的进回收站，可撤销），否则 findMainLnk 会认回旧名，桌面永远停在旧名字上。
 */
const LEGACY_MAIN_NAMES = ['桌面分区启动器'];

function mainLnkTargetPath() {
  return path.join(app.getPath('desktop'), `${MAIN_LNK_NAME}.lnk`);
}

function launcherIconPath() {
  try { return icon.makeLauncherIco(); }
  catch (e) { console.error('[main] 主入口图标生成失败', e.message); return ''; }
}

/**
 * 主入口的真身在哪。
 * 配置里的 mainLnk 只是缓存：用户可能改名、搬走、删掉。认得住的只有"target 是本程序 +
 * 不带 --group"这一条指纹，所以缓存对不上就把桌面扫一遍。
 */
function findMainLnk() {
  const cfg = store.get();
  const desktop = app.getPath('desktop');
  // 缓存必须落在"当前桌面"里。用户改过桌面位置（OneDrive 接管、换盘）时，
  // 旧路径那枚 lnk 还在磁盘上、指纹也还对得上，不加这条就会一直认着不在桌面上的文件，
  // 桌面这边反而只剩一个死图标。
  const inDesktop = (p) => {
    try { return path.normalize(path.dirname(p)).toLowerCase() === path.normalize(desktop).toLowerCase(); }
    catch (e) { return false; }
  };
  // 第一优先：配置里记着的那条。只要它还躺在桌面上、还是个"不带 --group"的入口就认，
  // **不要求 target 已经对上** —— exe 改名（桌面分区启动器 → Zero Desk）、换版本目录时，
  // target 必然过期。修 target 是 ensureMainLnk 的活儿，这里认不出来反而会让
  // 程序以为"主入口被用户删了"，把桌面留成一个点不开的死图标。
  if (cfg.mainLnk && inDesktop(cfg.mainLnk) && fs.existsSync(cfg.mainLnk)) {
    const s = shortcuts.read(cfg.mainLnk);
    if (s && s.target && !/--group=/.test(s.args || '')) return cfg.mainLnk;
  }

  let names = [];
  try { names = fs.readdirSync(desktop); } catch (e) { return ''; }
  const hits = [];
  for (const f of names) {
    if (!/\.lnk$/i.test(f)) continue;
    const full = path.join(desktop, f);
    if (shortcuts.isMain(full)) hits.push(full);
  }
  if (!hits.length) return '';
  const want = path.basename(mainLnkTargetPath()).toLowerCase();
  return hits.find((p) => path.basename(p).toLowerCase() === want) || hits[0];
}

/**
 * 保证桌面上那个唯一入口在、且指向当前这份程序。
 * @param {boolean} force true = 用户明确点了"重建"，即使之前判定"被删掉了"也重建
 */
function ensureMainLnk(force) {
  const cfg = store.get();
  const existing = findMainLnk();

  if (existing) {
    const cur = shortcuts.read(existing);
    const me = path.normalize(process.execPath).toLowerCase();
    cfg.mainLnk = existing;
    cfg.mainLnkError = '';
    // 打包升级后 execPath 会变（electron.exe → Zero Desk.exe），lnk 会变成死链。
    // 这里跟分区入口共用同一套判定：别人还活着就别抢。
    //
    // 图标也得比对：产品换图标后 ico 是**带内容指纹的新文件名**，
    // 只修 target 的话桌面会继续显示旧图标（甚至指向已被回收的旧文件 → 白图）。
    const wantIcon = launcherIconPath();
    const curIcon = cur && cur.icon ? expandEnvPath(String(cur.icon).replace(/,\s*-?\d+$/, '')) : '';
    const iconStale = !!wantIcon && path.normalize(curIcon || '').toLowerCase()
      !== path.normalize(wantIcon).toLowerCase();
    if (cur && (needTargetFix(cur.target, me) || iconStale)) {
      try {
        // force：这条路径是 findMainLnk 认出来的主入口，就地覆盖。
        // 不加的话 writeMain 会因为"target 对不上"判定成别人的文件，另存成 Zero Desk-2.lnk。
        const r = shortcuts.writeMain(existing, { iconPath: wantIcon, force: true });
        if (r && r.path) cfg.mainLnk = r.path;
        console.log('[main] 修正主入口:', path.basename(existing), iconStale ? '(图标已更新)' : '');
      } catch (e) { cfg.mainLnkError = e.message; }
    }
    store.save();
    return { ok: true, path: existing };
  }

  // 曾经建过、现在没了 = 用户自己删的。**尊重这个操作**，不偷偷复活，
  // 想恢复走设置里的「重建桌面主入口」。
  // 只在"这条记录本来就在当前桌面里"时才算数：换过桌面位置的老记录不代表用户删过图标。
  const recordedOnDesktop = !!cfg.mainLnk
    && path.normalize(path.dirname(cfg.mainLnk)).toLowerCase() === path.normalize(app.getPath('desktop')).toLowerCase();
  if (recordedOnDesktop && !force) {
    if (cfg.mainLnkError !== '桌面主入口已被删除') {
      cfg.mainLnkError = '桌面主入口已被删除';
      store.save();
      console.log('[main] 主入口已被删除，不自动重建');
    }
    return { ok: false, msg: '桌面主入口已被删除' };
  }

  try {
    const r = shortcuts.writeMain(mainLnkTargetPath(), { iconPath: launcherIconPath() });
    cfg.mainLnk = r.path;
    cfg.mainLnkError = '';
    store.save();
    console.log('[main] 主入口已创建:', path.basename(r.path));
    return { ok: true, path: r.path };
  } catch (e) {
    cfg.mainLnkError = e.message;
    store.save();
    console.error('[main] 创建主入口失败:', e.message);
    return { ok: false, msg: e.message };
  }
}

/**
 * 改名迁移：桌面上还挂着老名字的主入口（桌面分区启动器.lnk）时，换成 Zero Desk.lnk。
 * 先按新名字建一份，再把旧的送进回收站 —— 顺序不能反，中途失败也不能出现"一个都没有"。
 * 新名已被占用（用户自己建过 / 上次中途失败）时不覆盖，只收旧的。
 */
async function migrateMainLnkName() {
  const desktop = app.getPath('desktop');
  const target = mainLnkTargetPath();
  const olds = [];
  for (const n of LEGACY_MAIN_NAMES) {
    const p = path.join(desktop, `${n}.lnk`);
    if (path.basename(p).toLowerCase() === path.basename(target).toLowerCase()) continue;
    if (fs.existsSync(p) && shortcuts.isMain(p)) olds.push(p);
  }
  if (!olds.length) return 0;

  if (!fs.existsSync(target)) {
    try {
      shortcuts.writeMain(target, { iconPath: launcherIconPath() });
      console.log('[main] 改名：已创建', path.basename(target));
    } catch (e) {
      // 新名字建不出来（桌面只读/权限），宁可留着旧的，也不能让桌面一个入口都没有
      console.error('[main] 改名失败，保留旧入口:', e.message);
      return 0;
    }
  }

  let n = 0;
  for (const p of olds) {
    try {
      await shell.trashItem(p);
      n++;
      console.log('[main] 改名：旧入口已进回收站', path.basename(p));
    } catch (e) {
      // trashItem 会谎报 "Operation was aborted"，以文件还在不在为准
      if (!fs.existsSync(p)) n++;
      else console.error('[main] 旧入口收走失败:', e.message);
    }
  }
  const cfg = store.get();
  if (fs.existsSync(target)) { cfg.mainLnk = target; cfg.mainLnkError = ''; store.save(); }
  return n;
}

/**
 * 把桌面上所有分区入口收进回收站（可撤销）。
 * 只认带 `--group=` 的 .lnk；分区已删除、图标却赖在桌面上那种历史残留也一并收走。
 */
async function trashAllGroupLnks(reason) {
  const desktop = app.getPath('desktop');
  const cfg = store.get();
  const idx = scanDesktopLnkIndex(desktop);

  const doomed = [];
  idx.forEach((list, gid) => {
    const known = cfg.groups.some((g) => g.id === gid);
    list.forEach((p) => {
      // 分区还在：确定是我们的，收。
      // 分区已不存在：入口是我们建的才会带 --group，但为了不误伤别人，
      // 只收 target 确实指向本程序的那些。
      if (known || shortcuts.isOurs(p)) doomed.push(p);
    });
  });

  let n = 0;
  for (const p of doomed) {
    try { await shell.trashItem(p); n++; }
    catch (e) {
      // 同上：Shell 可能回报 "Operation was aborted"，而文件其实已经进回收站了。
      // 以"文件还在不在"为准，否则界面上会报一个假的失败数。
      if (!fs.existsSync(p)) { n++; console.log('[main] 已移除（回收站回报中止，但文件确实没了）:', path.basename(p)); }
      else console.error('[main] 收走分区图标失败', path.basename(p), e.message);
    }
  }

  // 记录同步清空：分区图标的记录没有意义了，只保留确实还在桌面上的那条。
  // 只在文件真的没了（或者压根不在这个桌面上）时清；删失败的保留记录，下次启动接着收拾。
  let changed = false;
  cfg.groups.forEach((g) => {
    if (!g.lnkPath) return;
    const gone = !fs.existsSync(g.lnkPath);
    const elsewhere = !util.samePath(path.dirname(g.lnkPath), desktop);
    if (gone || elsewhere) { g.lnkPath = ''; g.lnkError = ''; changed = true; }
  });
  if (changed) store.save();
  if (n) console.log(`[main] ${reason}：${n} 个分区图标已进回收站`);
  return n;
}

/**
 * 老模式的收尾：配置还停在"每分区一个桌面图标"的，启动时把桌面图标收走、切到单入口。
 * 只做一次（切完 entryMode 就是 single 了）。返回收走的图标数，供界面说明用。
 */
async function migrateLegacyMulti() {
  const cfg = store.get();
  if (cfg.entryMode !== 'multi') return 0;
  cfg.entryMode = 'single';
  store.save();
  const n = await trashAllGroupLnks('老模式已冻结');
  ensureMainLnk();
  return n;
}

/** 展环境变量：lnk 的 target 可能是 %SystemRoot%\... 或者别的 %VAR% */
function expandEnvPath(p) {
  return String(p || '').replace(/%([^%]+)%/g, (m, k) => process.env[k] || m);
}

/**
 * 这个 lnk 的 target 需要改成当前进程吗？
 *
 * 关键规则：**别人还活着就别抢。** 同一份 userData 被安装版 + portable 版共用时，
 * 谁后启动谁就把所有 lnk 的 target 改成自己 —— 用户交替用两个版本，桌面图标就永远
 * 在两边来回翻转，每次启动都要全量重写一遍。target 指向的 exe 还存在，说明那份
 * 安装是能用的，保持它，只校验参数。
 *
 * 唯一的例外：我现在是打包版，而 lnk 指的还是一个活着的 electron.exe（开发态），
 * 那正是"打包升级"的场景，必须接管，否则用户会以为打包没生效。
 */
function needTargetFix(curTarget, meLower) {
  const raw = expandEnvPath(curTarget || '');
  if (!raw) return true;                       // 没 target：必须写
  const t = path.normalize(raw).toLowerCase();
  if (t === meLower) return false;             // 就是我
  let alive = false;
  try { alive = fs.existsSync(raw); } catch (e) { alive = false; }
  if (!alive) return true;                     // 死链（卸载/挪走了旧 exe）：接管
  if (app.isPackaged && /[\\/]electron\.exe$/.test(t)) return true;  // 开发态 → 打包版
  return false;                                // 另一份活着的安装：不动它
}

module.exports = {
  repairShortcuts,
  scanDesktopLnkIndex,
  convergeLnks,
  MAIN_LNK_NAME,
  LEGACY_MAIN_NAMES,
  mainLnkTargetPath,
  launcherIconPath,
  findMainLnk,
  ensureMainLnk,
  migrateMainLnkName,
  trashAllGroupLnks,
  migrateLegacyMulti,
  expandEnvPath,
  needTargetFix,
};
