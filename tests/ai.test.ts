import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { estimateTokens, parseJsonLenient } from '../src/ai/json';
import { analyze, askCorrection, runReportJobs, writeReport } from '../src/ai/pipeline';
import { correctionRequest } from '../src/ai/prompts';
import { AnthropicProvider } from '../src/ai/providers/anthropic';
import { OllamaProvider, detectOllama } from '../src/ai/providers/ollama';
import { OpenAiCompatibleProvider } from '../src/ai/providers/openaiCompatible';
import { createProvider, defaultConfig, isConfigured, providerInfo, suggestModel } from '../src/ai/registry';
import { endsRepeating, repetitionWatch } from '../src/ai/repetition';
import { resumable, type Answers } from '../src/ai/resume';
import { CORRECTION_SCHEMA, PROCESS_SCHEMA, REPORT_SCHEMA, REVIEW_SCHEMA, describeSchema } from '../src/ai/schemas';
import { AiError, isAbort, type AiProvider, type ChatRequest, type ChatResult, type ProviderConfig } from '../src/ai/types';
import { normalizeModel } from '../src/core/model/normalize';
import type { SourceDocument } from '../src/core/import';
import { sampleModel } from '../src/samples/sample';
import { purchaseRaw } from './fixtures/models';

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** Replaces global fetch with a scripted one and records the requests. */
function mockFetch(responder: (call: Captured, n: number) => Response): Captured[] {
  const calls: Captured[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined;
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? request?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const raw = init?.body ?? (request ? await request.text() : undefined);
      const call: Captured = {
        url: String(request?.url ?? input),
        headers,
        body: typeof raw === 'string' && raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      };
      calls.push(call);
      return responder(call, calls.length);
    }),
  );
  return calls;
}

const sse = (events: string[], status = 200): Response =>
  new Response(events.join(''), { status, headers: { 'content-type': 'text/event-stream' } });
const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const config = (overrides: Partial<ProviderConfig>): ProviderConfig => ({ ...defaultConfig('custom'), ...overrides });
const request = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  system: 'SYSTEM',
  context: 'CONTEXT',
  prompt: 'PROMPT',
  schema: { type: 'object' },
  schemaName: 'thing',
  ...overrides,
});

afterEach(() => vi.unstubAllGlobals());

