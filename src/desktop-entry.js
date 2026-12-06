// 桌面入口：主入口快捷方式、"每分区一个桌面图标"的老模式、启动自愈与迁移。
// 这里是全项目最常碰用户桌面文件的代码，改动前先读函数注释里的来龙去脉。

const { app, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const shortcuts = require('./shortcuts');
const icon = require('./icon');
const util = require('./util');

/* ---------------- 补建失败过的快捷方式 ---------------- */
// 只处理"从未创建成功"的分区；用户自己删掉的桌面快捷方式不会被偷偷加回来
/**
 * 启动自愈：不仅要补"没有的"，还要修"过期了的"。
 *
 * 打包后 process.execPath 会从 electron.exe 变成 app.exe，
 * 桌面存量 .lnk 的 target 全指向旧路径，双击直接失效。早期版本这里
 * `if (g.lnkPath) return` 一跳而过，等于把自愈路堵死，只能让用户手动删图标重来。
 * 现在逐个校验 target 与 --group，不一致就整条重写。
 *
 * 但"重写"要克制，见 needTargetFix()：另一份**活着的**安装建的 lnk 不抢，
 * 否则 portable 版和安装版会互相把桌面图标改来改去，每次启动都全量重写一遍。
 */
function repairShortcuts() {
  const cfg = store.get();
  const desktop = app.getPath('desktop');
  const me = path.normalize(process.execPath).toLowerCase();
  // 桌面只扫一遍，按 --group 指纹分组。一个分区的入口"应该只有一个"，
  // 但历史上可能出现多个（见下面第 3 步），这里统一收敛。
  const lnkIndex = scanDesktopLnkIndex(desktop);
  let changed = false;

  // 单主入口模式：桌面上就不该有分区图标。切换前遗留的、从旧备份恢复回来的，
  // 一律收进回收站；然后保证唯一那个主入口在、且指向当前这份程序。
  if (entryMode() === 'single') {
    const leftovers = [];
    lnkIndex.forEach((list, gid) => {
      const known = cfg.groups.some((g) => g.id === gid);
      list.forEach((p) => { if (known || shortcuts.isOurs(p)) leftovers.push(p); });
    });
    if (leftovers.length) convergeLnks(leftovers).catch(() => {});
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
    return;
  }

  ensureMainLnk();   // 多入口模式下主入口也在（它是"本程序"自己的图标）

  cfg.groups.forEach((g) => {
    const candidates = lnkIndex.get(g.id) || [];
    let alive = g.lnkPath && fs.existsSync(g.lnkPath);
    let cur = alive ? shortcuts.read(g.lnkPath) : null;

    // 1) 按记录的路径找不到：可能是用户在资源管理器里手动改了名。
    //    先在桌面按 --group 指纹认领，别急着重建成第二个图标（"工作" + "工作 - 副本"）。
    if (!alive || !cur) {
      const pick = pickBestLnk(candidates, g, desktop);
      if (pick) {
        g.lnkPath = pick;
        g.lnkError = '';
        alive = true;
        cur = shortcuts.read(pick);
        changed = true;
        console.log('[repair] 认领桌面入口:', path.basename(pick), '→', g.name,
          candidates.length > 1 ? `（桌面共有 ${candidates.length} 个同分区入口）` : '');
      }
    }

    // 2) 认领也找不到：桌面上确实没有这个分区的入口了。
    //    这里必须区分两种"没有"：
    //      a. 从来没建成过（lnkPath 为空，比如首次创建就被同名文件挡住）→ 补建
    //      b. 建成功过，现在被删/被挪走 → **尊重这个操作，不重建**。
    //    以前一律补建，于是用户把桌面上多余的图标删掉，下次打开启动器它又回来了，
    //    感受就是"删不掉"。想恢复入口走右键菜单的「重新创建桌面快捷方式」。
    //    注意：target 过期（换版本）不属于"没有"，仍由第 4 步修复。
    if (!alive) {
      if (g.lnkPath) {
        if (g.lnkError !== '桌面快捷方式已被删除') {
          g.lnkError = '桌面快捷方式已被删除';
          changed = true;
          console.log('[repair] 桌面入口已被删除，不自动重建:', g.name);
        }
        return;
      }
      try {
        const r = shortcuts.write(shortcuts.lnkPathFor(desktop, g.name), {
          groupId: g.id, groupName: g.name, iconPath: g.iconPath
        });
        g.lnkPath = r.path;
        g.lnkError = '';
        changed = true;
      } catch (e) {
        g.lnkError = e.message;
        changed = true;
      }
      return;
    }

    // 文件在，但读不出内容（损坏）：只报告，不猜、不覆盖
    if (!cur) {
      if (g.lnkError !== '桌面快捷方式读不出来') {
        g.lnkError = '桌面快捷方式读不出来';
        changed = true;
      }
      return;
    }

    // 3) 记录那条还在，但桌面上还躺着同一分区的其它入口。
    //    这就是"改个名又冒出一个图标、旧的删了下次启动又回来"的来源：
    //    旧文件本来就没人引用，而自愈逻辑一认领，它又活过来了。
    //    保留当前这条，其余进回收站（可撤销），保证一个分区一个图标。
    const extras = candidates.filter((p) => !util.samePath(p, g.lnkPath));
    if (extras.length) {
      console.log('[repair] 发现重复入口', extras.length, '个，保留', path.basename(g.lnkPath),
        '清理：', extras.map((p) => path.basename(p)).join(', '));
      convergeLnks(extras).catch(() => {});
    }

    // 4) 在，但 target / 参数过期：重写
    const targetFix = needTargetFix(cur.target, me);
    const argsBad = !shortcuts.groupArgRe(g.id).test(cur.args || '');
    console.log('[repair]', g.name, '| targetFix =', targetFix, '| argsBad =', argsBad, '| 现 target =', cur.target);
    if (!targetFix && !argsBad) return;

    try {
      shortcuts.write(g.lnkPath, { groupId: g.id, groupName: g.name, iconPath: g.iconPath });
      console.log('[repair] 修正过期快捷方式:', g.name, targetFix ? '(target)' : '', argsBad ? '(args)' : '');
      g.lnkError = '';
    } catch (e) {
      g.lnkError = e.message;
    }
    changed = true;
  });

  if (changed) store.save();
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

/**
 * 同一分区在桌面有多个入口时，该留哪一个？
 * 顺序：与分区名同名的那条 > 配置里记着的那条 > 第一个。
 * 用户手动改名过的场景下，"与分区名同名"就是他自己认可的那个。
 */
function pickBestLnk(candidates, g, desktop) {
  if (!candidates || !candidates.length) return '';
  const want = path.basename(shortcuts.lnkPathFor(desktop, g.name)).toLowerCase();
  return candidates.find((p) => path.basename(p).toLowerCase() === want)
    || (g.lnkPath ? candidates.find((p) => util.samePath(p, g.lnkPath)) : '')
    || candidates[0];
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

/* ---------------- 桌面入口：单主入口 / 每区一个图标 ----------------
 *
 * single（默认）：桌面上只有本程序一个图标。双击它 → 窗口打开 → 顶部标签栏就是全部分区。
 *                 "0 图标桌面"的语义就靠这个：桌面不再被一堆分区 .lnk 占满。
 * multi        ：每个分区一个桌面图标（老行为），多入口派。
 *
 * 两种模式共用同一个主入口图标；区别只在于"要不要额外撒分区图标"。
 */
const MAIN_LNK_NAME = 'Zero Desk';

/**
 * 产品改名前的老名字。桌面入口还叫这些名字时，启动会自动换成新名字
 * （旧的进回收站，可撤销），否则 findMainLnk 会认回旧名，桌面永远停在旧名字上。
 */
const LEGACY_MAIN_NAMES = ['桌面分区启动器'];

function entryMode() {
  return store.get().entryMode === 'multi' ? 'multi' : 'single';
}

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

  // 记录同步清空：以后若切回多入口模式，repair 会按"从没建过"重新补出来。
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

/** 切回多入口模式：给每个分区把桌面图标补回来 */
function ensureGroupLnks() {
  const cfg = store.get();
  const desktop = app.getPath('desktop');
  let n = 0;
  cfg.groups.forEach((g) => {
    const existing = pickBestLnk(shortcuts.findAllByGroup(desktop, g.id), g, desktop);
    if (existing) { g.lnkPath = existing; g.lnkError = ''; return; }
    try {
      const r = shortcuts.write(shortcuts.lnkPathFor(desktop, g.name), {
        groupId: g.id, groupName: g.name, iconPath: g.iconPath
      });
      g.lnkPath = r.path;
      g.lnkError = '';
      n++;
    } catch (e) { g.lnkError = e.message; }
  });
  store.save();
  return n;
}

/** 老配置升级到单主入口：桌面那堆分区图标只收一次 */
async function migrateEntryMode() {
  const cfg = store.get();
  if (cfg.entryMigrated) return 0;
  cfg.entryMigrated = true;
  store.save();
  if (entryMode() !== 'single') return 0;
  return trashAllGroupLnks('升级为单主入口');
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
  pickBestLnk,
  convergeLnks,
  MAIN_LNK_NAME,
  LEGACY_MAIN_NAMES,
  entryMode,
  mainLnkTargetPath,
  launcherIconPath,
  findMainLnk,
  ensureMainLnk,
  migrateMainLnkName,
  trashAllGroupLnks,
  ensureGroupLnks,
  migrateEntryMode,
  expandEnvPath,
  needTargetFix,
};
