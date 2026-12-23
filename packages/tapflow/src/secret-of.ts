const secrets = new WeakMap<object, string>();

/** Remembers the token a result was produced with, so `summarize` can mask it without being told. */
export function rememberSecret<T extends object>(result: T, secret: string): T {
  secrets.set(result, secret);
  return result;
}

/** The token a result was produced with, when it is the object `runFlows` returned (a copy has none). */
export function secretOf(result: object): string | undefined {
  return secrets.get(result);
}
