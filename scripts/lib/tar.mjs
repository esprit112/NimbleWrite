// Minimal POSIX tar (ustar + pax long names), so the Linux package can be built on Windows with exact Unix modes:
// Windows file systems have no executable bit, and the launcher, installer and node binary need 0755.
import { gunzipSync, gzipSync } from 'node:zlib';

const BLOCK = 512;

function octal(n, width) {
  return `${n.toString(8).padStart(width - 1, '0')}\0`;
}

function header({ name, prefix = '', size, mode, mtime, type }) {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii'); // uid
  h.write(octal(0, 8), 116, 8, 'ascii'); // gid
  h.write(octal(size, 12), 124, 12, 'ascii');
  h.write(octal(mtime, 12), 136, 12, 'ascii');
  h.fill(' ', 148, 156); // checksum is computed with this field as spaces
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write('root', 265, 32, 'ascii');
  h.write('root', 297, 32, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return h;
}

const pad = (n) => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK);

/** Splits a path into ustar's prefix + name fields, or returns null when it needs a pax header. */
function ustarName(p) {
  if (Buffer.byteLength(p) <= 100) return { name: p, prefix: '' };
  for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) {
    const prefix = p.slice(0, i);
    const name = p.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100 && name) return { name, prefix };
  }
  return null;
}

function paxRecord(key, value) {
  // Each record is "<length> <key>=<value>\n", where <length> counts its own digits too.
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body);
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return `${len}${body}`;
}

/**
 * Builds a .tar.gz. Entries: { path, data?: Buffer, mode, dir?: boolean }. Owner is root:root (uid 0) like other
 * release tarballs; extracting as a normal user gives the files to that user. mtime is the same for every entry, so
 * the archive is reproducible.
 */
export function createTarGz(entries, mtime) {
  const out = [];
  for (const e of entries) {
    const p = e.dir ? `${e.path.replace(/\/+$/, '')}/` : e.path;
    const size = e.dir ? 0 : e.data.length;
    let fields = ustarName(p);
    if (!fields) {
      const pax = Buffer.from(paxRecord('path', p), 'utf8');
      out.push(header({ name: 'PaxHeader', size: pax.length, mode: 0o644, mtime, type: 'x' }), pax, pad(pax.length));
      fields = { name: p.slice(-100), prefix: '' };
    }
    out.push(header({ ...fields, size, mode: e.mode, mtime, type: e.dir ? '5' : '0' }));
    if (!e.dir) out.push(e.data, pad(size));
  }
  out.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(out), { level: 9 });
}

function str(buf, start, len) {
  const s = buf.subarray(start, start + len);
  const end = s.indexOf(0);
  return s.subarray(0, end < 0 ? s.length : end).toString('utf8');
}

/** Reads a .tar.gz into [{ path, mode, type: 'file' | 'dir' | 'symlink' | 'other', data, linkname }]. */
export function readTarGz(gz) {
  const buf = gunzipSync(gz);
  const entries = [];
  let off = 0;
  let longName = null;
  while (off + BLOCK <= buf.length) {
    const h = buf.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(str(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const data = buf.subarray(off + BLOCK, off + BLOCK + size);
    off += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === 'x' || type === 'g' || type === 'L') {
      if (type === 'L') longName = str(data, 0, data.length);
      if (type === 'x') {
        for (const m of data.toString('utf8').matchAll(/\d+ path=([^\n]*)\n/g)) longName = m[1];
      }
      continue;
    }
    const prefix = str(h, 345, 155);
    const p = longName ?? (prefix ? `${prefix}/${str(h, 0, 100)}` : str(h, 0, 100));
    longName = null;
    entries.push({
      path: p,
      mode: parseInt(str(h, 100, 8).trim() || '0', 8),
      type: type === '0' ? 'file' : type === '5' ? 'dir' : type === '2' ? 'symlink' : 'other',
      linkname: str(h, 157, 100),
      data,
    });
  }
  return entries;
}
