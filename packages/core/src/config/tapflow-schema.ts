import { z } from 'zod';
import {
  isTokenEnvName,
  NAME_PATTERN,
  parseRelay,
} from '../foundation/index.js';

const MAX_FLOWS = 64;
const MAX_PATH_LENGTH = 256;

/**
 * True for a path that stays under the config's directory by its text: relative, no `..` segment, no NUL, backslash
 * or drive letter, and not starting with `-` (so it can never read as an option).
 */
export const isContainedPath = (p: string): boolean =>
  p.length > 0 &&
  p.length <= MAX_PATH_LENGTH &&
  !p.includes('\0') &&
  !p.includes('\\') &&
  !p.startsWith('/') &&
  !p.startsWith('-') &&
  !/^[A-Za-z]:/.test(p) &&
  !p.split('/').includes('..');

const RelativePath = z
  .string()
  .refine(
    isContainedPath,
    'use a path relative to the config, without .. or a leading - , a backslash or a drive letter',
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
        path: RelativePath,
        platform: z.enum(['ios', 'android']),
      })
      .strict()
      .optional(),
    flows: z.array(RelativePath).max(MAX_FLOWS).optional(),
    allowedEnvs: z
      .array(z.string().regex(NAME_PATTERN).max(64))
      .max(16)
      .default(['local', 'staging']),
  })
  .strict();

export type Tapflow = z.infer<typeof TapflowSchema>;
