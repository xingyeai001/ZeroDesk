// 主窗口：创建、位置记忆、界面材质、渲染进程崩溃后的自愈。

const { app, dialog, BrowserWindow, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const store = require('./store');
const rt = require('./state');
const log = require('./log');
const diag = require('./diag');

/* ---------------- 窗口 ---------------- */
/* 亚克力/云母（DWMWA_SYSTEMBACKDROP_TYPE）需要 Win11 22H2（build 22621）起。
   以前只有一句"系统不支持时会自动回退"的提示文案，回退逻辑根本不存在——
   旧系统上窗口会变半透明却没有任何毛玻璃，如今真正补上。 */
function materialSupported() {
  try {
    const build = parseInt(String(os.release()).split('.')[2] || '0', 10);
    return build >= 22621;
  } catch (e) { return false; }
}

function applyMaterial() {
  if (!rt.win || rt.win.isDestroyed()) return;
  const m = store.get().material || 'solid';
  try {
    if (typeof rt.win.setBackgroundMaterial === 'function') {
      const effective = (m !== 'solid' && materialSupported()) ? m : 'none';
      rt.win.setBackgroundMaterial(effective);
    }
  } catch (e) { /* 老系统不支持就静默回退 */ }
}

/**
 * 把记住的坐标夹回可见区域。
 * 用户上次双屏用、副屏在右边；这次拔掉副屏 → 窗口还开在 (2560, 300)，
 * 主屏看不到，任务栏也点不出来（frame:false），用户只会以为"程序没启动"。
 */
function clampToVisible(b) {
  let displays = [];
  try { displays = screen.getAllDisplays(); } catch (e) { displays = []; }
  const visible = displays.some((d) => {
    const wa = d.workArea;
    return b.x >= wa.x - b.width + 80 && b.x < wa.x + wa.width - 80
      && b.y >= wa.y - 40 && b.y < wa.y + wa.height - 80;
  });
  if (visible || !displays.length) return b;
  const wa = (screen.getPrimaryDisplay && screen.getPrimaryDisplay().workArea)
    || { x: 0, y: 0, width: 1280, height: 800 };
  return {
    ...b,
    x: Math.round(wa.x + Math.max(0, (wa.width - b.width) / 2)),
    y: Math.round(wa.y + Math.max(0, (wa.height - b.height) / 2))
  };
}

function createWindow() {
  const cfg = store.get();
  const w = cfg.win || {};

  const size = { width: w.width || 780, height: w.height || 540 };
  const bounds = Number.isFinite(w.x) && Number.isFinite(w.y)
    ? clampToVisible({ ...size, x: w.x, y: w.y })
    : size;

  // 任务栏 / Alt+Tab 用的是这个图标。不写的话 Electron 退回 exe 内嵌图标，
  // 换产品图标时就会「桌面是新的、任务栏还是旧的」。
  // 走 nativeImage 而不是直接给路径：asar 内的路径交给 createFromPath 更稳妥，
  // 拿不到时传 undefined，退回 exe 图标，不至于让窗口创建失败。
  const winIcon = nativeImage.createFromPath(path.join(app.getAppPath(), 'assets', 'icon.png'));

  rt.win = new BrowserWindow({
    ...bounds,
    minWidth: 560,
    minHeight: 420,
    frame: false,
    roundedCorners: true,
    icon: winIcon.isEmpty() ? undefined : winIcon,
    // 全透明底：亚克力/云母材质画在窗口表面后面，这里不透明就永远透不出来。
    // 纯色模式下渲染层的 body 会铺实色，观感不变。
    backgroundColor: '#00000000',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(app.getAppPath(), 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  // 明确不置顶（需求：不要默认置顶）
  rt.win.setAlwaysOnTop(false);
  rt.win.loadFile(path.join(app.getAppPath(), 'renderer', 'index.html'));

  /* ---- 界面起不来时的现场记录 ----
   * 打包版是 GUI 子系统、没有 stdout，一旦页面白屏，用户只能描述"白的一片"，
   * 我这边拿不到任何线索（这次排查就卡在这儿）。四类事件全部落到 main.log：
   * 加载失败、渲染进程退出（带 exitCode）、无响应、页面 console 的 warn/error。
   */
  // 只在"首屏还没画出来就崩"时才算沙箱嫌疑：跑着跑着崩（内存、驱动）不该被记成环境问题
  let bootCrashes = 0;
  let pageShownOnce = false;
  let lastReloadAt = 0;

  // 页面真的画出第一帧了：之前攒的崩溃计数作废
  rt.win.webContents.on('did-finish-load', () => {
    pageShownOnce = true;
    bootCrashes = 0;
  });

  rt.win.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    console.error(`[window:did-fail-load] code=${code} desc=${desc} mainFrame=${isMainFrame} url=${url}`);
  });

  rt.win.webContents.on('unresponsive', () => console.error('[window:unresponsive] 渲染进程 10 秒无响应'));
  rt.win.webContents.on('responsive', () => console.log('[window:responsive] 渲染进程恢复响应'));

  // Electron 45：事件对象本身就是参数（level/message/lineNumber/sourceId 挂在 event 上）。
  // 老的四参数签名已废弃，写了还会打 deprecation 警告，所以这里只收一个参数。
  rt.win.webContents.on('console-message', (ev) => {
    const it = ev || {};
    const lv = String(it.level);
    const noisy = lv === 'error' || lv === '3' || lv === 'warning' || lv === '2';
    if (!app.isPackaged || noisy) {
      console.error(`[renderer:console] ${lv} ${it.sourceId || ''}:${it.lineNumber || 0} ${it.message || ''}`);
    }
  });

  rt.win.webContents.on('render-process-gone', (e, details) => {
    const dt = details || {};
    const hex = Number.isFinite(dt.exitCode) ? '0x' + (dt.exitCode >>> 0).toString(16).toUpperCase() : '?';
    console.error(`[window:render-process-gone] reason=${dt.reason} exitCode=${dt.exitCode}(${hex})`);
    if (rt.quitting) return;

    const reload = (tag) => {
      console.log(`[window:render-process-gone] ${tag}，尝试重载`);
      try { rt.win.webContents.reload(); }
      catch (e2) { console.error('[window:render-process-gone] 重载失败', e2); }
    };

    // 已经正常显示过 → 属于运行期崩溃（内存 / 驱动 / 被外部杀掉），重载即可，不降级
    if (pageShownOnce) {
      const now = Date.now();
      if (now - lastReloadAt < 20000) {
        console.error('[window:render-process-gone] 20 秒内重复崩溃，放弃自动重载');
        return;
      }
      lastReloadAt = now;
      reload('运行期崩溃');
      return;
    }

    // 首屏没出来就崩：先给一次重载机会（偶发的显存抖动也能救回来）
    bootCrashes += 1;
    if (bootCrashes === 1) {
      // 只有首屏崩溃才拍现场快照：这时候才可能是"本机环境拦沙箱"，值得留证据
      diag.logEnvSnapshot();
      reload('首次启动崩溃');
      return;
    }

    if (store.get().sandboxDisabled) {
      // 已经降级过还崩：没有更保守的手段了，至少把原因说清楚
      console.error('[window:render-process-gone] 降级模式下仍崩溃，不再重启');
      try { dialog.showErrorBox('界面无法加载', `渲染进程反复崩溃。\n\n日志：${log.LOG_FILE}`); } catch (e2) { /* 对话框失败也没辙 */ }
      return;
    }

    console.log('[window:render-process-gone] 首屏连续两次失败，判定本机拦沙箱 → 降级重启');
    store.get().sandboxDisabled = true;
    store.save();
    rt.quitting = true;
    app.relaunch();     // 下次启动会读到 sandboxDisabled，自动带 --no-sandbox
    app.exit(0);
  });

  rt.win.once('ready-to-show', () => {
    rt.win.show();
    rt.win.focus();
    applyMaterial();
  });

  // 拖动/缩放窗口时 Windows 会连续触发 moved，一次拖动就是几十次"全量 JSON + 原子写"。
  // 防抖到 400ms，并且跳过最大化（最大化的 bounds 不是用户想要的记忆尺寸）。
  let rememberTimer = null;
  const rememberNow = () => {
    if (!rt.win || rt.win.isDestroyed()) return;
    if (rt.win.isMaximized() || rt.win.isMinimized()) return;
    const b = rt.win.getBounds();
    if (!Number.isFinite(b.width) || !Number.isFinite(b.height)) return;
    cfg.win = { width: b.width, height: b.height, x: b.x, y: b.y };
    store.save();
  };
  const remember = () => {
    clearTimeout(rememberTimer);
    rememberTimer = setTimeout(rememberNow, 400);
  };
  rt.win.on('moved', remember);
  rt.win.on('resized', remember);

  // 最大化状态变化：双击标题栏、Win+↑、系统贴靠都会走这里，界面据此切按钮图标
  const sendMax = () => {
    if (!rt.win || rt.win.isDestroyed()) return;
    const v = rt.win.isMaximized();
    try { rt.win.webContents.send('window:maximized', v); } catch (e) { /* 页面还没就绪 */ }
  };
  rt.win.on('maximize', sendMax);
  rt.win.on('unmaximize', sendMax);
  rt.win.webContents.on('did-finish-load', sendMax);

  // 点窗口的 X / Alt+F4：按设置决定是收进托盘还是真退出
  rt.win.on('close', (e) => {
    if (rt.quitting) {
      // 关窗前把最后一帧窗口位置落盘（防抖里没来得及写的）
      clearTimeout(rememberTimer);
      rememberNow();
      return;
    }
    // 必须同时要求"托盘真的存在"：托盘创建失败时 closeToTray 还是 true，
    // 窗口一 hide 就彻底没有入口能唤回来了（任务栏没有、托盘没有、进程活着）。
    if (store.get().closeToTray && rt.tray) {
      e.preventDefault();
      rt.win.hide();
      return;
    }
    clearTimeout(rememberTimer);
    rememberNow();
  });

  rt.win.on('closed', () => { rt.win = null; });

  // ---- 以下全是开发期调试钩子，打包后一律不生效 ----
  // 原因：WIDGET_SHOT_JS_FILE 会执行任意 JS，而渲染层通过 preload 拿到 launch/removeApp，
  // 等于"能设环境变量的人 = 能跑任意代码"。生产版必须关掉这扇门。
  const DEBUG = !app.isPackaged;

  if (DEBUG && process.env.WIDGET_AUTOQUIT) {
    setTimeout(() => { rt.quitting = true; app.quit(); }, Number(process.env.WIDGET_AUTOQUIT) * 1000);
  }

  if (DEBUG && process.env.WIDGET_SHOT) {
    rt.win.webContents.once('did-finish-load', async () => {
      // 脚本立即注入（不等截图延时），便于测试"点击后是否退出"这类行为
      const script = process.env.WIDGET_SHOT_JS_FILE
        ? fs.readFileSync(process.env.WIDGET_SHOT_JS_FILE, 'utf8')
        : process.env.WIDGET_SHOT_JS;
      if (script) {
        try {
          const ret = await rt.win.webContents.executeJavaScript(script);
          // executeJavaScript 的返回值单独打出来，测试脚本靠它回传结果
          if (ret !== undefined) console.log('[test]', typeof ret === 'string' ? ret : JSON.stringify(ret));
        }
        catch (e) { console.error('[shot:js]', e.message); }
      }
      setTimeout(async () => {
        try {
          const img = await rt.win.webContents.capturePage();
          fs.writeFileSync(process.env.WIDGET_SHOT, img.toPNG());
          console.log('[shot] saved');
        } catch (e) { console.error('[shot]', e); }
        rt.quitting = true;
        app.quit();
      }, Number(process.env.WIDGET_SHOT_DELAY || 2400));
    });
  }
}

app.on('before-quit', () => {
  rt.quitting = true;
  // Windows 上进程直接退出而不 destroy 托盘图标，通知区域会留一个"幽灵图标"，
  // 要等鼠标划过去才消失。
  if (rt.tray) {
    try { rt.tray.destroy(); } catch (e) { /* ignore */ }
    rt.tray = null;
  }
});

// 不留后台：最后一个窗口关掉就退出（"收进托盘"模式下窗口是 hide，不会走到这里）
app.on('window-all-closed', () => { rt.quitting = true; app.quit(); });

module.exports = {
  materialSupported,
  applyMaterial,
  clampToVisible,
  createWindow,
};
