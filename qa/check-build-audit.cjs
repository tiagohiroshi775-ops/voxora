'use strict';
// Apply the release candidate policy only to the known dev-only glob issue.
// The affected absolute ignore matching requires braces in cwd/root.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {resolve} = require('node:path');
assert.doesNotMatch(resolve('.'), /[{}]/);
const response = spawnSync('npm audit --json', {shell:true, encoding:'utf8'});
const report = JSON.parse(response.stdout);
assert.ok([0,1].includes(response.status) && !report.error && report.vulnerabilities);
const issues = Object.values(report.vulnerabilities);
const advisories = issues.flatMap(v => v.via).filter(v => typeof v === 'object');
assert.ok(issues.every(v => ['low','moderate'].includes(v.severity)));
if (issues.length) {
  assert.ok(advisories.length);
  for (const advisory of advisories) {
    assert.equal(advisory.url, 'https://github.com/advisories/GHSA-c6wh-w8c3-cv3g');
    assert.equal(advisory.name, 'glob');
    assert.equal(advisory.severity, 'moderate');
  }
  assert.equal(require('../desktop/package-lock.json').packages['node_modules/glob'].dev, true);
  console.warn('::warning::Build-only glob advisory GHSA-c6wh-w8c3-cv3g. Remove exception when electron-builder supports patched glob.');
}
