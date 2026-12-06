// 跑测试的统一入口：npm test
//
// 自己列出测试文件交给 node --test，不依赖各版本 Node 默认的文件匹配规则
// （build/ 下有 test-*.js 一类的工具脚本，交给默认规则会被误当成测试跑起来）。
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const filesIn = (dir, suffix) => (fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((f) => f.endsWith(suffix)).sort().map((f) => path.join(dir, f))
  : []);

const unit = filesIn(path.join(__dirname, 'unit'), '.test.js');
if (!unit.length) {
  console.error('test/unit/ 下没有测试文件');
  process.exit(1);
}

const r = spawnSync(process.execPath, ['--test', ...unit], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
