// PE 图标资源解析（src/peicon.js）：从 exe / dll 的资源段里把内嵌图标拼成 .ico。
//
// 样本是在这里手工拼出来的最小 PE 文件：结构完全可控，256 尺寸、缺图标组、
// 文件被截断这些边界都能造。最后再用 node 自带的 node.exe 做一次真实文件验证。
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const peicon = require('../../src/peicon');

const SEC_OFF = 0x400;      // 资源节在文件里的位置
const SEC_RVA = 0x1000;
const SEC_SIZE = 0x4000;

/**
 * 拼一个带资源节的 PE 文件。
 * @param {object} opts
 * @param {Record<number, Buffer>} opts.iconData   RT_ICON：资源 id → 图标数据
 * @param {Array<[number, number, number]>} [opts.group]  RT_GROUP_ICON 的条目：[宽高, 位深, 图标 id]
 * @param {boolean} [opts.noIcons]                  不放 RT_ICON 目录
 * @param {boolean} [opts.noGroup]                  不放 RT_GROUP_ICON 目录
 */
function buildPe({ iconData = {}, group = [], noIcons = false, noGroup = false } = {}) {
  const buf = Buffer.alloc(SEC_OFF + SEC_SIZE);
  buf.write('MZ', 0, 'latin1');
  const peOff = 0x80;
  buf.writeUInt32LE(peOff, 0x3c);
  buf.write('PE\0\0', peOff, 'latin1');
  const coff = peOff + 4;
  const optSize = 224;
  const opt = coff + 20;
  buf.writeUInt16LE(0x14c, coff);              // i386
  buf.writeUInt16LE(1, coff + 2);              // 一个节
  buf.writeUInt16LE(optSize, coff + 16);
  buf.writeUInt16LE(0x10b, opt);               // PE32
  buf.writeUInt32LE(16, opt + 92);             // 数据目录个数
  const dd = opt + 96;
  buf.writeUInt32LE(SEC_RVA, dd + 16);         // 第 3 项：资源表
  buf.writeUInt32LE(SEC_SIZE, dd + 20);
  const sec = opt + optSize;
  buf.write('.rsrc', sec, 'latin1');
  buf.writeUInt32LE(SEC_SIZE, sec + 8);
  buf.writeUInt32LE(SEC_RVA, sec + 12);
  buf.writeUInt32LE(SEC_SIZE, sec + 16);
  buf.writeUInt32LE(SEC_OFF, sec + 20);

  const R = SEC_OFF;                           // 下面全是相对资源节开头的偏移
  const dir = (rel, entries) => {
    buf.writeUInt16LE(entries.length, R + rel + 14);
    entries.forEach(([id, child], i) => {
      const e = R + rel + 16 + i * 8;
      buf.writeUInt32LE(id, e);
      buf.writeUInt32LE(child, e + 4);
    });
  };
  const dataEntry = (rel, rva, bytes) => {
    buf.writeUInt32LE(rva, R + rel);
    buf.writeUInt32LE(bytes.length, R + rel + 4);
  };

  const iconIds = Object.keys(iconData).map(Number);
  const rootEntries = [];
  if (!noIcons) rootEntries.push([3, 0x30]);   // RT_ICON
  if (!noGroup) rootEntries.push([14, 0x60]);  // RT_GROUP_ICON
  dir(0x00, rootEntries);

  if (!noIcons) {
    dir(0x30, iconIds.map((id, i) => [id, 0x100 + i * 0x20]));       // 图标 id → 语言目录
    iconIds.forEach((id, i) => {
      dir(0x100 + i * 0x20, [[1033, 0x300 + i * 0x10]]);             // 语言 → 数据
      const bytes = iconData[id];
      dataEntry(0x300 + i * 0x10, SEC_RVA + 0x600 + i * 0x400, bytes);
      bytes.copy(buf, R + 0x600 + i * 0x400);
    });
  }

  if (!noGroup) {
    dir(0x60, [[101, 0x200]]);
    dir(0x200, [[1033, 0x340]]);
    // GRPICONDIR：保留 2 + 类型 2 + 数量 2，之后每条 14 字节
    const grp = Buffer.alloc(6 + group.length * 14);
    grp.writeUInt16LE(1, 2);
    grp.writeUInt16LE(group.length, 4);
    group.forEach(([size, bitCount, id], i) => {
      const p = 6 + i * 14;
      grp[p] = size >= 256 ? 0 : size;
      grp[p + 1] = size >= 256 ? 0 : size;
      grp.writeUInt16LE(1, p + 4);
      grp.writeUInt16LE(bitCount, p + 6);
      grp.writeUInt32LE(iconData[id] ? iconData[id].length : 0, p + 8);
      grp.writeUInt16LE(id, p + 12);
    });
    dataEntry(0x340, SEC_RVA + 0x400, grp);
    grp.copy(buf, R + 0x400);
  }
  return buf;
}

const fakeIcon = (size, fill) => Buffer.alloc(64 + size, fill);

let dir = '';
const tmpFile = (name, bytes) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
};

/** 拆开 peicon 拼出来的 .ico：返回 { w, h, planes, bitCount, data }（目录项从第 6 字节开始） */
function readSingleIco(ico) {
  assert.equal(ico.readUInt16LE(2), 1, '类型应为图标');
  assert.equal(ico.readUInt16LE(4), 1, '应该只有一个条目');
  assert.equal(ico.readUInt32LE(6 + 12), 22, '数据应从第 22 字节开始');
  const size = ico.readUInt32LE(6 + 8);
  return {
    w: ico[6] === 0 ? 256 : ico[6],
    h: ico[7] === 0 ? 256 : ico[7],
    planes: ico.readUInt16LE(6 + 4),
    bitCount: ico.readUInt16LE(6 + 6),
    data: ico.subarray(22),
    size
  };
}

