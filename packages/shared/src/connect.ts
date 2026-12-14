import {
  CanonicalAccountType,
  ConnectorKind,
  FinanceKitSyncPayload,
  SyncEnvelope,
  type InstitutionRecipe,
  type SessionCaptureBundle,
} from '@meld/connect';
import { z } from 'zod';
import { PlaidItemStatus } from './plaid';

export { ConnectorKind, FinanceKitSyncPayload, SyncEnvelope };

export const ConnectionSummary = z.object({
  id: z.string().uuid(),
  kind: ConnectorKind,
  label: z.string(),
  institutionName: z.string().nullable(),
  status: PlaidItemStatus,
  lastError: z.string().nullable(),
  lastSyncedAt: z.string().nullable(),
  accountCount: z.number().int(),
  /** True when the connector can refresh automatically on Meld's 6-hour background schedule. */
  canSyncUnattended: z.boolean(),
  /** Result of the most recent statement `opening + Δ = closing` verification, when applicable. */
  statementVerified: z.boolean().nullable().default(null),
  recipeId: z.string().nullable().default(null),
  loginUrl: z.string().nullable().default(null),
});
export type ConnectionSummary = z.infer<typeof ConnectionSummary>;

export const DirectSyncResult = z.object({
  connectionId: z.string().uuid(),
  accounts: z.number().int(),
  added: z.number().int(),
  promoted: z.number().int(),
  skippedAlerts: z.number().int(),
  holdings: z.number().int(),
  investmentTransactions: z.number().int(),
  liabilities: z.number().int(),
  statementVerified: z.boolean().nullable().default(null),
  statementDiscrepancy: z.number().nullable().default(null),
});
export type DirectSyncResult = z.infer<typeof DirectSyncResult>;

export const CreateDirectOfxRequest = z.object({
  label: z.string().trim().min(1).optional(),
  institutionName: z.string().trim().min(1, 'Enter the institution name'),
  url: z.string().url('Enter a valid OFX server HTTPS URL'),
  org: z.string().trim().min(1, 'Enter the OFX ORG identifier'),
  fid: z.string().trim().min(1, 'Enter the OFX FID identifier'),
  username: z.string().trim().min(1, 'Enter your username'),
  password: z.string().min(1, 'Enter your password or app password'),
  accountId: z.string().trim().min(1, 'Enter the account number'),
  routingId: z.string().trim().optional(),
  brokerId: z.string().trim().optional(),
  accountKind: z.enum(['checking', 'savings', 'credit', 'investment']).default('checking'),
  clientUid: z.string().trim().optional(),
});
export type CreateDirectOfxRequest = z.input<typeof CreateDirectOfxRequest>;

export const CreateIbkrFlexRequest = z.object({
  label: z.string().trim().min(1).optional(),
  token: z.string().trim().min(1, 'Enter your IBKR Flex Web Service token'),
  queryId: z.string().trim().min(1, 'Enter your IBKR Flex Query ID'),
});
export type CreateIbkrFlexRequest = z.input<typeof CreateIbkrFlexRequest>;

export const CreateSchwabRequest = z.object({
  label: z.string().trim().min(1).optional(),
  appKey: z.string().trim().min(1, 'Enter your Schwab App Key'),
  appSecret: z.string().trim().min(1, 'Enter your Schwab App Secret'),
  /** Either an already-obtained refresh token OR an authorization code + redirectUri to exchange. */
  refreshToken: z.string().trim().optional(),
  code: z.string().trim().optional(),
  redirectUri: z.string().url().optional(),
});
export type CreateSchwabRequest = z.input<typeof CreateSchwabRequest>;

export const CreateSimpleFinRequest = z.object({
  label: z.string().trim().min(1).optional(),
  /** Accepts either a one-time base64 SimpleFIN Setup Token OR an already-claimed https://user:pass@... Access URL. */
  tokenOrAccessUrl: z.string().trim().min(1, 'Paste your SimpleFIN Setup Token or Access URL'),
});
export type CreateSimpleFinRequest = z.input<typeof CreateSimpleFinRequest>;

export const StatementImportRequest = z.object({
  filename: z.string().min(1),
  content: z.string().min(1),
  format: z.enum(['auto', 'ofx', 'qfx', 'csv', 'fdx']).default('auto'),
  institutionName: z.string().trim().optional(),
  accountName: z.string().trim().optional(),
  accountMask: z.string().trim().max(6).optional(),
  accountType: CanonicalAccountType.optional(),
  accountSubtype: z.string().trim().optional(),
  openingBalance: z.number().nullable().optional(),
  closingBalance: z.number().nullable().optional(),
});
export type StatementImportRequest = z.input<typeof StatementImportRequest>;

export const ApplePayWebhookRequest = z.object({
  cardOrAccount: z.string().trim().min(1),
  accountMask: z.string().trim().optional(),
  merchant: z.string().trim().min(1),
  amount: z.union([z.number(), z.string().min(1)]),
  currency: z.string().trim().default('USD'),
  timestamp: z.string().optional(),
  transactionId: z.string().optional(),
});
export type ApplePayWebhookRequest = z.input<typeof ApplePayWebhookRequest>;

