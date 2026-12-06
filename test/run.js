// 跑测试的统一入口：npm test
//
// 两层，都是 node:test 文件：
//   test/unit/      纯逻辑，普通 node 直接跑
//   test/electron/  需要 Electron 的（.lnk 读写、整个应用的 IPC 链路）：由测试启动开发版 electron.exe
// 自己列出文件交给 node --test，不依赖各版本 Node 默认的文件匹配规则
// （build/ 下有 test-*.js 一类的工具脚本，交给默认规则会被误当成测试跑起来）。
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const filesIn = (dir, suffix) => (fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((f) => f.endsWith(suffix) && !f.startsWith('_')).sort().map((f) => path.join(dir, f))
  : []);

const unit = filesIn(path.join(__dirname, 'unit'), '.test.js');
// CI 里只跑单元测试：Electron 集成测试要起带界面的进程，在无桌面的构建环境里不可靠
const electron = process.env.ZD_TEST_TIER === 'unit'
  ? []
  : filesIn(path.join(__dirname, 'electron'), '.test.js');
if (!unit.length) {
  console.error('test/unit/ 下没有测试文件');
  process.exit(1);
}

const r = spawnSync(process.execPath, ['--test', ...unit, ...electron], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
