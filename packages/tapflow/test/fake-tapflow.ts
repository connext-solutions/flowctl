import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Writes an executable stand-in for the `tapflow` CLI. It records argv and the token variable to
 * `FAKE_RECORD`, then acts by `FAKE_MODE`: `exit:<code>`, `junit:<code>` (writes `FAKE_JUNIT` first), or
 * `hang` (starts a grandchild that writes its pid to `FAKE_PID`, then waits forever).
 */
export async function writeFakeTapflow(dir: string): Promise<string> {
  const file = join(dir, 'tapflow');
  const source = `#!${process.execPath}
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const mode = process.env.FAKE_MODE ?? 'exit:0';
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ argv: process.argv.slice(2), token: process.env.TAPFLOW_TOKEN ?? null }));
console.log('relay token is ' + (process.env.TAPFLOW_TOKEN ?? ''));
if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  fs.writeFileSync(process.env.FAKE_PID, String(child.pid));
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
} else {
  const [kind, code] = mode.split(':');
  if (kind === 'junit') fs.writeFileSync(process.env.FAKE_JUNIT, '<testsuite><testcase name="a"/></testsuite>');
  process.exit(Number(code));
}
`;
  await writeFile(file, source);
  await chmod(file, 0o755);
  return file;
}
