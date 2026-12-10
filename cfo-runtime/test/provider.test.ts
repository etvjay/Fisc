import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  ProviderModelClient,
  ModelCallError,
  providerConfigFromEnv,
  completionsUrl,
} from '../src/model/provider.ts';

/**
 * The live provider is exercised through an injected `fetch`, so the contract with
 * the provider is verified without a key and without the network — including the
 * failure mode a reasoning model produces: the token budget is spent on hidden
 * reasoning, and the API returns empty `content` with `finish_reason: "length"`.
 * That must never be read as "the CFO decided not to pay anyone".
 */

const request = { system: 'sys', user: 'user', promptHash: 'sha256:abc' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(
  fetchImpl: typeof fetch,
  overrides: Partial<ConstructorParameters<typeof ProviderModelClient>[0]> = {},
) {
  return new ProviderModelClient({
    model: 'zai-org/GLM-5.3-Flash',
    apiKey: 'sk-test',
    baseUrl: 'https://api.example.test/v1',
    fetchImpl,
    ...overrides,
  });
}

describe('provider — request shape', () => {
  test('sends a reasoning-sized token budget and JSON mode', async () => {
    let body: Record<string, unknown> | undefined;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({ model: 'm', choices: [{ message: { content: '{"intents":[]}' }, finish_reason: 'stop' }] });
    }) as unknown as typeof fetch;

    const response = await client(fetchImpl).propose(request);
    assert.equal(response.raw, '{"intents":[]}');
    assert.equal(body?.max_tokens, 6000, 'must clear the reasoning budget');
    assert.deepEqual(body?.response_format, { type: 'json_object' });
    assert.equal(body?.temperature, 0);
  });

  test('sends both messages and the bearer token', async () => {
    let auth: string | undefined;
    let parsed: { messages?: { role: string; content: string }[] } | undefined;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      auth = (init?.headers as Record<string, string>)['authorization'];
      parsed = JSON.parse(String(init?.body)) as typeof parsed;
      return json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    }) as unknown as typeof fetch;

    await client(fetchImpl).propose(request);
    assert.equal(auth, 'Bearer sk-test');
    assert.equal(parsed?.messages?.length, 2);
    assert.equal(parsed?.messages?.[0]?.role, 'system');
    assert.equal(parsed?.messages?.[1]?.role, 'user');
  });
});

describe('provider — failures are loud and specific', () => {
  test('empty content with finish_reason=length is an error naming the token knob', async () => {
    const fetchImpl = (async () =>
      json({ choices: [{ message: { content: '' }, finish_reason: 'length' }] })) as unknown as typeof fetch;
    await assert.rejects(
      () => client(fetchImpl).propose(request),
      (err: unknown) => {
        assert.ok(err instanceof ModelCallError);
        assert.match(err.message, /empty content/);
        assert.match(err.message, /CFO_MODEL_MAX_TOKENS/);
        return true;
      },
    );
  });

  test('empty content for any other reason is still an error', async () => {
    const fetchImpl = (async () =>
      json({ choices: [{ message: { content: null }, finish_reason: 'stop' }] })) as unknown as typeof fetch;
    await assert.rejects(() => client(fetchImpl).propose(request), /empty content/);
  });

  test('a provider-level error object is surfaced', async () => {
    const fetchImpl = (async () =>
      json({ error: { message: 'model not found: zai-org/GLM-5.3-Flash' } })) as unknown as typeof fetch;
    await assert.rejects(
      () => client(fetchImpl).propose(request),
      /model not found/,
    );
  });

  test('a non-2xx status is surfaced with its status code', async () => {
    const fetchImpl = (async () => new Response('upstream exploded', { status: 502 })) as unknown as typeof fetch;
    await assert.rejects(
      () => client(fetchImpl).propose(request),
      (err: unknown) => {
        assert.ok(err instanceof ModelCallError);
        assert.equal(err.status, 502);
        return true;
      },
    );
  });

  test('an aborted call reports a timeout and names the timeout knob', async () => {
    const fetchImpl = (async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }) as unknown as typeof fetch;
    await assert.rejects(
      () => client(fetchImpl, { timeoutMs: 10 }).propose(request),
      /timed out.*CFO_MODEL_TIMEOUT_MS/s,
    );
  });

  test('a network failure is wrapped, not leaked as a TypeError', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await assert.rejects(
      () => client(fetchImpl).propose(request),
      (err: unknown) => {
        assert.ok(err instanceof ModelCallError);
        assert.match(err.message, /fetch failed/);
        return true;
      },
    );
  });
});