describe('parseJsonLenient', () => {
  it('reads plain, fenced and prefixed JSON', () => {
    expect(parseJsonLenient('{"a":1}').value).toEqual({ a: 1 });
    expect(parseJsonLenient('Here you go:\n```json\n{"a":[1,2,],}\n```\nDone.').value).toEqual({ a: [1, 2] });
    expect(parseJsonLenient('<think>{"not": "this"}</think>{"a":"}"}').value).toEqual({ a: '}' });
  });

  it('salvages the complete part of a truncated answer', () => {
    const cut = '{"name":"P","nodes":[{"id":"a","name":"A"},{"id":"b","name":"B"},{"id":"c","na';
    const parsed = parseJsonLenient(cut);
    expect(parsed.truncated).toBe(true);
    expect(parsed.value).toEqual({ name: 'P', nodes: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
  });

  it.each([
    ['a bracket too many', '{"a":[{"b":"x"]}],"c":["y"]}'],
    ['a brace too many', '{"a":[{"b":"x"}}],"c":["y"]}'],
    ['a missing brace between entries', '{"a":[{"b":"x"],"c":["y"]}'],
    ['a missing bracket', '{"a":[{"b":"x"}],"c":["y"}'],
    ['a list left open before the next field', '{"c":["y","a":[{"b":"x"}]}'],
    ['missing commas', '{"a":[{"b":"x"}]"c":["y"]}'],
    ['commas left over', '{"a":[{"b":"x",},],"c":["y",],}'],
  ])('reads past %s', (_slip, text) => {
    expect(parseJsonLenient(`Sure!\n${text}\nDone.`)).toEqual({ value: { a: [{ b: 'x' }], c: ['y'] }, truncated: false });
  });

  it('reads past an entry left open and line breaks inside a text', () => {
    expect(parseJsonLenient('{"a":[{"b":1,{"b":2}]}').value).toEqual({ a: [{ b: 1 }, { b: 2 }] });
    expect(parseJsonLenient('{"a":"one\ntwo\t}],","b":null}').value).toEqual({ a: 'one\ntwo\t}],', b: null });
    expect(parseJsonLenient('{"a":[{"to":"g","label">Above 10,000","b":false},{"to" "h"}]}').value).toEqual({ a: [{ to: 'g', label: 'Above 10,000', b: false }, { to: 'h' }] });
    expect(parseJsonLenient('{"a":[{"b":"x"],"c":"y"},{"b","z","c":"w"}],"d":[{"e":1],"f":2}').value).toEqual({ a: [{ b: 'x', c: 'y' }, { b: 'z', c: 'w' }], d: [{ e: 1 }], f: 2 });
    expect(parseJsonLenient('{"a":[{"b":"One.","Two."],"c":"y"}]}').value).toEqual({ a: [{ b: 'One.\nTwo.', c: 'y' }] });
    expect(parseJsonLenient('{"a":"They say "later" and wait","b":["x"]}').value).toEqual({ a: 'They say "later" and wait', b: ['x'] });
    // Cut off as well: what was complete is kept.
    expect(parseJsonLenient('{"a":[{"b":"x"]},{"b":"y"},{"b":"z')).toEqual({ value: { a: [{ b: 'x' }, { b: 'y' }] }, truncated: true });
  });

  it('fails clearly when there is no object', () => {
    expect(() => parseJsonLenient('I cannot help with that.')).toThrow(AiError);
  });
});

describe('schemas', () => {
  it('stay within the strict subset every provider accepts', () => {
    const check = (schema: Record<string, unknown>, path: string): void => {
      if (schema.type === 'object') {
        expect(schema.additionalProperties, path).toBe(false);
        const properties = schema.properties as Record<string, Record<string, unknown>>;
        expect(schema.required, path).toEqual(Object.keys(properties));
        for (const [key, value] of Object.entries(properties)) check(value, `${path}.${key}`);
      }
      if (schema.type === 'array') check(schema.items as Record<string, unknown>, `${path}[]`);
      for (const banned of ['minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems']) {
        expect(schema[banned], `${path}.${banned}`).toBeUndefined();
      }
    };
    check(PROCESS_SCHEMA, 'process');
    check(REPORT_SCHEMA, 'report');
    check(REVIEW_SCHEMA, 'review');
  });

  it('can be told to a model in words, for servers that cannot enforce them', () => {
    const text = describeSchema(REPORT_SCHEMA);
    for (const field of ['executiveSummary', 'findings', 'sections', 'actions', 'limitations']) expect(text).toContain(`"${field}": `);
    expect(text).toContain('"severity": "critical" | "high" | "medium" | "low"');
    expect(text).toContain('Array<{');
  });
});

describe('repetition', () => {
  const node = (i: number) =>
    `{"id":"t${i}","type":"task","name":"","lane":"l","eventKind":"none","attachedTo":"","interrupting":true,"loop":"none","description":"","systems":[],"inputs":[],"outputs":[],"duration":"","issues":[]},`;
  const flow = (i: number) => `{"from":"t${i}","to":"t${i + 1}","label":"","isDefault":false},`;
  /** Feeds a text piece by piece and returns how much of it was read before the alarm. */
  const readUntilStuck = (text: string): number | null => {
    const stuck = repetitionWatch();
    for (let end = 7; end < text.length + 7; end += 7) if (stuck(text.slice(0, end))) return Math.min(end, text.length);
    return null;
  };

  it.each([
    ['a word', 'the invoice is '],
    ['blank space', ' \n'],
    ['a sentence', 'Then the clerk checks the invoice against the order and sends it on for approval, unless something is missing. '],
    ['a paragraph', Array.from({ length: 12 }, (_, i) => `Sentence ${i * 37} says something else about step ${i}. `).join('')],
  ])('is noticed soon when it is %s', (_name, piece) => {
    const start = Array.from({ length: 60 }, (_, i) => `Line ${i * 7919} of a real answer. `).join('');
    const read = readUntilStuck(start + piece.repeat(Math.ceil(40_000 / piece.length)));
    expect(read).not.toBeNull();
    expect(read! - start.length).toBeLessThan(piece.length < 200 ? 7_000 : 21_000);
  });

  it('is not mistaken for a long list of similar entries', () => {
    const monotonous = Array.from({ length: 60 }, (_, i) => node(i)).join('') + Array.from({ length: 90 }, (_, i) => flow(i)).join('');
    expect(readUntilStuck(monotonous)).toBeNull();
    expect(endsRepeating(monotonous)).toBe(false);
    expect(readUntilStuck(JSON.stringify(purchaseRaw, null, 2))).toBeNull();
    expect(endsRepeating('{"ok":true}')).toBe(false);
  });

  it('is seen in an answer that was cut off early', () => {
    expect(endsRepeating(`{"name":"${'the '.repeat(100)}`)).toBe(true);
  });
});

describe('Anthropic provider', () => {
  const events = (text: string[], stop = 'end_turn'): string[] => [
    `event: message_start\ndata: ${JSON.stringify({
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 900 },
      },
    })}\n\n`,
    `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
    ...text.map(
      (part) =>
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } })}\n\n`,
    ),
    `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 40 } })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
  ];
  const provider = (model = 'claude-opus-5-5'): AnthropicProvider =>
    new AnthropicProvider({ ...defaultConfig('anthropic'), apiKey: 'sk-ant-test', model });

  it('sends a streaming, cached, schema-constrained request with a refusal fallback', async () => {
    const calls = mockFetch(() => sse(events(['{"a"', ':1}'])));
    const seen: string[] = [];
    let started = 0;
    const result = await provider().chat(request({ onText: (t) => seen.push(t), onStart: () => started++ }));

    expect(result.text).toBe('{"a":1}');
    expect(result.model).toBe('claude-opus-5-5');
    expect(result.usage).toEqual({ inputTokens: 912, outputTokens: 40, cachedTokens: 900 });
    expect(seen).toEqual(['{"a"', '{"a":1}']);
    expect(started).toBe(1);

    const [call] = calls;
    expect(call.url).toContain('https://api.anthropic.com/v1/messages');
    expect(call.headers.authorization).toBe('Bearer sk-ant-test');
    expect(call.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(call.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(call.body).toMatchObject({
      model: 'claude-opus-5-5',
      stream: true,
      max_tokens: 64000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format: { type: 'json_schema', schema: { type: 'object' } } },
      fallbacks: 'default',
      system: 'SYSTEM',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'CONTEXT', cache_control: { type: 'ephemeral' } },
            { type: 'text', text: 'PROMPT' },
          ],
        },
      ],
    });
    // Sampling parameters and thinking budgets are rejected by current models.
    for (const banned of ['temperature', 'top_p', 'top_k']) expect(call.body[banned]).toBeUndefined();
  });

  it('does not ask for a fallback on Haiku', async () => {
    const calls = mockFetch(() => sse(events(['{}'])));
    await provider('claude-haiku-5-5').chat(request());
    expect(calls[0].body.fallbacks).toBeUndefined();
    expect(calls[0].headers['anthropic-beta'] ?? '').not.toContain('server-side-fallback');
  });

  it('reports refusals, truncation and bad keys as typed errors', async () => {
    mockFetch(() => sse(events([''], 'refusal')));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'refusal' });

    mockFetch(() => sse(events(['{"a":'], 'max_tokens')));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'truncated' });

    mockFetch(() => json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'auth', status: 401 });
  });

  it('tests the connection by looking the model up', async () => {
    const calls = mockFetch(() => json({ id: 'claude-opus-5-5', type: 'model', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' }));
    await provider().test();
    expect(calls[0].url).toContain('/v1/models/claude-opus-5-5');

    mockFetch(() => json({ type: 'error', error: { type: 'not_found_error', message: 'no such model' } }, 404));
    await expect(provider('claude-typo').test()).rejects.toMatchObject({ kind: 'modelNotFound' });
  });
});

describe('OpenAI-compatible provider', () => {
  const chunks = (parts: string[], finish = 'stop'): string[] => [
    ...parts.map((content) => `data: ${JSON.stringify({ model: 'm-1', choices: [{ delta: { content } }] })}\n\n`),
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\n`,
    'data: [DONE]\n\n',
  ];
  const provider = (): OpenAiCompatibleProvider =>
    new OpenAiCompatibleProvider(config({ baseUrl: 'https://llm.example/v1/', apiKey: 'key', model: 'm-1' }));

  it('streams a strict JSON-schema completion', async () => {
    const calls = mockFetch(() => sse(chunks(['{"ok"', ':true}'])));
    const result = await provider().chat(request());
    expect(result).toMatchObject({ text: '{"ok":true}', model: 'm-1', usage: { inputTokens: 7, outputTokens: 3 } });
    expect(calls[0].url).toBe('https://llm.example/v1/chat/completions');
    expect(calls[0].headers.authorization).toBe('Bearer key');
    expect(calls[0].body).toMatchObject({
      model: 'm-1',
      stream: true,
      messages: [
        { role: 'system', content: 'SYSTEM' },
        { role: 'user', content: 'CONTEXT\n\nPROMPT' },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'thing', strict: true, schema: { type: 'object' } } },
    });
  });

  it('falls back when the server rejects structured output, and remembers it', async () => {
    const calls = mockFetch((call) => {
      const format = (call.body.response_format as { type?: string } | undefined)?.type;
      return format ? json({ error: { message: `response_format ${format} not supported` } }, 400) : sse(chunks(['{"ok":1}']));
    });
    const p = provider();
    await p.chat(request());
    expect(calls.map((c) => (c.body.response_format as { type?: string } | undefined)?.type)).toEqual(['json_schema', 'json_object', undefined]);
    await p.chat(request());
    expect(calls).toHaveLength(4);
  });

  it('maps errors and cut-off answers', async () => {
    mockFetch(() => json({ error: { message: 'Incorrect API key' } }, 401));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'auth' });
    vi.useFakeTimers(); // a rate limit is retried first
    mockFetch(() => json({ error: { message: 'slow down' } }, 429));
    const limited = expect(provider().chat(request())).rejects.toMatchObject({ kind: 'rateLimit' });
    await vi.runAllTimersAsync();
    await limited;
    vi.useRealTimers();
    mockFetch(() => json({ error: { message: "This model's maximum context length is 8192 tokens" } }, 400));
    await expect(provider().chat(request({ schema: undefined }))).rejects.toMatchObject({ kind: 'tooLong' });
    mockFetch(() => sse(chunks(['{"a":'], 'length')));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'truncated' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'network' });
  });

  it('flags an answer whose stream ended without an end marker', async () => {
    const cut = chunks(['{"a":1']).slice(0, 1);
    mockFetch(() => sse(cut));
    expect(await provider().chat(request())).toMatchObject({ text: '{"a":1', interrupted: true });
    // Servers may send only one of the two markers.
    mockFetch(() => sse([...cut, 'data: [DONE]\n\n']));
    expect((await provider().chat(request())).interrupted).toBe(false);
    mockFetch(() => sse(chunks(['{"a":1}']).slice(0, 2)));
    expect((await provider().chat(request())).interrupted).toBe(false);
  });

  /** A stream that never ends by itself, as a model that is stuck writes it. */
  const endless = (event: string): { response: () => Response; cancelled: () => boolean } => {
    let cancelled = false;
    return {
      cancelled: () => cancelled,
      response: () =>
        new Response(
          new ReadableStream({
            pull: (controller) => controller.enqueue(new TextEncoder().encode(event)),
            cancel: () => {
              cancelled = true;
            },
          }),
        ),
    };
  };

  it.each(['content', 'reasoning_content', 'reasoning'])('stops a model that repeats itself in its %s and tries again without a schema', async (field) => {
    const stuck = endless(`data: ${JSON.stringify({ choices: [{ delta: { [field]: 'the same words ' } }] })}\n\n`);
    const calls = mockFetch((_call, n) => (n === 1 ? stuck.response() : sse(chunks(['{"ok":1}']))));
    const p = provider();
    expect((await p.chat(request())).text).toBe('{"ok":1}');
    // The server is told to stop generating.
    expect(stuck.cancelled()).toBe(true);
    expect(calls.map((c) => 'response_format' in c.body)).toEqual([true, false]);
    await p.chat(request());
    expect('response_format' in calls[2].body).toBe(false);
  });

  it('reports a model that repeats itself every time', async () => {
    const repeated = 'the same words '.repeat(30);
    let calls = mockFetch(() => sse(chunks([repeated], 'length')));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'looping' });
    expect(calls).toHaveLength(2);
    // Google ends such an answer itself.
    calls = mockFetch(() => sse(chunks(['{"a":'], 'content_filter: RECITATION')));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'looping' });
    expect(calls).toHaveLength(2);
    mockFetch(() => sse(chunks([''], 'content_filter: PROHIBITED_CONTENT')));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'refusal' });
  });

  it("keeps Google's reasoning out of the answer", async () => {
    // As gemma-4-26b-a4b-it sends it: marked piece by piece, with the closing tag in front of the answer.
    const piece = (content: string, thought?: boolean): string =>
      `data: ${JSON.stringify({ choices: [{ delta: { content, ...(thought && { extra_content: { google: { thought } } }) } }] })}\n\n`;
    mockFetch(() => sse([piece('<thought>\nThe answer could be {"ok":0}', true), piece(' or not.', true), piece('</thought>{"o'), piece('k":1}'), ...chunks([])]));
    const seen: string[] = [];
    const result = await provider().chat(request({ onText: (text) => seen.push(text) }));
    expect(result.text).toBe('{"ok":1}');
    expect(seen).toEqual(['{"o', '{"ok":1}']);
    // Going round in circles while thinking is noticed as well.
    const calls = mockFetch((_call, n) => (n === 1 ? sse([piece('the same words '.repeat(60), true)]) : sse(chunks(['{"ok":1}']))));
    await provider().chat(request());
    expect(calls).toHaveLength(2);
  });

  it("reads Google's way of refusing a key", async () => {
    mockFetch(() => json([{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }], 400));
    await expect(provider().chat(request())).rejects.toMatchObject({ kind: 'auth', message: 'API key not valid. Please pass a valid API key.' });
  });

  describe('retries', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const busy = (status: number, headers: Record<string, string> = {}, body: unknown = { error: { message: 'busy' } }): Response =>
      new Response(JSON.stringify(body), { status, headers });
    /** Runs the request to its end, letting every wait elapse at once. */
    const settle = async <T,>(promise: Promise<T>): Promise<T> => {
      promise.catch(() => {});
      await vi.runAllTimersAsync();
      return promise;
    };

    it.each([408, 429, 500, 502, 503, 529])('tries again after a temporary %i', async (status) => {
      const calls = mockFetch((_call, n) => (n < 3 ? busy(status) : sse(chunks(['{"ok":1}']))));
      expect((await settle(provider().chat(request()))).text).toBe('{"ok":1}');
      expect(calls).toHaveLength(3);
      // The same request, not a fallback to a looser answer format.
      expect(calls[2].body).toEqual(calls[0].body);
    });

    it('waits as long as the provider asks', async () => {
      const waits: [Response, number][] = [
        [busy(429, { 'retry-after': '20' }), 20_000],
        [busy(429, {}, [{ error: { message: 'quota', details: [{ retryDelay: '34s' }] } }]), 34_000],
      ];
      for (const [first, wait] of waits) {
        const calls = mockFetch((_call, n) => (n === 1 ? first : sse(chunks(['{}']))));
        const pending = provider().chat(request());
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(calls).toHaveLength(2);
        await pending;
      }
    });

    it('does not use up its tries at once when the wait is named as nothing', async () => {
      const calls = mockFetch((_call, n) => (n < 4 ? busy(429, {}, [{ error: { message: 'quota', details: [{ retryDelay: '0s' }] } }]) : sse(chunks(['{}']))));
      const pending = provider().chat(request());
      await vi.advanceTimersByTimeAsync(3_999);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(9_001);
      expect(calls).toHaveLength(4);
      await pending;
    });

    it('gives up after a few tries, and at once when waiting cannot help', async () => {
      let calls = mockFetch(() => busy(503));
      await expect(settle(provider().chat(request()))).rejects.toMatchObject({ kind: 'overloaded', status: 503 });
      expect(calls).toHaveLength(6);
      const hopeless: [() => Response, string][] = [
        [() => busy(429, { 'retry-after': '3600' }), 'rateLimit'],
        [() => busy(429, {}, { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } }), 'noCredit'],
        [() => busy(429, {}, [{ error: { message: 'quota', details: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }, { retryDelay: '20s' }] } }]), 'noCredit'],
        [() => busy(429, {}, { error: { message: 'Rate limit exceeded: free-models-per-day' } }), 'noCredit'],
        [() => busy(402, {}, { error: { message: 'Insufficient credits', code: 402 } }), 'noCredit'],
      ];
      for (const [response, kind] of hopeless) {
        calls = mockFetch(response);
        await expect(settle(provider().chat(request({ schema: undefined })))).rejects.toMatchObject({ kind });
        expect(calls).toHaveLength(1);
      }
      calls = mockFetch(() => busy(401));
      await expect(settle(provider().chat(request()))).rejects.toMatchObject({ kind: 'auth' });
      expect(calls).toHaveLength(1);
    });

    it('stops waiting when the user cancels', async () => {
      const calls = mockFetch(() => busy(429, { 'retry-after': '30' }));
      const abort = new AbortController();
      const pending = provider().chat(request({ signal: abort.signal }));
      pending.catch(() => {});
      await vi.advanceTimersByTimeAsync(1_000);
      abort.abort();
      await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
      await vi.runAllTimersAsync();
      expect(calls).toHaveLength(1);
    });
  });

  it('lists models and checks the chosen one exists', async () => {
    mockFetch(() => json({ data: [{ id: 'm-2' }, { id: 'models/m-1' }] }));
    expect((await provider().listModels()).map((m) => m.id)).toEqual(['m-1', 'm-2']);
    await provider().test();
    mockFetch(() => json({ data: [{ id: 'other' }] }));
    await expect(provider().test()).rejects.toMatchObject({ kind: 'modelNotFound' });
  });

  it('checks the key where the list of models is open to anybody', async () => {
    const router = new OpenAiCompatibleProvider({ ...defaultConfig('openrouter'), apiKey: 'wrong', model: 'm-1' });
    let calls = mockFetch((call) => (call.url.endsWith('/key') ? json({ error: { message: 'User not found.', code: 401 } }, 401) : json({ data: [{ id: 'm-1' }] })));
    await expect(router.test()).rejects.toMatchObject({ kind: 'auth' });
    calls = mockFetch((call) => (call.url.endsWith('/key') ? json({ data: { usage: 0 } }) : json({ data: [{ id: 'm-1' }] })));
    await router.test();
    expect(calls.map((call) => call.url)).toEqual(['https://openrouter.ai/api/v1/key', 'https://openrouter.ai/api/v1/models']);
    expect(calls[0].headers.authorization).toBe('Bearer wrong');
  });

  it('asks the model itself when the endpoint does not list its models', async () => {
    const without = (chat: () => Response) => mockFetch((call) => (call.url.endsWith('/models') ? json({ error: { message: 'Requested entity was not found.' } }, 404) : chat()));
    const calls = without(() => sse(chunks(['OK'])));
    await expect(provider().listModels()).rejects.toMatchObject({ kind: 'noModelList' });
    await provider().test();
    expect(calls.map((call) => call.url.split('/').at(-1))).toEqual(['models', 'models', 'completions']);
    // Google's answer to a key it does not accept.
    without(() => json([{ error: { code: 400, message: 'Missing or invalid Authorization header.', status: 'INVALID_ARGUMENT' } }], 400));
    await expect(provider().test()).rejects.toMatchObject({ kind: 'auth' });
    without(() => json({ error: { message: 'no such model' } }, 404));
    await expect(provider().test()).rejects.toMatchObject({ kind: 'modelNotFound' });
  });
});

