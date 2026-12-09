import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { CONFIG_FILE } from './config.js';
import {
  ConfigError,
  ensureDirInside,
  NoFollowReadError,
  readFileNoFollow,
  writeFileNoFollow,
} from './foundation/index.js';

/** The URL `flowctl init` writes into the config when the caller gives none. */
export const DEFAULT_BASE_URL = 'http://localhost:3000';

const FLOWS_DIR = '.flows';
const EXAMPLE_FLOW = `${FLOWS_DIR}/example.yaml`;
const GITIGNORE = '.gitignore';
const IGNORED = [`${FLOWS_DIR}/.runs/`, `${FLOWS_DIR}/.auth/`] as const;
const MAX_GITIGNORE_BYTES = 1_048_576;

/** What {@link initProject} takes. */
export interface InitOptions {
  /** The project directory; it must exist. */
  dir: string;
  /** The app's URL for the `local` env; only its origin is kept. Defaults to {@link DEFAULT_BASE_URL}. */
  baseUrl?: string;
}

/** What {@link initProject} wrote, as paths relative to the project directory. */
export interface InitResult {
  created: string[];
}

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

const originOf = (baseUrl: string): string => {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ConfigError(
      `--base-url "${baseUrl}" is not a URL; use one like ${DEFAULT_BASE_URL}`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new ConfigError('--base-url must start with http:// or https://');
  if (url.username !== '' || url.password !== '')
    throw new ConfigError(
      '--base-url must not carry a user or password; log in with: flowctl login',
    );
  return url.origin;
};

const configText = (baseUrl: string): string =>
  stringify({
    flowsDir: FLOWS_DIR,
    defaultEnv: 'local',
    envs: { local: { baseUrl, loginUrl: '/login' } },
    profiles: { user: { locale: 'en-US' } },
  });

const FLOW_TEXT = stringify({
  name: 'example',
  goal: 'The start page loads without console errors',
  tags: ['smoke'],
  profile: 'user',
  start: '/',
  steps: [{ reload: true }],
  assertions: [{ noConsoleErrors: true }],
});

/**
 * The `.gitignore` text with the evidence and session paths added when no line names them (a leading `/` counts),
 * or `undefined` when nothing is missing.
 *
 * @throws {ConfigError} when `.gitignore` is a symlink, too large or unreadable.
 */
function withIgnores(dir: string): string | undefined {
  const file = join(dir, GITIGNORE);
  let current = '';
  if (exists(file))
    try {
      current = readFileNoFollow(file, MAX_GITIGNORE_BYTES);
    } catch (e) {
      if (e instanceof NoFollowReadError)
        throw new ConfigError(`${file} cannot be updated: ${e.message}`);
      throw e;
    }
  const lines = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = IGNORED.filter((p) => !lines.has(p) && !lines.has(`/${p}`));
  if (missing.length === 0) return undefined;
  const lead = current === '' || current.endsWith('\n') ? '' : '\n';
  return `${current}${lead}${missing.join('\n')}\n`;
}

/**
 * Scaffolds a flowctl project in `dir`: `flowctl.config.yaml` (one `local` env, one `user` profile), `.flows/` with
 * an example flow, and `.flows/.runs/` plus `.flows/.auth/` in `.gitignore`. It runs no model, makes no network
 * call and never touches the trust store, a credential or a session file.
 *
 * @remarks Every refusal is raised before the first write, so a refused run leaves the directory as it was. A rerun
 *   after the config and flow were removed adds no `.gitignore` line twice.
 * @throws {ConfigError} when `dir` is missing, the base URL is not a plain http(s) URL without credentials, the
 *   config or the example flow already exists (the message says to remove it or edit it by hand), or `.flows` or
 *   `.gitignore` is a symlink.
 * @see docs/adr/0046-init-without-trust-store.md
 */
export function initProject(opts: InitOptions): InitResult {
  const { dir } = opts;
  if (!exists(dir)) throw new ConfigError(`${dir} does not exist`);
  const config = configText(originOf(opts.baseUrl ?? DEFAULT_BASE_URL));
  for (const rel of [CONFIG_FILE, EXAMPLE_FLOW])
    if (exists(join(dir, rel)))
      throw new ConfigError(
        `${rel} already exists in ${dir}; init never overwrites. Remove it to start over, or edit it by hand.`,
      );
  const ignore = withIgnores(dir);
  const flows = ensureDirInside(join(dir, FLOWS_DIR), dir);
  writeFileNoFollow(join(flows, 'example.yaml'), FLOW_TEXT);
  writeFileNoFollow(join(dir, CONFIG_FILE), config);
  const created = [CONFIG_FILE, EXAMPLE_FLOW];
  if (ignore !== undefined) {
    writeFileNoFollow(join(dir, GITIGNORE), ignore);
    created.push(GITIGNORE);
  }
  return { created };
}
