import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Writes an executable stand-in for the `tapflow` CLI. It reads its mode and writes its files next to itself, because `runFlows` hands it only an allowlisted environment. It records argv and the token variable to
 * `record.json`, then acts by the contents of `mode`: `exit:<code>`, `junit:<code>` (writes `junit.xml` first), `hold` (starts a grandchild in its own group that keeps stdout open, then exits 0), `leak` (starts a grandchild, writes its pid and exits 0), or
 * `hang` (starts a grandchild that writes its pid to `pid`, then waits forever).
 */
export async function writeFakeTapflow(dir: string): Promise<string> {
  const file = join(dir, 'tapflow');
  const source = `#!${process.execPath}
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const mode = fs.readFileSync(__dirname + '/mode', 'utf8');
fs.writeFileSync(__dirname + '/record.json', JSON.stringify({ argv: process.argv.slice(2), token: process.env.TAPFLOW_TOKEN ?? null }));
console.log('relay token is ' + (process.env.TAPFLOW_TOKEN ?? ''));
if (mode === 'hold') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
  child.unref();
  fs.writeFileSync(__dirname + '/pid', String(child.pid));
  process.exit(0);
} else if (mode === 'leak') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  fs.writeFileSync(__dirname + '/pid', String(child.pid));
  process.exit(0);
} else if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  fs.writeFileSync(__dirname + '/pid', String(child.pid));
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
} else {
  const [kind, code] = mode.split(':');
  if (kind === 'junit') fs.writeFileSync(__dirname + '/junit.xml', '<testsuite><testcase name="a"/></testsuite>');
  process.exit(Number(code));
}
`;
  await writeFile(file, source);
  await chmod(file, 0o755);
  return file;
}