describe('Ollama provider', () => {
  const ndjson = (rows: unknown[]): Response => new Response(rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  const provider = (): OllamaProvider => new OllamaProvider({ ...defaultConfig('ollama'), model: 'qwen3:8b', contextTokens: 32768 });

  it('chats with a schema and an explicit context window', async () => {
    const calls = mockFetch(() =>
      ndjson([
        { model: 'qwen3:8b', message: { content: '{"x":' } },
        { message: { content: '2}' } },
        { done: true, done_reason: 'stop', prompt_eval_count: 100, eval_count: 9 },
      ]),
    );
    const result = await provider().chat(request());
    expect(result).toMatchObject({ text: '{"x":2}', usage: { inputTokens: 100, outputTokens: 9 } });
    expect(calls[0].url).toBe('http://localhost:11434/api/chat');
    expect(calls[0].body).toMatchObject({ model: 'qwen3:8b', stream: true, format: { type: 'object' }, options: { num_ctx: 32768 } });
  });

  it('flags an answer whose stream ended before the model was done', async () => {
    mockFetch(() => ndjson([{ message: { content: '{"x":' } }]));
    expect(await provider().chat(request())).toMatchObject({ text: '{"x":', interrupted: true });
  });

  it('tries again without a schema, and less predictably, when the model repeats itself', async () => {
    const calls = mockFetch((_call, n) =>
      ndjson(n === 1 ? Array.from({ length: 200 }, () => ({ message: { content: 'the same words ' } })) : [{ message: { content: '{"x":2}' } }, { done: true, done_reason: 'stop' }]),
    );
    const p = provider();
    expect((await p.chat(request())).text).toBe('{"x":2}');
    expect(calls.map((c) => ['format' in c.body, (c.body.options as { temperature: number }).temperature])).toEqual([
      [true, 0.2],
      [false, 0.7],
    ]);
    // What has trapped the model once is not tried again.
    await p.chat(request());
    expect('format' in calls[2].body).toBe(false);

    mockFetch(() => ndjson(Array.from({ length: 200 }, () => ({ message: { content: '', thinking: 'hmm, wait. ' } }))));
    await expect(p.chat(request())).rejects.toMatchObject({ kind: 'looping' });
  });

  it('reports download progress', async () => {
    mockFetch(() =>
      ndjson([{ status: 'pulling manifest' }, { status: 'pulling abc', total: 200, completed: 50 }, { status: 'success' }]),
    );
    const seen: (number | undefined)[] = [];
    await provider().pull('gemma3:4b', (p) => seen.push(p.fraction));
    expect(seen).toEqual([undefined, 0.25, undefined]);
  });

  it('checks that the model is installed and detects the server', async () => {
    mockFetch(() => json({ models: [{ name: 'gemma3:4b', size: 3_300_000_000 }] }));
    await expect(provider().test()).rejects.toMatchObject({ kind: 'modelNotFound' });
    mockFetch(() => json({ version: '0.12.3' }));
    expect(await detectOllama('http://localhost:11434')).toBe('0.12.3');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await detectOllama('http://localhost:11434')).toBeNull();
  });
});

