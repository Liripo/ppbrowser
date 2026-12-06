const { BUILD_RUN_ID: runId, EXPECTED_SOURCE_SHA: source, GH_REPO: repo, GH_TOKEN: token } = process.env;
if (!/^[1-9]\d*$/.test(runId ?? '') || !/^[0-9a-f]{40}$/.test(source ?? '') || !repo || !token) {
  throw new Error('A completed build run, expected source commit, repository and token are required.');
}
async function read(path) {
  const response = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
  if (!response.ok) throw new Error(`Unable to validate build run: HTTP ${response.status}`);
  return response.json();
}
const run = await read('');
if (run.status !== 'completed' || run.head_sha !== source || run.path !== '.github/workflows/release.yml') {
  throw new Error('Artifacts must come from a completed release run for the exact tagged source commit.');
}
const { jobs } = await read('/jobs?per_page=100');
const { artifacts } = await read('/artifacts?per_page=100');
for (const platform of ['linux-x64', 'windows-x64', 'macos-arm64', 'macos-x64']) {
  if (!jobs.some(job => job.name.endsWith(`/ ${platform}`) && job.conclusion === 'success')) {
    throw new Error(`Source run has no successful ${platform} build.`);
  }
  const available = artifacts.filter(artifact => artifact.name === `ppbrowser-${platform}` && !artifact.expired);
  if (available.length !== 1) throw new Error(`Expected one unexpired ${platform} artifact.`);
}
console.log(`Validated four successful builds from run ${runId} at ${source}.`);
