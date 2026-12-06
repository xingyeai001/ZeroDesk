// 拖出落点判定（src/dragland.js）：松手之后，怎么确认文件真的落在了桌面上。
//
// 这里锁的是 2026-11-04 那次事故的修复：用户把条目拖出窗口松手在聊天窗口上，
// 老代码凭"光标在窗外"就把条目删了。现在的规矩是只认文件系统里的证据。
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { desktopDirs, snapshotDesktop, waitLandedOnDesktop } = require('../../src/dragland');

let root = '';
let desktopDir = '';
let savedPublic = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-dragland-'));
  desktopDir = path.join(root, 'desktop');
  fs.mkdirSync(desktopDir);
  // 公共桌面默认指向一个不存在的位置，用例需要时再单独造一个
  savedPublic = process.env.PUBLIC;
  process.env.PUBLIC = path.join(root, 'no-public');
});

afterEach(() => {
  if (savedPublic === undefined) delete process.env.PUBLIC;
  else process.env.PUBLIC = savedPublic;
  fs.rmSync(root, { recursive: true, force: true });
});

const write = (name, body, mtimeOffsetMs) => {
  const p = path.join(desktopDir, name);
  fs.writeFileSync(p, body);
  if (mtimeOffsetMs) {
    fs.utimesSync(p, new Date(Date.now() + mtimeOffsetMs), new Date(Date.now() + mtimeOffsetMs));
  }
  return p;
};

describe('desktopDirs：哪些目录算"桌面"', () => {
  it('公共桌面不存在时只有用户桌面', () => {
    assert.deepEqual(desktopDirs(desktopDir), [desktopDir]);
  });

  it('公共桌面存在时一并算上', () => {
    const pub = path.join(root, 'public');
    fs.mkdirSync(path.join(pub, 'Desktop'), { recursive: true });
    process.env.PUBLIC = pub;
    assert.deepEqual(desktopDirs(desktopDir), [desktopDir, path.join(pub, 'Desktop')]);
  });

  it('用户桌面取不到（空值）时不报错，只剩公共桌面', () => {
    const pub = path.join(root, 'public');
    fs.mkdirSync(path.join(pub, 'Desktop'), { recursive: true });
    process.env.PUBLIC = pub;
    assert.deepEqual(desktopDirs(''), [path.join(pub, 'Desktop')]);
  });
});

describe('snapshotDesktop：拖拽前先拍一张快照', () => {
  it('只记快捷方式，键是小写绝对路径，值是"大小|mtime"', () => {
    const p = write('GitHub Desktop.lnk', 'OLD');
    write('notes.txt', 'not a shortcut');
    const snap = snapshotDesktop(desktopDir);
    assert.equal(snap.size, 1);
    assert.equal(snap.get(p.toLowerCase()), '3|' + fs.statSync(p).mtimeMs);
  });

  it('目录不存在时得到空快照，不抛错', () => {
    assert.equal(snapshotDesktop(path.join(root, 'gone')).size, 0);
  });
});

describe('waitLandedOnDesktop：松手后到底落没落在桌面', () => {
  it('桌面上那条同名文件没变 → 没落地（拖到了别的程序）', async () => {
    write('GitHub Desktop.lnk', 'OLD');
    const before = snapshotDesktop(desktopDir);
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'GitHub Desktop.lnk', 300), false);
  });

  it('同名文件被重写（大小或时间变了）→ 落地', async () => {
    write('GitHub Desktop.lnk', 'OLD');
    const before = snapshotDesktop(desktopDir);
    write('GitHub Desktop.lnk', 'NEW', 5000);
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'GitHub Desktop.lnk'), true);
  });

  it('系统因重名改了名：「xxx (2).lnk」→ 落地', async () => {
    write('GitHub Desktop.lnk', 'OLD');
    const before = snapshotDesktop(desktopDir);
    write('GitHub Desktop (2).lnk', 'NEW2');
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'GitHub Desktop.lnk'), true);
  });

  it('系统因重名改了名：「xxx - 副本.lnk」→ 落地', async () => {
    write('GitHub Desktop.lnk', 'OLD');
    const before = snapshotDesktop(desktopDir);
    write('GitHub Desktop - 副本.lnk', 'NEW3');
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'GitHub Desktop.lnk'), true);
  });

  it('旁边多出一个无关的快捷方式 → 不算落地', async () => {
    write('GitHub Desktop.lnk', 'OLD');
    const before = snapshotDesktop(desktopDir);
    write('WeChat.lnk', 'W');
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'GitHub Desktop.lnk', 300), false);
  });

  it('名字只是前缀相同的另一个文件（A.lnk 对 A2.lnk）→ 不算落地', async () => {
    write('A.lnk', 'OLD');
    const before = snapshotDesktop(desktopDir);
    write('A2.lnk', 'X');
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'A.lnk', 300), false);
  });

  it('拖拽前桌面上没有这个名字，松手后出现了 → 落地', async () => {
    const before = snapshotDesktop(desktopDir);
    write('Steam.lnk', 'S');
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'Steam.lnk'), true);
  });

  it('连名字都说不出来 → 一律不认（安全优先）', async () => {
    assert.equal(await waitLandedOnDesktop(desktopDir, new Map(), ''), false);
  });

  it('拖到了公共桌面 → 也算落地', async () => {
    const pub = path.join(root, 'public');
    const pubDesktop = path.join(pub, 'Desktop');
    fs.mkdirSync(pubDesktop, { recursive: true });
    process.env.PUBLIC = pub;
    const before = snapshotDesktop(desktopDir);
    fs.writeFileSync(path.join(pubDesktop, 'Steam.lnk'), 'S');
    assert.equal(await waitLandedOnDesktop(desktopDir, before, 'Steam.lnk'), true);
  });
});
