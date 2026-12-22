// Opens every package of a release and checks it before anyone can download it:
//   node scripts/verify-release.mjs <folder with the assets> <list.txt> [version]
// list.txt has one "<asset id> <file name>" line per asset. Needs 7z, tar and dpkg-deb.
//
// Checks: all files are there and named for this version; checksums match; the update
// signatures match the public key inside the app (a mismatch would stop every existing user
// from updating); latest.json points at these exact files; and the app inside the Mac,
// Windows and Debian packages carries this version. The Mac app must run on Apple and Intel.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const [dirArg, listArg, versionArg] = process.argv.slice(2);
if (!dirArg || !listArg) {
  console.error('Usage: node scripts/verify-release.mjs <assets folder> <list.txt> [version]');
  process.exit(1);
}
const dir = resolve(dirArg);
const v = versionArg ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const read = (name) => readFileSync(join(dir, name));

let failed = 0;
function check(what, fn) {
  let problem;
  try { problem = fn(); } catch (e) { problem = e.message.split('\n')[0]; }
  if (problem) failed++;
  console.log(`${problem ? 'FAIL' : 'ok  '} ${what}${problem ? `: ${problem}` : ''}`);
}

const DMG = `EcoPrompt_${v}_universal.dmg`;
const MAC_UPDATE = `EcoPrompt_${v}_universal.app.tar.gz`;
const WINDOWS = `EcoPrompt_${v}_x64-setup.exe`;
const APPIMAGE = `EcoPrompt_${v}_amd64.AppImage`;
const DEB = `EcoPrompt_${v}_amd64.deb`;
const SIGNED = [MAC_UPDATE, WINDOWS, APPIMAGE, DEB];

check('exactly the expected files', () => {
  const want = [DMG, ...SIGNED, ...SIGNED.map((f) => `${f}.sig`), 'latest.json', 'SHA256SUMS.txt'].sort();
  const have = readdirSync(dir).sort();
  const missing = want.filter((f) => !have.includes(f));
  const extra = have.filter((f) => !want.includes(f));
  return (missing.length || extra.length) && `missing [${missing}], unexpected [${extra}]`;
});

check('checksums in SHA256SUMS.txt', () => {
  const lines = read('SHA256SUMS.txt').toString().trim().split('\n').map((l) => l.trim().split(/\s+\*?/));
  const bad = lines.filter(([sum, name]) => createHash('sha256').update(read(name)).digest('hex') !== sum);
  const unlisted = readdirSync(dir).filter((f) => f !== 'SHA256SUMS.txt' && !lines.some(([, name]) => name === f));
  return (bad.length || unlisted.length) && `wrong [${bad.map((l) => l[1])}], not listed [${unlisted}]`;
});

// Update signatures are minisign files, base64-encoded once more by Tauri.
const minisign = (b64) => Buffer.from(b64, 'base64').toString().split('\n');
const pub = Buffer.from(minisign(conf.plugins.updater.pubkey)[1], 'base64');
const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub.subarray(10)]), format: 'der', type: 'spki' });
for (const name of SIGNED) {
  check(`update signature of ${name}`, () => {
    const [, sigLine, comment, globalLine] = minisign(read(`${name}.sig`).toString());
    const sig = Buffer.from(sigLine, 'base64');
    if (!sig.subarray(2, 10).equals(pub.subarray(2, 10))) return 'made with a different key than the one in the app';
    const data = sig.subarray(0, 2).toString() === 'ED' ? createHash('blake2b512').update(read(name)).digest() : read(name);
    if (!verify(null, data, key, sig.subarray(10))) return 'does not match the file';
    const trusted = comment.replace('trusted comment: ', '');
    return !verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted)]), key, Buffer.from(globalLine, 'base64')) && 'comment was changed';
  });
}

check('latest.json points every system at these files', () => {
  const latest = JSON.parse(read('latest.json'));
  if (latest.version !== v) return `says ${latest.version}`;
  const names = new Map(readFileSync(listArg, 'utf8').trim().split('\n').map((l) => l.split(' ')));
  const want = {
    'darwin-aarch64': MAC_UPDATE, 'darwin-x86_64': MAC_UPDATE,
    'windows-x86_64': WINDOWS, 'linux-x86_64': APPIMAGE, 'linux-x86_64-deb': DEB,
  };
  for (const [system, file] of Object.entries(want)) {
    const p = latest.platforms[system];
    if (!p) return `${system} is missing`;
    const target = p.url.split('/').pop();
    if ((names.get(target) ?? decodeURIComponent(target)) !== file) return `${system} downloads the wrong file`;
    if (p.signature.trim() !== read(`${file}.sig`).toString().trim()) return `${system} has the wrong signature`;
  }
});

const tmp = mkdtempSync(join(tmpdir(), 'eco-verify-'));
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).toString();

function macApp(app) {
  const plist = readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8');
  const value = (k) => plist.match(new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`))?.[1];
  if (value('CFBundleShortVersionString') !== v) return `the app inside says ${value('CFBundleShortVersionString')}`;
  if (value('CFBundleIdentifier') !== conf.identifier) return `the app ID is ${value('CFBundleIdentifier')}`;
  if (!existsSync(join(app, 'Contents', '_CodeSignature', 'CodeResources'))) return 'the app is not sealed (macOS would call it damaged)';
  const bin = readFileSync(join(app, 'Contents', 'MacOS', 'EcoPrompt'));
  if (bin.readUInt32BE(0) !== 0xcafebabe) return 'not a universal app';
  const cpus = Array.from({ length: bin.readUInt32BE(4) }, (_, i) => bin.readUInt32BE(8 + i * 20));
  return !(cpus.includes(0x0100000c) && cpus.includes(0x01000007)) && 'must run on both Apple and Intel Macs';
}
check('Mac download', () => {
  run('7z', 'x', '-y', '-snld', `-o${join(tmp, 'dmg')}`, join(dir, DMG), 'EcoPrompt/EcoPrompt.app');
  return macApp(join(tmp, 'dmg', 'EcoPrompt', 'EcoPrompt.app'));
});
check('Mac update', () => {
  run('tar', '-xzf', join(dir, MAC_UPDATE), '-C', tmp);
  return macApp(join(tmp, 'EcoPrompt.app'));
});
check('Windows installer', () => {
  run('7z', 'x', '-y', `-o${join(tmp, 'win')}`, join(dir, WINDOWS), 'EcoPrompt.exe');
  // The version resource stores "ProductVersion", padding, then the value, in UTF-16.
  const bin = readFileSync(join(tmp, 'win', 'EcoPrompt.exe'));
  const label = Buffer.from('ProductVersion\0', 'utf16le');
  const at = bin.lastIndexOf(label);
  if (at < 0) return 'no version found inside';
  const inside = bin.subarray(at + label.length, at + label.length + 64).toString('utf16le').replace(/^\0+/, '').split('\0')[0];
  return inside !== v && `the app inside says ${inside}`;
});
check('Debian package', () => {
  const [version, arch] = ['Version', 'Architecture'].map((f) => run('dpkg-deb', '-f', join(dir, DEB), f).trim());
  return (version !== v || arch !== 'amd64') && `says ${version} ${arch}`;
});
check('Linux AppImage', () => read(APPIMAGE).subarray(0, 4).toString('latin1') !== '\x7fELF' && 'not a runnable file');
rmSync(tmp, { recursive: true, force: true });

console.log(failed ? `\n${failed} check(s) failed. Do not publish.` : `\nAll packages of ${v} are correct.`);
process.exit(failed ? 1 : 0);
