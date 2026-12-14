import type { DirectOfxInstitutionPreset, InstitutionRecipe } from '@meld/connect';
import type {
  ApplePayWebhookRequest,
  BrowserHandoffStartResponse,
  BrowserHandoffStatus,
  ConnectAccessSettings,
  ConnectionSummary,
  ConnectTokenReveal,
  CreateDirectOfxRequest,
  CreateIbkrFlexRequest,
  CreateSchwabRequest,
  CreateSimpleFinRequest,
  DirectSyncResult,
  EmailAlertWebhookRequest,
  StatementImportRequest,
  VaultOpenRequest,
} from '@meld/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../api';
import { syncOnDeviceFinanceKit } from '../financekit';
import { keys, useInvalidateFinancialData } from './keys';

export type ConnectRecipesResponse = {
  recipes: InstitutionRecipe[];
  directOfxPresets: DirectOfxInstitutionPreset[];
};

export function useConnections() {
  return useQuery({
    queryKey: keys.connections,
    queryFn: () => api<ConnectionSummary[]>('/connections'),
  });
}

export function useConnectRecipes() {
  return useQuery({
    queryKey: keys.connectRecipes,
    queryFn: () => api<ConnectRecipesResponse>('/connect/recipes'),
  });
}

export function useConnectAccess() {
  return useQuery({
    queryKey: keys.connectAccess,
    queryFn: () => api<ConnectAccessSettings>('/connect/access'),
  });
}

export function useRevealOrRotateConnectToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { kind: 'webhook' | 'extension'; rotate?: boolean }) =>
      api<ConnectTokenReveal>('/connect/access/token', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: (_data, vars) => {
      if (vars.rotate) void qc.invalidateQueries({ queryKey: keys.connectAccess });
    },
  });
}

export function useSyncConnection() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (connectionId: string) =>
      api<DirectSyncResult>(`/connections/${connectionId}/sync`, { method: 'POST' }),
    onSettled: invalidate,
  });
}

export function useRemoveConnection() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (connectionId: string) => api(`/connections/${connectionId}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}

export function useOpenVaultSession() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: VaultOpenRequest) =>
      api<DirectSyncResult>('/connect/vault/open', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useStartBrowserHandoff() {
  return useMutation({
    mutationFn: (body: VaultOpenRequest) =>
      api<BrowserHandoffStartResponse>('/connect/browser-handoff', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  });
}

export function fetchBrowserHandoffStatus(sessionId: string) {
  return api<BrowserHandoffStatus>(`/connect/browser-handoff/${encodeURIComponent(sessionId)}/status`);
}

export function cancelBrowserHandoffSession(sessionId: string) {
  return api<BrowserHandoffStatus>(`/connect/browser-handoff/${encodeURIComponent(sessionId)}/cancel`, {
    method: 'POST',
  });
}

export { useInvalidateFinancialData };

export function useCreateDirectOfx() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: CreateDirectOfxRequest) =>
      api<DirectSyncResult>('/connect/direct-ofx', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useCreateIbkrFlex() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: CreateIbkrFlexRequest) =>
      api<DirectSyncResult>('/connect/ibkr-flex', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useCreateSchwab() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: CreateSchwabRequest) =>
      api<DirectSyncResult>('/connect/schwab', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useCreateSimpleFin() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: CreateSimpleFinRequest) =>
      api<DirectSyncResult>('/connect/simplefin', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useImportStatementText() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: StatementImportRequest) =>
      api<DirectSyncResult>('/connect/statements/import', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useImportStatementPdf() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (file: { uri?: string; name: string; mimeType?: string; webFile?: File }) => {
      const form = new FormData();
      if (file.webFile) {
        form.append('file', file.webFile, file.name);
      } else if (file.uri) {
        form.append('file', {
          uri: file.uri,
          name: file.name,
          type: file.mimeType ?? 'application/pdf',
        } as unknown as Blob);
      }
      return api<DirectSyncResult>('/connect/statements/pdf', {
        method: 'POST',
        body: form,
      });
    },
    onSuccess: invalidate,
  });
}

export function useSendApplePayAlert() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: ApplePayWebhookRequest) =>
      api<DirectSyncResult>('/connect/webhooks/apple-pay', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useSendEmailAlert() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (body: EmailAlertWebhookRequest) =>
      api<DirectSyncResult | { skipped: true }>('/connect/webhooks/email-alert', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  });
}

export function useSyncFinanceKit() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (daysBack?: number) => syncOnDeviceFinanceKit(daysBack),
    onSuccess: invalidate,
  });
}
