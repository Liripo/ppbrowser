import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const tag = process.env.RELEASE_TAG ?? '';
const match = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(tag);
if (!match) throw new Error('Release tags must use vMAJOR.MINOR.PATCH, optionally with a prerelease suffix.');

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1'], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
}));
const application = metadata.packages.find(pkg => pkg.name === 'ppbrowser');
const lock = readJson('package-lock.json');
const versions = {
  'package.json': readJson('package.json').version,
  'package-lock.json': lock.version,
  'package-lock.json root package': lock.packages?.['']?.version,
  'src-tauri/tauri.conf.json': readJson('src-tauri/tauri.conf.json').version,
  'src-tauri/Cargo.toml': application?.version,
};
for (const [path, version] of Object.entries(versions)) {
  if (version !== match[1]) throw new Error(`${path} has version ${version}; tag ${tag} requires ${match[1]}.`);
}

const output = `tag=${tag}\nversion=${match[1]}\nprerelease=${match[1].split('+')[0].includes('-')}\n`;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
process.stdout.write(output);
