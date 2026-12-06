// 配置持久化（src/store.js）：默认值、旧配置补字段、读坏了怎么办、原子写。
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('../../src/store');

let dir = '';
let file = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-store-'));
  file = path.join(dir, 'config.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('init：读配置', () => {
  it('第一次运行（没有配置文件）→ 得到一套默认值，并落盘', () => {
    const cfg = store.init(dir);
    assert.equal(cfg.version, 2);
    assert.equal(cfg.inited, false);
    assert.deepEqual(cfg.groups, []);
    assert.equal(cfg.entryMode, 'single');
    assert.equal(cfg.closeToTray, false);
    assert.equal(cfg.cleanDesktopOnAdd, true);
    assert.equal(cfg.sandboxDisabled, false);
    assert.deepEqual(cfg.win, { width: 780, height: 540, x: null, y: null });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entryMode, 'single');
    assert.equal(store.getBrokenBackup(), '');
  });

  it('旧配置缺字段 → 用默认值补齐，不丢用户已有的内容', () => {
    fs.writeFileSync(file, JSON.stringify({
      groups: [{ id: 'g1', name: '工作' }, { id: 'g2', name: '游戏', apps: '不是数组' }],
      win: { width: 1000 },
      theme: 'dark'
    }));
    const cfg = store.init(dir);
    assert.equal(cfg.theme, 'dark');
    assert.deepEqual(cfg.win, { width: 1000, height: 540, x: null, y: null });
    assert.deepEqual(cfg.groups.map((g) => g.name), ['工作', '游戏']);
    assert.deepEqual(cfg.groups[0].apps, []);
    assert.deepEqual(cfg.groups[1].apps, []);
    assert.equal(cfg.material, 'solid');
  });

  it('回归：配置文件写坏了 → 先备份残骸，绝不拿空配置把它盖掉', () => {
    const broken = '{"groups": [{"id": "g1", "na';      // 被强杀时留下的半截 JSON
    fs.writeFileSync(file, broken);
    const cfg = store.init(dir);
    assert.deepEqual(cfg.groups, []);
    const backup = store.getBrokenBackup();
    assert.ok(backup, '应当记下备份位置');
    assert.ok(fs.existsSync(backup), '备份文件应当存在');
    assert.equal(fs.readFileSync(backup, 'utf8'), broken);
    assert.equal(fs.readFileSync(file, 'utf8'), broken, '原文件这一刻还不能被覆盖');
  });

  it('内容不是对象（比如只有一个数字）→ 按空配置处理', () => {
    fs.writeFileSync(file, '12345');
    const cfg = store.init(dir);
    assert.deepEqual(cfg.groups, []);
    assert.equal(cfg.entryMode, 'single');
  });
});

describe('save：原子写', () => {
  it('写入后不留临时文件，内容能被重新读回', () => {
    const cfg = store.init(dir);
    cfg.groups.push({ id: 'g1', name: '工作', apps: [] });
    store.save();
    assert.deepEqual(fs.readdirSync(dir), ['config.json']);
    assert.deepEqual(store.init(dir).groups.map((g) => g.id), ['g1']);
  });
});

describe('findGroup / newId', () => {
  it('按 id 找分区，找不到返回 null', () => {
    const cfg = store.init(dir);
    cfg.groups.push({ id: 'g1', name: '工作', apps: [] });
    assert.equal(store.findGroup('g1').name, '工作');
    assert.equal(store.findGroup('nope'), null);
  });

  it('newId 以 g 开头，连续生成的不重复', () => {
    store.init(dir);
    const ids = new Set();
    for (let i = 0; i < 200; i++) {
      const id = store.newId();
      assert.match(id, /^g[0-9a-z]+$/);
      ids.add(id);
    }
    assert.equal(ids.size, 200);
  });
});
