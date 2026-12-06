// 把条目拖出窗口：走系统原生文件拖拽，松手后判定落点。

const { app, shell, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const adopt = require('./adopt');
const dragland = require('./dragland');
const rt = require('./state');
const trayMod = require('./tray');
const ser = require('./serialize');

/* ---------------- 拖出窗口 = 系统原生文件拖拽 ---------------- */

/**
 * 拖出走系统原生拖拽（webContents.startDrag）：文件跟着鼠标，松手落在哪就在哪——
 * 拖到桌面就进桌面，拖到某个文件夹就进那个文件夹。
 *
 * 三条实测出来的硬约束（都踩过）：
 * 1. startDrag 必须在 HTML5 dragstart 的同步上下文里发起，所以渲染层要先 preventDefault
 *    把 HTML5 拖拽掐掉再发 IPC。若等到 mousemove 中途再调，实测只阻塞 19ms、拖拽根本没起来。
 * 2. icon 不能省，也不能给 1×1 的占位图——那样 startDrag 秒返回、DoDragDrop 不接管。
 *    给真实图标时会一直阻塞到松手（实测 2317ms），我们也正是靠这个"阻塞"才知道拖拽结束了。
 * 3. 系统在松手时是"复制"而不是"移动"（源文件仍在），所以"移出分区"只能我们自己收掉。
 *    ——但收掉的门槛是**确认落在桌面上**（见 waitLandedOnDesktop），不是"光标在窗外"。
 */
const DRAG_TMP_DIR = () => path.join(app.getPath('temp'), 'desktop-launcher-drag');

const DRAG_FALLBACK_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR42u3OIQEAAAgDMNIRjEz0gxg3E/Ornr2kEhAQEBAQEBAQEBAQEBAQSAcexgLsiFKJRcoAAAAASUVORK5CYII=';

function safeFileName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').trim().slice(0, 120) || 'shortcut';
}

/** 给这次拖拽准备一个"文件名正确"的中转文件：用户拖出去看到的该是软件原名，不是内部 hash */
function prepareDragSource(a) {
  const dir = DRAG_TMP_DIR();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* 已存在 */ }

  if (adopt.isShortcut(a.path) && adopt.isAdopted(a.path)) {
    const ext = path.extname(a.path).toLowerCase();
    let base = path.basename(a.orig || '') || a.name || 'shortcut';
    if (!/\.(lnk|url)$/i.test(base)) base += ext;
    const dest = path.join(dir, safeFileName(base));
    fs.copyFileSync(a.path, dest);
    return dest;
  }

  // 裸 exe 绝不拖本体（可能几百兆，复制过去是场灾难），生成一个指向它的快捷方式
  const dest = path.join(dir, safeFileName((a.name || 'App') + '.lnk'));
  const ok = shell.writeShortcutLink(dest, 'create', { target: a.path, description: a.name || '' });
  if (!ok) throw new Error('生成快捷方式失败');
  return dest;
}

function dragIconFor(a) {
  try {
    const d = rt.iconMem[a.path];
    if (d) {
      const im = nativeImage.createFromDataURL(d);
      if (!im.isEmpty()) return im;
    }
  } catch (e) { /* 落到兜底 */ }
  try {
    if (a.iconFile && fs.existsSync(a.iconFile)) {
      const im = nativeImage.createFromPath(a.iconFile);
      if (!im.isEmpty()) return im;
    }
  } catch (e) { /* 落到兜底 */ }
  return nativeImage.createFromDataURL(DRAG_FALLBACK_ICON);
}

function removeEntry(g, a) {
  g.apps = g.apps.filter((x) => x.path !== a.path);
  store.save();
  trayMod.refreshTrayMenu();
  return { ok: true, name: a.name, state: ser.serializeState() };
}

/* ---------------- 拖出后怎么判定"到底落在哪了" ---------------- */
// 判定逻辑在 src/dragland.js（不依赖 Electron，可单测）。这里只负责把当前桌面目录传进去。

/** 当前桌面目录；取不到就当没有，判定会退到只认公共桌面 */
function userDesktop() {
  try { return app.getPath('desktop'); } catch (e) { return ''; }
}

const snapshotDesktop = () => dragland.snapshotDesktop(userDesktop());
const waitLandedOnDesktop = (before, baseName, budgetMs) =>
  dragland.waitLandedOnDesktop(userDesktop(), before, baseName, budgetMs);