describe('extractIcoBuffer：从 PE 资源段里取图标', () => {
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-peicon-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const twoIcons = {
    iconData: { 1: fakeIcon(16, 0x11), 2: fakeIcon(48, 0x22) },
    group: [[16, 32, 1], [48, 32, 2]]
  };

  it('挑不超过上限的最大一张，输出是标准的单图 .ico', () => {
    const f = tmpFile('two.exe', buildPe(twoIcons));
    const ico = readSingleIco(peicon.extractIcoBuffer(f));
    assert.equal(ico.w, 48);
    assert.equal(ico.h, 48);
    assert.equal(ico.planes, 1);
    assert.equal(ico.bitCount, 32);
    assert.deepEqual([...ico.data], [...twoIcons.iconData[2]]);
    assert.equal(ico.size, ico.data.length);
  });

  it('上限调小（20）就改挑 16 的那张', () => {
    const f = tmpFile('two.exe', buildPe(twoIcons));
    assert.equal(readSingleIco(peicon.extractIcoBuffer(f, 20)).w, 16);
  });

  it('宽高字节为 0 表示 256：原样输出，条目里也写 0', () => {
    const f = tmpFile('big.exe', buildPe({
      iconData: { 1: fakeIcon(256, 0x33) },
      group: [[256, 32, 1]]
    }));
    assert.equal(readSingleIco(peicon.extractIcoBuffer(f)).w, 256);
    const raw = peicon.extractIcoBuffer(f);
    assert.equal(raw[6], 0);
    assert.equal(raw[7], 0);
  });

  it('所有图标都比上限大：退而取最大的那张，不返回空', () => {
    const f = tmpFile('big.exe', buildPe({
      iconData: { 1: fakeIcon(256, 0x33) },
      group: [[256, 32, 1]]
    }));
    assert.ok(peicon.extractIcoBuffer(f, 48));
  });

  it('图标组引用了一个不存在的图标 id：跳过它，用剩下有效的', () => {
    const f = tmpFile('dangling.exe', buildPe({
      iconData: { 7: fakeIcon(32, 0x44) },
      group: [[48, 32, 99], [32, 32, 7]]
    }));
    assert.deepEqual([...readSingleIco(peicon.extractIcoBuffer(f)).data], [...fakeIcon(32, 0x44)]);
  });

  it('图标组里的图标一个都不存在 → 取不到', () => {
    const f = tmpFile('dangling.exe', buildPe({ iconData: {}, group: [[32, 32, 99]] }));
    assert.equal(peicon.extractIcoBuffer(f), null);
  });

  it('没有图标组（只有散的图标）→ 取不到', () => {
    const f = tmpFile('nogroup.exe', buildPe({ ...twoIcons, noGroup: true }));
    assert.equal(peicon.extractIcoBuffer(f), null);
  });

  it('没有图标、只有图标组 → 取不到', () => {
    const f = tmpFile('noicons.exe', buildPe({ group: [[32, 32, 1]], noIcons: true }));
    assert.equal(peicon.extractIcoBuffer(f), null);
  });

  it('不是 PE：没有 MZ 头 / 没有 PE 签名 → 取不到', () => {
    const text = tmpFile('plain.bin', Buffer.from('hello world, definitely not a program'));
    assert.equal(peicon.extractIcoBuffer(text), null);

    // 有 MZ 头，但 e_lfanew 指向的位置没有 PE 签名
    const mzOnly = Buffer.alloc(0x400, 0x41);
    mzOnly.write('MZ', 0, 'latin1');
    assert.equal(peicon.extractIcoBuffer(tmpFile('mz-only.bin', mzOnly)), null);
  });

  it('文件被截断（资源节不完整）→ 取不到，不抛异常', () => {
    const whole = buildPe(twoIcons);
    assert.equal(peicon.extractIcoBuffer(tmpFile('cut.exe', whole.subarray(0, SEC_OFF + 0x80))), null);
    assert.equal(peicon.extractIcoBuffer(tmpFile('tiny.exe', whole.subarray(0, 0x30))), null);
  });

  it('空文件、不存在的文件 → 取不到', () => {
    assert.equal(peicon.extractIcoBuffer(tmpFile('empty.exe', Buffer.alloc(0))), null);
    assert.equal(peicon.extractIcoBuffer(path.join(dir, 'missing.exe')), null);
  });

  it('hasIconResource 与 extractIcoBuffer 结论一致', () => {
    assert.equal(peicon.hasIconResource(tmpFile('two.exe', buildPe(twoIcons))), true);
    assert.equal(peicon.hasIconResource(tmpFile('nogroup.exe', buildPe({ ...twoIcons, noGroup: true }))), false);
  });
});

describe('真实文件验证', () => {
  it('node 自带的 node.exe 能抠出图标', { skip: process.platform !== 'win32' }, () => {
    const ico = peicon.extractIcoBuffer(process.execPath);
    assert.ok(ico, 'node.exe 里应该有图标');
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), 1);
    assert.ok(ico.length > 100);
    assert.equal(ico.readUInt32LE(6 + 8), ico.length - 22);
  });
});
