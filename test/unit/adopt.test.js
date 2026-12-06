// 收编（src/adopt.js）：快捷方式怎么存副本、什么时候算失败、加完软件后哪些桌面原件能收走。
//
// 只用 .url 当快捷方式样本：它是纯文本，不依赖 Electron 的 shell API 就能造、能比。
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const adopt = require('../../src/adopt');

let root = '';      // 每个用例一套全新的临时目录
let desktopDir = '';
let userDataDir = '';
let fallbackDir = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-adopt-'));
  desktopDir = path.join(root, 'desktop');
  userDataDir = path.join(root, 'userdata');
  fallbackDir = path.join(root, 'fallback');
  fs.mkdirSync(desktopDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const urlFile = (file, url) => {
  fs.writeFileSync(file, `[InternetShortcut]\r\nURL=${url}\r\n`);
  return file;
};
const urlOf = (file) => /^URL=(.+)$/m.exec(fs.readFileSync(file, 'utf8'))[1].trim();

describe('init / status：收纳目录建得出来吗', () => {
  it('正常 → ok，副本目录在配置目录下', () => {
    adopt.init(userDataDir, fallbackDir);
    assert.equal(adopt.status(), 'ok');
    assert.equal(adopt.getAdoptDir(), path.join(userDataDir, 'shortcuts'));
  });

  it('配置目录下的 shortcuts 被一个同名文件占住 → 退到临时目录，status = temp', () => {
    fs.writeFileSync(path.join(userDataDir, 'shortcuts'), '占位');
    adopt.init(userDataDir, fallbackDir);
    assert.equal(adopt.status(), 'temp');
    assert.equal(adopt.getAdoptDir(), fallbackDir);
  });

  it('连临时目录也建不出来 → status = none', () => {
    fs.writeFileSync(path.join(userDataDir, 'shortcuts'), '占位');
    fs.writeFileSync(fallbackDir, '占位');
    adopt.init(userDataDir, fallbackDir);
    assert.equal(adopt.status(), 'none');
    assert.equal(adopt.getAdoptDir(), '');
  });

  it('目录恢复可写后再 init，状态跟着回来', () => {
    fs.writeFileSync(path.join(userDataDir, 'shortcuts'), '占位');
    adopt.init(userDataDir, fallbackDir);
    fs.unlinkSync(path.join(userDataDir, 'shortcuts'));
    adopt.init(userDataDir, fallbackDir);
    assert.equal(adopt.status(), 'ok');
  });
});

describe('isDegraded：收编到底成没成', () => {
  const inside = (name) => path.join(adopt.getAdoptDir(), name);

  beforeEach(() => adopt.init(userDataDir, fallbackDir));

  it('exe 本来就不复制 → 不算失败', () => {
    assert.equal(adopt.isDegraded('C:\\Apps\\Foo.exe', 'C:\\Apps\\Foo.exe'), false);
  });

  it('快捷方式有了自己的副本 → 成功', () => {
    assert.equal(adopt.isDegraded('C:\\Desktop\\Foo.lnk', inside('abc.lnk')), false);
  });

  it('快捷方式没有副本、条目直接指向原文件 → 失败', () => {
    assert.equal(adopt.isDegraded('C:\\Desktop\\Foo.lnk', 'C:\\Desktop\\Foo.lnk'), true);
  });

  it('从收纳目录自己拖回去的，路径没变也不算失败', () => {
    assert.equal(adopt.isDegraded(inside('abc.lnk'), inside('abc.lnk')), false);
  });
});

describe('adopt：存副本', () => {
  beforeEach(() => adopt.init(userDataDir, fallbackDir));

  it('exe 原样返回，不复制', () => {
    const exe = path.join(desktopDir, 'App.exe');
    fs.writeFileSync(exe, 'MZ');
    assert.equal(adopt.adopt(exe), exe);
    assert.deepEqual(fs.readdirSync(adopt.getAdoptDir()), []);
  });

  it('快捷方式复制进收纳目录；同一个源再拖一次还是同一份，不多出文件', () => {
    const src = urlFile(path.join(desktopDir, 'A.url'), 'https://a.example');
    const d1 = adopt.adopt(src);
    assert.equal(path.dirname(d1), adopt.getAdoptDir());
    assert.equal(urlOf(d1), 'https://a.example');
    assert.equal(adopt.adopt(src), d1);
    assert.equal(fs.readdirSync(adopt.getAdoptDir()).length, 1);
  });

  it('同一个路径换了内容：另存 -1，绝不覆盖已有副本', () => {
    const src = urlFile(path.join(desktopDir, 'A.url'), 'https://a.example');
    const d1 = adopt.adopt(src);
    urlFile(src, 'https://b.example');
    const d2 = adopt.adopt(src);
    assert.notEqual(d2, d1);
    assert.equal(path.basename(d2), path.basename(d1, '.url') + '-1.url');
    assert.equal(urlOf(d1), 'https://a.example');      // 旧副本原封不动
    assert.equal(urlOf(d2), 'https://b.example');
  });

  it('源文件读不了（这里用一个叫 .lnk 的目录模拟）→ 退化为原路径，并判定为收编失败', () => {
    const broken = path.join(desktopDir, 'broken.lnk');
    fs.mkdirSync(broken);
    const stored = adopt.adopt(broken);
    assert.equal(stored, broken);
    assert.equal(adopt.isDegraded(broken, stored), true);
    assert.deepEqual(fs.readdirSync(adopt.getAdoptDir()), []);
  });

  it('收纳目录完全不可用 → 快捷方式也只能退化为原路径', () => {
    // 这个用例要的正是"建不出来"，所以另起一个被锁住的配置目录，不用 beforeEach 已经建好的那个
    const locked = path.join(root, 'locked');
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'shortcuts'), '占位');
    fs.writeFileSync(fallbackDir, '占位');
    adopt.init(locked, fallbackDir);
    const src = urlFile(path.join(desktopDir, 'A.url'), 'https://a.example');
    assert.equal(adopt.adopt(src), src);
    assert.equal(adopt.isDegraded(src, src), true);
  });
});

