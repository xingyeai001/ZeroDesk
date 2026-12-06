// 两组流程的集成测试：拖出窗口的各种结局、加完软件后的桌面清理。
//
// 启动一个不带窗口的开发版 Electron 跑 test/electron/_flow.js，再把结果读回来逐条断言。
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const electronExe = require('electron');
const childScript = path.join(__dirname, '_flow.js');

function runChild() {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zd-flow-out-')), 'result.json');
  const env = { ...process.env, ZD_OUT: out };
  delete env.ELECTRON_RUN_AS_NODE;           // 带着它 Electron 会退化成纯 node，原生 API 就没了
  const r = spawnSync(electronExe, [childScript], { env, timeout: 90000, encoding: 'utf8' });
  let result = null;
  try { result = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) { /* 下面统一报错 */ }
  const detail = [
    `退出码 ${r.status}`,
    r.stderr && `stderr:\n${r.stderr.slice(0, 1500)}`,
    r.error && `启动失败：${r.error.message}`
  ].filter(Boolean).join('\n');
  try { fs.rmSync(path.dirname(out), { recursive: true, force: true }); } catch (e) { /* 留着也无妨 */ }
  return { result, detail };
}

const first = runChild();

describe('拖出窗口与桌面清理（在 Electron 主进程里跑）', { skip: process.platform !== 'win32' }, () => {
  if (Array.isArray(first.result)) {
    for (const c of first.result) {
      it(c.name, () => { assert.equal(c.ok, true, c.msg || '失败'); });
    }
    it('检查项数量符合预期（脚本里的检查一条没少跑）', () => {
      assert.equal(first.result.length, 7);
    });
  } else {
    it('Electron 子进程返回了检查结果', () => {
      assert.fail(`没有拿到结果。${first.detail}\n${JSON.stringify(first.result)}`);
    });
  }
});
