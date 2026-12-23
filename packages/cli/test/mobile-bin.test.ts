import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFlows, uploadBuild } from '@flowctl/tapflow';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fakeTapflow,
  mobileProject,
  recordOf,
  type Relay,
  run,
  startRelay,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-bin-'));
});
afterEach(async () => {
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

const PASS = {
  cases: [
    [null, null],
    [null, null],
  ] satisfies [null, null][],
};
const go = (p: ReturnType<typeof mobileProject>, path: string) =>
  run(p, ['mobile', 'run', '--build', '9'], {
    env: { PATH: path },
    tmpdir: tmp,
  });

describe('mobile run finds tapflow only on an absolute PATH entry', () => {
  it('never runs a committed bin/tapflow named by a relative PATH entry', async () => {
    const p = mobileProject(relay.url);
    mkdirSync(join(p.root, 'bin'));
    const marker = join(tmp, 'ran');
    writeFileSync(
      join(p.root, 'bin', 'tapflow'),
      `#!/bin/sh\ntouch ${marker}\n`,
      { mode: 0o755 },
    );
    for (const path of ['bin:/usr/bin', ':/usr/bin', '.:/usr/bin']) {
      const r = await go(p, path);
      expect(r.code).toBe(2);
      expect(r.err).toContain('not found on an absolute PATH entry');
      expect(existsSync(marker)).toBe(false);
    }
  });

  it('refuses a tapflow inside the repository even through an absolute entry', async () => {
    const p = mobileProject(relay.url);
    mkdirSync(join(p.root, 'bin'));
    writeFileSync(join(p.root, 'bin', 'tapflow'), '#!/bin/sh\n', {
      mode: 0o755,
    });
    const r = await go(p, `${join(p.root, 'bin')}:/usr/bin`);
    expect(r.code).toBe(2);
    expect(r.err).toContain('found inside this repository');
  });

  it('runs an absolute tapflow and gives the child only absolute, outside entries', async () => {
    const fake = fakeTapflow(PASS);
    const p = mobileProject(relay.url);
    const r = await go(p, `bin:${join(p.root, 'node_modules')}:${fake.dir}:.`);
    expect(r.code).toBe(0);
    expect(recordOf(fake.dir).path).toBe(fake.dir);
  });

  it('says why when tapflow exists but cannot be executed', async () => {
    const dir = join(tmp, 'noexec');
    mkdirSync(dir);
    writeFileSync(join(dir, 'tapflow'), '#!/bin/sh\n');
    chmodSync(join(dir, 'tapflow'), 0o644);
    const r = await go(mobileProject(relay.url), dir);
    expect(r.code).toBe(2);
    expect(r.err).toContain('exists but is not executable');
  });

  it('does not upload when tapflow cannot be found', async () => {
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload'],
      {
        env: { PATH: 'bin' },
        tmpdir: tmp,
      },
    );
    expect(r.code).toBe(2);
    expect(relay.hits.count).toBe(0);
  });
});

describe('mobile run expects each flow once', () => {
  it('is an error when two flows share a file name and one testcase is retried', async () => {
    const p = mobileProject(relay.url, {
      tapflow: { flows: ['mobile/a/login.yaml', 'mobile/b/login.yaml'] },
    });
    for (const d of ['a', 'b']) {
      mkdirSync(join(p.root, 'mobile', d), { recursive: true });
      writeFileSync(join(p.root, 'mobile', d, 'login.yaml'), 'steps: []\n');
    }
    const ok = fakeTapflow(PASS);
    const r = await run(p, ['mobile', 'run', '--build', '9'], {
      tapflowBin: ok.bin,
      tmpdir: tmp,
    });
    expect(r.code).toBe(0);
    const real = realpathSync(p.root);
    const a = join(real, 'mobile/a/login.yaml');
    const b = join(real, 'mobile/b/login.yaml');
    const both = fakeTapflow({
      junit: `<testsuites><testsuite><testcase name="login" classname="${a}"/><testcase name="login" classname="${b}"/></testsuite></testsuites>`,
    });
    const r1 = await run(p, ['mobile', 'run', '--build', '9'], {
      tapflowBin: both.bin,
      tmpdir: tmp,
    });
    expect(r1.code).toBe(0);
    const retried = fakeTapflow({
      junit: `<testsuites><testsuite><testcase name="login" classname="${a}"/><testcase name="login" classname="${a}"/></testsuite></testsuites>`,
    });
    const r2 = await run(p, ['mobile', 'run', '--build', '9'], {
      tapflowBin: retried.bin,
      tmpdir: tmp,
    });
    expect(r2.code).toBe(2);
    expect(r2.out).not.toContain('mobile run: passed');
  });
});

describe('defaults and refusals before any side effect', () => {
  it('uses 600 s for an upload and 1800 s for a run unless --timeout says otherwise', async () => {
    const seen: number[] = [];
    const fake = fakeTapflow(PASS);
    const seams = {
      uploadBuild: (o: Parameters<typeof uploadBuild>[0]) => {
        seen.push(o.timeoutMs ?? -1);
        return Promise.resolve({ id: '7' });
      },
      runFlows: (o: Parameters<typeof runFlows>[0]) => {
        seen.push(o.timeoutMs);
        return runFlows(o);
      },
    };
    const p = mobileProject(relay.url);
    await run(p, ['mobile', 'run', '--upload'], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
      seams,
    });
    await run(p, ['mobile', 'run', '--upload', '--timeout', '30'], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
      seams,
    });
    expect(seen).toEqual([600_000, 1_800_000, 30_000, 30_000]);
  });

  it('refuses an unknown env with no upload, no spawn and no report directory', async () => {
    const fake = fakeTapflow(PASS);
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload', '--env', 'nope'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(2);
    expect(r.err).toContain('Unknown env');
    expect(relay.hits.count).toBe(0);
    expect(existsSync(join(fake.dir, 'record.json'))).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
  });
});

