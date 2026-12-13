import type { DirectSyncResult, FinanceKitSyncPayload } from '@meld/shared';
import { NativeModules, Platform } from 'react-native';

import { api } from './api';
import { API_URL } from './config';

type NativeFinanceKitModule = {
  isAvailable?: () => Promise<boolean> | boolean;
  requestAuthorization?: () => Promise<'authorized' | 'denied' | 'unavailable'>;
  readSnapshot?: (daysBack: number) => Promise<FinanceKitSyncPayload>;
};

function getNativeFinanceKit(): NativeFinanceKitModule | null {
  if (Platform.OS !== 'ios') return null;
  const expoModules = (globalThis as unknown as { expo?: { modules?: Record<string, unknown> } }).expo?.modules;
  const mod = (expoModules?.MeldFinanceKit ?? NativeModules?.MeldFinanceKit) as NativeFinanceKitModule | undefined;
  return mod ?? null;
}

/** True when running inside a native iOS build linked with Apple's managed FinanceKit entitlement. */
export function isNativeFinanceKitAvailable(): boolean {
  return getNativeFinanceKit() !== null;
}

/**
 * Requests read-only on-device FinanceKit permission on iOS (Apple Card, Apple Cash, Apple Savings,
 * and regional Open Banking accounts) and pushes the snapshot directly to Meld over Tailscale/LAN.
 */
export async function syncOnDeviceFinanceKit(daysBack = 730): Promise<DirectSyncResult[]> {
  const native = getNativeFinanceKit();
  if (!native?.requestAuthorization || !native.readSnapshot) {
    throw new Error(
      'Native FinanceKit requires the iOS app build with Apple’s FinanceKit entitlement. On the web or PWA, export your Apple Card OFX/QFX/CSV statement from Wallet or card.apple.com and drop it into Statement Dropzone, or set up the Apple Pay iOS Shortcut below.',
    );
  }
  const status = await native.requestAuthorization();
  if (status !== 'authorized') {
    throw new Error('FinanceKit access was not granted in iOS Settings → Privacy & Security → Wallet.');
  }
  const snapshot = await native.readSnapshot(daysBack);
  return api<DirectSyncResult[]>('/connect/webhooks/financekit', {
    method: 'POST',
    body: JSON.stringify(snapshot),
  });
}

/** Resolves the base API URL visible from the current browser or Tailscale phone session. */
export function resolveWebhookBaseUrl(): string {
  if (API_URL && /^https?:\/\//i.test(API_URL)) {
    return API_URL.replace(/\/$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    const prefix = API_URL?.startsWith('/') ? API_URL.replace(/\/$/, '') : '';
    return `${window.location.origin}${prefix}`;
  }
  return 'http://127.0.0.1:47800/api';
}

export function buildApplePayShortcutSpec(webhookToken: string) {
  const base = resolveWebhookBaseUrl();
  return {
    endpoint: `${base}/connect/webhooks/apple-pay`,
    headers: {
      Authorization: `Bearer ${webhookToken}`,
      'Content-Type': 'application/json',
    },
    sampleBody: JSON.stringify(
      {
        cardOrAccount: 'Card or Pass',
        merchant: 'Merchant',
        amount: 'Amount',
      },
      null,
      2,
    ),
  };
}

export function buildEmailAlertWebhookSpec(webhookToken: string) {
  const base = resolveWebhookBaseUrl();
  return {
    endpoint: `${base}/connect/webhooks/email-alert`,
    curlExample: `curl -X POST "${base}/connect/webhooks/email-alert" \\
  -H "Authorization: Bearer ${webhookToken}" \\
  -H "Content-Type: application/json" \\
  -d '{"from":"alerts@chase.com","subject":"Your $24.50 transaction with Trader Joes","bodyText":"A charge of $24.50 at TRADER JOES on card ending in 4821 was authorized."}'`,
  };
}
