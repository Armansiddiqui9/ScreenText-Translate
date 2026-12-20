#!/usr/bin/env node
// Packs the extension's runtime files into dist/screentext-translate-v<version>.zip.
//
// Why a hand-written zip writer: it keeps the repo free of dependencies and works the same on
// Windows, macOS and Linux (no PowerShell / `zip` binary needed). Entries are sorted and carry a
// fixed timestamp, so the same sources always produce a byte-identical archive.
//
// Usage: node scripts/build-zip.mjs [--out <dir>]

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Only what Chrome needs at run time. Everything else (tests/, docs/, scripts/, .github/, ...) stays out.
const INCLUDE_FILES = ['manifest.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];
const INCLUDE_DIRS = ['icons', 'lib', 'fonts'];
const INCLUDE_TOP_LEVEL = /\.(js|mjs|html|css)$/;

const outIdx = process.argv.indexOf('--out');
const outDir = outIdx > 0 ? process.argv[outIdx + 1] : join(root, 'dist');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

function collect() {
  const files = new Set();
  for (const f of INCLUDE_FILES) {
    if (!existsSync(join(root, f))) throw new Error(`Missing required file: ${f}`);
    files.add(join(root, f));
  }
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (statSync(p).isFile() && INCLUDE_TOP_LEVEL.test(name)) files.add(p);
  }
  for (const d of INCLUDE_DIRS) {
    if (!existsSync(join(root, d))) throw new Error(`Missing required folder: ${d}/`);
    for (const f of walk(join(root, d))) files.add(f);
  }
  return [...files]
    .map((abs) => ({ abs, name: relative(root, abs).split(sep).join('/') }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

// CRC-32 (IEEE), table-driven.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Fixed DOS date/time (2026-01-01 00:00:00) for reproducible output.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const deflated = deflateRawSync(data, { level: 9 });
    // Already-compressed data (gz, png) can grow; store those as is.
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const flags = 0x0800; // UTF-8 names

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (pkg.version !== manifest.version) {
  console.error(`Version mismatch: package.json is ${pkg.version} but manifest.json is ${manifest.version}. Bump both.`);
  process.exit(1);
}
if (!/^\d+(\.\d+){0,3}$/.test(manifest.version)) {
  console.error(`manifest.json version "${manifest.version}" is not a valid Chrome version.`);
  process.exit(1);
}

const files = collect();

// Every file the manifest and the extension pages reference must be in the archive.
function referenced() {
  const refs = new Set();
  const add = (f) => typeof f === 'string' && f && refs.add(f.replace(/^\//, ''));
  add(manifest.background?.service_worker);
  add(manifest.action?.default_popup);
  Object.values(manifest.icons || {}).forEach(add);
  Object.values(manifest.action?.default_icon || {}).forEach(add);
  for (const c of manifest.content_scripts || []) [...(c.js || []), ...(c.css || [])].forEach(add);
  for (const page of ['offscreen.html', 'popup.html']) {
    const html = readFileSync(join(root, page), 'utf8');
    for (const m of html.matchAll(/(?:src|href)=["']([^"'#?]+)["']/g)) if (!/^(https?:|data:|\/\/)/.test(m[1])) add(m[1]);
  }
  // Files offscreen.js loads through chrome.runtime.getURL / bundled language data.
  const off = readFileSync(join(root, 'offscreen.js'), 'utf8');
  for (const m of off.matchAll(/['"](lib\/[^'"]+)['"]/g)) add(m[1]);
  return [...refs];
}
const have = new Set(files.map((f) => f.name));
const missing = referenced().filter((f) => !have.has(f) && !(f === 'lib/core' && [...have].some((n) => n.startsWith('lib/core/'))));
if (missing.length) {
  console.error(['Referenced but not packed:', ...missing].join('\n  '));
  process.exit(1);
}
if (!have.has('manifest.json')) throw new Error('manifest.json must be at the zip root');

const zip = makeZip(files.map((f) => ({ name: f.name, data: readFileSync(f.abs) })));

mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, `screentext-translate-v${manifest.version}.zip`);
writeFileSync(outFile, zip);

console.log(`Packed ${files.length} files into ${outFile} (${(zip.length / 1024).toFixed(0)} KiB)`);
for (const f of files) console.log('  ' + f.name);
