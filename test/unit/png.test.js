// 纯 JS 的 PNG 编码器（src/png.js）：默认分区图标和 ICO 封装都靠它。
// 这里把编码结果拆开验证：签名、IHDR、每个块的 CRC、解压后的像素要和输入逐字节一致。
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');

const { encodePNG } = require('../../src/png');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 独立实现的 CRC32，用来交叉验证每个数据块
function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 把 PNG 拆成 [{ type, data }]，同时校验每个块的长度和 CRC */
function chunks(png) {
  assert.deepEqual(png.subarray(0, 8), SIG, 'PNG 签名不对');
  const out = [];
  let p = 8;
  while (p < png.length) {
    const len = png.readUInt32BE(p);
    const type = png.toString('ascii', p + 4, p + 8);
    const data = png.subarray(p + 8, p + 8 + len);
    assert.equal(data.length, len, `${type} 块被截断`);
    assert.equal(png.readUInt32BE(p + 8 + len), crc32(png.subarray(p + 4, p + 8 + len)), `${type} 块的 CRC 不对`);
    out.push({ type, data });
    p += 12 + len;
  }
  assert.equal(p, png.length, 'PNG 末尾有多余字节');
  return out;
}

/** 2×2 像素，每格一种颜色，故意带透明像素（alpha=0 和半透明） */
const sample = () => Buffer.from([
  255, 0, 0, 255,    0, 255, 0, 128,
  0, 0, 255, 0,      9, 8, 7, 60
]);

describe('encodePNG', () => {
  it('结构：IHDR → IDAT → IEND，三个块顺序固定、CRC 全部正确', () => {
    const types = chunks(encodePNG(2, 2, sample())).map((c) => c.type);
    assert.deepEqual(types, ['IHDR', 'IDAT', 'IEND']);
  });

  it('IHDR：宽高、8 位深、RGBA、不隔行', () => {
    const ihdr = chunks(encodePNG(2, 2, sample())).find((c) => c.type === 'IHDR').data;
    assert.equal(ihdr.length, 13);
    assert.equal(ihdr.readUInt32BE(0), 2);
    assert.equal(ihdr.readUInt32BE(4), 2);
    assert.equal(ihdr[8], 8);     // 位深
    assert.equal(ihdr[9], 6);     // 颜色类型：RGBA
    assert.equal(ihdr[10], 0);    // 压缩
    assert.equal(ihdr[11], 0);    // 滤波
    assert.equal(ihdr[12], 0);    // 不隔行
  });

  it('像素：解压后每行是"滤波字节 0 + 原始 RGBA"，与输入逐字节一致', () => {
    const rgba = sample();
    const idat = chunks(encodePNG(2, 2, rgba)).find((c) => c.type === 'IDAT').data;
    const raw = zlib.inflateSync(idat);
    assert.equal(raw.length, 2 * (2 * 4 + 1));
    assert.deepEqual([...raw], [0, ...rgba.subarray(0, 8), 0, ...rgba.subarray(8, 16)]);
  });

  it('非正方形（3×2）：行数、每行字节数都跟着宽高走', () => {
    const w = 3;
    const h = 2;
    const rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = i;
    const png = encodePNG(w, h, rgba);
    assert.equal(chunks(png).find((c) => c.type === 'IHDR').data.readUInt32BE(0), w);
    assert.equal(chunks(png).find((c) => c.type === 'IHDR').data.readUInt32BE(4), h);
    const raw = zlib.inflateSync(chunks(png).find((c) => c.type === 'IDAT').data);
    assert.equal(raw.length, h * (w * 4 + 1));
    for (let y = 0; y < h; y++) {
      assert.equal(raw[y * (w * 4 + 1)], 0);
      assert.deepEqual(raw.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1)), rgba.subarray(y * w * 4, (y + 1) * w * 4));
    }
  });

  it('1×1 最小图也是合法 PNG', () => {
    const png = encodePNG(1, 1, Buffer.from([1, 2, 3, 4]));
    const raw = zlib.inflateSync(chunks(png).find((c) => c.type === 'IDAT').data);
    assert.deepEqual([...raw], [0, 1, 2, 3, 4]);
  });

  it('不修改调用方传入的像素缓冲区', () => {
    const rgba = sample();
    const copy = Buffer.from(rgba);
    encodePNG(2, 2, rgba);
    assert.deepEqual(rgba, copy);
  });
});