/** 中转文件晚点再删：系统可能还在把文件往目标位置写（资源管理器的复制是异步的） */
function cleanupDragTemp(tmp) {
  setTimeout(() => {
    try { fs.unlinkSync(tmp); console.log('[drag] 暂存已删 ' + path.basename(tmp)); }
    catch (e2) { console.log('[drag] 暂存删除失败（仍被占用）: ' + e2.code); }
  }, 15000);
}

// deps.cursorPoint 只在测试时传入，用来指定"松手时鼠标在哪"；正常运行时取真实光标位置
async function onNativeDrag(e, { groupId, path: p }, deps) {
  const g = store.findGroup(groupId);
  const a = g && g.apps.find((x) => x.path === p);
  if (!a) return;
  if (!fs.existsSync(a.path)) {
    if (rt.win && !rt.win.isDestroyed()) rt.win.webContents.send('apps:dragEnd', { ok: false, msg: '文件已不存在' });
    return;
  }

  let tmp = '';
  try { tmp = prepareDragSource(a); }
  catch (err) {
    if (rt.win && !rt.win.isDestroyed()) {
      rt.win.webContents.send('apps:dragEnd', { ok: false, msg: '准备拖拽文件失败：' + err.message });
    }
    return;
  }

  const iconImg = dragIconFor(a);
  const before = snapshotDesktop();          // 拍照必须在 startDrag 之前
  const t0 = Date.now();
  try {
    e.sender.startDrag({ file: tmp, icon: iconImg });   // 阻塞到松手才返回
    const sz = iconImg.getSize();
    console.log('[drag] startDrag ' + (Date.now() - t0) + 'ms | icon ' + sz.width + 'x' + sz.height + ' | ' + path.basename(tmp));
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* 忽略 */ }
    if (rt.win && !rt.win.isDestroyed()) rt.win.webContents.send('apps:dragEnd', { ok: false, msg: '拖拽没有启动' });
    return;
  }

  // 秒返回 = 拖拽根本没起来（鼠标先松了 / DoDragDrop 没接管系统拖放）。
  // 这种既不是"落地"也不是"取消"，条目一律不动，别拿它当移出的理由。
  const elapsed = Date.now() - t0;
  if (elapsed < 80) {
    console.log('[drag] 拖拽没起来（' + elapsed + 'ms），条目保持不动');
    try { fs.unlinkSync(tmp); } catch (e2) { /* 忽略 */ }
    if (rt.win && !rt.win.isDestroyed()) rt.win.webContents.send('apps:dragEnd', { ok: true, canceled: true });
    return;
  }

  // 松手了。落在窗口内容区里 = 想排序；落在外面 = 系统已经把文件复制到目标位置。
  // 但"落在外面"不等于"落在桌面"——见 waitLandedOnDesktop 的注释。
  let pt = null;
  let cb = null;
  try {
    pt = (deps && deps.cursorPoint ? deps.cursorPoint : () => screen.getCursorScreenPoint())();
    cb = rt.win.getContentBounds();
  } catch (err) { /* 忽略 */ }
  const inside = !!(pt && cb) && pt.x >= cb.x && pt.y >= cb.y &&
                 pt.x < cb.x + cb.width && pt.y < cb.y + cb.height;

  if (inside) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* 没被复制走，清掉 */ }
    if (rt.win && !rt.win.isDestroyed()) {
      rt.win.webContents.send('apps:dragEnd', { ok: true, inside: true, x: pt.x - cb.x, y: pt.y - cb.y });
    }
    return;
  }

  const landed = await waitLandedOnDesktop(before, path.basename(tmp));
  if (!landed) {
    // 落在别的程序或文件夹里：文件确实被复制出去了，但**分区必须留着**。
    // 拖出去发个截图/发个附件是正常操作，不该等于"从分区删掉"。
    cleanupDragTemp(tmp);
    console.log('[drag] 未落到桌面，条目保留: ' + a.name);
    if (rt.win && !rt.win.isDestroyed()) {
      rt.win.webContents.send('apps:dragEnd', { ok: true, inside: false, kept: true, name: a.name });
    }
    return;
  }

  const r = removeEntry(g, a);
  cleanupDragTemp(tmp);
  console.log('[drag] 已落回桌面，条目移出: ' + a.name);
  if (rt.win && !rt.win.isDestroyed()) rt.win.webContents.send('apps:dragEnd', Object.assign({ inside: false }, r));
}

module.exports = {
  DRAG_TMP_DIR,
  DRAG_FALLBACK_ICON,
  safeFileName,
  prepareDragSource,
  dragIconFor,
  removeEntry,
  userDesktop,
  snapshotDesktop,
  waitLandedOnDesktop,
  cleanupDragTemp,
  onNativeDrag,
};
