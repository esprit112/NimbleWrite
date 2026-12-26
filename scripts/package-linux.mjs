// Builds the Linux package:  npm run package:linux  ->  build/linux/NimbleWrite-<version>-linux-x64.tar.gz (+ .sha256)
//
//  1. web editor (vite build, plus the bundle's own secret check)
//  2. server as one self-contained file (esbuild inlines every dependency, so no node_modules ship)
//  3. Node.js runtime for Linux: the official nodejs.org build, checked against its published SHA-256
//  4. launcher, installer and app-menu icons
//  5. third-party notices for everything that ships
//  6. secret scan of everything staged: the build stops if any NVIDIA key, .env file or data folder is found
//  7. the .tar.gz, written here with exact Unix modes (so it can be built on Windows too)
//
// Runs on Windows, Linux or macOS with Node 24+ and an internet connection the first time (the Node.js download is
// cached in build/cache). Options: --arch x64|arm64 (default x64), --node <version> (default: this Node's version).
// The Windows desktop companion isn't part of it: it's built on Windows UI Automation. The Linux package is the editor.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createTarGz, readTarGz } from './lib/tar.mjs';
import { addNpmNotices, buildWeb, bundleServer, mb, noticeWriter, rel, root, scanForSecrets, version, walk } from './lib/packaging.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const arch = option('arch', process.env.NIMBLEWRITE_LINUX_ARCH || 'x64');
const nodeVersion = option('node', process.env.NIMBLEWRITE_LINUX_NODE || process.versions.node).replace(/^v/, '');
if (!['x64', 'arm64'].includes(arch)) throw new Error(`--arch must be x64 or arm64, not ${arch}`);
if (!/^\d+\.\d+\.\d+$/.test(nodeVersion) || Number(nodeVersion.split('.')[0]) < 24) {
  throw new Error(`The Linux package needs Node.js 24 or later (got ${nodeVersion}).`);
}

const name = `NimbleWrite-${version}-linux-${arch}`;
const stageRoot = path.join(root, 'build', 'stage-linux');
const top = path.join(stageRoot, name);
const app = path.join(top, 'app');
const out = path.join(root, 'build', 'linux');
const cache = path.join(root, 'build', 'cache', 'node');
const started = Date.now();
const step = (n, text) => console.log(`\n[${n}/7] ${text}`);

rmSync(stageRoot, { recursive: true, force: true });
mkdirSync(app, { recursive: true });

step(1, 'Web editor');
buildWeb(path.join(app, 'web'));

step(2, 'Server bundle');
const serverDir = path.join(app, 'server');
const serverPackages = await bundleServer(serverDir);

step(3, `Node.js ${nodeVersion} for linux-${arch}`);
const nodeTarball = await nodeForLinux();
const nodeFiles = readTarGz(nodeTarball);
const nodeBin = nodeFiles.find((e) => e.type === 'file' && /^[^/]+\/bin\/node$/.test(e.path));
const nodeLicence = nodeFiles.find((e) => e.type === 'file' && /^[^/]+\/LICENSE$/.test(e.path));
if (!nodeBin || !nodeLicence) throw new Error('The Node.js download has no bin/node or LICENSE.');
// ELF header: 0x7f 'E' 'L' 'F', then the machine type at byte 18 (0x3e x86-64, 0xb7 AArch64).
const machine = nodeBin.data.readUInt16LE(18);
if (nodeBin.data.readUInt32BE(0) !== 0x7f454c46 || machine !== (arch === 'x64' ? 0x3e : 0xb7)) {
  throw new Error(`The downloaded node isn't a linux-${arch} executable.`);
}
writeFileSync(path.join(serverDir, 'node'), nodeBin.data);
console.log(`  server/node ${nodeVersion} (${mb(nodeBin.data.length)})`);

step(4, 'Launcher, installer and icons');
const linuxSrc = path.join(root, 'installer', 'linux');
const lf = (f) => readFileSync(path.join(linuxSrc, f), 'utf8').replace(/\r\n/g, '\n');
mkdirSync(path.join(app, 'bin'), { recursive: true });
writeFileSync(path.join(app, 'bin', 'nimblewrite'), lf('nimblewrite'));
writeFileSync(path.join(top, 'install.sh'), lf('install.sh'));
writeFileSync(path.join(top, 'README.txt'), lf('README.txt').replaceAll('{{version}}', version).replaceAll('{{arch}}', arch));
writeFileSync(path.join(app, 'VERSION'), `NimbleWrite ${version} linux-${arch}\n`);
const icons = extractIcons(path.join(root, 'desktop', 'nimblewrite.ico'));
for (const [size, png] of icons) {
  const dir = path.join(app, 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'nimblewrite.png'), png);
}
const svgDir = path.join(app, 'share', 'icons', 'hicolor', 'scalable', 'apps');
mkdirSync(svgDir, { recursive: true });
writeFileSync(path.join(svgDir, 'nimblewrite.svg'), faviconSvg());
console.log(`  bin/nimblewrite, install.sh, README.txt, ${icons.size} PNG icons (${[...icons.keys()].join(', ')} px) + SVG`);