describe('provider — configuration', () => {
  test('LLM_PROVIDER is the base URL, and the model id and budget come through', () => {
    const cfg = providerConfigFromEnv({
      LLM_PROVIDER: 'https://api.tokenfactory.us-north1.nebius.com/v1/',
      LLM_MODEL: 'zai-org/GLM-5.3-Flash',
      LLM_API_KEY: 'sk-test',
    } as NodeJS.ProcessEnv);
    assert.ok(cfg);
    // Trailing slash normalised away; the path is appended exactly once.
    assert.equal(cfg.baseUrl, 'https://api.tokenfactory.us-north1.nebius.com/v1');
    assert.equal(cfg.provider, 'api.tokenfactory.us-north1.nebius.com');
    assert.equal(cfg.model, 'zai-org/GLM-5.3-Flash');
    assert.equal(cfg.maxTokens, 6000);
    assert.equal(cfg.timeoutMs, 120000);
  });

  test('there is no separate base-URL variable: LLM_BASE_URL is ignored', () => {
    const cfg = providerConfigFromEnv({
      LLM_PROVIDER: 'https://real.example.test/v1',
      LLM_BASE_URL: 'https://wrong.example.test/v1',
      LLM_API_KEY: 'sk',
    } as NodeJS.ProcessEnv);
    assert.equal(cfg?.baseUrl, 'https://real.example.test/v1');
  });

  test('a bare provider name falls back to the stock OpenAI base URL', () => {
    const cfg = providerConfigFromEnv({
      LLM_PROVIDER: 'openai-compatible',
      LLM_API_KEY: 'sk',
    } as NodeJS.ProcessEnv);
    assert.equal(cfg?.baseUrl, 'https://api.openai.com/v1');
    assert.equal(cfg?.provider, 'api.openai.com');
  });

  test('the base URL joins to /chat/completions without a double slash', async () => {
    let url: string | undefined;
    const cfg = providerConfigFromEnv({
      LLM_PROVIDER: 'https://api.tokenfactory.us-north1.nebius.com/v1/',
      LLM_MODEL: 'zai-org/GLM-5.3-Flash',
      LLM_API_KEY: 'sk-test',
    } as NodeJS.ProcessEnv)!;
    const client = new ProviderModelClient({
      ...cfg,
      fetchImpl: (async (u: string) => {
        url = u;
        return json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
      }) as unknown as typeof fetch,
    });
    await client.propose(request);
    assert.equal(url, 'https://api.tokenfactory.us-north1.nebius.com/v1/chat/completions');
  });

  test('no key means no live client', () => {
    assert.equal(providerConfigFromEnv({} as NodeJS.ProcessEnv), undefined);
  });

  test('the budget and timeout knobs are respected', () => {
    const cfg = providerConfigFromEnv({
      LLM_API_KEY: 'sk',
      CFO_MODEL_MAX_TOKENS: '9000',
      CFO_MODEL_TIMEOUT_MS: '180000',
    } as NodeJS.ProcessEnv);
    assert.equal(cfg?.maxTokens, 9000);
    assert.equal(cfg?.timeoutMs, 180000);
  });

  test('the client id reports provider and model for /health', () => {
    const c = client((async () => json({})) as unknown as typeof fetch, { provider: 'openai-compatible' });
    assert.equal(c.id, 'openai-compatible/zai-org/GLM-5.3-Flash');
  });
});

describe('provider — LLM_PROVIDER has arrived as both a base URL and a full endpoint', () => {
  test('a value that already ends in /chat/completions is not doubled', async () => {
    let url: string | undefined;
    const client = new ProviderModelClient({
      model: 'm',
      apiKey: 'k',
      baseUrl: 'https://api.example.test/v1/chat/completions',
      fetchImpl: (async (u: string) => {
        url = u;
        return json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
      }) as unknown as typeof fetch,
    });
    await client.propose(request);
    assert.equal(url, 'https://api.example.test/v1/chat/completions');
  });

  test('config from the real environment shape produces one correct URL', () => {
    const cfg = providerConfigFromEnv({
      LLM_PROVIDER: 'https://api.tokenfactory.us-north1.nebius.com/v1/chat/completions',
      LLM_MODEL: 'zai-org/GLM-5.3-Flash',
      LLM_API_KEY: 'sk',
    } as NodeJS.ProcessEnv);
    assert.equal(
      completionsUrl(cfg!.baseUrl),
      'https://api.tokenfactory.us-north1.nebius.com/v1/chat/completions',
    );
    assert.equal(cfg!.provider, 'api.tokenfactory.us-north1.nebius.com');
  });
});
