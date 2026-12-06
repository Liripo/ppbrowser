import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const { RELEASE_PACKAGES: packages, RELEASE_ASSETS: output, RELEASE_VERSION: version } = process.env;
if (!packages || !output || !version || !/^[0-9A-Za-z.+-]+$/.test(version)) {
  throw new Error('RELEASE_PACKAGES, RELEASE_ASSETS and a valid RELEASE_VERSION are required.');
}
const platforms = {
  'linux-x64': ['.AppImage'],
  'windows-x64': ['-setup.exe'],
  'macos-arm64': ['.dmg'],
  'macos-x64': ['.dmg'],
};
async function filesIn(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) paths.push(...await filesIn(path));
    else if (entry.isFile()) paths.push(path);
  }
  return paths;
}

// Check every platform before preparing any publishable output.
const installers = [];
for (const [platform, extensions] of Object.entries(platforms)) {
  const files = await filesIn(join(packages, `ppbrowser-${platform}`));
  for (const extension of extensions) {
    const matches = files.filter(path => basename(path).startsWith(`ppBrowser_${version}_`) && path.endsWith(extension));
    if (matches.length !== 1) throw new Error(`Expected one ${platform} ${extension} installer, found ${matches.length}.`);
    installers.push({ source: matches[0], name: `ppbrowser_${version}_${platform}${extension}` });
  }
}
await mkdir(output, { recursive: true });
const checksums = [];
for (const { source, name } of installers) {
  const destination = join(output, name);
  await copyFile(source, destination);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(destination)) hash.update(chunk);
  checksums.push(`${hash.digest('hex')}  ${name}`);
}
await writeFile(join(output, 'SHA256SUMS.txt'), `${checksums.join('\n')}\n`);
console.log(`Prepared ${installers.length} installers and SHA256SUMS.txt in ${output}`);
