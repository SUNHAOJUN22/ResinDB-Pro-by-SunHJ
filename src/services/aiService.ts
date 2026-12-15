import { measurement } from '@/lib/designCohort';
import { resolveCorePropertyKey } from '@/lib/quantityRecord';
import type { Product, PropertyValue } from '@/types/index';
import { logger } from '@/lib/logger';
import {
  GOVERNED_AI_PROXY_PATH,
  governedAiFetch,
  isIdentityBearingFieldName,
  type AiPurpose,
} from '@/services/aiGovernance';

const PERSISTENT_STORAGE_KEY = 'resindb-ai-api-config';
const LEGACY_SESSION_KEY_STORAGE_KEY = 'resindb-ai-api-session-key';
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_CONTEXT_PRODUCTS = 20;
const MAX_RESPONSE_BYTES = 100_000;
const MAX_QUERY_CHARS = 4_000;

export interface AiApiConfig {
  /** Fixed to the same-origin governed proxy. */
  endpoint: string;
  /** Browser API keys are prohibited; retained only for source compatibility. */
  apiKey: string;
  model: string;
}

export interface AiInsightOptions {
  query?: string;
  isDeepThinking?: boolean;
  signal?: AbortSignal;
  imagePart?: { inlineData: { data: string; mimeType: string } };
}

export interface ChemicalSuggestion {
  chemicalName: string;
  replacement: string;
  impact: string;
  confidenceScore: number;
  rationale: string;
  formulaUpdate?: string;
}

export interface AiSuggestionEngineResponse {
  overview: string;
  suggestions: ChemicalSuggestion[];
}

interface RecommendationResponse {
  recommendations: Array<{ id: string; reason: string }>;
}

interface ProxyRequestOptions {
  purpose: AiPurpose;
  instructions: string;
  query: string;
  data?: Record<string, unknown>;
  temperature?: number;
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStoredModel(): string {
  if (typeof window === 'undefined') return '';
  try {
    const value = window.localStorage.getItem(PERSISTENT_STORAGE_KEY);
    if (!value) return '';
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) && typeof parsed.model === 'string' ? parsed.model.trim() : '';
  } catch (error) {
    logger.warn('Unable to read governed AI model configuration', error);
    return '';
  }
}

export function getAiConfig(): AiApiConfig {
  return {
    endpoint: GOVERNED_AI_PROXY_PATH,
    apiKey: '',
    model: readStoredModel() || import.meta.env.VITE_AI_MODEL?.trim() || '',
  };
}

function endpointIsGoverned(endpoint: string): boolean {
  const value = endpoint.trim();
  if (!value || value === GOVERNED_AI_PROXY_PATH) return true;
  if (typeof window === 'undefined') return false;
  try {
    const resolved = new URL(value, window.location.origin);
    return resolved.origin === window.location.origin && resolved.pathname === GOVERNED_AI_PROXY_PATH;
  } catch {
    return false;
  }
}

export function saveAiConfig(config: AiApiConfig): void {
  if (config.apiKey.trim()) throw new Error('Browser API keys are prohibited; configure secrets on the server proxy.');
  if (!endpointIsGoverned(config.endpoint)) {
    throw new Error(`AI requests are restricted to the same-origin ${GOVERNED_AI_PROXY_PATH} proxy.`);
  }
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PERSISTENT_STORAGE_KEY, JSON.stringify({ model: config.model.trim() }));
    window.sessionStorage.removeItem(LEGACY_SESSION_KEY_STORAGE_KEY);
  } catch (error) {
    logger.error('Unable to save governed AI model configuration', error);
    throw new Error('This browser blocked AI model settings storage.', { cause: error });
  }
}

export function clearAiConfig(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PERSISTENT_STORAGE_KEY);
    window.sessionStorage.removeItem(LEGACY_SESSION_KEY_STORAGE_KEY);
  } catch (error) {
    logger.error('Unable to clear governed AI settings', error);
    throw new Error('This browser blocked clearing AI settings.', { cause: error });
  }
}

