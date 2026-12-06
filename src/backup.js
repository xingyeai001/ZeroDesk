// 导出备份：把配置和所有快捷方式副本整份拷到一个目录里。
//
// 只做拷贝，不改本机的任何状态；也不做"一键还原"——还原是改数据的事，
// 交给用户手动做，备份目录里附一份说明。shortcuts/ 里可能就有用户那份
// 快捷方式的最后一份，所以不做任何取舍，整份带走。

const fs = require('fs');
const path = require('path');

let lastExport = '';

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

const README = (time) => `Zero Desk 备份
导出时间：${time}

包含：
  config.json   分区、软件、设置
  shortcuts/    每个快捷方式的一份副本（文件名是内部编号，不是软件名）

怎么手动还原（先关掉 Zero Desk）：
  1. config.json 放回 %APPDATA%\\desktop-launcher\\
  2. shortcuts/ 里的文件放回 %APPDATA%\\desktop-launcher\\shortcuts\\
  3. 启动 Zero Desk，分区和软件就回来了
  图标、桌面入口会按配置重新生成，不需要备份。
`;

/**
 * @param {string} userDataDir 配置目录（里面应有 config.json 和 shortcuts/）
 * @param {string} destParent  用户选定的保存位置，备份目录建在它下面
 * @returns {{ok:boolean, path?:string, copied?:number, msg?:string}}
 */
function exportBackup(userDataDir, destParent) {
  try {
    const out = path.join(destParent, `ZeroDesk-备份-${stamp()}`);
    fs.mkdirSync(out, { recursive: true });

    let copied = 0;
    const cfg = path.join(userDataDir, 'config.json');
    if (fs.existsSync(cfg)) {
      fs.copyFileSync(cfg, path.join(out, 'config.json'));
      copied++;
    }

    const shDir = path.join(userDataDir, 'shortcuts');
    if (fs.existsSync(shDir)) {
      const outSh = path.join(out, 'shortcuts');
      fs.mkdirSync(outSh, { recursive: true });
      for (const f of fs.readdirSync(shDir)) {
        const src = path.join(shDir, f);
        try {
          if (fs.statSync(src).isFile()) {
            fs.copyFileSync(src, path.join(outSh, f));
            copied++;
          }
        } catch (e) {
          // 个别文件读不到就跳过：不能因为一个坏文件让整次导出失败
        }
      }
    }

    fs.writeFileSync(path.join(out, '说明.txt'), README(new Date().toLocaleString()), 'utf8');
    return { ok: true, path: out, copied };
  } catch (e) {
    return { ok: false, msg: '导出失败：' + e.message };
  }
}

/** 记下最近一次导出到哪，供"打开备份文件夹"用（不对外暴露任意路径） */
function remember(p) { lastExport = p; }
function lastPath() { return lastExport; }

module.exports = { exportBackup, remember, lastPath };