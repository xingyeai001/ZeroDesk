// 拖出窗口后怎么判定"到底落在哪了"
//
// 这几个函数不依赖 Electron：桌面目录由调用方传入，所以能用普通 node 直接测
// （test/unit/dragland.test.js）。为什么只认文件系统证据、不看光标，
// 见 waitLandedOnDesktop 的注释。

const path = require('path');
const fs = require('fs');

function samePath(a, b) {
  return !!a && !!b && path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

/** 桌面目录：用户桌面 + 公共桌面。拖出到这两处才算"放回桌面"。 */
function desktopDirs(desktopDir) {
  const dirs = [];
  if (desktopDir) dirs.push(desktopDir);
  const pub = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
  if (fs.existsSync(pub) && !dirs.some((d) => samePath(d, pub))) dirs.push(pub);
  return dirs;
}

/** 桌面快捷方式快照：绝对路径(小写) → "大小|mtime"。松手后再拍一次，比对即知有没有多出一份。 */
function snapshotDesktop(desktopDir) {
  const snap = new Map();
  for (const dir of desktopDirs(desktopDir)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { continue; }
    for (const f of names) {
      if (!/\.(lnk|url)$/i.test(f)) continue;
      const full = path.join(dir, f);
      try {
        const st = fs.statSync(full);
        snap.set(full.toLowerCase(), st.size + '|' + st.mtimeMs);
      } catch (e) { /* 读不到就不记，最多是漏判 */ }
    }
  }
  return snap;
}

/**
 * 松手后确认这次拖拽是否真的落在了桌面上——**只认文件系统里的硬证据**。
 *
 * 为什么不看光标：光标落在窗口外 ≠ 落在桌面。它可能落在任何一个接收文件拖放的
 * 程序上（聊天窗口、邮件、解压软件……）。2026-11-04 用户就是拖出来松手在聊天窗口上，
 * 老代码凭"光标在窗外"就删了分区条目，用户看到的是"我只是拖给你看，它就消失了"。
 *
 * 判定条件：桌面上出现同名（含「名字 (2)」「名字 - 副本」这类系统改名）的 .lnk/.url，
 * 且它不在拖拽前的快照里、或大小/mtime 被改写。没有这条证据就当"没落在桌面"。
 */
async function waitLandedOnDesktop(desktopDir, before, baseName, budgetMs = 1200) {
  const want = String(baseName || '').toLowerCase();
  const stem = want.replace(/\.(lnk|url)$/i, '');
  if (!stem) return false;                     // 连名字都说不出来，就别赌

  const t0 = Date.now();
  for (;;) {
    for (const dir of desktopDirs(desktopDir)) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (e) { continue; }
      for (const f of names) {
        if (!/\.(lnk|url)$/i.test(f)) continue;
        const low = f.toLowerCase();
        // 同名，或系统为重名自动改的「xxx (2).lnk」「xxx - 副本.lnk」
        if (low !== want && !low.startsWith(stem + ' (') && !low.startsWith(stem + ' - ')) continue;
        const full = path.join(dir, f);
        let sig = '';
        try {
          const st = fs.statSync(full);
          sig = st.size + '|' + st.mtimeMs;
        } catch (e) { continue; }
        if (before.get(full.toLowerCase()) !== sig) return true;
      }
    }
    if (Date.now() - t0 >= budgetMs) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

module.exports = { desktopDirs, snapshotDesktop, waitLandedOnDesktop };