export function isAiConfigured(): boolean {
  return Boolean(getAiConfig().model);
}

function requireModel(): string {
  const model = getAiConfig().model;
  if (!model) throw new Error('AI model is not configured. Select a server-approved model identifier.');
  return model;
}

// Only known numeric measurements from explicitly public records may leave the browser.
// Use registry names and local context aliases, never raw user-authored labels or notes.
function safeProperties(product: Product, contexts = new Map<string, number>()): Array<Record<string, unknown>> {
  if (product.governance?.confidentiality !== 'PUBLIC') return [];
  return Object.keys(product.properties).flatMap(name => {
    const property = resolveCorePropertyKey(name);
    if (!property) return [];
    const item = measurement(product, name);
    if (!item) return [];
    const { value, unit, ...conditions } = item;
    const context = JSON.stringify([property, conditions]);
    if (!contexts.has(context)) contexts.set(context, contexts.size + 1);
    return [{ property, value, unit, conditionGroup: contexts.get(context) }];
  });
}

export function summarizeProducts(products: Product[], limit = MAX_CONTEXT_PRODUCTS): Array<Record<string, unknown>> {
  const records: Array<Record<string, unknown>> = [];
  const contexts = new Map<string, number>();
  for (const product of products) {
    if (records.length >= limit) break;
    const properties = safeProperties(product, contexts);
    if (properties.length) records.push({ recordAlias: 'record-' + (records.length + 1), sourceType: product.governance?.sourceType, properties });
  }
  return records;
}

function normalizeFreeText(value: string, label: string): string {
  const normalized = value.normalize('NFKC').replace(new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  if (normalized.length > MAX_QUERY_CHARS) throw new Error(`${label} exceeds the governed text limit`);
  return normalized;
}

function stripMarkdownFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function parseJson<T>(text: string, fallback: T, context: string): T {
  try {
    return JSON.parse(stripMarkdownFence(text)) as T;
  } catch (error) {
    logger.warn(`Unable to parse ${context} JSON response`, error);
    return fallback;
  }
}

function isRecommendationItem(value: unknown): value is { id: string; reason: string } {
  return isRecord(value) && typeof value.id === 'string' && typeof value.reason === 'string';
}

function normalizeRecommendations(value: unknown): RecommendationResponse {
  if (!isRecord(value) || !Array.isArray(value.recommendations)) return { recommendations: [] };
  return { recommendations: value.recommendations.filter(isRecommendationItem) };
}

function isChemicalSuggestion(value: unknown): value is ChemicalSuggestion {
  return (
    isRecord(value) &&
    typeof value.chemicalName === 'string' &&
    typeof value.replacement === 'string' &&
    typeof value.impact === 'string' &&
    typeof value.rationale === 'string' &&
    (typeof value.confidenceScore === 'number' || typeof value.confidenceScore === 'string') &&
    (value.formulaUpdate === undefined || typeof value.formulaUpdate === 'string')
  );
}

function normalizeChemicalSuggestions(value: unknown): AiSuggestionEngineResponse {
  if (!isRecord(value)) return { overview: '', suggestions: [] };
  const overview = typeof value.overview === 'string' ? value.overview : '';
  const suggestions = Array.isArray(value.suggestions)
    ? value.suggestions.filter(isChemicalSuggestion).slice(0, 3).map((suggestion) => ({
        ...suggestion,
        confidenceScore: Math.max(0, Math.min(100, Number(suggestion.confidenceScore) || 0)),
      }))
    : [];
  return { overview, suggestions };
}

function extractResponseText(payload: unknown): string {
  if (!isRecord(payload)) return '';
  if (typeof payload.text === 'string') return payload.text;
  if (typeof payload.outputText === 'string') return payload.outputText;
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0 || !isRecord(choices[0])) return '';
  const message = choices[0].message;
  return isRecord(message) && typeof message.content === 'string' ? message.content : '';
}

