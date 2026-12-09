import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { startFixture, type Fixture } from '@flowctl/fixture-app';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { cli, fixtureProject } from './helpers.js';

const FAILING_FLOW = `name: always-fails
goal: A flow whose assertion can never hold
tags: [broken]
profile: employee
start: /requests
steps:
  - click: { role: button, name: "Gửi" }
assertions:
  - text: "this text is never on the page"
`;

/** `flowctl replay --report sarif|junit --report-file <path>`: a file beside the verdict, which it never changes. */
let fixture: Fixture;
let configFile: string;
let root: string;
let err: string[];

beforeAll(async () => {
  fixture = await startFixture();
  configFile = await fixtureProject(fixture.url);
  root = dirname(configFile);
  writeFileSync(join(root, '.flows', 'always-fails.yaml'), FAILING_FLOW);
});
afterAll(async () => {
  await fixture.close();
});
beforeEach(() => {
  err = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
    err.push(String(s));
    return true;
  });
  vi.spyOn(process, 'cwd').mockReturnValue(root);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('flowctl replay --report', () => {
  it('writes SARIF with the failed assertion and keeps exit code 1', async () => {
    const code = await cli([
      'replay',
      'always-fails',
      'leave-validation',
      '--report',
      'sarif',
      '--report-file',
      'out/flowctl.sarif',
      '--config',
      configFile,
    ]);
    expect(code).toBe(1);
    const log = JSON.parse(
      readFileSync(join(root, 'out', 'flowctl.sarif'), 'utf8'),
    ) as { runs: { results: { message: { text: string } }[] }[] };
    const results = log.runs[0]?.results ?? [];
    expect(results).toHaveLength(1);
    expect(results[0]?.message.text).toContain('always-fails');
    expect(results[0]?.message.text).toContain(
      'this text is never on the page',
    );
  });

  it('writes JUnit with a testcase per run', async () => {
    const code = await cli([
      'replay',
      'always-fails',
      'leave-validation',
      '--report',
      'junit',
      '--report-file',
      'junit.xml',
      '--config',
      configFile,
    ]);
    expect(code).toBe(1);
    const xml = readFileSync(join(root, 'junit.xml'), 'utf8');
    expect(xml.match(/<testcase /g)).toHaveLength(2);
    expect(xml.match(/<failure /g)).toHaveLength(1);
  });

  it.each([
    [['--report', 'sarif'], '--report needs --report-file'],
    [['--report-file', 'r.sarif'], '--report-file needs --report'],
    [['--report', 'html', '--report-file', 'r.html'], '--report must be'],
    [['--report', 'sarif', '--report-file', '../x.sarif'], 'not inside'],
  ])('exits 2 before any run for %j', async (flags, message) => {
    const code = await cli([
      'replay',
      'always-fails',
      ...flags,
      '--config',
      configFile,
    ]);
    expect(code).toBe(2);
    expect(err.join('')).toContain(message);
    expect(existsSync(join(root, '..', 'x.sarif'))).toBe(false);
  });
});