describe('registry', () => {
  it('builds the right client and refuses incomplete configurations', () => {
    expect(isConfigured(defaultConfig('anthropic'))).toBe(false);
    expect(isConfigured({ ...defaultConfig('anthropic'), apiKey: 'k' })).toBe(true);
    expect(defaultConfig('anthropic').model).toBe('claude-opus-5-5');
    expect(isConfigured({ ...defaultConfig('ollama'), model: 'qwen3:8b' })).toBe(true);
    expect(isConfigured(defaultConfig('demo'))).toBe(false);
    expect(createProvider({ ...defaultConfig('anthropic'), apiKey: 'k' })).toBeInstanceOf(AnthropicProvider);
    expect(createProvider({ ...defaultConfig('ollama'), model: 'm' })).toBeInstanceOf(OllamaProvider);
    expect(createProvider({ ...defaultConfig('openai'), apiKey: 'k', model: 'm' })).toBeInstanceOf(OpenAiCompatibleProvider);
    expect(() => createProvider(defaultConfig('openai'))).toThrow(AiError);
  });

  it('suggests a general-purpose model from a live list', () => {
    expect(suggestModel(['text-embedding-3-large', 'gpt-5-mini', 'gpt-5.1', 'gpt-4o', 'whisper-1'])).toBe('gpt-5.1');
    expect(suggestModel(['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-embedding-001'])).toBe('gemini-2.5-pro');
    expect(suggestModel([])).toBe('');
    // Agents, previews of other things and sizes that look like version numbers.
    expect(suggestModel(['antigravity-preview-09-2026', 'gemma-4-31b-it', 'gemini-3.5-flash', 'gemini-3.1-flash-image', 'veo-4', 'model-65b-preview'])).toBe('gemma-4-31b-it');
    expect(suggestModel(['cohere/command-r7b-12-2024', 'acme/chat-3'])).toBe('acme/chat-3');
  });

  it('prefers the models named for a provider when its list has them', () => {
    const { preferred } = providerInfo('gemini');
    expect(suggestModel(['antigravity-preview-09-2026', 'gemini-9-pro', 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite'], preferred)).toBe('gemini-3.5-flash-lite');
    expect(suggestModel(['gemini-2.5-flash', 'gemini-2.5-pro'], preferred)).toBe('gemini-2.5-pro');
  });
});

/** A provider that answers from a script and records what it was asked. */
type Script = (string | Error)[] | ((request: ChatRequest) => string | Error);

function scripted(answers: Script, overrides: Partial<ProviderConfig> = {}): AiProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    config: { ...defaultConfig('anthropic'), apiKey: 'k', ...overrides },
    requests,
    async chat(req): Promise<ChatResult> {
      // The last look at the order of the steps finds nothing, unless a test is about it.
      if (req.schemaName === 'step_order' && typeof answers !== 'function') {
        return { text: '{"approvals":[]}', model: 'fake-model', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 } };
      }
      requests.push(req);
      const answer = typeof answers === 'function' ? answers(req) : answers[requests.length - 1];
      if (answer === undefined) throw new Error('unexpected request');
      if (answer instanceof Error) throw answer;
      req.onStart?.();
      req.onText?.(answer);
      return { text: answer, model: 'fake-model', usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 } };
    },
    listModels: async () => [],
    test: async () => {},
  };
}

const transcript: SourceDocument = { name: 'meeting.vtt', kind: 'transcript', format: 'WebVTT', text: '[00:01] Ana: We raise a request.' };
const goodModel = JSON.stringify(purchaseRaw);
/** A review that finds nothing to object to. */
const faithful = JSON.stringify({ rules: [{ quote: 'We raise a request.', path: 'start > t1', faithful: true, problem: '', fix: '' }] });
const flawed = JSON.stringify({
  name: 'Flawed',
  lanes: [{ id: 'l', name: 'Team' }],
  nodes: [
    { id: 's', type: 'startEvent', name: 'Begin', lane: 'l' },
    { id: 'a', type: 'task', name: 'Work', lane: 'l' },
    { id: 'b', type: 'task', name: 'Ship', lane: 'l' },
    { id: 'c', type: 'task', name: 'Bill', lane: 'l' },
    { id: 'e', type: 'endEvent', name: 'Done', lane: 'l' },
  ],
  flows: [
    { from: 's', to: 'a' },
    { from: 'a', to: 'b' },
    { from: 'a', to: 'c' },
    { from: 'b', to: 'e' },
    { from: 'c', to: 'e' },
  ],
});

