/** Environment names a child `tapflow` may inherit; everything else is dropped. */
export const CHILD_ENV_ALLOW: readonly string[] = [
  'PATH',
  'HOME',
  'ANDROID_HOME',
  'ANDROID_SDK_ROOT',
  'DEVELOPER_DIR',
  'JAVA_HOME',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
];

/**
 * Builds the environment of the `tapflow` child from the caller's base environment.
 *
 * @remarks Only `CHILD_ENV_ALLOW` names are copied from `base`, so the caller's other secrets (cloud keys,
 * other tokens) never reach the child. `extra` is added as given and wins; `runFlows` uses it for
 * `TAPFLOW_TOKEN`. Unset values are skipped.
 */
export function childEnv(
  base: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of CHILD_ENV_ALLOW) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}