describe('cleanableSources：加完软件后，哪些桌面原件可以收走', () => {
  // 桌面上四样东西：收编成功的快捷方式、收编失败的"快捷方式"、裸 exe、不在桌面上的快捷方式
  let good;
  let bad;
  let exe;
  let elsewhere;
  let storedGood;
  let storedBad;

  beforeEach(() => {
    adopt.init(userDataDir, fallbackDir);
    good = urlFile(path.join(desktopDir, 'Good.url'), 'https://good.example');
    exe = path.join(desktopDir, 'App.exe');
    fs.writeFileSync(exe, 'MZ');
    fs.mkdirSync(path.join(root, 'elsewhere'));
    elsewhere = urlFile(path.join(root, 'elsewhere', 'Other.url'), 'https://other.example');
    bad = path.join(desktopDir, 'Bad.lnk');          // 目录冒充：adopt 读不了它
    fs.mkdirSync(bad);

    storedGood = adopt.adopt(good);                  // 成功：得到副本
    storedBad = adopt.adopt(bad);                    // 失败：退化成原路径
  });

  // 主进程的 isRegisteredPath：条目登记之后，哪些路径正被条目直接指着
  const registered = (p) => p === storedGood || p === storedBad;

  it('回归：收编失败的那份正被条目直接引用，不能收走', () => {
    const list = adopt.cleanableSources([good, bad], { desktopDir, isReferenced: registered });
    assert.deepEqual(list, [good]);
  });

  it('以前的行为（不看引用关系）会把失败的也收走 —— 所以这道判断不能省', () => {
    const list = adopt.cleanableSources([good, bad], { desktopDir });
    assert.deepEqual(list, [good, bad]);
  });

  it('裸 exe、不在桌面上的快捷方式、不存在的路径、空值都不收', () => {
    const missing = path.join(desktopDir, 'Gone.lnk');
    const list = adopt.cleanableSources([good, exe, elsewhere, missing, '', null], {
      desktopDir, isReferenced: registered
    });
    assert.deepEqual(list, [good]);
  });
});

describe('restoreToDesktop：把副本放回桌面', () => {
  const origName = 'Orig.url';
  let copy;

  beforeEach(() => {
    adopt.init(userDataDir, fallbackDir);
    fs.mkdirSync(path.join(root, 'source'));
    copy = adopt.adopt(urlFile(path.join(root, 'source', origName), 'https://orig.example'));
  });

  it('按原件名字放回桌面', () => {
    const r = adopt.restoreToDesktop({ path: copy, orig: path.join(root, 'source', origName) }, desktopDir);
    assert.equal(r.ok, true);
    assert.equal(r.name, origName);
    assert.equal(urlOf(path.join(desktopDir, origName)), 'https://orig.example');
  });

  it('桌面上已经有一模一样的 → 不重复写，报 existed', () => {
    const a = { path: copy, orig: path.join(root, 'source', origName) };
    adopt.restoreToDesktop(a, desktopDir);
    const r = adopt.restoreToDesktop(a, desktopDir);
    assert.equal(r.existed, true);
    assert.equal(fs.readdirSync(desktopDir).length, 1);
  });

  it('桌面上有同名但内容不同的 → 另存 (2)，绝不覆盖', () => {
    urlFile(path.join(desktopDir, origName), 'https://someone-else.example');
    const r = adopt.restoreToDesktop({ path: copy, orig: path.join(root, 'source', origName) }, desktopDir);
    assert.equal(r.ok, true);
    assert.equal(r.name, 'Orig (2).url');
    assert.equal(urlOf(path.join(desktopDir, origName)), 'https://someone-else.example');
  });

  it('exe 条目没有快捷方式可还', () => {
    const r = adopt.restoreToDesktop({ path: path.join(desktopDir, 'App.exe') }, desktopDir);
    assert.equal(r.ok, false);
  });

  it('副本已经没了 → 失败，不在桌面上凭空造文件', () => {
    fs.unlinkSync(copy);
    const r = adopt.restoreToDesktop({ path: copy, orig: path.join(root, 'source', origName) }, desktopDir);
    assert.equal(r.ok, false);
    assert.deepEqual(fs.readdirSync(desktopDir), []);
  });
});
