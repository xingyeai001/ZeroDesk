// .lnk 的创建 / 读取 / 更新 / 删除，全部基于 Electron 的 shell API。
//
// 只保留主入口（桌面上唯一那个图标）相关的能力。
// "每分区一个桌面图标"的老模式已冻结，分区快捷方式的读写（--group 指纹、改名等）随之删掉；
// 老用户桌面上残留的分区图标由 desktop-entry.migrateLegacyMulti 一次性收走。
const { app, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const APP_ID = 'com.zerodesk.app';

function cwdForLaunch() {
  return app.isPackaged ? path.dirname(process.execPath) : app.getAppPath();
}

/**
 * 主入口（桌面上唯一那个图标）的启动参数：**不带 --group**。
 * 不带参数 = "把全部分区都打开给我看"，这正是单主入口模式要的语义。
 *
 * 开发态必须把 app 目录塞进参数，否则 electron.exe 起来的是它自己的欢迎页。
 */
function argsForMain() {
  return app.isPackaged ? '' : `"${app.getAppPath()}"`;
}

/* ---------------- 名称处理 ---------------- */
function sanitizeName(name) {
  return String(name)
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/[. ]+$/, '')
    .trim() || '未命名分区';
}

/* ---------------- 读写 ---------------- */
function read(lnkPath) {
  try { return shell.readShortcutLink(lnkPath); } catch (e) { return null; }
}

/** 这个 .lnk 是不是本程序建的（只比目标，不比参数） */
function isOurs(lnkPath) {
  const s = read(lnkPath);
  if (!s || !s.target) return false;
  return path.normalize(s.target).toLowerCase() === path.normalize(process.execPath).toLowerCase();
}

/* ---------------- 主入口（桌面唯一图标） ---------------- */

/** 这个 .lnk 是不是"主入口"：target 指向本程序，且**没有** --group */
function isMain(lnkPath) {
  const s = read(lnkPath);
  if (!s || !s.target) return false;
  if (/--group=/.test(s.args || '')) return false;
  return path.normalize(expandEnv(s.target)).toLowerCase()
    === path.normalize(process.execPath).toLowerCase();
}

function expandEnv(p) {
  return String(p || '').replace(/%([^%]+)%/g, (m, k) => process.env[k] || m);
}

/**
 * 写主入口。跟普通快捷方式的区别：
 *   - 参数里没有 --group（= 打开就是全部分区）
 *   - 同名文件只要不是"指向本程序且无参"的，就不覆盖，改用一个不冲突的名字
 *   - force=true 时不换名，直接就地覆盖。只给「已经确认是主入口、只是 target 过期」
 *     的修复用：exe 改名后 isMain 必然为 false（target 对不上），
 *     不 force 的话就会写出「Zero Desk-2.lnk」这种第二个图标。
 * 返回最终落到哪个路径。
 */
function writeMain(lnkPath, { iconPath, description, force = false } = {}) {
  const opts = {
    target: process.execPath,
    args: argsForMain(),
    cwd: cwdForLaunch(),
    description: description || 'Zero Desk · 全部软件',
    icon: iconPath || '',
    iconIndex: 0,
    appUserModelId: APP_ID
  };

  let out = lnkPath;
  if (!force && fs.existsSync(out) && !isMain(out)) {
    // 桌面上已经有一个同名、但不是我们建的东西：不抢，换个名字
    const dir = path.dirname(lnkPath);
    const base = path.basename(lnkPath, '.lnk');
    for (let i = 2; i < 100; i++) {
      const alt = path.join(dir, `${base}-${i}.lnk`);
      if (!fs.existsSync(alt) || isMain(alt)) { out = alt; break; }
    }
  }

  fs.mkdirSync(path.dirname(out), { recursive: true });
  const op = fs.existsSync(out) ? 'update' : 'create';
  const ok = shell.writeShortcutLink(out, op, opts);
  if (!ok) throw new Error(`写入主入口快捷方式失败（${op}）：` + out);
  return { path: out, info: read(out) };
}

/** 删除（默认进回收站，可撤销） */
async function remove(lnkPath, { permanent = false } = {}) {
  if (!fs.existsSync(lnkPath)) return false;
  if (permanent) { fs.unlinkSync(lnkPath); return true; }
  await shell.trashItem(lnkPath);
  return true;
}

function exists(lnkPath) {
  return !!lnkPath && fs.existsSync(lnkPath);
}

module.exports = {
  sanitizeName, argsForMain,
  read, isMain, writeMain, remove, exists, isOurs
};