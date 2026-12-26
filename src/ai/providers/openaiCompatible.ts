/**
 * Any server that speaks the OpenAI Chat Completions protocol: OpenAI itself,
 * Google Gemini (compatibility endpoint), OpenRouter, LM Studio, llama.cpp,
 * vLLM, Jan and others.
 */
import { AiError, type AiProvider, type ChatRequest, type ChatResult, type ModelInfo, type ProviderConfig } from '../types';
import { endsRepeating, repetitionWatch } from '../repetition';
import { joinUrl, lines, request } from './http';

/** How the answer's format is enforced, strictest first. */
const FORMATS = ['schema', 'object', 'none'] as const;
type FormatMode = (typeof FORMATS)[number];

interface Chunk {
  model?: string;
  choices?: {
    /** Servers name the model's reasoning in one of two ways; Google marks the pieces of `content` that belong to it. */
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      extra_content?: { google?: { thought?: boolean } };
    };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null;
  error?: { message?: string };
}

const LOOPING = 'The model kept repeating itself.';

export class OpenAiCompatibleProvider implements AiProvider {
  /** Not every server supports schema-constrained output; remember what worked. */
  private format: FormatMode = 'schema';

  constructor(readonly config: ProviderConfig) {}

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;
    return headers;
  }

  private body(req: ChatRequest, mode: FormatMode): string {
    const user = req.context ? `${req.context}\n\n${req.prompt}` : req.prompt;
    const body: Record<string, unknown> = {
      model: this.config.model,
      stream: true,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: user },
      ],
    };
    if (req.schema && mode === 'schema') {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: req.schemaName ?? 'answer', strict: true, schema: req.schema },
      };
    } else if (req.schema && mode === 'object') {
      body.response_format = { type: 'json_object' };
    }
    return JSON.stringify(body);
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    try {
      return await this.attempt(req);
    } catch (error) {
      if (!(error instanceof AiError) || error.kind !== 'looping') throw error;
      // Being held to a schema is what usually traps a model; the prompt
      // describes the format too, so the second try leaves the model free.
      this.loosen('none');
      return this.attempt(req);
    }
  }

  /** Reports run in parallel: one that is still on a stricter format must not undo what another has learnt. */
  private loosen(mode: FormatMode): void {
    if (FORMATS.indexOf(mode) > FORMATS.indexOf(this.format)) this.format = mode;
  }

  private async attempt(req: ChatRequest): Promise<ChatResult> {
    const url = joinUrl(this.config.baseUrl, 'chat/completions');
    const fallbacks: readonly FormatMode[] = req.schema ? FORMATS.slice(FORMATS.indexOf(this.format)) : ['none'];

    let response: Response | undefined;
    let lastError: unknown;
    for (const mode of fallbacks) {
      try {
        response = await request(
          url,
          { method: 'POST', headers: this.headers(), body: this.body(req, mode), signal: req.signal },
          { retry: true },
        );
        if (req.schema) this.loosen(mode);
        break;
      } catch (error) {
        lastError = error;
        // A 400 on the first tries usually means "response_format not supported".
        if (!(error instanceof AiError) || error.kind !== 'badRequest' || mode === 'none') throw error;
      }
    }
    if (!response) throw lastError;

    let text = '';
    let reasoning = '';
    const stuck = repetitionWatch();
    const stuckReasoning = repetitionWatch();
    let model = this.config.model;
    let finish: string | null | undefined;
    let done = false;
    const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    let started = false;
    for await (const line of lines(response, req.signal)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        done = true;
        break;
      }
      let chunk: Chunk;
      try {
        chunk = JSON.parse(data) as Chunk;
      } catch {
        continue;
      }
      if (chunk.error?.message) throw new AiError('server', chunk.error.message);
      if (!started) {
        started = true;
        req.onStart?.();
      }
      if (chunk.model) model = chunk.model;
      const choice = chunk.choices?.[0];
      const delta = choice?.delta;
      const thinking = delta?.extra_content?.google?.thought === true;
      if (delta?.content && !thinking) {
        // The tag that ends Google's reasoning comes with the first piece of the answer.
        text = (text + delta.content).replace(/^\s*<\/thought>/, '');
        if (text) req.onText?.(text);
        if (stuck(text)) throw new AiError('looping', LOOPING);
      }
      const thought = thinking ? delta?.content : (delta?.reasoning_content ?? delta?.reasoning);
      if (typeof thought === 'string') {
        reasoning += thought;
        if (stuckReasoning(reasoning)) throw new AiError('looping', LOOPING);
      }
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (chunk.usage) {
        usage.inputTokens = chunk.usage.prompt_tokens ?? 0;
        usage.outputTokens = chunk.usage.completion_tokens ?? 0;
        usage.cachedTokens = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
      }
    }
    // Google stops an answer that recites or repeats itself; elsewhere a repetition runs into the output limit.
    if (/recitation/i.test(finish ?? '') || endsRepeating(text)) throw new AiError('looping', LOOPING);
    if (finish === 'length') throw new AiError('truncated', 'The answer was cut off because it reached the output limit.');
    if (finish?.startsWith('content_filter')) throw new AiError('refusal', 'The provider filtered this request.');
    if (!text.trim()) throw new AiError('invalidOutput', 'The model returned an empty answer.');
    // Servers end an answer with a finish reason, [DONE] or both. Neither means the connection dropped.
    return { text, model, usage, interrupted: !finish && !done };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    // OpenRouter lists its models to anybody, so the list does not tell whether the key is right.
    if (this.config.provider === 'openrouter') await request(joinUrl(this.config.baseUrl, 'key'), { headers: this.headers(), signal });
    const response = await request(joinUrl(this.config.baseUrl, 'models'), { headers: this.headers(), signal }).catch((error: unknown) => {
      // No model was asked for, so none can be missing. Google also answers this way when it does not accept the key.
      throw error instanceof AiError && error.status === 404 ? new AiError('noModelList', error.message, 404) : error;
    });
    type Entry = { id?: string; name?: string };
    const data = (await response.json()) as { data?: Entry[] } | Entry[];
    const items = Array.isArray(data) ? data : (data.data ?? []);
    return items
      .map((item) => ({ id: String(item.id ?? '').replace(/^models\//, ''), label: item.name }))
      .filter((item) => item.id)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async test(signal?: AbortSignal): Promise<void> {
    let models: ModelInfo[];
    try {
      models = await this.listModels(signal);
    } catch (error) {
      if (!(error instanceof AiError) || error.kind !== 'noModelList') throw error;
      // A short question tells what the list would have: whether the address, the key and the model work.
      await this.chat({ system: 'Answer in one word.', context: '', prompt: 'Say OK.', signal });
      return;
    }
    if (models.length > 0 && !models.some((model) => model.id === this.config.model)) {
      throw new AiError('modelNotFound', `Model "${this.config.model}" is not available on this endpoint.`);
    }
  }
}