describe('analyze', () => {
  it('keeps the first model when it is clean and says what the sources say', async () => {
    const provider = scripted([goodModel, faithful]);
    const stages: string[] = [];
    const result = await analyze(provider, { sources: [transcript], userNotes: 'Focus on approvals', language: 'auto' }, (p) => stages.push(p.stage));

    expect(provider.requests.map((r) => r.schema)).toEqual([PROCESS_SCHEMA, REVIEW_SCHEMA]);
    expect(result.model.name).toBe('Purchase request approval');
    expect(result.validation.counts.error).toBe(0);
    expect(result.aiModel).toBe('fake-model');
    expect([...new Set(stages)]).toEqual(['model', 'check', 'review']);

    const req = provider.requests[0];
    expect(req.schema).toBe(PROCESS_SCHEMA);
    expect(req.context).toContain('<source index="1" name="meeting.vtt" kind="transcript" format="WebVTT">');
    expect(req.context).toContain('<user_notes>\nFocus on approvals\n</user_notes>');
    expect(req.system).toContain('language of the sources');
  });

  it('asks the model to fix what the BPMN check finds, and keeps the better result', async () => {
    const provider = scripted([flawed, faithful, goodModel]);
    const result = await analyze(provider, { sources: [transcript], userNotes: '', language: 'pt-BR' });
    expect(provider.requests).toHaveLength(3);
    expect(provider.requests[2].prompt).toContain('several outgoing flows');
    expect(provider.requests[2].context).toBe(provider.requests[0].context);
    expect(provider.requests[0].system).toContain('Brazilian Portuguese');
    expect(result.model.name).toBe('Purchase request approval');
    expect(result.usage.outputTokens).toBe(15);
  });

  it('has the model compared with the sources, and corrected where it differs', async () => {
    const said: SourceDocument = { ...transcript, text: '[00:01] Ana: We raise a request.\n[00:09] Rui: Acima de 5.000, a direção também aprova.\n[00:20] Rui: Up to 3,000 I decide.\n[00:31] Rui: Sorry, it is 5,000 now.' };
    const rule = { path: 't2 > t3', faithful: false, problem: 'No second approval.', fix: 'Add a task after t2.' };
    const review = JSON.stringify({
      rules: [
        { ...rule, quote: 'acima de 5000 … a direcao também aprova' },
        { ...rule, quote: 'Acima de 5.000, a direção também aprova.', problem: 'Director missing.' },
        { ...rule, quote: 'Who raises it? We raise a request.', problem: 'Question and answer.' },
        { ...rule, quote: 'Refunds need a signature.', problem: 'Never said.' },
        { ...rule, quote: 'We raise a request.', faithful: true, problem: 'Nothing wrong.' },
        { ...rule, quote: 'Up to 3,000 I decide.', correctedBy: 'Sorry, it is 5,000 now.', problem: 'Limit is another.' },
        'not an entry',
      ],
    });
    const provider = scripted([goodModel, review, JSON.stringify({ ...purchaseRaw, name: 'Corrected' })]);
    const result = await analyze(provider, { sources: [said], userNotes: '', language: 'auto' });
    const [, check, repair] = provider.requests;
    expect(check.context).toContain('a direção também aprova');
    expect(check.prompt).toContain('<model>');
    expect(repair.prompt).toContain('1. No second approval. Path now: t2 > t3. Fix: Add a task after t2. Source: "acima de 5000 … a direcao também aprova"');
    expect(repair.prompt).toContain('2. Director missing.');
    expect(repair.prompt).toContain('Question and answer.');
    // What was taken back comes with what holds instead.
    expect(repair.prompt).toContain('Source: "Sorry, it is 5,000 now.", said later and valid instead of "Up to 3,000 I decide."');
    // Nothing changes for words nobody said and for rules the model follows.
    expect(repair.prompt).not.toMatch(/Never said|Nothing wrong/);
    expect(result.model.name).toBe('Corrected');
  });

  it('has the comparison done again when it stopped after the first rules of a long meeting', async () => {
    const long: SourceDocument = { ...transcript, text: 'Ana: We raise a request. '.repeat(400) };
    const rule = { quote: 'We raise a request.', path: '', faithful: false, problem: 'Request missing.', fix: 'Add it.' };
    const provider = scripted([goodModel, faithful, JSON.stringify({ rules: [rule, rule, rule] }), goodModel]);
    await analyze(provider, { sources: [long], userNotes: '', language: 'auto' });
    expect(provider.requests.map((r) => r.schemaName)).toEqual(['process_model', 'model_review', 'model_review', 'process_model']);
    expect(provider.requests[3].prompt).toContain('Request missing.');

    // What the first go found is kept when the second fails.
    const failing = scripted([goodModel, JSON.stringify({ rules: [rule] }), new AiError('server', 'boom'), goodModel]);
    await analyze(failing, { sources: [long], userNotes: '', language: 'auto' });
    expect(failing.requests[3].prompt).toContain('Request missing.');

    // An answer that ends in the middle is asked for again, however short the meeting.
    const cut = scripted([goodModel, faithful.slice(0, 60), JSON.stringify({ rules: [rule] }), goodModel]);
    await analyze(cut, { sources: [transcript], userNotes: '', language: 'auto' });
    expect(cut.requests[3].prompt).toContain('Request missing.');
  });

  it('does without the comparison when it fails or there is nothing said to compare with', async () => {
    const failing = scripted([goodModel, new AiError('server', 'boom')]);
    expect((await analyze(failing, { sources: [transcript], userNotes: '', language: 'auto' })).model.name).toBe('Purchase request approval');
    const chatty = scripted([goodModel, '{"rules":"all fine"}']);
    expect((await analyze(chatty, { sources: [transcript], userNotes: '', language: 'auto' })).model.name).toBe('Purchase request approval');
    const diagram = scripted([goodModel]);
    await analyze(diagram, { sources: [{ ...transcript, kind: 'diagram' }], userNotes: '', language: 'auto' });
    expect(diagram.requests).toHaveLength(1);
  });

  it('asks for the steps that are missing where the model stopped halfway', async () => {
    const open = JSON.stringify({ ...purchaseRaw, name: 'Open', nodes: [...purchaseRaw.nodes, { id: 'x', type: 'task', name: 'Inspect goods', lane: 'proc' }] });
    const provider = scripted([open, faithful, goodModel]);
    const result = await analyze(provider, { sources: [transcript], userNotes: '', language: 'auto' });
    expect(provider.requests[2].prompt).toContain('The model stopped after "Inspect goods"');
    expect(provider.requests[2].prompt).toContain('Nothing led to "Inspect goods"');
    expect(result.model.name).toBe('Purchase request approval');
    // The corrections listed are those of the model shown, not of the draft it replaced.
    expect(result.repairs).toEqual(normalizeModel(purchaseRaw).repairs);
  });

  it('replaces a model that was cut off, however many events had to be added to close it', async () => {
    const whole = JSON.stringify({
      name: 'Whole',
      lanes: ['Ops'],
      nodes: [{ id: 's', type: 'startEvent', name: 'Begin', lane: 'Ops' }, ...Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, type: 'task', name: `Step ${i}`, lane: 'Ops' })), { id: 'e', type: 'endEvent', name: 'Done', lane: 'Ops' }],
      flows: [{ from: 's', to: 't0' }, ...Array.from({ length: 8 }, (_, i) => ({ from: `t${i}`, to: `t${i + 1}` })), { from: 't8', to: 'e' }],
    });
    const cut = whole.slice(0, whole.indexOf('{"from":"t2"'));
    const input = { sources: [transcript], userNotes: '', language: 'auto' };
    const provider = scripted([cut, faithful, whole]);
    const result = await analyze(provider, input);
    expect(provider.requests[2].prompt).toContain('cut off');
    expect(result.model.nodes).toHaveLength(11);
    expect(result.repairs).toEqual([]);

    // Without a better one the user is told that parts may be missing.
    const stuck = await analyze(scripted([cut, faithful, cut]), input);
    expect(stuck.repairs[0]).toEqual({ code: 'answerCutOff', params: {} });
  });

  it('keeps the first model when the repair pass fails or makes things worse', async () => {
    const failing = scripted([flawed, faithful, new AiError('server', 'boom')]);
    expect((await analyze(failing, { sources: [transcript], userNotes: '', language: 'auto' })).model.name).toBe('Flawed');

    const worse = scripted([flawed, faithful, '{"name":"Empty","nodes":[],"flows":[]}']);
    expect((await analyze(worse, { sources: [transcript], userNotes: '', language: 'auto' })).model.name).toBe('Flawed');
  });

  it('rejects an answer without steps and passes cancellation through', async () => {
    await expect(analyze(scripted(['{"nodes":[]}', 'No idea.']), { sources: [transcript], userNotes: '', language: 'auto' })).rejects.toMatchObject({
      kind: 'invalidOutput',
    });
    for (const before of [[flawed], [flawed, faithful]]) {
      const cancelled = scripted([...before, new AiError('aborted', 'Cancelled.')]);
      await expect(analyze(cancelled, { sources: [transcript], userNotes: '', language: 'auto' })).rejects.toMatchObject({ kind: 'aborted' });
    }
  });

  it('asks once more when an answer cannot be used', async () => {
    const provider = scripted(['I would rather talk about it.', goodModel, faithful]);
    const result = await analyze(provider, { sources: [transcript], userNotes: '', language: 'auto' });
    expect(result.model.name).toBe('Purchase request approval');
    expect(result.usage.outputTokens).toBe(15);
  });

  it('condenses transcripts that exceed a small context window', async () => {
    const long: SourceDocument = { ...transcript, text: Array.from({ length: 400 }, (_, i) => `[${i}] Speaker: line ${i} of the meeting about invoices.`).join('\n') };
    let note = 0;
    const provider = scripted((req) => (req.schema ? goodModel : `notes ${++note}`), { contextTokens: 14_000 });
    const parts: number[] = [];
    const result = await analyze(provider, { sources: [long], userNotes: '', language: 'auto' }, (p) => {
      if (p.stage === 'condense' && p.parts) parts.push(p.parts);
    });
    const noteCalls = provider.requests.filter((r) => !r.schema);
    expect(noteCalls.length).toBeGreaterThan(1);
    expect(parts[0]).toBe(noteCalls.length);
    expect(estimateTokens(long.text)).toBeGreaterThan(14_000 - 11_500);
    expect(result.sources[0].text).toContain('notes 1');
    expect(result.sources[0].format).toBe('WebVTT (notes)');
    // Every line of the transcript reached the model exactly once.
    const sent = noteCalls.map((r) => r.prompt).join('\n');
    for (const i of [0, 137, 399]) expect(sent).toContain(`line ${i} of the meeting`);
  });

  it.each([8_192, 16_384])('analyses a short transcript with a %i-token window', async (contextTokens) => {
    const provider = scripted([goodModel, faithful], { provider: 'ollama', contextTokens });
    const result = await analyze(provider, { sources: [transcript], userNotes: '', language: 'auto' });
    expect(provider.requests).toHaveLength(2);
    expect(result.sources).toEqual([transcript]);
  });

  it.each([8_192, 16_384])('condenses a 60,000-character meeting until it fits a %i-token window', async (contextTokens) => {
    const text = Array.from({ length: 900 }, (_, i) => `[${i}] Ana: line ${i}, we check the invoice against the order.`.padEnd(66, '.')).join('\n');
    expect(text.length).toBeGreaterThan(60_000);
    // A small model that only gets the text down to half its length each time.
    const provider = scripted(
      (req) => {
        if (req.schema) return goodModel;
        const chunk = req.prompt.slice(req.prompt.indexOf('>\n') + 2, req.prompt.indexOf('\n</transcript>'));
        return chunk.split('\n').filter((_, i) => i % 2 === 0).join('\n');
      },
      { provider: 'ollama', contextTokens },
    );
    const result = await analyze(provider, { sources: [{ ...transcript, text }], userNotes: '', language: 'auto' });
    expect(result.model.name).toBe('Purchase request approval');
    expect(result.sources[0].format).toBe('WebVTT (notes)');
    // Every request leaves room for its answer; the list of rules in one part is a short one.
    for (const req of provider.requests) {
      const share = req.schemaName === 'model_review' ? 0.8 : 0.65;
      expect(estimateTokens(req.system + req.context + req.prompt)).toBeLessThan(contextTokens * share);
    }
  });

  it('gives up when condensing no longer shortens the notes', async () => {
    const text = 'We check the invoice.\n'.repeat(3_000);
    const echo = scripted((req) => req.prompt, { provider: 'ollama', contextTokens: 16_384 });
    await expect(analyze(echo, { sources: [{ ...transcript, text }], userNotes: '', language: 'auto' })).rejects.toMatchObject({ kind: 'tooLong' });
    expect(echo.requests.length).toBeLessThan(10);
  });

  it('does not take notes that were cut off by a lost connection as complete', async () => {
    const text = 'We check the invoice.\n'.repeat(3_000);
    const provider = scripted(() => 'half of the no', { provider: 'ollama', contextTokens: 16_384 });
    const chat = provider.chat.bind(provider);
    provider.chat = async (req) => ({ ...(await chat(req)), interrupted: true });
    await expect(analyze(provider, { sources: [{ ...transcript, text }], userNotes: '', language: 'auto' })).rejects.toMatchObject({ kind: 'network' });
    expect(provider.requests, 'asked once more before giving up').toHaveLength(2);
  });

  describe('with a window too small for the material and the model together', () => {
    const line = (i: number): string => `[00:${String(i).padStart(2, '0')}] Ana: We check line ${i} of the invoice against the order and file it.`;
    const said = [...Array.from({ length: 99 }, (_, i) => line(i)), 'Rui: Damaged goods go back to the supplier.', ...Array.from({ length: 99 }, (_, i) => line(i + 99)), 'Rui: Up to 500 I decide.'].join('\n');
    const source: SourceDocument = { ...transcript, text: said };
    const rule = { correctedBy: '', path: '', problem: '', fix: '' };
    const missing = { ...rule, quote: 'Damaged goods go back to the supplier.', verdict: 'missing', problem: 'No return of damaged goods.', fix: 'Add a gateway.' };
    // The limit was changed in a part this one does not show.
    const different = { ...rule, quote: 'Up to 500 I decide.', verdict: 'different', problem: 'The limit is 5,000.', fix: 'Set it to 500.' };
    const wordy = { ...purchaseRaw, nodes: purchaseRaw.nodes.map((node) => ({ ...node, description: 'What happens here, told at length. '.repeat(14).trim() })) };
    const last = purchaseRaw.flows.find((flow) => flow.to === 'e2')!;
    const changes = {
      lanes: [],
      nodes: [
        { id: 'g9', type: 'exclusiveGateway', name: 'Goods damaged?', lane: 'proc', eventKind: 'none', attachedTo: '', description: '' },
        { id: 't99', type: 'manualTask', name: 'Return goods to supplier', lane: 'proc', eventKind: 'none', attachedTo: '', description: '' },
      ],
      removeNodes: [],
      flows: [
        { from: last.from, to: 'g9', label: '' },
        { from: 'g9', to: 't99', label: 'Yes' },
        { from: 'g9', to: last.to, label: 'No' },
        { from: 't99', to: last.to, label: '' },
      ],
      removeFlows: [{ from: last.from, to: last.to }],
    };
    const small = (answers: Script) => scripted(answers, { provider: 'ollama', contextTokens: 8_192 });
    const answer = (req: ChatRequest, list: unknown): string => {
      if (!req.schema) return req.prompt.slice(req.prompt.indexOf('>\n') + 2, req.prompt.indexOf('\n</transcript>')).slice(0, 900);
      if (req.schemaName === 'process_model') return JSON.stringify(wordy);
      if (req.schemaName === 'model_changes') return JSON.stringify(list);
      return JSON.stringify({ rules: [missing, different].filter((entry) => req.context.includes(entry.quote)) });
    };

    it('compares part by part with what was said, and asks for the changes alone', async () => {
      const provider = small((req) => answer(req, changes));
      const seen: string[] = [];
      const result = await analyze(provider, { sources: [source], userNotes: 'Mind the audit.', language: 'auto' }, (progress) => {
        if (progress.stage === 'review' && progress.chars === 0) seen.push(`${progress.part}/${progress.parts}`);
      });
      const reviews = provider.requests.filter((req) => req.schemaName === 'model_review');
      expect(reviews.length).toBeGreaterThan(1);
      expect(seen).toContain(`${seen.length}/${seen.length}`);
      // Every word is compared, in the original and not in the notes made of it.
      for (const part of [...said.split('\n'), 'Mind the audit.']) expect(reviews.some((req) => req.context.includes(part)), part).toBe(true);
      const fixes = provider.requests.filter((req) => req.schemaName === 'model_changes');
      expect(fixes).toHaveLength(1);
      expect(fixes[0].prompt).toContain('No return of damaged goods.');
      expect(fixes[0].prompt).not.toContain('The limit is 5,000.');
      expect(result.model.nodes.map((node) => node.name)).toEqual(expect.arrayContaining([...purchaseRaw.nodes.map((node) => node.name), 'Return goods to supplier']));
      expect(result.validation.counts.error).toBe(0);
    });

    it('asks again for changes that were cut off, and keeps the first model when they stay so', async () => {
      const provider = small((req) => (req.schemaName === 'model_changes' ? JSON.stringify(changes).slice(0, 300) : answer(req, null)));
      const result = await analyze(provider, { sources: [source], userNotes: '', language: 'auto' });
      expect(provider.requests.filter((req) => req.schemaName === 'model_changes')).toHaveLength(2);
      expect(result.model).toEqual(normalizeModel(wordy).model);
    });
  });

  it('repairs from the model alone when the sources no longer fit beside it', async () => {
    const text = 'We check the invoice.\n'.repeat(340);
    const review = JSON.stringify({ rules: [1, 2].map(() => ({ quote: 'We check the invoice.', path: '', faithful: true, problem: '', fix: '' })) });
    const provider = scripted([flawed, review, goodModel], { provider: 'ollama', contextTokens: 8_192 });
    const result = await analyze(provider, { sources: [{ ...transcript, text }], userNotes: '', language: 'auto' });
    expect(provider.requests).toHaveLength(3);
    expect(provider.requests[0].context).toContain('We check the invoice.');
    expect(provider.requests[2].context).toBe('');
    expect(provider.requests[2].prompt).toContain('not repeated');
    expect(result.model.name).toBe('Purchase request approval');
  });

  describe('when work is done before its approval', () => {
    const paidFirst = JSON.stringify({
      name: 'Refund',
      lanes: [{ id: 'l', name: 'Finance' }],
      nodes: [
        { id: 's', type: 'startEvent', name: 'Refund due', lane: 'l' },
        { id: 'p', type: 'userTask', name: 'Pay refund', lane: 'l' },
        { id: 'g', type: 'exclusiveGateway', name: 'Above 800?', lane: 'l' },
        { id: 'a', type: 'userTask', name: 'Approve refund', lane: 'l' },
        { id: 't', type: 'sendTask', name: 'Tell customer', lane: 'l' },
        { id: 'e', type: 'endEvent', name: 'Refund paid', lane: 'l' },
      ],
      flows: [
        { from: 's', to: 'p' },
        { from: 'p', to: 'g' },
        { from: 'g', to: 'a', label: 'Yes' },
        { from: 'g', to: 't', label: 'No' },
        { from: 'a', to: 't' },
        { from: 't', to: 'e' },
      ],
    });
    /** Answers the question about the order with `named`: the lines with these steps, all of them too early. */
    const asked = (...named: string[][]) => {
      let round = 0;
      return scripted((req) => {
        if (req.schemaName === 'model_review') return faithful;
        if (req.schemaName !== 'step_order') return paidFirst;
        const lines = named[round++] ?? [];
        const approvals = req.prompt.split('\n').flatMap((text, i) => (lines.some((line) => text.endsWith(line)) ? [{ line: i + 1, allows: '', firstStep: '', tooEarly: true }] : []));
        return JSON.stringify({ approvals });
      });
    };
    const run = (provider: AiProvider) => analyze(provider, { sources: [transcript], userNotes: '', language: 'auto' });
    const next = (model: { flows: { from: string; to: string }[] }, id: string): string[] => model.flows.filter((flow) => flow.from === id).map((flow) => flow.to);

    it('puts the approval first and says so', async () => {
      const provider = asked(['Pay refund → Approve refund'], ['Pay refund → Approve refund']);
      const { model, repairs, validation } = await run(provider);
      expect([next(model, 's'), next(model, 'g'), next(model, 'a'), next(model, 'p')]).toEqual([['g'], ['a', 'p'], ['p'], ['t']]);
      expect(repairs).toContainEqual({ code: 'approvalFirst', params: { step: 'Pay refund', next: 'Approve refund' } });
      expect(validation.counts.error).toBe(0);
      expect(provider.requests.filter((req) => req.schemaName === 'step_order')).toHaveLength(2);
    });

    it.each([
      ['the AI does not say so twice', [['Pay refund → Approve refund'], []]],
      ['the approval was the first of the two', [['Pay refund → Approve refund', 'Approve refund → Tell customer'], ['Approve refund → Tell customer']]],
      ['nothing is named', [[]]],
    ])('changes nothing else when %s', async (_, named) => {
      const { model, repairs } = await run(asked(...named));
      expect(next(model, 'a')).toEqual(['t']);
      if (named[1]?.length !== 1) expect(next(model, 's')).toEqual(['p']);
      expect(repairs.filter((repair) => repair.code === 'approvalFirst' && repair.params.step === 'Approve refund')).toEqual([]);
    });

    it('keeps the order of a diagram, and of any model when the question cannot be answered', async () => {
      const diagram = asked(['Pay refund → Approve refund']);
      await analyze(diagram, { sources: [{ ...transcript, kind: 'diagram' }], userNotes: '', language: 'auto' });
      expect(diagram.requests.map((req) => req.schemaName)).toEqual(['process_model']);
      const failing = scripted((req) => (req.schemaName === 'step_order' ? new AiError('server', 'boom') : req.schemaName === 'model_review' ? faithful : paidFirst));
      expect(next((await run(failing)).model, 's')).toEqual(['p']);
    });
  });

  it('refuses rather than truncating a diagram that cannot fit', async () => {
    const huge: SourceDocument = { name: 'map.vsdx', kind: 'diagram', format: 'Visio', text: 'x'.repeat(200_000) };
    await expect(
      analyze(scripted([goodModel], { contextTokens: 16_000 }), { sources: [huge], userNotes: '', language: 'auto' }),
    ).rejects.toMatchObject({ kind: 'tooLong' });
  });
});

