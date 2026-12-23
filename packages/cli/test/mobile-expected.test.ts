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
  it('expects every flow by its path alone', () => {
    expect(expectedOf(['/r/a/login.yaml', '/r/pay.yaml'])).toEqual([
      ['/r/a/login.yaml'],
      ['/r/pay.yaml'],
    ]);
  });
});

describe('a testcase named like another flow path cannot stand in for it', () => {
  const two = { 'a.yaml': 'steps: []', 'b.yaml': 'steps: []' };
  it.each([
    ['name is the path of a, classname is b, twice', 'A_B', 'A_B'],
    ['names b and the path of a, classname b', 'b_B', 'A_B'],
  ])(
    '%s: a never ran, so the run is an error',
    async (_label, first, second) => {
      const { p, at } = project(two);
      const sub = (k: string): [string, string] => {
        const [n] = k.split('_');
        return [n === 'A' ? at('a.yaml') : (n ?? ''), at('b.yaml')];
      };
      expect(await verdictOf(p, suite([sub(first), sub(second)]))).toBe(2);
    },
  );
  it('passes when each flow has a testcase of its own, with a retry or a YAML name', async () => {
    const { p, at } = project(two);
    expect(
      await verdictOf(
        p,
        suite([
          ['x', at('a.yaml')],
          ['y', at('b.yaml')],
        ]),
      ),
    ).toBe(0);
    expect(
      await verdictOf(
        p,
        suite([
          ['a', at('a.yaml')],
          ['a', at('a.yaml')],
          ['b', at('b.yaml')],
        ]),
      ),
    ).toBe(0);
  });
  it('fails closed when one testcase has no classname', async () => {
    const { p, at } = project(two);
    const xml = `<testsuites><testsuite><testcase name="a" classname="${at('a.yaml')}"/><testcase name="b"/></testsuite></testsuites>`;
    expect(await verdictOf(p, xml)).toBe(2);
    const mirror = `<testsuites><testsuite><testcase name="a"/><testcase name="b" classname="${at('b.yaml')}"/></testsuite></testsuites>`;
    expect(await verdictOf(p, mirror)).toBe(2);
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
  it('is a false error, never a false pass, when the report has no classname at all', async () => {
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
