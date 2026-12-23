import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RELEASED, releaseManifest, tarballName, tarballUrl } from './release-manifest.mjs';

const BASE = 'https://example.test/dl';
const cli = {
  name: '@flowctl/cli',
  version: '0.2.0',
  private: true,
  scripts: { build: 'tsc' },
  dependencies: { '@flowctl/core': 'workspace:*', zod: '^4.0.0' },
  devDependencies: { '@flowctl/fixture-app': 'workspace:*' },
};

describe('releaseManifest', () => {
  it('points workspace dependencies at the tarball of the same release', () => {
    const m = releaseManifest(cli, '0.2.0', BASE);
    assert.deepEqual(m.dependencies, {
      '@flowctl/core': 'https://example.test/dl/v0.2.0/flowctl-core-0.2.0.tgz',
      zod: '^4.0.0',
    });
  });
  it('points workspace dependencies at the same version for the npm registry', () => {
    const m = releaseManifest(
      { name: '@flowctl/cli', version: '0.4.2', dependencies: { '@flowctl/core': 'workspace:*', yaml: '^2.0.0' } },
      '0.4.2',
      undefined,
      { npm: true },
    );
    assert.deepEqual(m.dependencies, { '@flowctl/core': '0.4.2', yaml: '^2.0.0' });
  });

  it('drops private, scripts and devDependencies', () => {
    const m = releaseManifest(cli, '0.2.0', BASE);
    assert.equal('private' in m, false);
    assert.equal('scripts' in m, false);
    assert.equal('devDependencies' in m, false);
  });
  it('refuses a version that differs from the manifest or is malformed', () => {
    assert.throws(() => releaseManifest(cli, '0.3.0', BASE), /is at 0.2.0/);
    assert.throws(() => releaseManifest({ ...cli, version: 'v0.2.0' }, 'v0.2.0', BASE), /not a release version/);
  });
  it('refuses a workspace dependency on an unreleased package', () => {
    const bad = { ...cli, dependencies: { '@flowctl/fixture-app': 'workspace:*' } };
    assert.throws(() => releaseManifest(bad, '0.2.0', BASE), /unreleased @flowctl\/fixture-app/);
  });
  it('names tarballs the way npm pack does', () => {
    assert.equal(tarballName('@flowctl/mcp', '1.0.0-rc.1'), 'flowctl-mcp-1.0.0-rc.1.tgz');
    assert.equal(tarballUrl('@flowctl/mcp', '1.0.0', BASE), 'https://example.test/dl/v1.0.0/flowctl-mcp-1.0.0.tgz');
  });
  it('releases tapflow before the cli that depends on it, and the real cli manifest points at it', () => {
    assert.deepEqual(RELEASED, ['core', 'tapflow', 'cli', 'mcp']);
    const real = JSON.parse(readFileSync(new URL('../packages/cli/package.json', import.meta.url), 'utf8'));
    const m = releaseManifest(real, real.version, BASE, { npm: true });
    assert.equal(m.dependencies['@flowctl/tapflow'], real.version);
    assert.equal(m.dependencies['@flowctl/core'], real.version);
  });
  it('publishes, and checks the registry, in the workflow in the same order as RELEASED', () => {
    const yml = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
    const lists = [...yml.matchAll(/^\s*PACKAGES: ([a-z ]+?)(?: #.*)?$/gm)].map((m) => m[1].trim().split(/\s+/));
    assert.equal(lists.length, 1, 'one PACKAGES list in release.yml');
    assert.deepEqual(lists[0], RELEASED);
    const loops = [...yml.matchAll(/^\s*for p in (.+); do\s*$/gm)].map((m) => m[1].trim());
    assert.equal(loops.length, 2, 'the preflight loop and the publish loop');
    for (const loop of loops) assert.equal(loop, '$PACKAGES');
    assert.match(yml, /npm view "@flowctl\/\$p" name/);
    const steps = yml.slice(yml.indexOf('npm:\n    name: Publish to npm')).split(/\n      - /);
    const preflight = steps.findIndex((t) => t.includes('npm view "@flowctl/$p" name'));
    const publish = steps.findIndex((t) => t.includes('npm@${NPM_VERSION}'));
    assert.ok(preflight > 0 && publish > preflight, 'the preflight step comes before the publish step');
    assert.ok(steps[preflight].includes('missing=1'), 'the preflight records a missing package');
    assert.ok(steps[preflight].includes('exit "$missing"'), 'the preflight exits with that record');
    assert.ok(!steps[preflight].includes('|| true'), 'the preflight never ignores a failure');
  });
});