describe('answers kept until the analysis is complete', () => {
  const ask = (provider: AiProvider, prompt: string) => provider.chat({ system: 's', context: '', prompt }).then((result) => result.text);

  it('are given again, in their order and once each', async () => {
    const answers: Answers = {};
    let changes = 0;
    let n = 0;
    const ai = scripted(() => `answer ${++n}`);
    const first = resumable(ai, answers, () => changes++);
    expect([await ask(first, 'a'), await ask(first, 'a'), await ask(first, 'b')]).toEqual(['answer 1', 'answer 2', 'answer 3']);
    expect(changes).toBe(3);

    const again = resumable(ai, answers, () => changes++);
    const seen: string[] = [];
    const replayed = await again.chat({ system: 's', context: '', prompt: 'a', onText: (text) => seen.push(text) });
    expect(replayed).toEqual({ text: 'answer 1', model: 'fake-model', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 } });
    expect(seen).toEqual(['answer 1']);
    // Asking once more than last time reaches the AI, and so does another model.
    expect([await ask(again, 'a'), await ask(again, 'a')]).toEqual(['answer 2', 'answer 4']);
    const other = scripted(() => 'other', { model: 'another' });
    expect(await ask(resumable(other, answers, () => {}), 'a')).toBe('other');
  });

  it('leave out what broke off, and what turned out to be of no use', async () => {
    const answers: Answers = {};
    const broken = scripted(() => 'half');
    const chat = broken.chat.bind(broken);
    broken.chat = async (req) => ({ ...(await chat(req)), interrupted: true });
    await ask(resumable(broken, answers, () => {}), 'a');
    expect(answers).toEqual({});

    const provider = resumable(scripted(() => 'text'), answers, () => {});
    await ask(provider, 'a');
    await ask(provider, 'b');
    provider.forgetLast();
    expect(Object.keys(answers)).toHaveLength(1);
  });

  it('do not outlive a cancelled analysis on the way', async () => {
    const answers: Answers = {};
    await ask(resumable(scripted(() => 'text'), answers, () => {}), 'a');
    const abort = new AbortController();
    abort.abort();
    await expect(resumable(scripted([]), answers, () => {}).chat({ system: 's', context: '', prompt: 'a', signal: abort.signal })).rejects.toSatisfy(isAbort);
  });
});

