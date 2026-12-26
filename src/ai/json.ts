/**
 * Lenient JSON extraction from model output.
 *
 * With schema-constrained decoding the answer is already valid JSON. Without
 * it (servers that ignore the schema, small local models) the object may be
 * wrapped in a code fence, preceded by reasoning, or cut off. This recovers
 * what can be recovered and fails clearly otherwise.
 */
import { AiError } from './types';

function stripNoise(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '')
    .replace(/^﻿/, '')
    .trim();
}

/** Returns the text from the first `{` to its matching `}` (or to the end if it never closes). */
function outermostObject(text: string): { body: string; closed: boolean } | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return { body: text.slice(start, i + 1), closed: true };
    }
  }
  return { body: text.slice(start), closed: false };
}

/** Doubts settled by trying: every one doubles the readings of an answer. */
const MAX_DOUBTS = 5;
/** What is left behind a stray bracket reads on as if the object were not over. */
const READS_ON = /^\s*[,\]}]/;

/**
 * Rewrites almost-JSON, starting at its first brace, as JSON. Models that are
 * free to write what they like slip now and then in a long answer: a bracket
 * too many or too few, a comma missing or left over, a line break or a quote
 * inside a text. One such slip must not cost a whole answer.
 *
 * A bracket that does not match can be one too many, or the one before it can
 * be missing. Bit n of `reading` settles the nth such doubt: 0 drops the
 * bracket, 1 adds the missing one.
 */
function tidy(text: string, reading: number): { body: string; closed: boolean; clean: boolean; doubts: number } {
  let doubts = 0;
  const open: string[] = [];
  let out = '';
  let i = 0;
  /** Whether a value has just ended, so that a comma or a bracket must follow. */
  let ended = false;
  /** Where the last text starts in `out`. */
  let lastText = 0;
  const close = (bracket: string): void => {
    out = `${out.replace(/,\s*$/, '')}${bracket}`;
    open.pop();
    ended = true;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '}' || ch === ']') {
      let stray = !open.includes(ch);
      if (!stray && open.at(-1) !== ch) {
        const rest = text.slice(i + 1, i + 200).trimStart();
        // Dropping it only makes sense when what follows fits inside what is still open.
        const fits = rest[0] === open.at(-1) || (open.at(-1) === '}' ? /^,\s*"[^"]*"\s*:/ : /^,\s*["{[]/).test(rest);
        stray = fits && ((reading >> doubts++) & 1) === 0;
      }
      if (!stray) {
        while (open.at(-1) !== ch) close(open.at(-1)!);
        close(ch);
      }
      i++;
      if (open.length === 0) return { body: out, closed: true, clean: !READS_ON.test(text.slice(i)), doubts };
      continue;
    }
    if (/\s/.test(ch)) {
      out += ch;
      i++;
      continue;
    }
    if (ch === ',' || ch === ':') {
      if (ch === ':' && open.at(-1) === ']') {
        // A name in the middle of a list: the list was not closed before it.
        const name = out.slice(lastText);
        out = out.slice(0, lastText);
        close(']');
        out += `,${name}`;
      }
      out += ch;
      ended = false;
      i++;
      continue;
    }
    if (ended) out += ',';
    ended = false;
    if (ch === '{' && open.at(-1) === '}' && /,\s*$/.test(out)) {
      // An object where a name should be: the one before it was not closed.
      close('}');
      out += ',';
      ended = false;
    }
    if (ch === '{' || ch === '[') {
      open.push(ch === '{' ? '}' : ']');
      out += ch;
      i++;
    } else if (ch === '"') {
      const isName = open.at(-1) === '}' && /[{,]\s*$/.test(out);
      let end = i + 1;
      let content = '';
      for (; end < text.length; end++) {
        if (text[end] === '\\') content += text[end++] + (text[end] ?? '');
        else if (text[end] !== '"') content += text[end];
        // A quote with more words right behind it belongs to the text.
        else if (!isName && /^[\p{L}\p{N}]|^ [\p{L}\p{N}(]/u.test(text.slice(end + 1, end + 4))) content += '\\"';
        else break;
      }
      ended = end < text.length;
      // Line breaks and tabs have to be escaped inside a text.
      content = content.replace(/[\u0000-\u001f]/g, (control) => JSON.stringify(control).slice(1, -1));
      i = end + 1;
      if (isName && /"\s*,\s*$/.test(out) && /^\s*\]/.test(text.slice(i, i + 50))) {
        // The end of a list that was never opened: "body":"One","Two"]
        out = `${out.replace(/"\s*,\s*$/, '')}\\n${content}"`;
        continue;
      }
      lastText = out.length;
      out += `"${content}${ended ? '"' : ''}`;
      const comma = isName && /^\s*,\s*(?="(?:[^"\\]|\\.)*"\s*[,}\]])/.exec(text.slice(i, i + 2_000));
      if (comma) {
        // A comma where the colon should be.
        out += ':';
        ended = false;
        i += comma[0].length;
      } else if (isName && ended) {
        // The colon went missing, and maybe the quote after it: "label">Yes"
        const value = /^\s*[>=]*\s*"?([^"{}[\]:]*)"(?=\s*[,}\]])/.exec(text.slice(i, i + 500));
        if (value) {
          out += `:${JSON.stringify(value[1])}`;
          i += value[0].length;
        }
      }
    } else {
      // A number, true, false or null.
      const word = /^[^\s,:"{}[\]]+/.exec(text.slice(i, i + 100))![0];
      out += word;
      i += word.length;
      ended = true;
    }
  }
  return { body: out, closed: false, clean: true, doubts };
}

/** Closes whatever is still open in a truncated JSON text, dropping the unfinished tail. */
function closeTruncated(text: string): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let lastSafe = 0; // index after the last complete value at any depth
  let safeStack: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') {
      stack.pop();
      lastSafe = i + 1;
      safeStack = [...stack];
    } else if (ch === ',' && (stack[stack.length - 1] === ']' || stack.length === 1)) {
      // A comma after a complete array element or top-level property. Commas
      // inside nested objects are skipped so no half-filled object survives.
      lastSafe = i;
      safeStack = [...stack];
    }
  }
  const head = text.slice(0, lastSafe).replace(/,\s*$/, '');
  return head + safeStack.reverse().join('');
}

export interface ParsedJson {
  value: unknown;
  /** True when the text was cut off and only its complete part was kept. */
  truncated: boolean;
}

export function parseJsonLenient(raw: string): ParsedJson {
  const text = stripNoise(raw);
  const found = outermostObject(text);
  if (!found) throw new AiError('invalidOutput', 'The model did not return a JSON object.');

  const parse = (json: string): { value: unknown } | null => {
    try {
      return { value: JSON.parse(json) };
    } catch {
      return null;
    }
  };
  const exact = found.closed && parse(found.body);
  if (exact) return { ...exact, truncated: false };
  const readings: ReturnType<typeof tidy>[] = [];
  for (let n = 0; n === 0 || n < 2 ** Math.min(MAX_DOUBTS, readings[0].doubts); n++) {
    const reading = tidy(text.slice(text.indexOf('{')), n);
    const repaired = reading.closed && reading.clean && parse(reading.body);
    if (repaired) return { ...repaired, truncated: false };
    readings.push(reading);
  }
  const unfinished = readings.filter((reading) => !reading.closed).map((reading) => reading.body);
  for (const body of [...unfinished, found.body]) {
    const kept = parse(closeTruncated(body));
    if (kept) return { ...kept, truncated: true };
  }
  throw new AiError('invalidOutput', 'The model returned malformed JSON.');
}

/** Rough token estimate that errs on the high side for Latin-script languages. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.2);
}
