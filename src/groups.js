// 分区的增删改、换图标。
//
// "每分区一个桌面图标"的老模式已冻结：这里不再写、改、删任何分区快捷方式，
// 分区只活在窗口的标签栏里。桌面上残留的老图标由 desktop-entry.migrateLegacyMulti 收拾。

const { dialog } = require('electron');
const store = require('./store');
const shortcuts = require('./shortcuts');
const icon = require('./icon');
const adopt = require('./adopt');
const rt = require('./state');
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

  // 桌面不新增任何图标，分区只出现在窗口的标签栏里
  cfg.groups.push(g);
  store.save();
  rt.pendingGroupId = g.id;
  trayMod.refreshTrayMenu();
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

  // 桌面没有分区图标可改，只改标签栏上的名字
  g.name = clean;
  g.lnkPath = '';
  g.lnkError = '';
  store.save();
  trayMod.refreshTrayMenu();
  return { ok: true, state: ser.serializeState() };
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
    // 文件名必须每次不同：Windows 图标缓存按「路径」缓存，固定名覆盖内容的话会一直显示旧图。
    // 用带时间戳的新文件名逼它重新读图；旧的无主 .ico 由 gcIcons 统一回收。
    g.iconPath = icon.imageToIco(r.filePaths[0], `group-${g.id}-${Date.now()}`);
  } catch (e) {
    return { ok: false, msg: '设置图标失败：' + e.message };
  }

  store.save();
  return { ok: true, state: ser.serializeState() };
}

/**
 * @param {string} id
 * @param {boolean} appsBack 是否把本区的快捷方式放回桌面
 */
async function deleteGroup(id, appsBack) {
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
  renameGroup,
  setGroupIcon,
  deleteGroup,
};