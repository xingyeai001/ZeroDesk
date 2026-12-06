// 导出备份（src/backup.js）：整份拷贝配置和快捷方式副本，附还原说明。
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const backup = require('../../src/backup');

let root = '';
let ud = '';
let dest = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-backup-'));
  ud = path.join(root, 'userdata');
  dest = path.join(root, 'dest');
  fs.mkdirSync(path.join(ud, 'shortcuts'), { recursive: true });
  fs.mkdirSync(path.join(ud, 'icons'), { recursive: true });
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(ud, 'config.json'), '{"groups":[],"marker":"config"}');
  fs.writeFileSync(path.join(ud, 'shortcuts', 'abc123.lnk'), 'LNK');
  fs.writeFileSync(path.join(ud, 'shortcuts', 'def456.url'), 'URL');
  fs.writeFileSync(path.join(ud, 'icons', 'group-x.ico'), 'ICO');   // 图标可重建，不备份
});

afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('exportBackup', () => {
  it('建一个带日期的备份目录，配置和快捷方式整份拷过去', () => {
    const r = backup.exportBackup(ud, dest);
    assert.equal(r.ok, true);
    assert.match(path.basename(r.path), /^ZeroDesk-备份-\d{8}-\d{4}$/);
    assert.equal(r.copied, 3);       // config + 2 个快捷方式
    assert.equal(fs.readFileSync(path.join(r.path, 'config.json'), 'utf8'),
      fs.readFileSync(path.join(ud, 'config.json'), 'utf8'));
    assert.deepEqual(fs.readdirSync(path.join(r.path, 'shortcuts')).sort(), ['abc123.lnk', 'def456.url']);
  });

  it('附一份能照着做的手动还原说明', () => {
    const r = backup.exportBackup(ud, dest);
    const txt = fs.readFileSync(path.join(r.path, '说明.txt'), 'utf8');
    assert.match(txt, /config\.json/);
    assert.match(txt, /shortcuts\//);
    assert.match(txt, /还原/);
  });

  it('图标这类可重建的衍生文件不进备份', () => {
    const r = backup.exportBackup(ud, dest);
    assert.equal(fs.existsSync(path.join(r.path, 'icons')), false);
  });

  it('配置目录是空的（没有 config、没有 shortcuts）也能导出，不会报错', () => {
    fs.rmSync(path.join(ud, 'config.json'));
    fs.rmSync(path.join(ud, 'shortcuts'), { recursive: true });
    const r = backup.exportBackup(ud, dest);
    assert.equal(r.ok, true);
    assert.equal(r.copied, 0);
    assert.equal(fs.existsSync(path.join(r.path, '说明.txt')), true);
  });

  it('保存位置不可写 → 明确失败，不抛异常', () => {
    const blocker = path.join(root, 'blocker');       // 用同名文件占住"保存位置"
    fs.writeFileSync(blocker, 'x');
    const r = backup.exportBackup(ud, blocker);
    assert.equal(r.ok, false);
    assert.match(r.msg, /导出失败/);
  });
});

describe('remember / lastPath', () => {
  it('只记住最近一次导出的位置，给"打开备份文件夹"用', () => {
    const r = backup.exportBackup(ud, dest);
    backup.remember(r.path);
    assert.equal(backup.lastPath(), r.path);
  });
});