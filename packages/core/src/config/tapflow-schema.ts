import { z } from 'zod';

const hasNoCredentials = (value: string): boolean => {
  try {
    const u = new URL(value);
    return u.username === '' && u.password === '';
  } catch {
    return false;
  }
};

const isRelayUrl = (value: string): boolean => {
  try {
    return ['ws:', 'wss:', 'http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/**
 * The optional `tapflow` block: a Tapflow relay that runs mobile flows on a simulator (ADR 0051). The token is never
 * here, only the NAME of the variable that holds it.
 */
export const TapflowSchema = z
  .object({
    relayUrl: z
      .string()
      .refine(isRelayUrl, 'use a ws://, wss://, http:// or https:// URL')
      .refine(
        hasNoCredentials,
        'put no user or password in the URL; the token comes from tokenEnv',
      ),
    tokenEnv: z
      .string()
      .regex(
        /^[A-Za-z_][A-Za-z0-9_]{0,127}$/,
        'tokenEnv is the NAME of an environment variable, not the token',
      ),
    device: z.string().min(1),
    build: z
      .object({
        path: z.string().min(1),
        platform: z.enum(['ios', 'android']),
      })
      .strict()
      .optional(),
    flows: z.array(z.string().min(1)).optional(),
    allowedEnvs: z.array(z.string()).default(['local', 'staging']),
  })
  .strict();

export type Tapflow = z.infer<typeof TapflowSchema>;