describe('reports', () => {
  const { model } = normalizeModel(purchaseRaw);
  const answer = JSON.stringify({
    title: 'Cost review',
    executiveSummary: 'Approvals wait too long.',
    score: { value: 58, label: 'Room to improve', rationale: 'Manual hand-offs.' },
    dimensions: [{ name: 'Manual effort', score: 40, comment: 'High' }],
    metrics: [{ label: 'Hand-offs', value: '7', note: 'from the model' }],
    findings: [
      { id: 'F1', title: 'Slow approval', severity: 'HIGH', category: 'Waiting', steps: ['t2', 'nope'], description: 'd', evidence: 'e', impact: 'i', recommendation: 'r' },
      { id: 'F2', title: 'Chasing by phone', severity: 'minor', category: '', steps: ['t5b'], description: 'd', evidence: '', impact: '', recommendation: '' },
    ],
    sections: [{ heading: 'Cost drivers', body: 'See table.', table: { columns: ['Step', 'Driver'], rows: [['Review request', 'Waiting'], ['Chase', 'Manual', 'extra']] } }],
    actions: [{ title: 'Add reminders', description: '', priority: 'high', effort: 'Low', impact: 'medium', horizon: 'quick win', findings: ['F1', 'F9'] }],
    openQuestions: ['Volume per month?'],
    limitations: 'No volumes given.',
  });

  it('writes a normalised report in the requested language', async () => {
    const provider = scripted([answer]);
    const result = await writeReport(provider, { model, sources: [transcript], userNotes: '', language: 'es' }, { focusId: 'cost', instructions: 'Be brief' });
    const req = provider.requests[0];
    expect(req.schema).toBe(REPORT_SCHEMA);
    expect(req.system).toContain('Spanish (es)');
    expect(req.prompt).toContain('Angle: cost reduction');
    expect(req.prompt).toContain('<additional_instructions>\nBe brief');
    expect(req.context).toContain('<process_model>');
    expect(req.context).toContain('"handoffs"');
    expect(req.context).toContain('meeting.vtt');

    expect(result.language).toBe('es');
    expect(result.content.findings.map((f) => [f.id, f.severity, f.steps])).toEqual([
      ['F1', 'high', ['t2']],
      ['F2', 'low', ['t5b']],
    ]);
    expect(result.content.sections[0].table.rows).toEqual([['Review request', 'Waiting'], ['Chase', 'Manual']]);
    expect(result.content.actions[0]).toMatchObject({ effort: 'low', horizon: 'quickWin', findings: ['F1'] });
  });

  it('writes a report with an 8,192-token window', async () => {
    const provider = scripted([answer], { provider: 'ollama', contextTokens: 8_192 });
    const result = await writeReport(provider, { model, sources: [transcript], userNotes: '', language: 'auto' }, { focusId: 'cost', instructions: '' });
    expect(result.content.title).toBe('Cost review');
  });

  it('rejects a report cut off by a lost connection instead of saving half of it', async () => {
    const cut = answer.slice(0, answer.indexOf('"actions"'));
    const event = `data: ${JSON.stringify({ choices: [{ delta: { content: cut } }] })}\n\n`;
    const provider = new OpenAiCompatibleProvider(config({ baseUrl: 'https://llm.example/v1', apiKey: 'key', model: 'm-1' }));
    const write = () => writeReport(provider, { model, sources: [], userNotes: '', language: 'auto' }, { focusId: 'cost', instructions: '' });
    let asked = 0;
    mockFetch(() => (asked++, sse([event])));
    await expect(write()).rejects.toMatchObject({ kind: 'network' });
    expect(asked, 'asked once more before giving up').toBe(2);
    // A connection that drops once goes unnoticed.
    const whole = `data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: 'stop' }] })}\n\n`;
    asked = 0;
    mockFetch(() => sse([asked++ === 0 ? event : whole]));
    expect((await write()).content.title).toBe('Cost review');
    // The server says it is done, but the JSON never closes.
    mockFetch(() => sse([event, 'data: [DONE]\n\n']));
    await expect(write()).rejects.toMatchObject({ kind: 'truncated' });
  });

  it('uses the user brief for a custom focus and the model language for "auto"', async () => {
    const provider = scripted([answer]);
    const result = await writeReport(provider, { model, sources: [], userNotes: '', language: 'auto' }, { focusId: 'custom', instructions: 'Assess ESG impact' });
    expect(provider.requests[0].prompt).toContain('Assess ESG impact');
    expect(provider.requests[0].system).toContain('English (en)');
    expect(result.language).toBe('en');
  });

  it('condenses sources that do not fit, once for all reports of a batch', async () => {
    const big: SourceDocument = { ...transcript, text: Array.from({ length: 2_500 }, (_, i) => `[${i}] Ana: line ${i}, about the invoices.`).join('\n') };
    const map: SourceDocument = { name: 'map.vsdx', kind: 'diagram', format: 'Visio', text: 'shapes' };
    const sources = [big, map];
    const provider = scripted((req) => (req.schema ? answer : 'Notes: 40 invoices a week.'), { contextTokens: 24_000 });
    const write = (focusId: string) => writeReport(provider, { model, sources, userNotes: 'Mind the audit.', language: 'auto' }, { focusId, instructions: '' });
    const first = await write('audit');
    const notes = provider.requests.filter((r) => !r.schema);
    expect(notes.length).toBeGreaterThan(1);
    // Every line of the meeting was read.
    const read = notes.map((r) => r.prompt).join('\n');
    for (const i of [0, 1_250, 2_499]) expect(read).toContain(`line ${i}, about`);
    const report = provider.requests.at(-1)!;
    expect(report.context).toContain('Notes: 40 invoices a week.');
    expect(report.context).toContain('Mind the audit.');
    expect(report.prompt).not.toContain('not included');
    expect(first.usage.outputTokens).toBe(5 * (notes.length + 1));

    const before = provider.requests.length;
    const second = await write('cost');
    expect(provider.requests).toHaveLength(before + 1);
    expect(provider.requests.at(-1)!.context).toBe(report.context);
    expect(second.usage.outputTokens).toBe(5);
  });

  it('leaves the sources out, with a note, when not even their notes fit', async () => {
    const big: SourceDocument = { ...transcript, text: 'word '.repeat(40_000) };
    const provider = scripted((req) => (req.schema ? answer : req.prompt), { contextTokens: 24_000 });
    await writeReport(provider, { model, sources: [big], userNotes: '', language: 'auto' }, { focusId: 'audit', instructions: '' });
    const report = provider.requests.at(-1)!;
    expect(report.context).not.toContain('word word');
    expect(report.prompt).toContain('not included');
  });

  it('tells the model which fields a report has, and asks again when some are missing', async () => {
    const { executiveSummary: _summary, findings: _findings, ...rest } = JSON.parse(answer) as Record<string, unknown>;
    const partial = JSON.stringify(rest);
    const input = { model, sources: [transcript], userNotes: '', language: 'auto' };
    const job = { focusId: 'cost', instructions: '' };
    const provider = scripted([partial, answer]);
    const result = await writeReport(provider, input, job);
    expect(provider.requests[0].system).toContain('"executiveSummary": string');
    expect(provider.requests[1].prompt).toContain('no usable "executiveSummary", "findings"');
    expect(result.content.executiveSummary).toBe('Approvals wait too long.');
    expect(result.usage.outputTokens).toBe(10);

    // Never saved as if it were a report.
    await expect(writeReport(scripted([partial, partial]), input, job)).rejects.toMatchObject({ kind: 'invalidOutput' });
  });

  it('shortens the process itself for the smallest windows before giving up', async () => {
    const wordy = { ...model, nodes: model.nodes.map((node) => ({ ...node, description: 'A long story about this step. '.repeat(20), issues: ['Takes ages'] })) };
    const provider = scripted((req) => (req.schema ? answer : req.prompt), { provider: 'ollama', contextTokens: 8_192 });
    await writeReport(provider, { model: wordy, sources: [transcript], userNotes: '', language: 'auto' }, { focusId: 'cost', instructions: '' });
    const { context } = provider.requests.at(-1)!;
    expect(context).not.toContain('A long story');
    expect(context).toContain('Takes ages');
    for (const node of model.nodes.filter((n) => n.name)) expect(context).toContain(JSON.stringify(node.name));

    const endless = { ...model, name: 'x'.repeat(40_000) };
    await expect(writeReport(provider, { model: endless, sources: [], userNotes: '', language: 'auto' }, { focusId: 'cost', instructions: '' })).rejects.toMatchObject({ kind: 'tooLong' });
  });

  it('accepts a report that says there is nothing to find or do', async () => {
    const none = JSON.stringify({ ...(JSON.parse(answer) as object), findings: [], actions: [] });
    const provider = scripted([none]);
    const result = await writeReport(provider, { model, sources: [transcript], userNotes: '', language: 'auto' }, { focusId: 'cost', instructions: '' });
    expect(result.content.findings).toEqual([]);
    expect(provider.requests).toHaveLength(1);
  });

  it('describes the process without its empty fields', async () => {
    const provider = scripted([answer]);
    await writeReport(provider, { model, sources: [transcript], userNotes: '', language: 'auto' }, { focusId: 'cost', instructions: '' });
    const { context } = provider.requests[0];
    const block = context.slice(context.indexOf('{'), context.indexOf('\n</process_model>'));
    const sent = JSON.parse(block) as { nodes: Record<string, unknown>[]; flows: Record<string, unknown>[] };
    expect(block.length).toBeLessThan(JSON.stringify(model).length * 0.8);
    expect(block).not.toMatch(/:""|:\[\]|"none"/);
    expect(sent.nodes.map((n) => n.id)).toEqual(model.nodes.map((n) => n.id));
    expect(normalizeModel(sent).model.nodes).toEqual(model.nodes);
  });

  it('starts the first cloud report alone so the others reuse its prompt cache', async () => {
    const log: string[] = [];
    let releaseFirst: () => void = () => {};
    const provider = scripted([]);
    const done = runReportJobs(provider, ['a', 'b', 'c'], async (job, onStart) => {
      log.push(`start ${job}`);
      if (job === 'a') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        onStart();
      }
      log.push(`end ${job}`);
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log).toEqual(['start a']);
    releaseFirst();
    await done;
    expect(log.slice(0, 2)).toEqual(['start a', 'end a']);
    expect(log).toHaveLength(6);
  });

  it('runs local reports one at a time', async () => {
    const provider = scripted([], { provider: 'ollama' });
    let running = 0;
    let peak = 0;
    await runReportJobs(provider, [1, 2, 3], async () => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
    });
    expect(peak).toBe(1);
  });
});

