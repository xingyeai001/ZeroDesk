// 落盘日志：打包后的 exe 没有控制台，console 同时写一份到 userData/main.log。
// 在 main.js 里 require 这个模块即生效。

const { app } = require('electron');
const path = require('path');
const fs = require('fs');

/* ---------------- 落盘日志 ----------------
 * 打包后的 exe 是 GUI 子系统，没有 stdout —— console.log 全部丢失。
 * 一旦启动阶段抛异常（窗口不出来、桌面图标不自愈），用户看到的就是"双击没反应"，
 * 而我这边什么线索都没有。所以把 console 同时往 userData/main.log 里写一份。
 * 只保留最近 512KB，滚动一份 .1，不会无限长。
 */
const LOG_FILE = path.join(app.getPath('userData'), 'main.log');
(function teeConsole() {
  const fmt = (a) => {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.stack || a.message;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  };
  const write = (level, args) => {
    try {
      if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 512 * 1024) {
        try { fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch (e) { /* 占用中就算了 */ }
      }
      fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [${level}] ${args.map(fmt).join(' ')}\n`);
    } catch (e) { /* 日志写不进去也绝不能影响功能 */ }
  };
  ['log', 'error', 'warn'].forEach((k) => {
    const orig = console[k].bind(console);
    console[k] = (...args) => { orig(...args); write(k, args); };
  });
  logStartupBanner();
})();

function logStartupBanner() {
  try {
    fs.appendFileSync(LOG_FILE, `\n===== 启动 ${new Date().toISOString()} =====\n`
      + `版本 ${app.getVersion()}  打包=${app.isPackaged}  execPath=${process.execPath}\n`
      + `userData=${app.getPath('userData')}  desktop=${app.getPath('desktop')}\n`
      + `argv=${JSON.stringify(process.argv.slice(1))}\n`);
  } catch (e) { /* ignore */ }
}

module.exports = {
  LOG_FILE,
  logStartupBanner,
};
