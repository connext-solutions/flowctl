import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (name: string): string =>
  readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

describe('test seams of CliDeps are never set by the real CLI', () => {
  it.each(['index.ts', 'bin.ts'])('%s does not name a seam', (file) => {
    expect(source(file)).not.toMatch(
      /tapflowBin|runFlows|uploadBuild|skipTtyCheck/,
    );
  });

  it('index.ts hands over the store and the environment only', () => {
    expect(source('index.ts')).toContain(
      'runCli(argv, { openStore: openTrustStore, env: process.env })',
    );
  });
});
