// 程序图标的缓存、补抓与无主图标文件的清理。

const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const icon = require('./icon');
const adopt = require('./adopt');
const rt = require('./state');

/** icons/ 里都是可再生的衍生文件：清掉没人引用的，别让它们攒几年 */
function gcIconFiles() {
  // 配置读坏过的时候 groups 是空的 —— 这时清理等于把用户的图标全删了，跳过
  if (store.getBrokenBackup && store.getBrokenBackup()) return;
  const cfg = store.get();
  if (!cfg.groups.length) return;
  const refs = [];
  cfg.groups.forEach((g) => {
    if (g.iconPath) refs.push(g.iconPath);
    (g.apps || []).forEach((a) => { if (a.iconFile) refs.push(a.iconFile); });
  });
  try {
    const n = icon.gcIcons(refs);
    if (n) console.log('[gc] 清理无主图标文件', n, '个');
  } catch (e) { console.error('[gc]', e.message); }
}

/**
 * 老数据迁移：早期版本把桌面 .lnk 的原始路径直接存进了配置，
 * 一旦桌面图标被删，分区里的条目就跟着失效。
 * 这里把它们逐个收养成副本，之后桌面怎么清都不影响。
 */
function migrateAdoptOldApps() {
  const cfg = store.get();
  let changed = false;

  cfg.groups.forEach((g) => {
    (g.apps || []).forEach((a) => {
      // 老条目没有 fromDesktop 字段。以前运行时按"来自桌面"兜底，结果是老用户每次
      // 移除都会撞上三选对话框 —— 明明是从开始菜单收来的。这里一次性判定并落盘。
      if (a.fromDesktop === undefined && a.orig) {
        a.fromDesktop = adopt.isOnDesktop(a.orig);
        changed = true;
      }
      if (!adopt.isShortcut(a.path)) return;
      if (adopt.isAdopted(a.path)) return;
      if (!fs.existsSync(a.path)) return;   // 文件已经没了，留给界面显示失效
      const stored = adopt.adopt(a.path);
      if (stored && stored !== a.path) {
        if (rt.iconMem[a.path] && !rt.iconMem[stored]) rt.iconMem[stored] = rt.iconMem[a.path];
        a.path = stored;
        changed = true;
      }
    });
  });

  if (changed) { store.save(); saveIconCache(); }
  return changed;
}

/* ---------------- 图标缓存 ---------------- */
function iconCacheFile() {
  return path.join(app.getPath('userData'), 'icons.json');
}

function loadIconCache() {
  try {
    Object.assign(rt.iconMem, JSON.parse(fs.readFileSync(iconCacheFile(), 'utf8')));
  } catch (e) { /* 首次没有缓存 */ }
}

function saveIconCache(extraPaths) {
  try {
    // 只留还在分区里的条目：删掉的软件不再永久占着缓存（数据 URL 很占地方）
    const alive = new Set();
    store.get().groups.forEach((g) => g.apps.forEach((a) => alive.add(a.path)));
    // 关键：collectApps() 取完图标时，这批 app 还**没写进 store**。
    // 以前这里只认 store 里的 path，于是刚抓好的一批图标被判成"没人引用"当场删掉，
    // 内存和磁盘同时清零 —— 表现就是"加完一大堆软件，全是字母占位，重开也一样"
    // （磁盘里永远只有以前单独加的那几个）。必须把在途的 path 一并放行。
    (extraPaths || []).forEach((p) => { if (p) alive.add(p); });

    Object.keys(rt.iconMem).forEach((k) => { if (!alive.has(k)) delete rt.iconMem[k]; });

    // 和 config.json 一样走原子写，别在强杀时留半截 JSON
    const f = iconCacheFile();
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rt.iconMem), 'utf8');
    fs.renameSync(tmp, f);
  } catch (e) { console.error('图标缓存写入失败', e); }
}

/* ---------------- 补齐 / 重抓 图标 ---------------- */
/**
 * @param {boolean} force true = 无视已有缓存全部重抓（设置里的"重新抓取图标"用它）
 */
async function warmIcons(force) {
  const queue = [];
  for (const g of store.get().groups) {
    for (const a of g.apps) {
      if (force) delete rt.iconMem[a.path];      // 旧的可能就是张白纸，必须清掉再取
      else if (rt.iconMem[a.path]) continue;
      if (!fs.existsSync(a.path)) continue;
      queue.push(a.path);
    }
  }
  if (!queue.length) return { total: 0, ok: 0 };

  // 串行取图标时，20 个软件要等 20 次 getFileIcon；图标一个个往外蹦，很难看。
  // 8 路并发足够喂饱 io，又不会把主进程的 native 调用挤死。
  const CONCURRENCY = 8;
  let cursor = 0;
  let ok = 0;
  const flush = () => {
    saveIconCache();
    if (rt.win && !rt.win.isDestroyed()) rt.win.webContents.send('icons:updated');
  };

  const worker = async () => {
    while (cursor < queue.length) {
      const p = queue[cursor++];
      try {
        const d = await icon.appIconDataURL(p);
        if (d) { rt.iconMem[p] = d; ok++; }
      } catch (e) { /* 单个失败不影响其他 */ }
      // 每 6 个落一次盘：以前只在全部跑完后写一次，用户中途关窗口就全丢，
      // 下次启动又从零开始，永远补不齐。
      if (ok && ok % 6 === 0) flush();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));

  flush();
  console.log(`[icons] 抓取 ${queue.length} 个，成功 ${ok} 个${force ? '（强制重抓）' : ''}`);
  return { total: queue.length, ok };
}

module.exports = {
  gcIconFiles,
  migrateAdoptOldApps,
  iconCacheFile,
  loadIconCache,
  saveIconCache,
  warmIcons,
};
