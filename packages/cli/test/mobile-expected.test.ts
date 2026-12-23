import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectedOf } from '../src/mobile-run.js';
import {
  fakeTapflow,
  mobileProject,
  type Relay,
  run,
  startRelay,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-exp-'));
});
afterEach(async () => {
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

const suite = (cases: [string, string][]): string =>
  `<testsuites><testsuite>${cases
    .map(([n, c]) => `<testcase name="${n}" classname="${c}"/>`)
    .join('')}</testsuite></testsuites>`;

function project(files: Record<string, string>) {
  const p = mobileProject(relay.url, {
    tapflow: { flows: Object.keys(files).map((f) => `mobile/${f}`) },
  });
  for (const f of Object.keys(files)) {
    mkdirSync(join(p.root, 'mobile', f, '..'), { recursive: true });
    writeFileSync(join(p.root, 'mobile', f), `${files[f]}\n`);
  }
  const real = realpathSync(p.root);
  return { p, at: (f: string) => join(real, 'mobile', f) };
}

const verdictOf = async (
  p: ReturnType<typeof project>['p'],
  junit: string,
): Promise<number> => {
  const fake = fakeTapflow({ junit });
  return (
    await run(p, ['mobile', 'run', '--build', '9'], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
    })
  ).code;
};

describe('expectedOf', () => {
  const flows = ['/r/a/login.yaml', '/r/b/login.yaml', '/r/pay.yaml'];
  it('uses the path alone for every flow when the report names each testcase by path', () => {
    const xml = suite([['x', '/r/pay.yaml']]);
    expect(expectedOf(flows, xml)).toEqual(flows.map((f) => [f]));
  });
  it('adds the file name as an alias only without classnames, and only when it is unique', () => {
    const xml = '<testsuite><testcase name="pay"/></testsuite>';
    expect(expectedOf(flows, xml)).toEqual([
      ['/r/a/login.yaml'],
      ['/r/b/login.yaml'],
      ['pay', '/r/pay.yaml'],
    ]);
    expect(expectedOf(['/r/login.yaml', '/r/login.yml'])).toEqual([
      ['/r/login.yaml'],
      ['/r/login.yml'],
    ]);
  });
});

describe('two flows that look alike are never mistaken for each other', () => {
  const twins = { 'login.yaml': 'steps: []', 'login.yml': 'steps: []' };
  it('passes when both extension twins ran', async () => {
    const { p, at } = project(twins);
    expect(
      await verdictOf(
        p,
        suite([
          ['login', at('login.yaml')],
          ['login', at('login.yml')],
        ]),
      ),
    ).toBe(0);
  });
  it('is an error when login.yml never ran but login.yaml was retried', async () => {
    const { p, at } = project(twins);
    const code = await verdictOf(
      p,
      suite([
        ['login', at('login.yaml')],
        ['login', at('login.yaml')],
      ]),
    );
    expect(code).toBe(2);
  });
  it('is a false error, never a false pass, when the report has no classname', async () => {
    const { p } = project(twins);
    const code = await verdictOf(
      p,
      '<testsuite><testcase name="login"/><testcase name="login"/></testsuite>',
    );
    expect(code).toBe(2);
  });

  const named = { 'a/foo.yaml': 'name: login', 'b/login.yaml': 'steps: []' };
  it('passes when a YAML-named flow and a flow called login both ran', async () => {
    const { p, at } = project(named);
    expect(
      await verdictOf(
        p,
        suite([
          ['login', at('a/foo.yaml')],
          ['login', at('b/login.yaml')],
        ]),
      ),
    ).toBe(0);
  });
  it('is an error when the flow called login never ran but the YAML-named flow was retried', async () => {
    const { p, at } = project(named);
    const code = await verdictOf(
      p,
      suite([
        ['login', at('a/foo.yaml')],
        ['login', at('a/foo.yaml')],
      ]),
    );
    expect(code).toBe(2);
  });
});
