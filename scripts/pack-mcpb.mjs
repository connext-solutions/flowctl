#!/usr/bin/env node
/**
 * Builds the MCP bundle of a release (ADR 0044): `flowctl-mcp-<version>.mcpb`, a zip holding `manifest.json` and
 * the MCP server installed with its production dependencies from the release tarballs, and `server.json`, the
 * official MCP Registry entry that points at the bundle on the GitHub Release by URL and SHA-256, and at
 * `@flowctl/mcp` on npm (ADR 0045). Run it after
 * `pack-release.mjs`, on the same `--out` folder. It runs the bundled server with `--help` before it zips anything.
 *
 * @example node scripts/pack-mcpb.mjs --version 0.4.3 --out release
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tarballName, tarballUrl } from './release-manifest.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const REPO = 'https://github.com/connext-solutions/flowctl';
/** The registry name; `io.github.<owner>` is what GitHub OIDC from this repository may publish. */
const SERVER_NAME = 'io.github.connext-solutions/flowctl';
/** The registry refuses a longer description. */
const DESCRIPTION = 'Web-flow tests for coding agents: a model explores, assertions decide, flows replay with no model.';
const ENTRY = 'server/node_modules/@flowctl/mcp/dist/bin.js';

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};
const version = arg('version');
const out = resolve(arg('out') ?? 'release');
if (!version) throw new Error('usage: pack-mcpb.mjs --version <x.y.z> [--out <dir>]');
if (DESCRIPTION.length > 100) throw new Error('server.json description is over 100 characters');

const tarballs = Object.fromEntries(
  ['@flowctl/core', '@flowctl/mcp'].map((n) => {
    const f = join(out, tarballName(n, version));
    if (!existsSync(f)) throw new Error(`${f} is missing; run pack-release.mjs first`);
    return [n, f];
  }),
);
const bundleName = `flowctl-mcp-${version}.mcpb`;
const bundleFile = join(out, bundleName);

const stage = mkdtempSync(join(tmpdir(), 'flowctl-mcpb-'));
try {
  const server = join(stage, 'server');
  mkdirSync(server);
  const local = Object.fromEntries(Object.entries(tarballs).map(([n, f]) => [n, `file:${f}`]));
  writeFileSync(
    join(server, 'package.json'),
    JSON.stringify({ name: 'flowctl-mcp-bundle', private: true, type: 'module', dependencies: local, overrides: local }),
  );
  execFileSync('npm', ['install', '--silent', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock'], {
    cwd: server,
    stdio: 'inherit',
  });
  // The local file: paths only exist on the build machine; the bundle names the release it came from.
  const urls = Object.fromEntries(Object.keys(tarballs).map((n) => [n, tarballUrl(n, version)]));
  writeFileSync(
    join(server, 'package.json'),
    `${JSON.stringify({ name: 'flowctl-mcp-bundle', version, private: true, type: 'module', dependencies: urls }, null, 2)}\n`,
  );
  execFileSync('node', [join(stage, ENTRY), '--help'], { cwd: stage, stdio: ['ignore', 'ignore', 'inherit'] });
  for (const f of ['LICENSE', 'NOTICE']) cpSync(join(ROOT, f), join(stage, f));
  writeFileSync(join(stage, 'manifest.json'), `${JSON.stringify(manifest(version), null, 2)}\n`);
  rmSync(bundleFile, { force: true });
  execFileSync('zip', ['-q', '-r', '-X', bundleFile, 'manifest.json', 'LICENSE', 'NOTICE', 'server'], { cwd: stage });
} finally {
  rmSync(stage, { recursive: true, force: true });
}

const sha256 = createHash('sha256').update(readFileSync(bundleFile)).digest('hex');
writeFileSync(join(out, 'server.json'), `${JSON.stringify(serverJson(version, sha256), null, 2)}\n`);
const mb = (statSync(bundleFile).size / 1024 / 1024).toFixed(1);
process.stdout.write(`pack-mcpb: ${bundleFile} (${mb} MB, sha256 ${sha256}), ${join(out, 'server.json')}\n`);

/** The MCPB manifest (spec 0.3): the bundled server, started with the project config the user picks. */
function manifest(v) {
  return {
    manifest_version: '0.3',
    name: 'flowctl',
    display_name: 'flowctl',
    version: v,
    description: DESCRIPTION,
    long_description: [
      'flowctl tests web apps from a coding agent. A fast decision model explores the app in a real browser; assertions',
      'written before the run decide pass or fail; a passed run is saved as a YAML flow that replays with no model.',
      '',
      'Before first use, in a terminal: install the browser (`npx playwright install chromium`), create',
      '`flowctl.config.yaml` in your project, and run `npx flowctl trust init` and `npx flowctl login <profile>`',
      '(the flowctl CLI is on the same GitHub Release). Exploration needs a System 1 key; replay needs none.',
    ].join('\n'),
    author: { name: 'flowctl contributors', url: REPO },
    repository: { type: 'git', url: `${REPO}.git` },
    homepage: REPO,
    documentation: `${REPO}/blob/main/packages/mcp/README.md`,
    support: `${REPO}/issues`,
    license: 'Apache-2.0',
    keywords: ['testing', 'e2e', 'playwright', 'browser', 'qa', 'agents'],
    server: {
      type: 'node',
      entry_point: ENTRY,
      mcp_config: {
        command: 'node',
        args: [`\${__dirname}/${ENTRY}`, '--config', '${user_config.config_path}'],
        env: { TYPESAFE_API_KEY: '${user_config.typesafe_api_key}' },
      },
    },
    user_config: {
      config_path: {
        type: 'file',
        title: 'flowctl.config.yaml',
        description: 'The flowctl config of the project to test',
        required: true,
      },
      typesafe_api_key: {
        type: 'string',
        title: 'System 1 API key',
        description: 'Only for exploration and heal; replay never uses it',
        sensitive: true,
        required: false,
      },
    },
    tools: [
      { name: 'flow_run', description: 'Explore a goal in the browser and judge it by the given assertions' },
      { name: 'flow_step', description: 'Answer an escalated exploration: pick a control, give a hint, or end it' },
      { name: 'flow_wait', description: 'Wait for a running exploration' },
      { name: 'flow_save', description: 'Save a passed exploration as a flow after a model-free replay passes' },
      { name: 'flow_replay', description: 'Replay saved flows with no model' },
    ],
    tools_generated: false,
    compatibility: { platforms: ['darwin', 'linux'], runtimes: { node: '>=22.12.0' } },
  };
}

/** The MCP Registry entry: one MCPB package on this release, checked by clients against its SHA-256. */
function serverJson(v, sha) {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: SERVER_NAME,
    title: 'flowctl',
    description: DESCRIPTION,
    repository: { url: REPO, source: 'github' },
    websiteUrl: REPO,
    version: v,
    packages: [
      {
        registryType: 'mcpb',
        identifier: `${REPO}/releases/download/v${v}/flowctl-mcp-${v}.mcpb`,
        version: v,
        fileSha256: sha,
        transport: { type: 'stdio' },
      },
      {
        registryType: 'npm',
        registryBaseUrl: 'https://registry.npmjs.org',
        identifier: '@flowctl/mcp',
        version: v,
        runtimeHint: 'npx',
        transport: { type: 'stdio' },
        packageArguments: [
          {
            type: 'named',
            name: '--config',
            description: 'The flowctl.config.yaml of the project to test',
            isRequired: true,
            format: 'filepath',
            valueHint: 'flowctl.config.yaml',
          },
        ],
      },
    ],
  };
}