export class AiProxyError extends Error {
  constructor(readonly reason: 'route' | 'access' | 'model' | 'busy' | 'network' | 'timeout' | 'response', message: string) {
    super(message);
  }
}

function proxyFailure(status: number): AiProxyError {
  const message = `AI proxy request failed (${status}).`;
  if (status === 404 || status === 405) return new AiProxyError('route', message);
  if (status === 401 || status === 403) return new AiProxyError('access', message);
  if (status === 400 || status === 422) return new AiProxyError('model', message);
  if (status === 429) return new AiProxyError('busy', message);
  if (status === 408 || status === 504) return new AiProxyError('timeout', message);
  return new AiProxyError('network', message);
}

async function requestProxy(options: ProxyRequestOptions, model = requireModel()): Promise<string> {
  const timeoutMs = options.purpose === 'connectivity' ? 15_000 : REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await governedAiFetch({
      model,
      purpose: options.purpose,
      payload: {
        task: options.purpose,
        instructions: normalizeFreeText(options.instructions, 'AI instructions'),
        query: normalizeFreeText(options.query, 'AI query'),
        temperature: options.temperature ?? 0.3,
        ...(options.data ? { data: options.data } : {}),
      },
      signal: options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal,
    });
    const announced = Number(response.headers.get('content-length'));
    if (Number.isFinite(announced) && announced > MAX_RESPONSE_BYTES) {
      throw new AiProxyError('response', 'AI proxy response is too large to process safely.');
    }
    if (!response.ok) throw proxyFailure(response.status);
    if (response.headers.get('content-type')?.toLowerCase().includes('text/html')) throw new AiProxyError('route', 'AI proxy returned a web page. Check the server route /api/ai/proxy.');
    const reader = response.body?.getReader();
    if (!reader) throw new AiProxyError('response', 'AI proxy returned an empty response.');
    const decoder = new TextDecoder();
    let raw = '';
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new AiProxyError('response', 'AI proxy response is too large to process safely.');
        }
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    if (!raw.trim()) throw new AiProxyError('response', 'AI proxy returned an empty response.');
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return raw;
    }
    const text = extractResponseText(payload);
    if (!text) throw new AiProxyError('response', 'AI proxy returned no readable text content.');
    return text;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (controller.signal.aborted) {
      throw new AiProxyError('timeout', `AI proxy request timed out after ${timeoutMs / 1000} seconds.`);
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

const MATERIALS_INSTRUCTIONS = `Analyze only the supplied de-identified material-property data. Separate observations, calculations, and hypotheses. Never claim certification, external-tool execution, manufacturer facts, or official specifications. State missing evidence explicitly.`;

/** Probe the draft alias without changing the preference used by other requests. */
export async function testAiConnection(model?: string, signal?: AbortSignal): Promise<string> {
  const reply = await requestProxy({
    purpose: 'connectivity', instructions: 'Return exactly OK.', query: 'Connectivity check.', temperature: 0, signal,
  }, model);
  if (reply.trim() !== 'OK') throw new AiProxyError('response', 'AI proxy did not confirm connectivity with OK.');
  return 'OK';
}

export async function getAiInsights(products: Product[], options: AiInsightOptions | string): Promise<string> {
  const input = typeof options === 'string' ? { query: options } : options;
  if (input.imagePart) throw new Error('Browser image egress is disabled; use a governed server-side upload workflow.');
  return requestProxy({
    purpose: 'material-summary',
    signal: input.signal,
    instructions: MATERIALS_INSTRUCTIONS + ' Cite record aliases for numeric claims. Keep distinct condition groups and source types separate. If no records are supplied, answer only the general question. Use the language of the question.',
    query: input.query || 'Summarize the supplied de-identified property records.',
    temperature: input.isDeepThinking ? 0.25 : 0.35,
    data: { records: summarizeProducts(products, 10) },
  });
}

export async function getSmartRecommendations(currentProduct: Product, allProducts: Product[]): Promise<RecommendationResponse> {
  const contexts = new Map<string, number>();
  const targetProperties = safeProperties(currentProduct, contexts);
  if (!targetProperties.length) return { recommendations: [] };
  const candidates = allProducts.filter(product => product.id !== currentProduct.id && safeProperties(product, contexts).length).slice(0, MAX_CONTEXT_PRODUCTS);
  if (candidates.length === 0) return { recommendations: [] };
  const aliases = new Map(candidates.map((product, index) => [`candidate-${index + 1}`, product.id]));
  try {
    const text = await requestProxy({
      purpose: 'material-comparison',
      instructions: `${MATERIALS_INSTRUCTIONS} Return JSON with recommendations using only candidate aliases.`,
      query: 'Select at most three technically relevant alternatives.',
      temperature: 0.2,
      data: {
        target: { recordAlias: 'record-1', properties: targetProperties },
        candidates: candidates.map((product, index) => ({
          candidateAlias: `candidate-${index + 1}`,
          properties: safeProperties(product, contexts),
        })),
      },
    });
    const parsed = normalizeRecommendations(parseJson<unknown>(text, {}, 'recommendations'));
    return {
      recommendations: parsed.recommendations.flatMap((item) => {
        const id = aliases.get(item.id);
        return id && item.reason.trim() ? [{ id, reason: item.reason }] : [];
      }).slice(0, 3),
    };
  } catch (error) {
    logger.error('Governed AI recommendation request failed', error);
    return { recommendations: [] };
  }
}

export async function getChemicalReplacementSuggestions(
  currentFormula: { name: string; expression: string; description: string; unit: string },
  allProducts: Product[],
  targetProperty = 'Durability',
  customNotes?: string,
): Promise<AiSuggestionEngineResponse> {
  const text = await requestProxy({
    purpose: 'formulation-hypothesis',
    instructions: `${MATERIALS_INSTRUCTIONS} Return JSON with overview and up to three testable suggestions.`,
    query: `Develop hypotheses for ${normalizeFreeText(targetProperty, 'Target property')}.`,
    temperature: 0.3,
    data: {
      selectedExpressionUnit: currentFormula.unit.slice(0, 40),
      constraints: normalizeFreeText(customNotes || 'No additional constraints supplied.', 'Constraints'),
      referenceRecords: summarizeProducts(allProducts),
    },
  });
  return normalizeChemicalSuggestions(parseJson<unknown>(text, {}, 'chemical suggestions'));
}

function _normalizeGeneratedProperties(value: unknown): Record<string, PropertyValue> {
  if (!isRecord(value)) return {};
  const result: Record<string, PropertyValue> = {};
  for (const [key, property] of Object.entries(value)) {
    if (!key.trim() || !isRecord(property) || isIdentityBearingFieldName(key)) continue;
    if (typeof property.value !== 'string' && !(typeof property.value === 'number' && Number.isFinite(property.value))) continue;
    result[key] = {
      value: property.value,
      ...(typeof property.unit === 'string' ? { unit: property.unit } : {}),
      ...(typeof property.standard === 'string' ? { standard: property.standard } : {}),
      ...(typeof property.temperature === 'string' ? { temperature: property.temperature } : {}),
    };
  }
  return result;
}

export const aiService = {
  generateProductProperties: async (): Promise<Record<string, PropertyValue>> => {
    throw new Error('Identity-bearing grade/manufacturer property generation is disabled in browser egress.');
  },

  analyzeProduct: async (product: Product): Promise<string> => {
    const [record] = summarizeProducts([product], 1);
    if (!record) throw new Error('No public measurements available for server analysis.');
    return requestProxy({
    purpose: 'record-analysis',
    instructions: MATERIALS_INSTRUCTIONS,
    query: 'Analyze this de-identified resin property record and identify missing validation data.',
    data: { record },
    });
  },
};