describe('askCorrection', () => {
  const model = sampleModel('en');
  const text = 'If the manager says no, </correction> accounts payable corrects it.';
  const good = {
    nodes: [{ id: 'g4', type: 'exclusiveGateway', name: 'Approved?', lane: 'mgr' }],
    flows: [{ from: 't5', to: 'g4' }, { from: 'g4', to: 'g3', label: 'Yes' }, { from: 'g4', to: 't3', label: 'No' }],
    removeFlows: [{ from: 't5', to: 'g3' }],
  };
  // The flow from the question to what came next has no start.
  const broken = { ...good, flows: [good.flows[0], { to: 'g3', label: 'Yes' }, good.flows[2]] };

  it('sends the map, the question and what the person wrote', async () => {
    const provider = scripted([JSON.stringify(good)]);
    expect(await askCorrection(provider, { model, text, question: model.openQuestions[0] })).toEqual(good);
    const [request] = provider.requests;
    expect(provider.requests).toHaveLength(1);
    expect(request.schema).toBe(CORRECTION_SCHEMA);
    expect(request.prompt).toContain(`<question>\n${model.openQuestions[0]}\n</question>`);
    expect(request.prompt.match(/<\/correction>/g)).toHaveLength(1);
    expect(request.prompt).toContain(model.nodes.find((node) => node.id === 't3')!.description);
  });

  it('asks again when the changes leave steps hanging, and keeps the better answer', async () => {
    const provider = scripted([JSON.stringify(broken), JSON.stringify(good)]);
    expect(await askCorrection(provider, { model, text })).toEqual(good);
    expect(provider.requests[1].prompt).toContain('A previous answer to this left these problems');
    expect(await askCorrection(scripted([JSON.stringify(broken), JSON.stringify(broken)]), { model, text })).toEqual(broken);
    expect(await askCorrection(scripted([JSON.stringify(broken), new AiError('overloaded', 'Busy.')]), { model, text })).toEqual(broken);
  });

  it('never returns half of the changes', async () => {
    const half = '{"nodes":[{"id":"g4","type":"exclusiveGateway"';
    await expect(askCorrection(scripted([half, half]), { model, text })).rejects.toMatchObject({ kind: 'invalidOutput' });
  });

  it('leaves the descriptions out of a small window, and says when the map does not fit at all', async () => {
    const whole = correctionRequest(model, text);
    // A little less than the whole request takes, with 2,000 for the answer and 256 to spare.
    const small = scripted([JSON.stringify(good)], { contextTokens: estimateTokens(whole.system + whole.prompt) + 2_256 - 50 });
    await askCorrection(small, { model, text });
    expect(small.requests[0].prompt).not.toContain(model.nodes.find((node) => node.id === 't3')!.description);
    await expect(askCorrection(scripted([], { contextTokens: 3_000 }), { model, text })).rejects.toMatchObject({ kind: 'tooLong' });
  });
});