describe('mobile output is escaped', () => {
  it('escapes a hostile report directory path and cleanup warning', async () => {
    const hostile = join(tmp, 'x\u001b[2Jy');
    mkdirSync(hostile);
    const fake = fakeTapflow({ ...PASS, lock: true });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      {
        tapflowBin: fake.bin,
        tmpdir: hostile,
      },
    );
    expect(r.code).toBe(0);
    expect(r.err).toContain('could not remove');
    expect(r.err + r.out).not.toContain('\u001b');
    expect(r.err).toContain('\\u{001B}');
    const kept = fakeTapflow(PASS);
    const k = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9', '--artifacts'],
      { tapflowBin: kept.bin, tmpdir: hostile },
    );
    expect(k.out).toContain('artifacts: ');
    expect(k.out).not.toContain('\u001b');
    for (const d of readdirSync(hostile)) {
      const locked = join(hostile, d, 'artifacts', 'locked');
      if (existsSync(locked)) chmodSync(locked, 0o755);
    }
  });
});

describe('options belong to their command', () => {
  it.each([
    [['replay', '--timeout', '5'], '--timeout'],
    [['replay', '--build', '5'], '--build'],
    [['login', 'manager', '--upload'], '--upload'],
    [['observe', '--label', 'x'], '--label'],
    [['mobile', 'upload', '--artifacts'], '--artifacts'],
    [['mobile', 'upload', '--build', '5'], '--build'],
    [['mobile', 'upload', '--no-record'], '--no-record'],
    [['mobile', 'run', '--build', '5', '--status', 'Finished'], '--status'],
    [['mobile', 'run', '--upload', '--label', 'x'.repeat(101)], '--label'],
    [['mobile', 'run', '--upload', '--label', 'a\nb'], '--label'],
  ])('%j is a usage error naming the option', async (argv, says) => {
    const r = await run(mobileProject(relay.url), argv);
    expect(r.code).toBe(2);
    expect(r.err).toContain(says);
    expect(relay.hits.count).toBe(0);
  });

  it('still accepts --label and --status with --upload', async () => {
    const fake = fakeTapflow(PASS);
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload', '--label', 'ci', '--status', 'Done'],
      { tapflowBin: fake.bin, tmpdir: tmp },
    );
    expect(r.code).toBe(0);
    expect(relay.uploads[0]?.body).toContain('Done');
  });
});
