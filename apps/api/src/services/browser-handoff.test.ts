import { existsSync } from 'node:fs';
import path from 'node:path';
import { INSTITUTION_RECIPES } from '@meld/connect';
import { describe, expect, it } from 'vitest';
import {
  assertLoopbackRequest,
  createBrowserHandoffSession,
  getBrowserHandoffSession,
  renderBrowserHandoffHtml,
  resolveBrowserExtensionDir,
  toBrowserHandoffStatus,
} from './browser-handoff';

describe('Browser Handoff Service', () => {
  it('enforces strict loopback-only IP access on handoff endpoints', () => {
    expect(() => assertLoopbackRequest('127.0.0.1')).not.toThrow();
    expect(() => assertLoopbackRequest('::1')).not.toThrow();
    expect(() => assertLoopbackRequest('::ffff:127.0.0.1')).not.toThrow();
    expect(() => assertLoopbackRequest('192.168.1.42')).toThrow(/127\.0\.0\.1/);
    expect(() => assertLoopbackRequest('100.80.12.4')).toThrow(/127\.0\.0\.1/);
    expect(() => assertLoopbackRequest(undefined)).toThrow(/127\.0\.0\.1/);
  });

  it('locates the unpacked Manifest V3 Browser Companion directory', () => {
    const dir = resolveBrowserExtensionDir();
    expect(existsSync(path.join(dir, 'manifest.json'))).toBe(true);
  });

  it('creates capability-scoped handoff sessions and renders valid accessible HTML5', () => {
    const bofa = INSTITUTION_RECIPES.find((r) => r.id === 'bank-of-america')!;
    const session = createBrowserHandoffSession({
      recipe: bofa,
      apiBaseUrl: 'http://127.0.0.1:4000/',
    });

    expect(session.handoffUrl).toBe(`http://127.0.0.1:4000/connect/browser-handoff/${session.sessionId}`);
    expect(getBrowserHandoffSession(session.sessionId).recipe.id).toBe('bank-of-america');
    expect(toBrowserHandoffStatus(session).state).toBe('awaiting_browser');

    const html = renderBrowserHandoffHtml({
      session,
      extensionToken: 'ext_test_token_123',
      canRevealInFinder: true,
    });

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('Connect Bank of America');
    expect(html).toContain('Bitwarden, RoboForm, 1Password, and Passkeys');
    expect(html).toContain('id="meld-handoff-bootstrap"');
    expect(html).toContain('ext_test_token_123');
    expect(html).not.toMatch(/onclick=/i);
  });
});
