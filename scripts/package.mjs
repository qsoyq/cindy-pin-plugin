import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import semver from 'semver';

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' });
const git = (...args) => run('git', ...args);
const read = path => JSON.parse(git('show', path));
const manifest = read('HEAD:auto-pin/ghost.json');
const { id, version, githubRelease, releaseNotes } = manifest;
assert.equal(id, 'auto-pin');
assert.equal(githubRelease, 'qsoyq/cindy-pin-plugin');
assert.ok(version && version.length <= 32 && semver.valid(version) === version, 'Expected canonical SemVer');
assert.ok(releaseNotes?.trim(), 'Missing release notes');

const before = process.env.PUSH_BEFORE;
let changed = false;
if (before && before !== '0'.repeat(40)) {
  assert.match(before, /^[a-f0-9]{40}$/);
  const previous = read(before + ':auto-pin/ghost.json').version;
  assert.ok(semver.gte(version, previous), 'Version cannot decrease');
  changed = semver.gt(version, previous);
}

const expected = ['ghost.json', 'assets/icon.png', 'main.js', 'settings.html', 'settings.js', 'settings.css',
  'LICENSE', 'README.md', 'README.zh-CN.md', 'locales/en.json', 'locales/zh-CN.json'].sort();
const entries = git('ls-tree', '-rz', 'HEAD:auto-pin').split('\0').filter(Boolean);
const files = entries.map(record => {
  assert.match(record, /^100644 blob /, 'Only regular plugin files are allowed');
  return record.slice(record.indexOf('\t') + 1);
});
assert.deepEqual(files.sort(), expected, 'Unexpected plugin contents');
for (const file of Object.values(manifest.locales)) read('HEAD:auto-pin/' + file);

mkdirSync('dist', { recursive: true });
const file = 'dist/' + id + '-' + version + '.cindy';
const date = git('log', '-1', '--format=%cI').trim();
git('archive', '--format=zip', '--mtime=' + date, '--output=' + file, 'HEAD:auto-pin');
run('zip', '-qd', file, '*/');
assert.deepEqual(run('unzip', '-Z1', file).trim().split('\n').sort(), expected);
const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
writeFileSync('dist/notes.md', [releaseNotes, '',
  '[安装与使用](https://github.com/' + githubRelease + '/blob/v' + version + '/README.md)', '',
  'SHA-256: ' + sha256, ''].join('\n'));
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, 'version=' + version + '\nchanged=' + changed + '\nsha256=' + sha256 + '\n');
}
console.log(file, sha256, changed ? 'version increased' : 'package only');
