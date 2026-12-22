import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fakeTapflow,
  junit,
  mobileProject,
  recordOf,
  type Relay,
  run,
  startRelay,
  TOKEN,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-tmp-'));
});
afterEach(async () => {
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

const PASS = junit([['login'], ['pay']]);

describe('flowctl mobile run', () => {
  it('passes when tapflow exits 0 and every flow has a passed testcase', async () => {
    const fake = fakeTapflow({ junit: PASS });
    const p = mobileProject(relay.url);
    const r = await run(p, ['mobile', 'run', '--build', '9'], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain('mobile run: passed (2 passed, 0 failed');
    const rec = recordOf(fake.dir);
    expect(rec.argv.slice(0, 2)).toEqual(['flow', 'run']);
    expect(rec.argv).toContain(`--relay=ws://${relay.url.slice(7)}`);
    expect(rec.argv).toContain('--device=iPhone 15');
    expect(rec.argv).toContain('--build=9');
    const flows = rec.argv.filter((a) => a.endsWith('.yaml'));
    expect(flows.map((f) => f.slice(f.lastIndexOf('/') + 1))).toEqual([
      'login.yaml',
      'pay.yaml',
    ]);
    expect(rec.token).toBe(TOKEN);
    expect(JSON.stringify(rec.argv)).not.toContain(TOKEN);
    expect(r.out + r.err).not.toContain(TOKEN);
    expect(relay.uploads).toHaveLength(0);
  });

  it('gives the child a fresh report directory and removes it afterwards', async () => {
    const fake = fakeTapflow({ junit: PASS });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(0);
    const junitArg = recordOf(fake.dir)
      .argv.find((a) => a.startsWith('--junit='))
      ?.slice(8);
    expect(junitArg?.startsWith(join(readlink(tmp), 'flowctl-tapflow-'))).toBe(
      true,
    );
    expect(readdirSync(tmp)).toEqual([]);
    expect(r.out).not.toContain('artifacts:');
  });

  it('keeps the report directory and prints it with --artifacts', async () => {
    const fake = fakeTapflow({ junit: PASS });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9', '--artifacts'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(0);
    const [dir] = readdirSync(tmp);
    expect(dir).toMatch(/^flowctl-tapflow-/);
    expect(r.out).toContain(`artifacts: ${join(readlink(tmp), dir ?? '')}`);
    expect(existsSync(join(tmp, dir ?? '', 'junit.xml'))).toBe(true);
    expect(existsSync(join(tmp, dir ?? '', 'artifacts', 'shot.png'))).toBe(
      true,
    );
  });

  it('passes --no-record through and runs the child in the config directory', async () => {
    const fake = fakeTapflow({ junit: PASS });
    const p = mobileProject(relay.url);
    await run(p, ['mobile', 'run', '--build', '9', '--no-record'], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
    });
    const rec = recordOf(fake.dir);
    expect(rec.argv).toContain('--no-record');
    expect(rec.cwd).toBe(readlink(p.root));
  });

  it('hands the child only the allowlisted environment and the token', async () => {
    const fake = fakeTapflow({ junit: PASS });
    await run(mobileProject(relay.url), ['mobile', 'run', '--build', '9'], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
      env: { AWS_SECRET_ACCESS_KEY: 'zzz', GITHUB_TOKEN: 'ghp_x' },
    });
    const { env } = recordOf(fake.dir);
    expect(env).toContain('TAPFLOW_TOKEN');
    expect(env).toContain('PATH');
    expect(env).not.toContain('AWS_SECRET_ACCESS_KEY');
    expect(env).not.toContain('GITHUB_TOKEN');
  });

  it('uploads first with --upload and runs with the returned id', async () => {
    const fake = fakeTapflow({ junit: PASS });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(0);
    expect(relay.uploads).toHaveLength(1);
    expect(recordOf(fake.dir).argv).toContain('--build=4711');
    expect(r.out).toContain('build: 4711');
  });

  it('exits 1 and names the failing flow when the report shows a failure', async () => {
    const fake = fakeTapflow({
      exit: 1,
      junit: junit([['login'], ['pay', 'button not found']]),
    });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('mobile run: failed');
    expect(r.out).toContain('ok   login');
    expect(r.out).toContain('FAIL pay: button not found');
  });

  it('exits 1 when the report shows a failure even though tapflow exited 0', async () => {
    const fake = fakeTapflow({
      exit: 0,
      junit: junit([['login'], ['pay', 'x']]),
    });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(1);
  });

  it.each([
    ['tapflow exits 2', { exit: 2, junit: PASS }],
    ['tapflow exits 0 with no report', { exit: 0 }],
    ['tapflow exits 0 with an unreadable report', { junit: 'not xml' }],
    ['a flow has no passed testcase', { junit: junit([['login']]) }],
    [
      'every flow is skipped',
      {
        junit:
          '<testsuite><testcase name="login"><skipped/></testcase><testcase name="pay"><skipped/></testcase></testsuite>',
      },
    ],
  ])('exits 2 and claims no pass when %s', async (_, mode) => {
    const fake = fakeTapflow(mode);
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(2);
    expect(r.out).not.toContain('mobile run: passed');
  });

  it('exits 2 when tapflow cannot be started', async () => {
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      { tapflowBin: join(tmp, 'no-such-tapflow'), tmpdir: tmp },
    );
    expect(r.code).toBe(2);
    expect(r.out).toContain('mobile run: error');
    expect(r.out).toContain('tapflow executable not found on PATH');
    expect(r.out).not.toContain('binary path');
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('reads per-flow results from a testsuites report with classname paths', async () => {
    const fake = fakeTapflow({
      cases: [
        [null, null],
        [null, 'no button'],
      ],
      exit: 1,
    });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('ok   login');
    expect(r.out).toContain('FAIL pay: no button');
  });

  it('cancels on SIGINT, waits for the child and exits 2', async () => {
    const fake = fakeTapflow({ hang: true });
    const pending = run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    for (let i = 0; i < 100 && !existsSync(join(fake.dir, 'record.json')); i++)
      await new Promise((ok) => setTimeout(ok, 50));
    expect(existsSync(join(fake.dir, 'record.json'))).toBe(true);
    process.emit('SIGINT');
    const r = await pending;
    expect(r.code).toBe(2);
    expect(r.out).toContain('mobile run: cancelled');
    expect(readdirSync(tmp)).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });
});

describe('flowctl mobile run before anything starts', () => {
  const bad = async (argv: string[], says: string, opts = {}) => {
    const p = mobileProject(relay.url, opts);
    const fake = fakeTapflow({ junit: PASS });
    const r = await run(p, ['mobile', 'run', ...argv], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain(says);
    expect(existsSync(join(fake.dir, 'record.json'))).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
    expect(relay.uploads).toHaveLength(0);
  };

  it('needs --build or --upload', () => bad([], '--build'));
  it('refuses --build with --upload', () =>
    bad(['--build', '5', '--upload'], 'cannot be used together'));
  it('refuses a bad --timeout', () =>
    bad(['--build', '5', '--timeout', '-5'], '--timeout'));
  it('says so when no flows are configured', () =>
    bad(['--build', '5'], 'no flows configured', {
      tapflow: { flows: undefined },
    }));
  it('names a glob that matches nothing', () =>
    bad(['--build', '5'], 'mobile/none/*.yaml', {
      tapflow: { flows: ['mobile/none/*.yaml'] },
    }));
  it('refuses an env the owner did not grant', () =>
    bad(['--build', '5', '--env', 'staging'], 'env_not_allowed'));
  it('refuses an unset token', async () => {
    const p = mobileProject(relay.url);
    const r = await run(p, ['mobile', 'run', '--build', '5'], {
      env: { TAPFLOW_TOKEN: undefined },
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain('TAPFLOW_TOKEN is not set');
  });
  it('refuses an invalid build id before spawning', () =>
    bad(['--build', 'bad id'], 'whole number'));
});

/** The real path of `dir` (the system temp directory is a link on macOS). */
const readlink = (dir: string): string => realpathSync(dir);
