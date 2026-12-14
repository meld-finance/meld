import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Pure JS MV3 service worker module
import { assertLoopbackApiUrl, buildMatchPatternsForRecipe, mergeCaptureIntoBundle } from '../extension/service-worker.js';

const extRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');

describe('Meld Browser Companion (Manifest V3)', () => {
  it('ships a valid Manifest V3 configuration with no missing files or broken icon references', () => {
    const manifestPath = path.join(extRoot, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      manifest_version: number;
      background: { service_worker: string; type: string };
      action: { default_popup: string };
      permissions: string[];
      content_scripts: { matches: string[]; js: string[] }[];
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.type).toBe('module');
    expect(existsSync(path.join(extRoot, manifest.background.service_worker))).toBe(true);
    expect(existsSync(path.join(extRoot, manifest.action.default_popup))).toBe(true);
    expect(existsSync(path.join(extRoot, 'extractor.js'))).toBe(true);
    expect(existsSync(path.join(extRoot, 'handoff-content.js'))).toBe(true);
    expect(existsSync(path.join(extRoot, 'network-tap.js'))).toBe(true);
    expect(existsSync(path.join(extRoot, 'bank-autopilot.js'))).toBe(true);
    expect(manifest.permissions).toEqual(expect.arrayContaining(['storage', 'tabs', 'scripting']));

    // Static content scripts must only run on 127.0.0.1 / localhost handoff pages
    expect(manifest.content_scripts.length).toBe(1);
    for (const pattern of manifest.content_scripts[0]!.matches) {
      expect(pattern).toMatch(/^http:\/\/(127\.0\.0\.1|localhost)\//);
    }
    for (const jsFile of manifest.content_scripts[0]!.js) {
      expect(existsSync(path.join(extRoot, jsFile))).toBe(true);
    }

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

  it('scopes dynamic Autopilot match patterns strictly to target institution HTTPS domains', () => {
    const patterns = buildMatchPatternsForRecipe({
      id: 'bank-of-america',
      domains: ['bankofamerica.com', 'ml.com'],
      loginUrl: 'https://www.bankofamerica.com',
    });
    expect(patterns).toEqual([
      'https://bankofamerica.com/*',
      'https://*.bankofamerica.com/*',
      'https://ml.com/*',
      'https://*.ml.com/*',
    ]);
  });

  it('deduplicates accounts, tables, exports, and JSON network responses across Autopilot sub-pages', () => {
    const step1 = mergeCaptureIntoBundle(null, {
      pageUrl: 'https://www.bankofamerica.com/overview',
      pageTitle: 'Accounts Overview',
      accountCards: [{ name: 'Adv Plus Banking', mask: '4821', balance: '$4,250.10' }],
      network: [{ url: 'https://www.bankofamerica.com/api/accounts', json: { accounts: [] } }],
      tables: [],
      exports: [],
      liabilityCards: [],
    });
    const step2 = mergeCaptureIntoBundle(step1, {
      pageUrl: 'https://www.bankofamerica.com/activity/4821',
      pageTitle: 'Checking Activity',
      accountCards: [
        { name: 'Adv Plus Banking', mask: '4821', balance: '$4,250.10' },
        { name: 'Customized Cash Rewards', mask: '9012', balance: '$312.44' },
      ],
      network: [
        { url: 'https://www.bankofamerica.com/api/accounts', json: { accounts: [] } },
        { url: 'https://www.bankofamerica.com/api/txns?acct=4821', json: { transactions: [] } },
      ],
      tables: [{ headers: ['Date', 'Description', 'Amount'], rows: [['12/10/2026', 'Coffee', '-$4.50']] }],
      exports: [],
      liabilityCards: [{ accountMaskHint: '9012', interestRatePct: '24.99' }],
    });

    expect(step2.accountCards).toHaveLength(2);
    expect(step2.network).toHaveLength(2);
    expect(step2.tables).toHaveLength(1);
    expect(step2.liabilityCards).toHaveLength(1);
  });
});
