#!/usr/bin/env node
// Captures 2x Retina desktop (1440x900) and mobile (390x844) PNG screenshots of Meld routes
// via headless Chrome DevTools Protocol, handling APP_PASSPHRASE login automatically when present.
//
// Usage:
//   npm run ui:snap -- / /plan/tax
//   npm run ui:snap -- --url http://localhost:8081 --api http://localhost:4000 --out /tmp/snap /spending
//   npm run ui:snap -- --theme dark http://localhost:8081/accounts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capturePage, launchCdp, readEnvVar } from './lib/cdp.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function printHelp() {
  console.log(`Usage: npm run ui:snap -- [options] [paths_or_urls...]

Options:
  --url <baseUrl>        Web app origin (default: MELD_UI_URL or http://localhost:8081)
  --api <apiUrl>         API origin for passphrase login (default: EXPO_PUBLIC_API_URL or http://localhost:4000)
  --out <dir>            Output directory (default: /tmp/meld-ui-snap)
  --theme <light|dark>   Theme to force in localStorage & media features (default: light)
  --help, -h             Show this help`);
}

function parseArgs(argv) {
  let baseUrl = process.env.MELD_UI_URL || 'http://localhost:8081';
  let apiUrl = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000';
  let outDir = '/tmp/meld-ui-snap';
  let theme = 'light';
  const targets = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--url') {
      baseUrl = argv[++i] || '';
    } else if (arg === '--api') {
      apiUrl = argv[++i] || '';
    } else if (arg === '--out') {
      outDir = argv[++i] || '';
    } else if (arg === '--theme') {
      theme = argv[++i] === 'dark' ? 'dark' : 'light';
    } else if (!arg.startsWith('--')) {
      targets.push(arg);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!baseUrl) throw new Error('Missing value for --url');
  if (!outDir) throw new Error('Missing value for --out');
  if (targets.length === 0) targets.push('/');

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiUrl: apiUrl.replace(/\/+$/, ''),
    outDir: resolve(outDir),
    theme,
    targets,
  };
}

async function resolveAuthToken(baseUrl, apiUrl) {
  const passphrase = readEnvVar(root, 'APP_PASSPHRASE');
  if (!passphrase) return null;

  const endpoints = [...new Set([`${apiUrl}/auth/login`, `${baseUrl}/api/auth/login`])];
  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      if (data?.token) return data.token;
    } catch {
      // Try next candidate login endpoint.
    }
  }
  console.warn('Warning: APP_PASSPHRASE is set, but automatic login did not return a token; continuing without session token.');
  return null;
}

function toTargetUrl(target, baseUrl) {
  if (/^https?:\/\//i.test(target)) return target;
  const path = target.startsWith('/') ? target : `/${target}`;
  return `${baseUrl}${path}`;
}

function slugForUrl(urlStr) {
  const u = new URL(urlStr);
  const raw = `${u.pathname}${u.search}`.replace(/^\/+/, '');
  if (!raw) return 'home';
  return raw.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'home';
}

function buildInitScript({ theme, token }) {
  return `(() => {
    try {
      localStorage.setItem('meld.theme', ${JSON.stringify(theme)});
      ${token ? `localStorage.setItem('meld.session', ${JSON.stringify(token)});` : ''}
    } catch {}
  })();`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.outDir, { recursive: true });
  const profileDir = mkdtempSync(join(tmpdir(), 'meld-ui-snap-'));
  const token = await resolveAuthToken(opts.baseUrl, opts.apiUrl);
  const cdp = await launchCdp(profileDir);

  try {
    const viewports = [
      { label: 'desktop-1440', width: 1440, height: 900, mobile: false },
      { label: 'mobile-390', width: 390, height: 844, mobile: true },
    ];
    for (const target of opts.targets) {
      const url = toTargetUrl(target, opts.baseUrl);
      const slug = slugForUrl(url);
      for (const vp of viewports) {
        const buf = await capturePage(cdp, {
          ...vp,
          url,
          theme: opts.theme,
          initScript: buildInitScript({ theme: opts.theme, token }),
        });
        const filePath = join(opts.outDir, `${slug}-${vp.label}.png`);
        writeFileSync(filePath, buf);
        console.log(filePath);
      }
    }
  } finally {
    await cdp.close();
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

await main();
