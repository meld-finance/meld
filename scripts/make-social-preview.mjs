// Renders the 1280x640 GitHub Social Preview / OpenGraph card to site/social-preview.png
// using headless Chrome, site/logo.svg, and site/images/home.png.
// Usage: node scripts/make-social-preview.mjs  (CHROME=/path/to/chrome to override)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const logoSvg = readFileSync(join(root, 'site/logo.svg'), 'utf8').replace('<svg ', '<svg width="100%" height="100%" ');
const homePngB64 = readFileSync(join(root, 'site/images/home.png')).toString('base64');
const outFile = join(root, 'site/social-preview.png');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 1280px;
    height: 640px;
    overflow: hidden;
    background: #f7f9fc;
    color: #0f1b2d;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    position: relative;
    width: 1280px;
    height: 640px;
    padding: 52px 54px;
    display: grid;
    grid-template-columns: 560px 1fr;
    gap: 44px;
    align-items: center;
    isolation: isolate;
  }
  .wash {
    position: absolute;
    inset: -120px;
    z-index: -1;
    background:
      radial-gradient(closest-side at 24% 26%, rgb(106 91 226 / 24%), transparent 72%),
      radial-gradient(closest-side at 18% 72%, rgb(76 143 243 / 22%), transparent 72%),
      radial-gradient(closest-side at 78% 72%, rgb(108 207 186 / 24%), transparent 72%);
    filter: blur(42px);
  }
  .left {
    display: flex;
    flex-direction: column;
    height: 100%;
    justify-content: space-between;
    padding: 6px 0;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .logo {
    width: 54px;
    height: 54px;
    flex: none;
    filter: drop-shadow(0 8px 18px rgb(64 51 176 / 20%));
  }
  .wordmark {
    font-size: 32px;
    font-weight: 800;
    letter-spacing: -0.025em;
    color: #0f1b2d;
  }
  .pill {
    margin-left: 4px;
    padding: 5px 12px;
    border-radius: 999px;
    background: #e3f0fd;
    color: #0f66c2;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .copy {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  h1 {
    margin: 0;
    font-size: 46px;
    font-weight: 800;
    line-height: 1.08;
    letter-spacing: -0.03em;
    color: #0f1b2d;
  }
  h1 .soft {
    display: block;
    margin-top: 2px;
    background: linear-gradient(100deg, #4033B0, #2A66E3 55%, #1E9C8A);
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
  }
  .subtitle {
    margin: 0;
    font-size: 19px;
    line-height: 1.45;
    color: #55657a;
    max-width: 530px;
  }
  .footer-meta {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .checks {
    display: flex;
    align-items: center;
    gap: 18px;
    font-size: 15px;
    font-weight: 600;
    color: #27364b;
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .check svg {
    width: 16px;
    height: 16px;
    color: #138a52;
    flex: none;
  }
  .url {
    font-size: 14px;
    font-weight: 600;
    color: #0f66c2;
    letter-spacing: 0.01em;
  }
  .right {
    height: 100%;
    display: flex;
    align-items: center;
  }
  .window {
    width: 100%;
    height: 516px;
    background: #ffffff;
    border: 1px solid #dde5ef;
    border-radius: 16px;
    overflow: hidden;
    box-shadow:
      0 2px 6px rgb(15 27 45 / 6%),
      0 22px 48px rgb(15 27 45 / 14%);
    display: flex;
    flex-direction: column;
  }
  .titlebar {
    height: 30px;
    flex: none;
    background: #f4f7fb;
    border-bottom: 1px solid #e3e8ef;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0 14px;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }
  .dot.red { background: #ff5f57; }
  .dot.yellow { background: #febc2e; }
  .dot.green { background: #28c840; }
  .viewport {
    flex: 1;
    overflow: hidden;
    background: #ffffff;
  }
  .viewport img {
    display: block;
    width: 100%;
    height: auto;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="wash"></div>
    <div class="left">
      <div class="brand-row">
        <div class="logo">${logoSvg}</div>
        <span class="wordmark">Meld</span>
        <span class="pill">Free &amp; open source</span>
      </div>
      <div class="copy">
        <h1>Your whole financial picture.<span class="soft">No subscription, no cloud.</span></h1>
        <p class="subtitle">Accounts, spending, bills, investments, retirement, tax &amp; AI — on your own computer.</p>
      </div>
      <div class="footer-meta">
        <div class="checks">
          <span class="check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>$0, forever</span>
          <span class="check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>No account</span>
          <span class="check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>AGPL-3.0</span>
        </div>
        <div class="url">meld-finance.github.io/meld</div>
      </div>
    </div>
    <div class="right">
      <div class="window">
        <div class="titlebar">
          <span class="dot red"></span>
          <span class="dot yellow"></span>
          <span class="dot green"></span>
        </div>
        <div class="viewport">
          <img src="data:image/png;base64,${homePngB64}" alt="Meld Home screen">
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;

const tmp = mkdtempSync(join(tmpdir(), 'meld-social-'));
try {
  const htmlFile = join(tmp, 'social.html');
  const pngFile = join(tmp, 'social.png');
  writeFileSync(htmlFile, html);
  execFileSync(
    chrome,
    [
      '--headless',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=1280,640',
      `--screenshot=${pngFile}`,
      `file://${htmlFile}`,
    ],
    { stdio: 'ignore' },
  );
  renameSync(pngFile, outFile);
  const bytes = statSync(outFile).size;
  console.log(`site/social-preview.png (1280x640, ${Math.round(bytes / 1024)} KB)`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
