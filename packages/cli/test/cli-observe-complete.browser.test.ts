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

/** ADR 0050: a crawl cut by the page budget passes without `--require-complete` and exits 2 with it. */
let fixture: Fixture;
let configFile: string;
let out: string[];

beforeAll(async () => {
  fixture = await startFixture();
  configFile = await fixtureProject(fixture.url, {
    target: { scope: { deny: ['/admin/**'] }, budgets: { pages: 2 } },
  });
});
afterAll(async () => {
  await fixture.close();
});
beforeEach(() => {
  out = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
    out.push(String(s));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('flowctl observe --require-complete', () => {
  it('exits 0 on a truncated map without the flag', async () => {
    expect(
      await cli(['observe', '--start', '/map', '--config', configFile]),
    ).toBe(0);
    expect(out.join('')).toContain(', truncated');
  });

  it('exits 2 on the same truncated map with the flag, and says why', async () => {
    expect(
      await cli([
        'observe',
        '--start',
        '/map',
        '--require-complete',
        '--config',
        configFile,
      ]),
    ).toBe(2);
    expect(out.join('')).toContain(
      'Incomplete: the map is truncated and --require-complete is set',
    );
  });
});
