# Meld Browser Companion (Manifest V3)

Zero-password browser extension that syncs any logged-in bank, credit card, brokerage, or 401(k) tab directly to Meld on `127.0.0.1`.

## Install (Unpacked in Chrome, Brave, Arc, or Edge)

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose `apps/extension/extension` inside this repository.
3. In Meld, open **Accounts → Connect → Browser Companion**, copy your local **Companion Pairing Token**, and paste it into the extension's **Local Meld Pairing** section.

## Security Boundaries

- **Loopback-only:** `assertLoopbackApiUrl` enforces `http://127.0.0.1:*` or `http://localhost:*` and refuses remote hosts.
- **Scoped Bearer Token:** Authenticates against Meld's `/connect/extension/*` endpoints with an AES-256-GCM encrypted token that can be rotated anytime from Meld without touching your passphrase.
- **On-Demand User Gesture:** Financial snapshots are extracted only when you click **Sync Current Tab** or **Sync Open Tabs**. Meld never sees or stores your bank username, password, or session cookies.
