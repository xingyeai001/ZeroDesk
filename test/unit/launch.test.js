// 启动模块（src/launch.js）里不依赖 Electron 的部分：.url 解析、商店应用 ID 识别、文件已不存在时的处理。
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const launch = require('../../src/launch');

let dir = '';

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-launch-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('urlOfFile：从 .url 文件里取出网址', () => {
  it('UTF-8 编码', () => {
    const p = path.join(dir, 'a.url');
    fs.writeFileSync(p, '[InternetShortcut]\r\nURL=steam://rungameid/570\r\n');
    assert.equal(launch.urlOfFile(p), 'steam://rungameid/570');
  });

  it('UTF-16 编码', () => {
    const p = path.join(dir, 'b.url');
    fs.writeFileSync(p, '[InternetShortcut]\r\nURL=https://example.com/a b\r\n', 'utf16le');
    assert.equal(launch.urlOfFile(p), 'https://example.com/a b');
  });

  it('没有 URL 字段 / 文件读不了 → 空串', () => {
    const p = path.join(dir, 'c.url');
    fs.writeFileSync(p, '[InternetShortcut]\r\n');
    assert.equal(launch.urlOfFile(p), '');
    assert.equal(launch.urlOfFile(path.join(dir, 'missing.url')), '');
  });
});

describe('aumidOfLnk：从商店应用的 .lnk 里认出"包名!应用ID"', () => {
  const fakeLnk = (text) => {
    const p = path.join(dir, 'uwp.lnk');
    fs.writeFileSync(p, Buffer.concat([Buffer.alloc(0x4c, 0), Buffer.from(text, 'utf16le')]));
    return p;
  };

  it('带应用 ID 的', () => {
    const p = fakeLnk('xxxx 4651ED44255E.47979655102CE_k6txddmbb6c52!App yyyy');
    assert.equal(launch.aumidOfLnk(p), '4651ED44255E.47979655102CE_k6txddmbb6c52!App');
  });

  it('只写了包名 → 应用 ID 默认是 App', () => {
    const p = fakeLnk('xxxx 4651ED44255E.47979655102CE_k6txddmbb6c52 yyyy');
    assert.equal(launch.aumidOfLnk(p), '4651ED44255E.47979655102CE_k6txddmbb6c52!App');
  });

  it('不是商店应用 → 空串', () => {
    const p = fakeLnk('C:\\Program Files\\App\\app.exe');
    assert.equal(launch.aumidOfLnk(p), '');
    assert.equal(launch.aumidOfLnk(path.join(dir, 'missing.lnk')), '');
  });
});

describe('open：还没轮到 Electron 之前就能判定的失败', () => {
  it('路径为空', async () => {
    assert.equal((await launch.open('')).ok, false);
  });

  it('文件已经不在了 → 标记为 missing（"软件没了"，不是"启动失败"）', async () => {
    const r = await launch.open(path.join(dir, 'gone.exe'));
    assert.equal(r.ok, false);
    assert.equal(r.missing, true);
  });
  // 其余分支最后都会兜底到"用 cmd 模拟双击"，在普通 node 下会真的去打开文件，
  // 所以不在这里测；真正启动软件的链路靠手动验证。
});
