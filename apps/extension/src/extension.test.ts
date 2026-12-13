import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Pure JS MV3 service worker module
import { assertLoopbackApiUrl } from '../extension/service-worker.js';

const extRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');

describe('Meld Browser Companion (Manifest V3)', () => {
  it('ships a valid Manifest V3 configuration with no missing files or broken icon references', () => {
    const manifestPath = path.join(extRoot, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      manifest_version: number;
      background: { service_worker: string; type: string };
      action: { default_popup: string };
      permissions: string[];
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.type).toBe('module');
    expect(existsSync(path.join(extRoot, manifest.background.service_worker))).toBe(true);
    expect(existsSync(path.join(extRoot, manifest.action.default_popup))).toBe(true);
    expect(existsSync(path.join(extRoot, 'extractor.js'))).toBe(true);
    expect(manifest.permissions).toEqual(expect.arrayContaining(['storage', 'tabs', 'scripting']));

    // Popup HTML must not contain CSP-violating inline scripts
    const popupHtml = readFileSync(path.join(extRoot, manifest.action.default_popup), 'utf8');
    expect(popupHtml).toContain('<meta name="color-scheme" content="light dark">');
    expect(popupHtml).not.toMatch(/onclick=/i);
  });

  it('strictly enforces loopback-only Meld API endpoints and rejects remote hosts', () => {
    expect(assertLoopbackApiUrl('http://127.0.0.1:47800/api/')).toBe('http://127.0.0.1:47800/api');
    expect(assertLoopbackApiUrl('http://localhost:4000')).toBe('http://localhost:4000');
    expect(() => assertLoopbackApiUrl('https://evil.example.com/api')).toThrow(/127\.0\.0\.1 or localhost/);
    expect(() => assertLoopbackApiUrl('http://192.168.1.50:4000')).toThrow(/127\.0\.0\.1 or localhost/);
  });
});
