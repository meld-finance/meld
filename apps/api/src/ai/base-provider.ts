import type { PropertyEstimate, SecurityProfile, VehicleDetails, VehicleEstimate } from '@meld/shared';
import { z } from 'zod';
import { HttpError } from '../lib/http';
import { localDate } from '../lib/networth';
import { EQUITY_EXTRACTION_PROMPT, EquityExtractionSchema, normalizeEquityExtraction } from './equity-extraction';
import { EXTRACTION_PROMPT, ExtractionSchema, normalizeExtraction } from './insurance-extraction';
import { normalizeValuation, valuationPrompt, ValuationSchema } from './property-valuation';
import type {
  AIProvider,
  ChatModelInfo,
  ChatTurnInput,
  ChatTurnResult,
  ExtractedEquityGrant,
  ExtractedPolicy,
} from './provider';
import { normalizeProfiles, ProfilesSchema, profilesPrompt, type SecurityDescription } from './security-profiles';
import { normalizeVehicleValuation, vehicleValuationPrompt, VehicleValuationSchema } from './vehicle-valuation';

/**
 * Shared orchestration for document extraction, asset valuation, and security profiling
 * across full AI providers (Anthropic and OpenRouter).
 */
export abstract class BaseAIProvider implements AIProvider {
  abstract readonly name: string;
  abstract listChatModels(): Promise<ChatModelInfo[]>;
  abstract chat(input: ChatTurnInput): Promise<ChatTurnResult>;

  protected abstract runPdfStructured<T>(opts: {
    filename: string;
    pdf: Buffer;
    prompt: string;
    schema: z.ZodType<T>;
    schemaName: string;
    fallbackError: string;
  }): Promise<T>;

  protected abstract runTextStructured<T>(opts: {
    prompt: string;
    schema: z.ZodType<T>;
    schemaName: string;
    task: string;
    fallbackError: string;
  }): Promise<T>;

  protected abstract searchAndParse<T>(prompt: string, schema: z.ZodType<T>, schemaName: string, task: string): Promise<T>;

  async extractInsurancePolicy(pdf: Buffer): Promise<ExtractedPolicy> {
    const raw = await this.runPdfStructured({
      filename: 'policy.pdf',
      pdf,
      prompt: EXTRACTION_PROMPT,
      schema: ExtractionSchema,
      schemaName: 'policy',
      fallbackError: 'Couldn’t read policy details from this document. Enter them by hand instead.',
    });
    return normalizeExtraction(raw);
  }

  async extractEquityGrantFromPdf(pdf: Buffer): Promise<ExtractedEquityGrant> {
    const raw = await this.runPdfStructured({
      filename: 'grant.pdf',
      pdf,
      prompt: EQUITY_EXTRACTION_PROMPT,
      schema: EquityExtractionSchema,
      schemaName: 'equity_grant',
      fallbackError: 'Couldn’t read RSU grant details from this document. Enter them by hand instead.',
    });
    return normalizeEquityExtraction(raw);
  }

  async extractEquityGrantFromText(text: string): Promise<ExtractedEquityGrant> {
    const raw = await this.runTextStructured({
      prompt: `${EQUITY_EXTRACTION_PROMPT}\n\n---\n\n${text}`,
      schema: EquityExtractionSchema,
      schemaName: 'equity_grant',
      task: 'parse this vesting schedule',
      fallbackError: 'Couldn’t read a vesting schedule from that text. Enter the grant by hand instead.',
    });
    return normalizeEquityExtraction(raw);
  }

  async estimatePropertyValue(address: string): Promise<PropertyEstimate> {
    const raw = await this.searchAndParse(valuationPrompt(address, localDate()), ValuationSchema, 'valuation', 'look up this address');
    const result = normalizeValuation(raw, address);
    if (!('value' in result)) throw new HttpError(422, result.warnings.join(' '));
    return result;
  }

  async estimateVehicleValue(vehicle: VehicleDetails): Promise<VehicleEstimate> {
    const raw = await this.searchAndParse(
      vehicleValuationPrompt(vehicle, localDate()),
      VehicleValuationSchema,
      'vehicle_valuation',
      'look up this vehicle',
    );
    const result = normalizeVehicleValuation(raw);
    if (!('value' in result)) throw new HttpError(422, result.warnings.join(' '));
    return result;
  }

  async profileSecurities(securities: SecurityDescription[]): Promise<(SecurityProfile | null)[]> {
    const raw = await this.runTextStructured({
      prompt: profilesPrompt(securities),
      schema: ProfilesSchema,
      schemaName: 'profiles',
      task: 'look up these holdings',
      fallbackError: 'Couldn’t work out what these holdings contain. Try again later.',
    });
    return normalizeProfiles(raw, securities.length);
  }
}
