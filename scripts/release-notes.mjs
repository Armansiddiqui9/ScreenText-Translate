#!/usr/bin/env node
// Prints GitHub Release notes for a version: install steps plus that version's CHANGELOG section.
// Usage: node scripts/release-notes.mjs <version>   (e.g. 1.2.0, no leading "v")

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = (process.argv[2] || '').replace(/^v/, '');
if (!version) {
  console.error('Usage: node scripts/release-notes.mjs <version>');
  process.exit(1);
}

const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split(/\r?\n/);
const start = changelog.findIndex((l) => l.startsWith('## [' + version + ']'));
let section = '';
if (start >= 0) {
  let end = changelog.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = changelog.length;
  section = changelog.slice(start + 1, end).join('\n').trim();
}

const zip = `screentext-translate-v${version}.zip`;
console.log(`## Install

1. Download \`${zip}\` below and unzip it to a folder you will keep (Chrome loads the extension from there).
2. Open \`chrome://extensions\` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.

Free, no store account needed. Details and troubleshooting: [docs/INSTALL.md](https://github.com/${process.env.GITHUB_REPOSITORY || 'OWNER/REPO'}/blob/v${version}/docs/INSTALL.md).

## What's changed
`);
console.log(section || `See [CHANGELOG.md](https://github.com/${process.env.GITHUB_REPOSITORY || 'OWNER/REPO'}/blob/v${version}/CHANGELOG.md).`);
