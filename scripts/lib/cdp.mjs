import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function readEnvVar(root, name) {
  if (process.env[name]) return process.env[name];
  const envPath = join(root, '.env');
  if (!existsSync(envPath)) return null;
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`));
    if (m) return m[1].replace(/^['"]|['"]$/g, '');
  }
  return null;
}

export function findChrome() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error('Could not find Chrome/Chromium binary. Set CHROME=/path/to/chrome.');
}

export function terminateProcess(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolveDone) => {
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      resolveDone();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolveDone();
    });
    try { proc.kill('SIGTERM'); } catch {
      clearTimeout(timer);
      resolveDone();
    }
  });
}

export async function launchCdp(profileDir) {
  const chromePath = findChrome();
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  const wsUrl = await new Promise((resolveWs, reject) => {
    let logs = '';
    const timer = setTimeout(() => reject(new Error(`Timed out starting Chrome DevTools:\n${logs}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      logs += chunk.toString();
      const m = logs.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolveWs(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited with code ${code}:\n${logs}`));
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolveOpen, reject) => {
    ws.addEventListener('open', resolveOpen, { once: true });
    ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket error: ${e.message ?? 'unknown'}`)), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(`CDP ${msg.error.message}`));
      else res(msg.result);
    }
  });

  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const id = nextId++;
      pending.set(id, { resolve: res, reject: rej });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });

  const close = async () => {
    ws.close();
    await terminateProcess(proc);
  };

  return { send, close };
}

export async function waitForPageReady(cdp, sessionId, { expectSvg = false, extraMs = 600 } = {}) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const { result } = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => {
          if (document.readyState !== 'complete') return false;
          const text = document.body?.innerText || '';
          if (!text.trim() || text.includes('Loading…') || text.includes('Checking your accounts') || text.includes('Checking Tailscale…')) return false;
          if (${expectSvg}) {
            const svgs = [...document.querySelectorAll('svg')];
            if (!svgs.some((s) => s.getBoundingClientRect().width > 100)) return false;
          }
          return true;
        })()`,
        returnByValue: true,
      },
      sessionId,
    );
    if (result.value) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  await cdp.send(
    'Runtime.evaluate',
    {
      expression: `(() => {
        const style = document.createElement('style');
        style.textContent = '::-webkit-scrollbar{display:none!important}*{scrollbar-width:none!important}';
        document.head.appendChild(style);
      })()`,
    },
    sessionId,
  );
  await new Promise((r) => setTimeout(r, extraMs));
}

export async function capturePage(
  cdp,
  { url, width, height, mobile = false, theme = 'light', initScript = null, expectSvg = false, extraMs = 600, prepareExpression = null },
) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile }, sessionId);
    await cdp.send(
      'Emulation.setEmulatedMedia',
      {
        media: 'screen',
        features: [
          { name: 'prefers-color-scheme', value: theme },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      },
      sessionId,
    );
    if (initScript) {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript }, sessionId);
    }
    await cdp.send('Page.navigate', { url }, sessionId);
    await waitForPageReady(cdp, sessionId, { expectSvg, extraMs });

    let clip = { x: 0, y: 0, width, height };
    if (prepareExpression) {
      const { result, exceptionDetails } = await cdp.send(
        'Runtime.evaluate',
        { expression: prepareExpression, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (exceptionDetails) {
        throw new Error(`Prepare script failed for ${url}: ${JSON.stringify(exceptionDetails)}`);
      }
      clip = result.value;
      if (!clip || clip.width <= 0 || clip.height <= 0) {
        throw new Error(`Invalid screenshot clip for ${url}: ${JSON.stringify(clip)}`);
      }
    }

    const { data } = await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', clip: { ...clip, scale: 1 } },
      sessionId,
    );
    return Buffer.from(data, 'base64');
  } finally {
    await cdp.send('Target.disposeBrowserContext', { browserContextId });
  }
}

export function renderHtmlToPng({ html, width, height, outPath, transparent = false, prefix = 'meld-chrome-' }) {
  const chrome = findChrome();
  const tmp = mkdtempSync(join(tmpdir(), prefix));
  try {
    const htmlFile = join(tmp, 'page.html');
    const pngFile = join(tmp, 'page.png');
    writeFileSync(htmlFile, html);
    execFileSync(
      chrome,
      [
        '--headless',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        ...(transparent ? ['--default-background-color=00000000'] : []),
        `--window-size=${width},${height}`,
        `--screenshot=${pngFile}`,
        `file://${htmlFile}`,
      ],
      { stdio: 'ignore' },
    );
    renameSync(pngFile, outPath);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
