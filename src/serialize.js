// 把配置整理成发给界面的数据。

const fs = require('fs');
const store = require('./store');
const icon = require('./icon');
const adopt = require('./adopt');
const rt = require('./state');
const desktopEntry = require('./desktop-entry');

/* ---------------- 序列化 ---------------- */
// 图标 dataURL 缓存：每次 state:get 都重新 readFileSync + base64，改个图标/拖个排序都要
// 把十几个 PNG 从头读一遍。按 mtime 命中，文件变了才重读。
const fileDataCache = new Map();   // 绝对路径 -> { mtime, mime, url }

function dataUrlOfFile(file, mime) {
  try {
    const st = fs.statSync(file);
    const hit = rt.fileDataCache.get(file);
    if (hit && hit.mtime === st.mtimeMs && hit.mime === mime) return hit.url;
    const url = `data:${mime};base64,` + fs.readFileSync(file).toString('base64');
    if (rt.fileDataCache.size > 400) rt.fileDataCache.clear();   // 防无界增长
    rt.fileDataCache.set(file, { mtime: st.mtimeMs, mime, url });
    return url;
  } catch (e) { return null; }
}

function serializeGroup(g) {
  const iconData = g.iconPath && fs.existsSync(g.iconPath)
    ? dataUrlOfFile(g.iconPath, 'image/x-icon')
    : null;

  return {
    id: g.id,
    name: g.name,
    iconData,
    lnkPath: g.lnkPath || '',
    lnkError: g.lnkError || '',
    lnkExists: !!(g.lnkPath && fs.existsSync(g.lnkPath)),
    apps: g.apps.map((a) => ({
      name: a.name,
      path: a.path,
      icon: (a.iconFile && fs.existsSync(a.iconFile))
        ? dataUrlOfFile(a.iconFile, 'image/png')
        : (rt.iconMem[a.path] || null),
      customIcon: !!a.iconFile,
      exists: fs.existsSync(a.path),
      // 字母占位的颜色由主进程算，免得界面上分区图标是紫的、占位字是青的
      hue: icon.hueOf(a.name),
      // 能"放回桌面"的前提：是收养的副本 + 当初就来自桌面。
      // 少了后半个条件，从开始菜单拖进来的条目也会显示"放回桌面"，
      // 一点就在桌面凭空长出个图标 —— 正是 collectApps 注释里说要避免的事。
      canRestore: adopt.isShortcut(a.path) && adopt.isAdopted(a.path) && a.fromDesktop === true
    }))
  };
}

function serializeState() {
  const cfg = store.get();
  const first = cfg.groups[0];
  const current = (rt.pendingGroupId && cfg.groups.some((g) => g.id === rt.pendingGroupId))
    ? rt.pendingGroupId
    : (first ? first.id : null);

  return {
    groups: cfg.groups.map(serializeGroup),
    currentGroupId: current,
    settings: {
      theme: cfg.theme || 'system',
      material: cfg.material || 'solid',
      closeToTray: !!cfg.closeToTray,
      cleanDesktopOnAdd: cfg.cleanDesktopOnAdd,
      iconSize: cfg.iconSize || 'm',
      entryMode: desktopEntry.entryMode(),
      mainLnkExists: !!(cfg.mainLnk && fs.existsSync(cfg.mainLnk)),
      mainLnkError: cfg.mainLnkError || ''
    }
  };
}

module.exports = {
  dataUrlOfFile,
  serializeGroup,
  serializeState,
};
