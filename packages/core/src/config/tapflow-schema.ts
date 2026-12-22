import { z } from 'zod';
import {
  isTokenEnvName,
  NAME_PATTERN,
  parseRelay,
} from '../foundation/index.js';

const MAX_FLOWS = 64;
const MAX_PATH_LENGTH = 256;
const ARTIFACT = /\.(?:app\.zip|tar\.gz|tgz|apk)$/i;

const hasControl = (s: string): boolean =>
  [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

/**
 * True for a path that stays under the config's directory by its text: relative, no `..` segment, no control
 * character, backslash, drive letter or `{ } [ ] ( ) ! : " < > |`, no segment that ends in `.` or a space, and not
 * starting with `-` (so it can never read as an option). `glob` also allows `*` and `?`.
 */
export const isContainedPath = (p: string, glob = false): boolean =>
  p.length > 0 &&
  p.length <= MAX_PATH_LENGTH &&
  !hasControl(p) &&
  !p.startsWith('/') &&
  !p.startsWith('-') &&
  !/^[A-Za-z]:/.test(p) &&
  !(glob ? /[\\{}[\]()!:"<>|]/ : /[\\{}[\]()!:"<>|*?]/).test(p) &&
  p.split('/').every((seg) => !/[. ]$/.test(seg));

const FlowGlob = z
  .string()
  .refine(
    (p) => isContainedPath(p, true),
    'use a path relative to the config: no .., leading -, backslash, drive letter or any of { } [ ] ( ) ! : " < > |',
  );

const BuildPath = z
  .string()
  .refine(
    (p) => isContainedPath(p) && ARTIFACT.test(p),
    'use a relative path to a build file ending in .app.zip, .tar.gz, .tgz or .apk, without .., wildcards or a leading -',
  )
  .refine(
    (p) => !p.split('/').some((seg) => seg.startsWith('.')),
    'a build path has no segment that starts with a dot',
  );

/**
 * The optional `tapflow` block: a Tapflow relay that runs mobile flows on a simulator (ADR 0051). The token is never
 * here, only the NAME of the variable that holds it.
 */
export const TapflowSchema = z
  .object({
    relayUrl: z
      .string()
      .refine(
        (v) => parseRelay(v) !== undefined,
        'use ws://, wss://, http:// or https:// with a host and an optional port only: no user, password, path, query or hash',
      ),
    tokenEnv: z
      .string()
      .refine(
        isTokenEnvName,
        'tokenEnv is the NAME of an environment variable (letters, digits, _), not the token',
      ),
    device: z
      .string()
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
