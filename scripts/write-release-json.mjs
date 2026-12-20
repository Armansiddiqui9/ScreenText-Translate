#!/usr/bin/env node
// Writes <out>/release.json describing the newest GitHub Release, so the homepage can link the
// zip without calling the GitHub API from every visitor's browser.
//
// Used by the "Deploy homepage" workflow. Needs the `gh` CLI and GH_TOKEN (GITHUB_REPOSITORY is
// read from the environment, or pass --repo owner/name). If there is no release yet it writes
// nothing and exits 0, and the homepage falls back to the plain "latest release" link.
//
// Usage: node scripts/write-release-json.mjs --out <dir> [--repo owner/name]

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const outDir = arg('--out');
const repo = arg('--repo') || process.env.GITHUB_REPOSITORY;
if (!outDir || !repo) {
  console.error('Usage: node scripts/write-release-json.mjs --out <dir> [--repo owner/name]');
  process.exit(1);
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let release;
try {
  release = JSON.parse(gh('release', 'view', '--repo', repo, '--json', 'tagName,publishedAt,url,assets'));
} catch (e) {
  const msg = String(e.stderr || e.message);
  if (/not found/i.test(msg)) {
    console.log('No release published yet; homepage keeps the generic "latest release" link.');
    process.exit(0);
  }
  console.error(msg);
  process.exit(1);
}

const zip = (release.assets || []).find((a) => /^screentext-translate-v[\d.]+\.zip$/.test(a.name));
if (!zip) {
  console.error(`Release ${release.tagName} has no screentext-translate-v<version>.zip asset.`);
  process.exit(1);
}

// The checksum is optional: older releases do not have a SHA256SUMS asset.
let sha256 = null;
if ((release.assets || []).some((a) => a.name === 'SHA256SUMS')) {
  try {
    const sums = gh('release', 'download', release.tagName, '--repo', repo, '--pattern', 'SHA256SUMS', '--output', '-');
    const line = sums.split(/\r?\n/).find((l) => l.trim().endsWith(zip.name));
    const hash = line && line.trim().split(/\s+/)[0];
    if (/^[0-9a-f]{64}$/i.test(hash || '')) sha256 = hash.toLowerCase();
  } catch (e) {
    console.warn('Could not read SHA256SUMS:', String(e.stderr || e.message).trim());
  }
}

const info = {
  tag: release.tagName,
  version: release.tagName.replace(/^v/, ''),
  zip: zip.url,
  zipName: zip.name,
  size: zip.size,
  sha256,
  published: release.publishedAt,
  url: release.url,
};

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'release.json'), JSON.stringify(info, null, 2) + '\n');
console.log(`release.json -> ${info.tag}, ${info.zipName} (${(info.size / 1024).toFixed(0)} KiB)`);
