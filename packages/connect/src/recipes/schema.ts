import { z } from 'zod';
import { CanonicalAccountType } from '../types';

/**
 * Tier 1: Trigger or capture the institution's own authenticated QFX/OFX/CSV/FDX export inside
 * the user's active session.
 */
export const ExportTriggerSpec = z.object({
  format: z.enum(['ofx', 'qfx', 'csv', 'fdx']),
  /** URL pattern to intercept if user or script initiates download, OR relative endpoint to fetch in-session. */
  urlPattern: z.string(),
  fetchEndpoint: z.string().optional(),
  method: z.enum(['GET', 'POST']).default('GET'),
});
export type ExportTriggerSpec = z.infer<typeof ExportTriggerSpec>;

/**
 * Tier 2: Tap clean internal REST/GraphQL JSON responses fetched by the bank's SPA as the user
 * views their accounts dashboard. Uses dot-separated paths (e.g. `data.accounts`, `transactions`).
 */
export const NetworkTapSpec = z.object({
  id: z.string(),
  urlPattern: z.string(),
  entity: z.enum(['accounts', 'transactions', 'holdings', 'investment_transactions']),
  /** Dot-separated path to the array in the JSON payload (empty string if root is an array). */
  itemsPath: z.string(),
  fields: z.record(z.string(), z.string()),
  defaultAccountType: CanonicalAccountType.optional(),
  /** Whether positive numbers in `amount` mean outflow ('positive_outflow') or inflow ('negative_outflow'). */
  amountPolarity: z.enum(['positive_outflow', 'negative_outflow']).default('negative_outflow'),
});
export type NetworkTapSpec = z.infer<typeof NetworkTapSpec>;

/**
 * Tier 3: Semantic accessibility / HTML table extractor using header patterns rather than brittle
 * CSS class names.
 */
export const TableExtractorSpec = z.object({
  entity: z.enum(['transactions', 'holdings', 'accounts', 'investment_transactions']),
  /** Regex strings matched case-insensitively against normalized table column headers. */
  columns: z.record(z.string(), z.string()),
  defaultAccountType: CanonicalAccountType.optional(),
  amountPolarity: z.enum(['positive_outflow', 'negative_outflow', 'auto']).default('auto'),
});
export type TableExtractorSpec = z.infer<typeof TableExtractorSpec>;

export const AutopilotRouteSpec = z.object({
  url: z.string().url(),
  label: z.string().min(1),
  kind: z.enum(['accounts', 'holdings', 'activity', 'cost_basis']).optional(),
});
export type AutopilotRouteSpec = z.infer<typeof AutopilotRouteSpec>;

export const InstitutionRecipe = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  domains: z.array(z.string().min(1)),
  loginUrl: z.string().url(),
  defaultAccountType: CanonicalAccountType.default('depository'),
  /** Curated post-login deep links (e.g. Holdings, Activity, Cost Basis) visited by Autopilot. */
  autopilotRoutes: z.array(AutopilotRouteSpec).optional(),
  /** Tier 1: Structured export capture */
  exports: z.array(ExportTriggerSpec).default([]),
  /** Tier 2: Internal SPA JSON response taps */
  networkTaps: z.array(NetworkTapSpec).default([]),
  /** Tier 3: Semantic accessibility/HTML table extractors */
  tables: z.array(TableExtractorSpec).default([]),
});
export type InstitutionRecipe = z.infer<typeof InstitutionRecipe>;
