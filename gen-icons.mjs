// 生成扩展图标 PNG（无第三方依赖，手写 PNG 编码 + 超采样抗锯齿）
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

/* ---------------- PNG 编码 ---------------- */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* ---------------- 几何 ---------------- */

function roundedRect(x, y, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hw = (x1 - x0) / 2;
  const hh = (y1 - y0) / 2;
  const dx = Math.abs(x - cx) - (hw - r);
  const dy = Math.abs(y - cy) - (hh - r);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(dx, dy), 0) - r;
}

function inTriangle(px, py, x1, y1, x2, y2, x3, y3) {
  const d1 = (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2);
  const d2 = (px - x3) * (y2 - y3) - (x2 - x3) * (py - y3);
  const d3 = (px - x1) * (y3 - y1) - (x3 - x1) * (py - y1);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/* ---------------- 绘制（128 坐标系） ---------------- */

const C1 = [109, 123, 255]; // 渐变起点
const C2 = [154, 107, 255]; // 渐变终点
const RED = [255, 77, 79];

// mode: 0 = 16px 极简, 1 = 32px 简单, 2 = 48px 以上完整
function shade(x, y, mode) {
  // 背景
  const bgD = roundedRect(x, y, 2, 2, 126, 126, 29);
  if (bgD > 1.2) return null;

  const t = Math.min(1, Math.max(0, (x / 128) * 0.55 + (y / 128) * 0.45));
  let col = [
    C1[0] + (C2[0] - C1[0]) * t,
    C1[1] + (C2[1] - C1[1]) * t,
    C1[2] + (C2[2] - C1[2]) * t,
  ];

  // 太阳（16px 太小不画）
  let onSun = false;
  if (mode >= 1) {
    const sunR = mode === 2 ? 9 : 11;
    const sunX = mode === 2 ? 40 : 41;
    const sunY = mode === 2 ? 40 : 41;
    onSun = Math.hypot(x - sunX, y - sunY) - sunR <= 0;
  }

  // 山
  let onMountain = false;
  if (mode === 2) {
    onMountain =
      inTriangle(x, y, 18, 92, 60, 46, 102, 92) ||
      inTriangle(x, y, 64, 92, 86, 64, 108, 92);
  } else if (mode === 1) {
    onMountain = inTriangle(x, y, 16, 92, 58, 38, 100, 92);
  } else {
    onMountain = inTriangle(x, y, 14, 92, 58, 32, 102, 92);
  }

  if (onSun || onMountain) col = [255, 255, 255];

  // 右下角通知红点（带白边）
  const dotR = mode === 2 ? 15 : mode === 1 ? 19 : 22;
  const dotX = 101;
  const dotY = 101;
  const rim = mode === 2 ? 4.5 : 6;
  const dDot = Math.hypot(x - dotX, y - dotY) - dotR;
  if (dDot <= 0) {
    col = RED;
  } else if (dDot <= rim) {
    col = [255, 255, 255];
  }

  // 背景边缘抗锯齿（超采样负责，这里只做整体 alpha）
  const a = bgD <= 0 ? 1 : 0;
  return [col[0], col[1], col[2], a];
}

function render(size) {
  const detail = size >= 48 ? 2 : size >= 32 ? 1 : 0;
  const SS = 4; // 超采样倍数
  const buf = Buffer.alloc(size * size * 4);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = ((px + (sx + 0.5) / SS) / size) * 128;
          const uy = ((py + (sy + 0.5) / SS) / size) * 128;
          const c = shade(ux, uy, detail);
          if (c) {
            r += c[0];
            g += c[1];
            b += c[2];
            a += c[3];
          }
        }
      }
      const n = SS * SS;
      const idx = (py * size + px) * 4;
      if (a > 0) {
        buf[idx] = Math.round(r / a);
        buf[idx + 1] = Math.round(g / a);
        buf[idx + 2] = Math.round(b / a);
        buf[idx + 3] = Math.round((a / n) * 255);
      } else {
        buf[idx + 3] = 0;
      }
    }
  }
  return encodePNG(size, size, buf);
}

const outDir = path.join(process.cwd(), 'icons');
fs.mkdirSync(outDir, { recursive: true });
for (const s of [16, 32, 48, 128]) {
  const png = render(s);
  fs.writeFileSync(path.join(outDir, `icon${s}.png`), png);
  console.log(`icon${s}.png  ${png.length} bytes`);
}
