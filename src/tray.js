// 托盘与窗口唤起。托盘只在"关闭后收进托盘"模式下存在。

const { app, Menu, Tray, nativeImage } = require('electron');
const store = require('./store');
const icon = require('./icon');
const rt = require('./state');
const windowMod = require('./window');

/* ---------------- 托盘 ---------------- */
function createTray() {
  try {
    const img = icon.makeTrayImage();
    rt.tray = new Tray(img && !img.isEmpty() ? img : nativeImage.createEmpty());
    rt.tray.setToolTip('Zero Desk');
    rt.tray.on('click', () => showWindow());
    rt.tray.on('double-click', () => showWindow());
    refreshTrayMenu();
  } catch (e) {
    console.error('托盘创建失败（不影响主功能）', e);
    rt.tray = null;
  }
}

function refreshTrayMenu() {
  if (!rt.tray) return;
  const cfg = store.get();
  const items = [
    { label: '打开窗口', click: () => showWindow() },
    { type: 'separator' }
  ];
  if (cfg.groups.length) {
    cfg.groups.forEach((g) => {
      items.push({
        label: g.name + (g.apps.length ? `　(${g.apps.length})` : ''),
        click: () => switchTo(g.id)
      });
    });
  } else {
    items.push({ label: '（还没有分区）', enabled: false });
  }
  items.push({ type: 'separator' });
  items.push({
    label: '退出',
    click: () => { rt.quitting = true; app.quit(); }
  });

  rt.tray.setContextMenu(Menu.buildFromTemplate(items));
}

function showWindow() {
  if (!rt.win || rt.win.isDestroyed()) { windowMod.createWindow(); return; }
  if (rt.win.isMinimized()) rt.win.restore();
  rt.win.show();
  rt.win.focus();
}

function switchTo(id) {
  rt.pendingGroupId = id;
  showWindow();
  sendGroupSwitch(id);
}

/**
 * 通知渲染层切分区。
 * 窗口刚建好、页面还在加载时直接 send 会被丢掉（ipcRenderer.on 是订阅式，没有回放），
 * 表现为"双击了 B 分区，窗口却停在 A"。所以加载中就先排队，等 did-finish-load。
 */
function sendGroupSwitch(id) {
  if (!id || !rt.win || rt.win.isDestroyed()) return;
  const wc = rt.win.webContents;
  if (wc.isLoading()) {
    wc.once('did-finish-load', () => {
      if (rt.win && !rt.win.isDestroyed()) rt.win.webContents.send('group:switch', id);
    });
    return;
  }
  wc.send('group:switch', id);
}

module.exports = {
  createTray,
  refreshTrayMenu,
  showWindow,
  switchTo,
  sendGroupSwitch,
};
