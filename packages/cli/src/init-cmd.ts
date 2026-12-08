import { resolve } from 'node:path';
import { initProject } from '@flowctl/core';
import type { Values } from './argv.js';

/**
 * `flowctl init [--base-url <url>] [--dir <path>]`: scaffolds a project and says what to run next (ADR 0061).
 *
 * @remarks Needs no trust store and no existing config, so `main` runs it before the config is read and before the
 *   store is opened.
 * @throws {ConfigError} when `initProject` refuses; the caller prints it and exits 2.
 */
export function initCmd(values: Values, write: (t: string) => void): number {
  const dir = resolve(values.dir ?? process.cwd());
  const { created } = initProject({
    dir,
    ...(values['base-url'] === undefined
      ? {}
      : { baseUrl: values['base-url'] }),
  });
  write(
    `${created.map((f) => `created ${f}`).join('\n')}\n\nNext:\n  flowctl trust init\n  flowctl login user --env local\n  flowctl replay\n`,
  );
  return 0;
}