export const EmailAlertWebhookRequest = z.object({
  from: z.string().optional(),
  subject: z.string().min(1),
  bodyText: z.string().min(1),
  receivedAt: z.string().optional(),
  messageId: z.string().optional(),
});
export type EmailAlertWebhookRequest = z.input<typeof EmailAlertWebhookRequest>;

export const VaultOpenRequest = z.object({
  connectionId: z.string().uuid().optional(),
  recipeId: z.string().trim().optional(),
  customUrl: z.string().url().optional(),
  institutionName: z.string().trim().optional(),
});
export type VaultOpenRequest = z.input<typeof VaultOpenRequest>;

export const ExtensionCaptureRequest = z.object({
  pageUrl: z.string().url(),
  pageTitle: z.string().optional(),
  institutionName: z.string().optional(),
  exports: z
    .array(
      z.object({
        format: z.enum(['ofx', 'qfx', 'csv', 'fdx']),
        url: z.string().optional(),
        filename: z.string().optional(),
        content: z.string(),
      }),
    )
    .default([]),
  network: z
    .array(
      z.object({
        url: z.string(),
        json: z.unknown(),
      }),
    )
    .default([]),
  tables: z
    .array(
      z.object({
        headers: z.array(z.string()),
        rows: z.array(z.array(z.string())),
        accountMaskHint: z.string().nullable().optional(),
        accountNameHint: z.string().nullable().optional(),
      }),
    )
    .default([]),
  accountCards: z
    .array(
      z.object({
        name: z.string(),
        mask: z.string().nullable().optional(),
        balance: z.union([z.string(), z.number()]),
        type: CanonicalAccountType.optional(),
      }),
    )
    .default([]),
  liabilityCards: z
    .array(
      z.object({
        accountMaskHint: z.string().nullable().optional(),
        accountNameHint: z.string().nullable().optional(),
        interestRatePct: z.union([z.string(), z.number()]).nullable().optional(),
        minimumPayment: z.union([z.string(), z.number()]).nullable().optional(),
        nextPaymentDueDate: z.string().nullable().optional(),
        creditLimit: z.union([z.string(), z.number()]).nullable().optional(),
        originationPrincipal: z.union([z.string(), z.number()]).nullable().optional(),
        escrowBalance: z.union([z.string(), z.number()]).nullable().optional(),
      }),
    )
    .default([]),
});
export type ExtensionCaptureRequest = z.input<typeof ExtensionCaptureRequest>;

export type ConnectAccessSettings = {
  /** Masked token for iOS Shortcuts Apple Pay, Email Alert webhooks, and FinanceKit push over Tailscale. */
  webhookTokenMasked: string;
  /** Masked token for the localhost Browser Companion extension. */
  extensionTokenMasked: string;
  /** Local filesystem directory watched for dropped `.ofx`, `.qfx`, `.csv`, `.fdx`, and `.pdf` statements. */
  dropzoneDir: string;
  /** True when the Electron desktop Vault window manager is available. */
  vaultAvailable: boolean;
};

export type ConnectTokenReveal = {
  kind: 'webhook' | 'extension';
  token: string;
};

export const BrowserHandoffState = z.enum([
  'awaiting_browser',
  'extension_claimed',
  'syncing',
  'completed',
  'cancelled',
  'failed',
]);
export type BrowserHandoffState = z.infer<typeof BrowserHandoffState>;

export const BrowserHandoffStartResponse = z.object({
  sessionId: z.string(),
  handoffUrl: z.string().url(),
  institutionName: z.string(),
  loginUrl: z.string().url(),
  openedInDesktopBrowser: z.boolean(),
  extensionDir: z.string(),
});
export type BrowserHandoffStartResponse = z.infer<typeof BrowserHandoffStartResponse>;

export const BrowserHandoffStatus = z.object({
  sessionId: z.string(),
  state: BrowserHandoffState,
  institutionName: z.string(),
  loginUrl: z.string().url(),
  handoffUrl: z.string().url(),
  progressNote: z.string().nullable(),
  progressPercent: z.number().min(0).max(100).nullable().default(null),
  result: DirectSyncResult.nullable(),
  error: z.string().nullable(),
});
export type BrowserHandoffStatus = z.infer<typeof BrowserHandoffStatus>;

/** Parent-child IPC messages between `@meld/api` and Electron's Vault session manager. */
export type DesktopVaultIpcRequest =
  | {
      type: 'vault-open';
      id: number;
      partitionId: string;
      recipe: InstitutionRecipe;
    }
  | {
      type: 'vault-open-external';
      id: number;
      url: string;
    }
  | {
      type: 'vault-reveal-path';
      id: number;
      targetPath: string;
    };

export type DesktopVaultIpcReply =
  | {
      type: 'vault-reply';
      id: number;
      ok: true;
      capture?: SessionCaptureBundle;
    }
  | {
      type: 'vault-reply';
      id: number;
      ok: false;
      cancelled?: boolean;
      switchToBrowser?: boolean;
      error: string;
    };
