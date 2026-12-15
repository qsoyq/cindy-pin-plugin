const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const manifest = require('../auto-pin/ghost.json');

test('the bundled MIT license matches the repository license', () => {
  const license = readFileSync(join(__dirname, '../LICENSE'), 'utf8');
  assert.match(license, /^MIT License/);
  assert.equal(readFileSync(join(__dirname, '../auto-pin/LICENSE'), 'utf8'), license);
});

test('manifest grants metadata events and the two necessary groups only', () => {
  assert.equal(manifest.id, 'auto-pin');
  assert.equal(manifest.fs, true);
  assert.equal(manifest.launch, 'resident');
  assert.deepEqual(manifest.subscribe, { topics: ['session', 'turn'] });
  assert.deepEqual(manifest.agent, { hostTools: ['history', 'control'] });
  for (const field of ['tools', 'node', 'network', 'sessionContext']) assert.ok(!(field in manifest));
  assert.equal(manifest.entry, 'main.js');
  assert.equal(manifest.settingsHtml, 'settings.html');
});

test('the plugin icon is a square PNG within the Cindy size limit', () => {
  assert.equal(manifest.icon, 'assets/icon.png');
  const icon = readFileSync(join(__dirname, '../auto-pin', manifest.icon));
  assert.ok(icon.length <= 180 * 1024);
  assert.equal(icon.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(icon.readUInt32BE(16), icon.readUInt32BE(20), 'Expected equal PNG width and height');
});

test('the plugin name matches its stable ID in every locale and guide', () => {
  assert.equal(manifest.name, manifest.id);
  for (const locale of ['en', 'zh-CN']) {
    const strings = require('../auto-pin/' + manifest.locales[locale]);
    assert.equal(strings.name, manifest.name);
    assert.ok(strings.description);
    const guide = readFileSync(join(__dirname, '../auto-pin', manifest.readme[locale]), 'utf8');
    assert.equal(guide.split(/\r?\n/, 1)[0], '# ' + manifest.name);
  }
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'pin-package-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  cpSync(join(__dirname, '../auto-pin'), join(cwd, 'auto-pin'), { recursive: true,
    filter: file => !file.endsWith('.cindy') && !file.endsWith('.DS_Store') });
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  const commit = version => {
    writeFileSync(join(cwd, 'auto-pin/ghost.json'), JSON.stringify({ ...manifest, version }));
    git('add', 'auto-pin');
    git('-c', 'commit.gpgSign=false', 'commit', '-qs', '-m', 'Test ' + version);
    return git('rev-parse', 'HEAD');
  };
  const pack = before => {
    const output = join(cwd, 'outputs');
    writeFileSync(output, '');
    execFileSync(process.execPath, [require.resolve('../scripts/package.mjs')], {
      cwd, stdio: 'pipe', env: { ...process.env, PUSH_BEFORE: before, GITHUB_OUTPUT: output }
    });
    return readFileSync(output, 'utf8');
  };
  return { cwd, pack, commit };
}

test('initial and unchanged pushes only build, upgrades release, downgrades fail', t => {
  const { cwd, pack, commit } = fixture(t);
  const first = commit('1.0.0');
  writeFileSync(join(cwd, 'auto-pin/main.js'), 'uncommitted');
  writeFileSync(join(cwd, 'auto-pin/local.txt'), 'untracked');
  assert.match(pack('0'.repeat(40)), /changed=false/);
  const archive = join(cwd, 'dist/auto-pin-1.0.0.cindy');
  assert.equal(execFileSync('unzip', ['-p', archive, 'main.js'], { encoding: 'utf8' }),
    readFileSync(join(__dirname, '../auto-pin/main.js'), 'utf8'));
  assert.match(pack(first), /changed=false/);
  rmSync(join(cwd, 'auto-pin/local.txt'));
  const next = commit('1.1.0');
  assert.match(pack(first), /changed=true\nsha256=[0-9a-f]{64}/);
  commit('1.0.0');
  assert.throws(() => pack(next), /Version cannot decrease/);
});

test('rejects accidentally committed local configuration', t => {
  const { cwd, pack, commit } = fixture(t);
  writeFileSync(join(cwd, 'auto-pin/local.txt'), 'extra');
  commit('1.0.0');
  assert.throws(() => pack(''), /Unexpected plugin contents/);
});
