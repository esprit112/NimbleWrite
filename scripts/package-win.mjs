// Builds the Windows installer:  npm run package:win  ->  build/installer/NimbleWrite-Setup-<version>.exe
//
//  1. web editor (vite build, plus the bundle's own secret check)
//  2. server as one self-contained file (esbuild inlines every dependency, so no node_modules ship)
//  3. Node.js runtime: this node.exe, plus its licence
//  4. desktop app: dotnet publish, self-contained (the PC needs no .NET install)
//  5. third-party notices for everything that ships
//  6. secret scan of everything staged: the build stops if any NVIDIA key, .env file or data folder is found
//  7. Inno Setup compiles the installer
//
// Needs Windows, Node 24+, the .NET 10 SDK and Inno Setup 6 (set ISCC to ISCC.exe's path if it isn't found).
// Installed copies use each person's own NVIDIA key: nothing from .env is ever packaged.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addNpmNotices, buildWeb, bundleServer, licenceText, mb, noticeWriter, rel, root, scanForSecrets, version } from './lib/packaging.mjs';

const stage = path.join(root, 'build', 'stage');
const installerOut = path.join(root, 'build', 'installer');
const started = Date.now();

const step = (n, text) => console.log(`\n[${n}/7] ${text}`);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts });

if (process.platform !== 'win32') throw new Error('The Windows installer has to be built on Windows.');
const iscc = findIscc();
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

step(1, 'Web editor');
buildWeb(path.join(stage, 'web'));

step(2, 'Server bundle');
const serverDir = path.join(stage, 'server');
const serverPackages = await bundleServer(serverDir);

step(3, 'Node.js runtime');
if (Number(process.versions.node.split('.')[0]) < 24) {
  throw new Error(`Build with Node 24 or later: this node.exe (${process.versions.node}) becomes the installed app's runtime.`);
}
copyFileSync(process.execPath, path.join(serverDir, 'node.exe'));
console.log(`  node.exe ${process.versions.node} (${mb(statSync(process.execPath).size)})`);

step(4, 'Desktop app (self-contained .NET)');
run('dotnet', [
  'publish', path.join(root, 'desktop', 'NimbleWrite.Desktop.csproj'),
  '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
  '-p:PublishSingleFile=false', '-p:DebugType=none', '-p:DebugSymbols=false', `-p:Version=${version}`,
  '-o', stage, '-nologo', '-v:minimal',
]);
for (const f of ['NimbleWrite.exe', 'nimblewrite.ico', 'hostfxr.dll', 'PresentationFramework.dll']) {
  if (!existsSync(path.join(stage, f))) throw new Error(`dotnet publish didn't produce ${f}`);
}

step(5, 'Third-party notices');
mkdirSync(path.join(stage, 'licenses'), { recursive: true });
const notices = buildNotices();
writeFileSync(path.join(stage, 'licenses', 'THIRD-PARTY-NOTICES.txt'), notices.text, 'utf8');
console.log(`  ${notices.count} components -> licenses/THIRD-PARTY-NOTICES.txt`);

step(6, 'Secret scan');
scanForSecrets(stage);

step(7, 'Installer (Inno Setup)');
mkdirSync(installerOut, { recursive: true });
run(iscc, ['/Qp', `/DAppVersion=${version}`, `/DStageDir=${stage}`, `/O${installerOut}`, path.join(root, 'installer', 'NimbleWrite.iss')]);
const setup = path.join(installerOut, `NimbleWrite-Setup-${version}.exe`);
const sha = createHash('sha256').update(readFileSync(setup)).digest('hex');
writeFileSync(`${setup}.sha256`, `${sha}  ${path.basename(setup)}\n`);
console.log(`\nDone in ${Math.round((Date.now() - started) / 1000)} s: ${rel(setup)} (${mb(statSync(setup).size)})`);
console.log(`SHA-256 ${sha}`);

// ---------------------------------------------------------------------------------------------------------------------

function findIscc() {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')];
  const candidates = [process.env.ISCC, ...roots.filter(Boolean).map((r) => path.join(r, 'Inno Setup 6', 'ISCC.exe'))].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Inno Setup 6 not found. Install it (winget install JRSoftware.InnoSetup) or set ISCC to the full path of ISCC.exe.');
  return found;
}

function buildNotices() {
  const notices = noticeWriter();
  notices.add(`Node.js ${process.versions.node} (server/node.exe)`, 'MIT and others (below)', readFileSync(path.join(root, 'installer', 'licenses', 'node.txt'), 'utf8').trim());

  // .NET: the runtime packs this app was published with.
  const nuget = process.env.NUGET_PACKAGES || path.join(os.homedir(), '.nuget', 'packages');
  const runtimeConfig = JSON.parse(readFileSync(path.join(stage, 'NimbleWrite.runtimeconfig.json'), 'utf8'));
  for (const fw of runtimeConfig.runtimeOptions?.includedFrameworks ?? []) {
    const dir = path.join(nuget, `${fw.name.toLowerCase()}.runtime.win-x64`, fw.version);
    const licence = licenceText(dir);
    const third = existsSync(dir) ? readdirSync(dir).find((n) => /^third-party-notices\.txt$/i.test(n)) : null;
    notices.add(`${fw.name} ${fw.version} (the .NET runtime inside the app folder)`, 'MIT', [licence, third && readFileSync(path.join(dir, third), 'utf8').trim()].filter(Boolean).join('\n\n') || null);
  }
  const uia = path.join(nuget, 'interop.uiautomationclient', '10.19041.0');
  notices.add('Interop.UIAutomationClient 10.19041.0', nuspecLicence(uia), licenceText(uia));

  addNpmNotices(notices, serverPackages);
  return { text: notices.text('package-win.mjs'), count: notices.count };
}

function nuspecLicence(dir) {
  if (!existsSync(dir)) return 'see package';
  const spec = readdirSync(dir).find((n) => n.endsWith('.nuspec'));
  if (!spec) return 'see package';
  const xml = readFileSync(path.join(dir, spec), 'utf8');
  return /<license[^>]*>([^<]+)<\/license>/i.exec(xml)?.[1] ?? /<licenseUrl>([^<]+)<\/licenseUrl>/i.exec(xml)?.[1] ?? 'see package';
}
