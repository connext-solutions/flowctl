import { startFixture, type Fixture } from '@flowctl/fixture-app';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig, storageStatePath } from '@flowctl/core';
import { cli } from './helpers.js';

let fixture: Fixture;
beforeAll(async () => {
  fixture = await startFixture();
});
afterAll(async () => {
  await fixture.close();
});

describe('flowctl init then replay', () => {
  it('scaffolds a project whose example flow replays and passes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flowctl-cli-init-'));
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    try {
      expect(await cli(['init', '--dir', dir, '--base-url', fixture.url])).toBe(
        0,
      );
      const file = join(dir, 'flowctl.config.yaml');
      const cfg = loadConfig(file);
      const browser = await chromium.launch();
      const context = await browser.newContext({ baseURL: fixture.url });
      const page = await context.newPage();
      await page.goto('/login?as=employee');
      const path = storageStatePath(cfg, 'local', 'user');
      mkdirSync(dirname(path), { recursive: true });
      await context.storageState({ path });
      await browser.close();
      out.length = 0;
      expect(await cli(['replay', '--config', file])).toBe(0);
      expect(out.join('')).toContain('1 passed, 0 failed, 0 flaky, 0 errors');
    } finally {
      vi.restoreAllMocks();
    }
  });
});
