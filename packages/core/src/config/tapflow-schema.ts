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
const MAX_DOUBLE_STAR = 2;
const MAX_STARS = 3;
const stars = (seg: string): number => seg.split('*').length - 1;
const ARTIFACT = /\.(?:app\.zip|tar\.gz|tgz|apk)$/i;
const FLOW_FILE = /^[^/]+\.ya?ml$/i;
const TOOL_DIRS: ReadonlySet<string> = new Set(['.tapflow', '.maestro']);

/**
 * True for a path that stays under the config's directory by its text: relative, no `..` segment, no hidden character,
 * backslash, drive letter or `{ } [ ] ( ) ! : " < > |`, no segment that ends in `.` or a space, and not starting with
 * `-` (so it can never read as an option). `glob` also allows `*` inside a name (never `?`) and `**` as a whole segment (at
 * most twice), never joined to other characters.
 */
export const isContainedPath = (p: string, glob = false): boolean => {
  const segs = p.split('/');
  return (
    p.length > 0 &&
    p.length <= MAX_PATH_LENGTH &&
    !hasHiddenChars(p) &&
    !p.startsWith('/') &&
    !p.startsWith('-') &&
    !/^[A-Za-z]:/.test(p) &&
    !(glob ? /[\\{}[\]()!:"<>|?]/ : /[\\{}[\]()!:"<>|*?]/).test(p) &&
    segs.every(
      (seg) => !/[. ]$/.test(seg) && (!seg.includes('**') || seg === '**'),
    ) &&
    segs.filter((seg) => seg === '**').length <= MAX_DOUBLE_STAR
  );
};

/**
 * True when no segment of `p` starts with a dot. With `toolDir`, the first segment may be exactly `.tapflow` or
 * `.maestro`, the folders those tools keep their flows in; a wildcard never matches a dot-leading name.
 */
const hasNoDotSegment = (p: string, toolDir = false): boolean =>
  p
    .split('/')
    .every(
      (seg, i) =>
        !seg.startsWith('.') || (toolDir && i === 0 && TOOL_DIRS.has(seg)),
    );

const nfc = (s: string): string => s.normalize('NFC');

const FlowGlob = z
  .string()
  .max(MAX_PATH_LENGTH, { abort: true })
  .transform(nfc)
  .pipe(
    z
      .string()
      .refine(
        (p) =>
          isContainedPath(p, true) &&
          hasNoDotSegment(p, true) &&
          FLOW_FILE.test(p.split('/').at(-1) ?? '') &&
          p.split('/').at(-1) !== '**' &&
          p.split('/').every((seg) => seg === '**' || stars(seg) <= MAX_STARS),
        'use a relative path to a .yaml or .yml file, without .., a leading -, a dot-leading segment (only .tapflow or .maestro first), or any of \\ { } [ ] ( ) ! : " < > |; at most 3 * in a name (no ?), ** only as a whole segment',
      ),
  );

const BuildPath = z
  .string()
  .max(MAX_PATH_LENGTH, { abort: true })
  .transform(nfc)
  .pipe(
    z
      .string()
      .refine(
        (p) => isContainedPath(p) && ARTIFACT.test(p) && hasNoDotSegment(p),
        'use a relative path to a build file ending in .app.zip, .tar.gz, .tgz or .apk, without .., wildcards, a dot-leading segment or a leading -',
      ),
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
