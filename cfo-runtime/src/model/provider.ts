import type { ModelClient, ModelRequest, ModelResponse } from '../domain/types.ts';

/**
 * The live provider, behind the same `ModelClient` interface as the fixtures.
 *
 * Two properties of the model we target are load-bearing, and both are handled
 * here rather than left to callers:
 *
 * 1. It is a reasoning model. A small `max_tokens` is spent entirely on hidden
 *    reasoning, and the API then returns an empty `content` with
 *    `finish_reason: "length"`. That is a FAILED call, not a model that chose to
 *    propose nothing: conflating the two would silently turn a broken pipeline
 *    into "no payments today". So empty content is raised as an error, and the
 *    token budget is set high enough for the reasoning plus the answer.
 * 2. It is slow (tens of seconds). The timeout is generous and configurable, and
 *    the error message says which knob to turn, because a demo button that dies
 *    at 10s looks like a broken product.
 */

export interface ProviderOptions {
  readonly provider?: string;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  /** Must be large: this model spends tokens on reasoning before it answers. */
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly fetchImpl?: typeof fetch;
}

interface ChatCompletionResponse {
  readonly model?: string;
  readonly choices?: readonly {
    readonly message?: { readonly content?: string | null; readonly reasoning?: string | null };
    readonly finish_reason?: string;
    readonly finishReason?: string;
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly reasoning_tokens?: number;
  };
  readonly error?: { readonly message?: string; readonly type?: string };
}

export class ProviderModelClient implements ModelClient {
  readonly id: string;
  readonly provider: string;
  readonly maxTokens: number;
  private readonly opts: Omit<Required<ProviderOptions>, 'fetchImpl' | 'provider'> & { provider: string };
  private readonly fetchImpl: typeof fetch;

  constructor(options: ProviderOptions) {
    this.provider = options.provider ?? 'openai-compatible';
    this.id = `${this.provider}/${options.model}`;
    this.maxTokens = options.maxTokens ?? 6_000;
    this.opts = {
      provider: this.provider,
      model: options.model,
      apiKey: options.apiKey,
      baseUrl: completionsBaseUrl(options.baseUrl ?? 'https://api.openai.com/v1'),
      timeoutMs: options.timeoutMs ?? 120_000,
      maxTokens: this.maxTokens,
      temperature: options.temperature ?? 0,
    };
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async propose(request: ModelRequest): Promise<ModelResponse> {
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);

    try {
      const response = await this.fetchImpl(completionsUrl(this.opts.baseUrl), {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.opts.apiKey}`,
        },
        body: JSON.stringify({
          model: this.opts.model,
          temperature: this.opts.temperature,
          max_tokens: this.opts.maxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
        }),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new ModelCallError(
          `provider returned HTTP ${response.status}: ${body.slice(0, 500)}`,
          response.status,
        );
      }

      const payload = (await response.json()) as ChatCompletionResponse;
      if (payload.error) {
        throw new ModelCallError(`provider error: ${payload.error.message ?? 'unknown'}`);
      }

      const choice = payload.choices?.[0];
      const raw = choice?.message?.content;
      const finishReason = choice?.finish_reason ?? choice?.finishReason ?? 'unknown';

      if (typeof raw !== 'string' || raw.trim() === '') {
        // Never let this look like "proposed nothing".
        throw new ModelCallError(
          finishReason === 'length'
            ? `provider returned empty content with finish_reason=length after ${this.opts.maxTokens} tokens; the reasoning budget was exhausted before an answer. Raise CFO_MODEL_MAX_TOKENS.`
            : `provider returned empty content (finish_reason=${finishReason})`,
        );
      }

      return {
        modelId: payload.model ?? this.opts.model,
        raw,
        latencyMs: performance.now() - started,
      };
    } catch (err) {
      if (err instanceof ModelCallError) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new ModelCallError(
          `model call timed out after ${this.opts.timeoutMs}ms; raise CFO_MODEL_TIMEOUT_MS`,
          504,
        );
      }
      throw new ModelCallError(`model call failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

export class ModelCallError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ModelCallError';
    this.status = status;
  }
}

export interface ProviderConfig {
  readonly provider: string;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxTokens: number;
}

/**
 * Reads `LLM_API_KEY` / `LLM_MODEL` / `LLM_PROVIDER`, with the older `OPENAI_*`
 * names accepted as fallbacks so an existing key keeps working. `LLM_PROVIDER`
 * holds the provider's base URL on this deployment. Returns `undefined` when no
 * key is present, which is what selects fixture mode.
 */
export function providerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderConfig | undefined {
  const apiKey = env.LLM_API_KEY ?? env.OPENAI_API_KEY;
  if (!apiKey) return undefined;
  const model = env.LLM_MODEL ?? env.CFO_MODEL ?? 'gpt-4o-mini';

  /**
   * `LLM_PROVIDER` carries the provider's full base URL on this deployment
   * (e.g. `https://api.tokenfactory.us-north1.nebius.com/v1/`), not a short
   * provider name. There is no separate base-URL variable: `/chat/completions`
   * is appended to whatever is in `LLM_PROVIDER`.
   *
   * A bare name (`openai-compatible`) is still accepted so the same config works
   * against a stock OpenAI endpoint, but a URL is the supported form here.
   */
  const providerValue = env.LLM_PROVIDER ?? DEFAULT_BASE_URL;
  const baseUrl = completionsBaseUrl(
    /^https?:\/\//i.test(providerValue) ? providerValue : DEFAULT_BASE_URL,
  );
  return {
    provider: providerLabel(baseUrl),
    model,
    apiKey,
    baseUrl,
    timeoutMs: Number(env.CFO_MODEL_TIMEOUT_MS ?? 120_000),
    maxTokens: Number(env.CFO_MODEL_MAX_TOKENS ?? 6_000),
  };
}

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/** A stable label for `/health`: the provider host, not the full URL. */
export function providerLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return baseUrl;
  }
}

export function modelClientFromEnv(env: NodeJS.ProcessEnv = process.env): ModelClient | undefined {
  const config = providerConfigFromEnv(env);
  if (!config) return undefined;
  return new ProviderModelClient(config);
}

/**
 * `LLM_PROVIDER` has arrived both as a base URL and as the full completions
 * endpoint, so normalise: strip any trailing `/chat/completions` and any trailing
 * slash, and let the client append the path exactly once.
 */
export function completionsBaseUrl(value: string): string {
  return value
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/+$/, '');
}

export function completionsUrl(value: string): string {
  return `${completionsBaseUrl(value)}/chat/completions`;
}