step(5, 'Third-party notices');
const licences = path.join(app, 'licenses');
mkdirSync(licences, { recursive: true });
writeFileSync(path.join(licences, 'LICENSE.txt'), readFileSync(path.join(root, 'LICENSE'), 'utf8'));
const notices = noticeWriter();
notices.add(`Node.js ${nodeVersion} (server/node)`, 'MIT and others (below)', nodeLicence.data.toString('utf8').trim());
addNpmNotices(notices, serverPackages);
writeFileSync(path.join(licences, 'THIRD-PARTY-NOTICES.txt'), notices.text('package-linux.mjs'), 'utf8');
console.log(`  ${notices.count} components -> app/licenses/THIRD-PARTY-NOTICES.txt`);

step(6, 'Secret scan');
scanForSecrets(stageRoot);

step(7, 'Package (.tar.gz)');
const executables = new Set(['install.sh', 'app/bin/nimblewrite', 'app/server/node']);
const entries = [];
const addDir = (dir) => {
  const relDir = path.relative(stageRoot, dir).replaceAll('\\', '/');
  entries.push({ path: relDir, dir: true, mode: 0o755 });
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) addDir(p);
    else {
      const inside = path.relative(top, p).replaceAll('\\', '/');
      entries.push({ path: `${relDir}/${entry.name}`, data: readFileSync(p), mode: executables.has(inside) ? 0o755 : 0o644 });
    }
  }
};
addDir(top);
for (const f of executables) {
  if (!entries.some((e) => e.path === `${name}/${f}`)) throw new Error(`${f} is missing from the package`);
}
mkdirSync(out, { recursive: true });
const tarball = path.join(out, `${name}.tar.gz`);
writeFileSync(tarball, createTarGz(entries, sourceDateEpoch()));
const sha = createHash('sha256').update(readFileSync(tarball)).digest('hex');
writeFileSync(`${tarball}.sha256`, `${sha}  ${path.basename(tarball)}\n`);
const staged = [...walk(top)].reduce((n, f) => n + statSync(f).size, 0);
console.log(`  ${entries.length} entries, ${mb(staged)} unpacked`);
console.log(`\nDone in ${Math.round((Date.now() - started) / 1000)} s: ${rel(tarball)} (${mb(statSync(tarball).size)})`);
console.log(`SHA-256 ${sha}`);

// ---------------------------------------------------------------------------------------------------------------------

/** The official Node.js tarball for linux-<arch>, from the cache or nodejs.org, checked against SHASUMS256.txt. */
async function nodeForLinux() {
  const file = `node-v${nodeVersion}-linux-${arch}.tar.gz`;
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  mkdirSync(cache, { recursive: true });
  const sumsPath = path.join(cache, `SHASUMS256-v${nodeVersion}.txt`);
  if (!existsSync(sumsPath)) writeFileSync(sumsPath, await download(`${base}/SHASUMS256.txt`));
  const expected = new RegExp(`^([0-9a-f]{64})\\s+${file.replaceAll('.', '\\.')}$`, 'm').exec(readFileSync(sumsPath, 'utf8'))?.[1];
  if (!expected) throw new Error(`nodejs.org's SHASUMS256.txt for v${nodeVersion} doesn't list ${file}.`);
  const local = path.join(cache, file);
  const hash = (buf) => createHash('sha256').update(buf).digest('hex');
  if (existsSync(local) && hash(readFileSync(local)) === expected) {
    console.log(`  ${file} (cached, SHA-256 matches nodejs.org)`);
    return readFileSync(local);
  }
  const data = await download(`${base}/${file}`);
  if (hash(data) !== expected) throw new Error(`${file} doesn't match the SHA-256 nodejs.org publishes. Not using it.`);
  writeFileSync(local, data);
  console.log(`  ${file} downloaded (${mb(data.length)}, SHA-256 matches nodejs.org)`);
  return data;
}

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The PNG frames inside the Windows icon (it stores every size as PNG), keyed by pixel size. */
function extractIcons(icoPath) {
  const ico = readFileSync(icoPath);
  const pngs = new Map();
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const o = 6 + i * 16;
    const size = ico[o] || 256;
    const data = ico.subarray(ico.readUInt32LE(o + 12), ico.readUInt32LE(o + 12) + ico.readUInt32LE(o + 8));
    // Freedesktop icon themes use these sizes; the others in the .ico are Windows-only.
    if (data.readUInt32BE(0) === 0x89504e47 && [16, 24, 32, 48, 64, 128, 256].includes(size)) pngs.set(size, Buffer.from(data));
  }
  if (!pngs.has(256)) throw new Error(`${rel(icoPath)} has no 256 px PNG frame.`);
  return pngs;
}

/** The scalable icon: the web editor's own favicon (index.html), which the .ico was drawn from. */
function faviconSvg() {
  const m = /<link rel="icon" href="data:image\/svg\+xml,([^"]+)"/.exec(readFileSync(path.join(root, 'index.html'), 'utf8'));
  if (!m) throw new Error("index.html's SVG favicon wasn't found.");
  return `${decodeURIComponent(m[1])}\n`;
}

/** Same timestamp for every file: SOURCE_DATE_EPOCH, else the HEAD commit's time, so rebuilds of a commit match. */
function sourceDateEpoch() {
  if (/^\d+$/.test(process.env.SOURCE_DATE_EPOCH ?? '')) return Number(process.env.SOURCE_DATE_EPOCH);
  try {
    return Number(execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8' }).trim());
  } catch {
    return Math.floor(Date.now() / 1000);
  }
}
