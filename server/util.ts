/** 读图片头拿真实尺寸（PNG / GIF / WEBP / JPEG） */
export function imageDimensions(buf: Buffer | null | undefined): { width: number; height: number } | null {
  if (!buf || buf.length < 26) return null;
  try {
    if (buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.toString('latin1', 0, 3) === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
      const fmt = buf.toString('latin1', 12, 16);
      if (fmt === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
      if (fmt === 'VP8 ' && buf.length > 30) return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (fmt === 'VP8L' && buf.length > 25) {
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        if (len < 2) break;
        i += 2 + len;
      }
    }
  } catch { /* 损坏的头 */ }
  return null;
}

export function sniffMime(buf: Buffer): string {
  if (buf.length >= 12) {
    if (buf.readUInt32BE(0) === 0x89504e47) return 'image/png';
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.toString('latin1', 0, 3) === 'GIF') return 'image/gif';
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  return 'image/png';
}

export function extFromMime(type: string): string {
  const t = type.toLowerCase();
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg';
  if (t.includes('webp')) return 'webp';
  if (t.includes('gif')) return 'gif';
  return 'png';
}

export const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

const COMMON_RATIOS: [number, number][] = [[1, 1], [3, 4], [4, 3], [16, 9], [9, 16], [3, 2], [2, 3], [21, 9], [9, 21], [4, 5], [5, 4], [2, 1], [1, 2]];

export function ratioLabel(w?: number, h?: number): string {
  if (!w || !h) return '';
  const r = w / h;
  for (const [a, b] of COMMON_RATIOS) {
    if (Math.abs(r - a / b) / (a / b) < 0.03) return `${a}:${b}`;
  }
  const g = gcd(w, h);
  return `${w / g}:${h / g}`;
}

export function ratioOfName(name: string): string {
  const m = /_(\d{2,5})x(\d{2,5})_/.exec(name);
  return m ? ratioLabel(Number(m[1]), Number(m[2])) : '';
}

/** 1152x864 → 4*3 */
export function ratioSize(size: string): string {
  const m = /^(\d+)\s*[xX*×]\s*(\d+)$/.exec(String(size || '').trim());
  if (!m) return '';
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!w || !h) return '';
  const g = gcd(w, h);
  return `${w / g}*${h / g}`;
}

export function timeStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function dataUrlToBuffer(dataUrl: string): { buf: Buffer; type: string } {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error('图片 dataURL 格式不正确');
  const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
  return { buf, type: m[1] || sniffMime(buf) };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 密钥里常混入破折号 / 零宽字符，统一成 ASCII */
export function cleanKey(key: string): string {
  return String(key || '').replace(/[\u2010-\u2015\u2212\uff0d]/g, '-').replace(/[^\x21-\x7e]/g, '');
}
