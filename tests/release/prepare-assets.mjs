import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

test('release assets exclude AppImage packaging tools and reject duplicate application installers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ppbrowser-release-'));
  const packages = join(root, 'packages');
  const output = join(root, 'release');
  const fixtures = {
    'linux-x64': ['ppBrowser_0.1.0_amd64.AppImage', 'linuxdeploy-x86_64.AppImage', 'linuxdeploy-plugin-appimage-x86_64.AppImage'],
    'windows-x64': ['ppBrowser_0.1.0_x64-setup.exe'],
    'macos-arm64': ['ppBrowser_0.1.0_aarch64.dmg'],
    'macos-x64': ['ppBrowser_0.1.0_x64.dmg'],
  };
  const script = resolve('.github/scripts/prepare-release-assets.mjs');
  const run = () => execFileSync(process.execPath, [script], {
    env: { ...process.env, RELEASE_PACKAGES: packages, RELEASE_ASSETS: output, RELEASE_VERSION: '0.1.0' },
    encoding: 'utf8', stdio: 'pipe',
  });
  try {
    for (const [platform, names] of Object.entries(fixtures)) {
      const directory = join(packages, `ppbrowser-${platform}`, 'nested');
      await mkdir(directory, { recursive: true });
      for (const name of names) await writeFile(join(directory, name), name);
    }
    run();
    const linux = await readFile(join(output, 'ppbrowser_0.1.0_linux-x64.AppImage'), 'utf8');
    assert.equal(linux, 'ppBrowser_0.1.0_amd64.AppImage');
    const checksums = await readFile(join(output, 'SHA256SUMS.txt'), 'utf8');
    assert.equal(checksums.trim().split('\n').length, 4);
    assert.doesNotMatch(checksums, /linuxdeploy/);
    await writeFile(join(packages, 'ppbrowser-linux-x64', 'ppBrowser_0.1.0_duplicate.AppImage'), 'duplicate');
    assert.throws(run, /Expected one linux-x64 \.AppImage installer, found 2/);
  } finally {
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.ok(basename(root).startsWith('ppbrowser-release-'));
    await rm(root, { recursive: true, force: true });
  }
});
