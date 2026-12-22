import { z } from 'zod';
import {
  hasHiddenChars,
  isTokenEnvName,
  NAME_PATTERN,
  parseRelay,
} from '../foundation/index.js';

const MAX_FLOWS = 64;
const MAX_PATH_LENGTH = 256;
const MAX_NAME_LENGTH = 128;
const ARTIFACT = /\.(?:app\.zip|tar\.gz|tgz|apk)$/i;
const FLOW_FILE = /^[^/]+\.ya?ml$/i;

/**
 * True for a path that stays under the config's directory by its text: relative, no `..` segment, no hidden or
 * non-NFC character, backslash, drive letter or `{ } [ ] ( ) ! : " < > |`, no segment that ends in `.` or a space, and
 * not starting with `-` (so it can never read as an option). `glob` also allows `*` and `?`, but never `**`.
 */
export const isContainedPath = (p: string, glob = false): boolean =>
  p.length > 0 &&
  p.length <= MAX_PATH_LENGTH &&
  !hasHiddenChars(p) &&
  !p.startsWith('/') &&
  !p.startsWith('-') &&
  !/^[A-Za-z]:/.test(p) &&
  !(glob ? /[\\{}[\]()!:"<>|]|\*\*/ : /[\\{}[\]()!:"<>|*?]/).test(p) &&
  p.split('/').every((seg) => !/[. ]$/.test(seg));

/** True when no segment of `p` starts with a dot (`.env`, `.git`, `.aws`, and the globs `.*` and `.?`). */
const hasNoDotSegment = (p: string): boolean =>
  !p.split('/').some((seg) => seg.startsWith('.'));

const FlowGlob = z
  .string()
  .max(MAX_PATH_LENGTH, { abort: true })
  .refine(
    (p) =>
      isContainedPath(p, true) &&
      hasNoDotSegment(p) &&
      FLOW_FILE.test(p.split('/').at(-1) ?? ''),
    'use a relative path to a .yaml or .yml file, without .., ** , a dot-leading segment, a leading - or any of \\ { } [ ] ( ) ! : " < > |; * and ? only inside a name',
  );

const BuildPath = z
  .string()
  .max(MAX_PATH_LENGTH, { abort: true })
  .refine(
    (p) => isContainedPath(p) && ARTIFACT.test(p) && hasNoDotSegment(p),
    'use a relative path to a build file ending in .app.zip, .tar.gz, .tgz or .apk, without .., wildcards, a dot-leading segment or a leading -',
  );

/**
 * The optional `tapflow` block: a Tapflow relay that runs mobile flows on a simulator (ADR 0051). The token is never
 * here, only the NAME of the variable that holds it.
 */
export const TapflowSchema = z
  .object({
    relayUrl: z
      .string()
      .max(MAX_PATH_LENGTH, { abort: true })
      .refine(
        (v) => parseRelay(v) !== undefined,
        'use ws://, wss://, http:// or https:// with a host and an optional port only: no user, password, path, query or hash',
      ),
    tokenEnv: z
      .string()
      .max(MAX_NAME_LENGTH, { abort: true })
      .refine(
        isTokenEnvName,
        'tokenEnv is the NAME of an environment variable (letters, digits, _), not the token',
      ),
    device: z
      .string()
      .max(MAX_NAME_LENGTH, { abort: true })
      .regex(
        /^[A-Za-z0-9][A-Za-z0-9._ :()-]{0,127}$/,
        'device is a name of letters, digits and . _ : ( ) - or a space, starting with a letter or digit',
      ),
    build: z
      .object({
        path: BuildPath,
        platform: z.enum(['ios', 'android']),
      })
      .strict()
      .optional(),
    flows: z.array(FlowGlob).max(MAX_FLOWS).optional(),
    allowedEnvs: z
      .array(z.string().regex(NAME_PATTERN).max(64))
      .max(16)
      .default(['local', 'staging']),
  })
  .strict();

export type Tapflow = z.infer<typeof TapflowSchema>;
