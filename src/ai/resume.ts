/**
 * Answers kept until an analysis is complete. A small context window takes a
 * long meeting some twenty requests, and one lost connection or a used-up quota
 * at the end would otherwise throw all of them away.
 */
import { EMPTY_USAGE, type AiProvider, type ChatRequest, type ChatResult } from './types';

/** Answers by request, in the order they were given: a request may be made more than once. */
export type Answers = Record<string, { text: string; model: string }[]>;

/** Tells requests apart; two 32-bit hashes and the length leave no room for mix-ups among a few dozen of them. */
function fingerprint(text: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    a = Math.imul(a ^ ch, 2654435761);
    b = Math.imul(b ^ ch, 1597334677);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${text.length.toString(36)}`;
}

export interface ResumableProvider extends AiProvider {
  /** Drops what the last request was answered with, for when it is the answer that was no good. */
  forgetLast(): void;
}

/**
 * A provider that gives the answers it finds in `answers` and adds the new ones
 * to it. Each is given once per provider, so asking again for a better answer
 * still reaches the AI.
 */
export function resumable(provider: AiProvider, answers: Answers, onChange: () => void): ResumableProvider {
  const { provider: name, baseUrl, model } = provider.config;
  const given = new Map<string, number>();
  let last = '';
  return {
    config: provider.config,
    listModels: (signal) => provider.listModels(signal),
    test: (signal) => provider.test(signal),
    async chat(req: ChatRequest): Promise<ChatResult> {
      const key = fingerprint(JSON.stringify([name, baseUrl, model, req.schemaName, req.system, req.context, req.prompt]));
      last = key;
      const turn = given.get(key) ?? 0;
      given.set(key, turn + 1);
      const known = answers[key]?.[turn];
      if (known) {
        req.signal?.throwIfAborted();
        req.onStart?.();
        req.onText?.(known.text);
        return { ...known, usage: EMPTY_USAGE };
      }
      const result = await provider.chat(req);
      if (!result.interrupted) {
        answers[key] = [...(answers[key] ?? []), { text: result.text, model: result.model }];
        onChange();
      }
      return result;
    },
    forgetLast() {
      delete answers[last];
      onChange();
    },
  };
}
