/**
 * The analysis pipeline: sources → process model → BPMN check → repair, and
 * model + sources → reports.
 */
import type { SourceDocument } from '../core/import';
import { applyChanges, applyCorrection } from '../core/model/changes';
import { normalizeModel, type Repair } from '../core/model/normalize';
import { followingSteps, putBehind, type StepPair } from '../core/model/order';
import { computeStats } from '../core/model/stats';
import { isActivity, type ProcessModel } from '../core/model/types';
import { validateModel, type RuleCode, type ValidationResult } from '../core/model/validate';
import { findFocus } from '../core/report/focuses';
import { normalizeReport, type ReportContent } from '../core/report/types';
import { estimateTokens, parseJsonLenient } from './json';
import {
  EXTRACTION_PROMPT,
  brokenCorrection,
  changesRequest,
  correctionRequest,
  describeIssue,
  describeLooseEnd,
  extractionSystem,
  notesRequest,
  orderRequest,
  repairPrompt,
  reportContext,
  reportPrompt,
  reportSystem,
  reviewRequest,
  sourcesBlock,
} from './prompts';
import { providerInfo } from './registry';
import { CHANGES_SCHEMA, CORRECTION_SCHEMA, ORDER_SCHEMA, PART_REVIEW_SCHEMA, PROCESS_SCHEMA, REPORT_SCHEMA, REVIEW_SCHEMA } from './schemas';
import { AiError, EMPTY_USAGE, addUsage, isAbort, type AiProvider, type Usage } from './types';

export type AnalyzeStage = 'condense' | 'model' | 'check' | 'review' | 'repair';

export interface AnalyzeProgress {
  stage: AnalyzeStage;
  /** Characters of the answer generated so far. */
  chars: number;
  /** Process steps seen in the answer so far. */
  nodes: number;
  /** For `condense`, and for `review` when it goes in parts: which part of how many is being read. */
  part?: number;
  parts?: number;
}

export interface AnalyzeInput {
  sources: SourceDocument[];
  userNotes: string;
  /** `auto` or a BCP-47 code. */
  language: string;
}

export interface AnalyzeResult {
  model: ProcessModel;
  repairs: Repair[];
  validation: ValidationResult;
  /** The sources as sent to the AI (long transcripts may have been condensed). */
  sources: SourceDocument[];
  usage: Usage;
  aiModel: string;
}

/** Tokens kept free for the answer; a small window gives up a share of itself instead. */
const ANSWER_TOKENS = 8_000;
const ANSWER_SHARE = 0.4;
/** Chat template, tags and the inaccuracy of the token estimate. */
const MARGIN_TOKENS = 256;

/** Tokens left for the material once the instructions and the answer have their room. */
function materialBudget(provider: AiProvider, instructions: string, answerTokens = ANSWER_TOKENS): number {
  const window = provider.config.contextTokens;
  const answer = Math.min(answerTokens, Math.floor(window * ANSWER_SHARE));
  return window - answer - MARGIN_TOKENS - estimateTokens(instructions);
}

/** Room for the list of rules a review returns. */
const REVIEW_TOKENS = 3_500;
const MAX_REVIEW_PROBLEMS = 10;
/** A meeting states a rule more often than this. */
const TOKENS_PER_RULE = 1_500;
/** Points of the BPMN score a model may lose while it gets closer to the sources. */
const REVIEW_ALLOWANCE = 15;
/** Material worth sending as one part of a review, and the parts worth waiting for. */
const MIN_PART_TOKENS = 700;
const MAX_REVIEW_PARTS = 8;
/** Problems solved in one go when only the changes are asked for, and the room those take. */
const PROBLEMS_PER_CHANGE = 5;
const CHANGE_TOKENS = 2_000;

/** Problems worth a second pass by the model. */
const REPAIRABLE: ReadonlySet<RuleCode> = new Set<RuleCode>([
  'noStartEvent',
  'noEndEvent',
  'startHasIncoming',
  'endHasOutgoing',
  'noIncoming',
  'noOutgoing',
  'unreachable',
  'cannotReachEnd',
  'eventGatewayTargets',
  'boundaryNoOutgoing',
  'superfluousGateway',
  'gatewayMixed',
  'splitFlowsUnlabeled',
  'splitUnnamed',
  'implicitSplit',
  'unnamedActivity',
  'multipleDefaults',
]);

function splitText(text: string, maxChars: number): string[] {
  const parts: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current && current.length + line.length + 1 > maxChars) {
      parts.push(current);
      current = '';
    }
    // A single line longer than a part (no line breaks in the file) is cut hard.
    let rest = line;
    while (rest.length > maxChars) {
      parts.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    current += (current ? '\n' : '') + rest;
  }
  if (current) parts.push(current);
  return parts;
}

/** Notes shorter than this share of their text lose too much in one pass; another pass does the rest. */
const MIN_NOTES_SHARE = 0.25;
/** A pass that leaves more than this share of the text is not getting anywhere. */
const MAX_NOTES_SHARE = 0.9;
/** A word takes about two of the tokens counted by `estimateTokens`. */
const WORDS_PER_TOKEN = 0.5;

/**
 * Makes the sources fit the model's context window. Cloud models take whole
 * meetings at once; small local models get long transcripts condensed into
 * process notes first, part by part, and the notes condensed again while they
 * are still too long. Nothing is ever cut silently. `room` is what one request
 * can take, `budget` what the result may take (less, when it goes beside a model).
 */
async function fitSources(
  provider: AiProvider,
  input: Pick<AnalyzeInput, 'sources' | 'userNotes'>,
  budget: number,
  room: number,
  onProgress: (progress: AnalyzeProgress) => void,
  signal: AbortSignal | undefined,
): Promise<{ sources: SourceDocument[]; usage: Usage }> {
  const size = (sources: SourceDocument[]): number => estimateTokens(sourcesBlock(sources, input.userNotes));
  // Diagrams are structured data and cannot be summarised.
  const fixed = size(input.sources.map((source) => (source.kind === 'diagram' ? source : { ...source, text: '' })));
  const partTokens = Math.max(1_500, room * 0.55);

  let sources = input.sources;
  let usage = EMPTY_USAGE;
  // Models write more than they are asked to; each pass asks for less by as much as the last ones exceeded.
  let excess = 1;
  for (let pass = 1; size(sources) > budget; pass++) {
    if (fixed >= budget) throw new AiError('tooLong', 'The diagrams and notes alone are too long for this model.');
    const before = size(sources) - fixed;
    const target = Math.max(MIN_NOTES_SHARE, (MAX_NOTES_SHARE * (budget - fixed)) / before);
    const share = target / excess;
    const jobs = sources.map((source) => ({
      source,
      parts: source.kind === 'diagram' ? [] : splitText(source.text, Math.floor(partTokens * 3.2)),
    }));
    const total = jobs.reduce((sum, job) => sum + job.parts.length, 0);
    let done = 0;
    const condensed: SourceDocument[] = [];
    for (const { source, parts } of jobs) {
      if (parts.length === 0) {
        condensed.push(source);
        continue;
      }
      const notes: string[] = [];
      for (const [i, text] of parts.entries()) {
        onProgress({ stage: 'condense', chars: 0, nodes: 0, part: done + 1, parts: total });
        const maxWords = Math.max(20, Math.round(estimateTokens(text) * share * WORDS_PER_TOKEN));
        const request = notesRequest({ source, part: i + 1, parts: parts.length, text, maxWords, again: pass > 1 });
        const ask = () => provider.chat({ system: request.system, context: '', prompt: request.prompt, signal });
        let result = await ask();
        // Half a page of notes looks like a whole one: without this, the rest of the part would vanish.
        if (result.interrupted) result = await ask();
        if (result.interrupted) throw new AiError('network', 'The connection ended before the notes were complete.');
        notes.push(result.text.trim());
        usage = addUsage(usage, result.usage);
        done++;
      }
      const format = pass === 1 ? `${source.format} (notes)` : source.format;
      condensed.push({ ...source, format, text: notes.join('\n\n') });
    }
    sources = condensed;
    excess = Math.min(3, Math.max(excess, (excess * (size(sources) - fixed)) / (before * target)));
    if (size(sources) > budget && size(sources) - fixed > before * MAX_NOTES_SHARE) {
      throw new AiError('tooLong', 'The material is too long for this model, even after condensing it.');
    }
  }
  return { sources, usage };
}

/** Text reduced to its letters and digits, so that a quote matches whatever its punctuation and accents. */
function bare(text: string): string {
  return text
    .normalize('NFD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The list a review returned, as far as it can be read. */
function readRules(text: string): { rules: unknown[]; whole: boolean } {
  try {
    const { value, truncated } = parseJsonLenient(text);
    const rules = (value as { rules?: unknown } | null)?.rules;
    return { rules: Array.isArray(rules) ? rules : [], whole: !truncated };
  } catch {
    return { rules: [], whole: false };
  }
}

/**
 * The rules a review found broken, worded for the repair prompt. Small models also
 * report problems that are not there; one without words from the material to
 * show for it is dropped before it can spoil a good model.
 */
function reviewProblems(list: unknown[], material: string, inParts: boolean): string[] {
  const said = bare(material);
  // Sentence by sentence, because a quote often joins a question and its answer;
  // half of it has to be literal, because small models smooth the rest.
  const isQuoted = (quote: string): boolean => {
    const sentences = quote.split(/[.?!…]+\s|\.{3}|…/).map(bare).filter(Boolean);
    const length = (parts: string[]): number => parts.reduce((sum, part) => sum + part.length, 0);
    return sentences.length > 0 && length(sentences.filter((sentence) => said.includes(sentence))) >= length(sentences) / 2;
  };
  return list
    .map((entry) => {
      const text = (key: string): string => {
        const field = (entry as Record<string, unknown> | null)?.[key];
        return typeof field === 'string' ? field.replace(/\s+/g, ' ').trim() : '';
      };
      const { faithful, verdict } = (entry ?? {}) as Record<string, unknown>;
      if (faithful === true || faithful === 'true' || !text('problem') || !isQuoted(text('quote'))) return '';
      // Seen from one part of the material, a rule that was changed later looks like a mistake in the model.
      if (inParts && verdict !== 'missing') return '';
      // What somebody took back later must not find its way into the model.
      const correction = text('correctedBy');
      const corrected = isQuoted(correction) && bare(correction) !== bare(text('quote'));
      const source = corrected ? `"${correction}", said later and valid instead of "${text('quote')}"` : `"${text('quote')}"`;
      const [path, fix] = [text('path'), text('fix')];
      return `${text('problem')}${path ? ` Path now: ${path}.` : ''}${fix ? ` Fix: ${fix}` : ''} Source: ${source}`;
    })
    .filter(Boolean)
    .slice(0, MAX_REVIEW_PROBLEMS);
}

/**
 * The material in parts that fit `room`. Diagrams stay out: they state no rules
 * beyond the steps they show, and half of one says nothing.
 */
function materialParts(sources: SourceDocument[], userNotes: string, room: number): string[] {
  const texts = sources.filter((source) => source.kind !== 'diagram');
  if (userNotes.trim()) texts.push({ name: 'user notes', kind: 'transcript', format: 'Text', text: userNotes });
  const parts: string[] = [];
  let current: SourceDocument[] = [];
  for (const source of texts) {
    const frame = estimateTokens(sourcesBlock([{ ...source, text: '' }], ''));
    for (const text of splitText(source.text, Math.floor((room - frame) * 3.1))) {
      const piece = { ...source, text };
      if (current.length > 0 && estimateTokens(sourcesBlock([...current, piece], '')) > room) {
        parts.push(sourcesBlock(current, ''));
        current = [];
      }
      current.push(piece);
    }
  }
  if (current.length > 0) parts.push(sourcesBlock(current, ''));
  return parts;
}

/**
 * Compares the model with what was said and returns what is wrong or missing:
 * the BPMN check cannot tell a tidy model from a true one. Material that does
 * not fit beside the model is compared part by part, in its original words if
 * possible, because what the notes lost on the way is what the model lacks.
 */
async function review(
  provider: AiProvider,
  input: AnalyzeInput,
  condensed: SourceDocument[],
  model: ProcessModel,
  { signal, onProgress, onUsage }: { signal?: AbortSignal; onProgress: (progress: AnalyzeProgress) => void; onUsage: (usage: Usage) => void },
): Promise<string[]> {
  /** Tokens left beside the model, for the material and the answer. */
  const roomBeside = (inParts: boolean, answerTokens: number): number => {
    const { system, context, prompt } = reviewRequest(model, '', inParts);
    return materialBudget(provider, system + context + prompt, answerTokens);
  };
  let parts = [sourcesBlock(input.sources, input.userNotes)];
  const split = estimateTokens(parts[0]) > roomBeside(false, REVIEW_TOKENS);
  if (split) {
    const free = roomBeside(true, 0);
    const room = free - Math.min(REVIEW_TOKENS, Math.floor(free * ANSWER_SHARE));
    if (room < MIN_PART_TOKENS) return [];
    parts = [input.sources, condensed].map((sources) => materialParts(sources, input.userNotes, room)).find((list) => list.length <= MAX_REVIEW_PARTS) ?? [];
  }
  const inParts = parts.length > 1;

  const problems: string[] = [];
  for (const [i, material] of parts.entries()) {
    const request = reviewRequest(model, material, inParts, split);
    const progress = { stage: 'review', nodes: model.nodes.length, ...(inParts ? { part: i + 1, parts: parts.length } : {}) } as const;
    onProgress({ ...progress, chars: 0 });
    let rules: unknown[] = [];
    try {
      // Small models sometimes stop after the first rule or two, and connections
      // end halfway; a second go usually does the whole job.
      const expected = inParts ? 1 : estimateTokens(material) / TOKENS_PER_RULE;
      let whole = false;
      for (let round = 0; round < 2 && !(whole && rules.length >= expected); round++) {
        const result = await provider.chat({
          ...request,
          schema: inParts ? PART_REVIEW_SCHEMA : REVIEW_SCHEMA,
          schemaName: 'model_review',
          signal,
          onText: (text) => onProgress({ ...progress, chars: text.length }),
        });
        onUsage(result.usage);
        const found = readRules(result.text);
        whole = found.whole;
        if (found.rules.length >= rules.length) rules = found.rules;
      }
    } catch (error) {
      if (isAbort(error)) throw error;
      // The model stands without its review.
    }
    problems.push(...reviewProblems(rules, material, inParts));
  }
  return problems;
}

/**
 * Steps that are done before somebody has allowed them. The AI is only asked
 * what the steps mean, in a request small enough for any context window, and
 * asked again about the ones it names: to move a step that was right does more
 * harm than to leave one that is wrong.
 */
async function stepsTooEarly(provider: AiProvider, model: ProcessModel, signal: AbortSignal | undefined, onUsage: (usage: Usage) => void): Promise<StepPair[]> {
  let pairs = followingSteps(model);
  for (let round = 0; round < 2 && pairs.length > 0; round++) {
    const result = await provider.chat({ ...orderRequest(model, pairs), context: '', schema: ORDER_SCHEMA, schemaName: 'step_order', signal });
    onUsage(result.usage);
    const { approvals } = (parseJsonLenient(result.text).value ?? {}) as { approvals?: unknown };
    const listed = (Array.isArray(approvals) ? approvals : [])
      .map((entry) => (entry ?? {}) as Record<string, unknown>)
      .map(({ line, tooEarly }) => ({ pair: pairs[Number(line) - 1], tooEarly: tooEarly === true || tooEarly === 'true' }))
      .filter(({ pair }) => pair !== undefined);
    // An approval that is itself followed by what it allows is where it belongs.
    const approving = new Set(listed.map(({ pair }) => pair.next));
    const wrong = new Set(listed.filter(({ pair, tooEarly }) => tooEarly && !approving.has(pair.step)).map(({ pair }) => pair));
    pairs = pairs.filter((pair) => wrong.has(pair));
  }
  return pairs;
}

/**
 * Whether a correction made to the first model can still be seen in the one
 * the AI wrote after it. Only added events can be told; listing the others
 * would describe a model the user never gets to see.
 */
function stillApplies(repair: Repair, model: ProcessModel): boolean {
  if (repair.code !== 'startAdded' && repair.code !== 'endAdded') return false;
  const added = repair.code === 'startAdded' ? 'start_auto' : 'end_auto';
  const named = new Set(model.nodes.filter((node) => (node.name || node.id) === repair.params.node).map((node) => node.id));
  return model.flows.some((flow) => {
    const [event, step] = repair.code === 'startAdded' ? [flow.from, flow.to] : [flow.to, flow.from];
    return event.startsWith(added) && named.has(step);
  });
}

/** Models slip and connections drop now and then; an answer that cannot be used or that broke off is asked for once more. */
async function twice<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof AiError) || (error.kind !== 'invalidOutput' && error.kind !== 'network')) throw error;
    return ask();
  }
}

/** Steps where work is done. Events do not count: they are added wherever a model has loose ends. */
function countSteps(model: ProcessModel): number {
  return model.nodes.filter((node) => isActivity(node.type)).length;
}

/** The BPMN score, less what the check cannot see: ends that had to be closed for the model and an answer cut off. */
function quality(candidate: { repairs: Repair[]; truncated: boolean }, validation: ValidationResult): number {
  const looseEnds = candidate.repairs.filter((repair) => repair.code === 'startAdded' || repair.code === 'endAdded').length;
  return validation.score - looseEnds * 4 - (candidate.truncated ? 20 : 0);
}

function countNodes(text: string): number {
  return (text.match(/"type"\s*:\s*"/g) ?? []).length;
}

export async function analyze(
  provider: AiProvider,
  input: AnalyzeInput,
  onProgress: (progress: AnalyzeProgress) => void = () => {},
  signal?: AbortSignal,
): Promise<AnalyzeResult> {
  const system = extractionSystem(input.language);
  const budget = materialBudget(provider, system + EXTRACTION_PROMPT);
  const fitted = await fitSources(provider, input, budget, budget, onProgress, signal);
  let usage = fitted.usage;
  const context = sourcesBlock(fitted.sources, input.userNotes);

  const run = async (stage: AnalyzeStage, prompt: string, material: string) => {
    onProgress({ stage, chars: 0, nodes: 0 });
    const result = await provider.chat({
      system,
      context: material,
      prompt,
      schema: PROCESS_SCHEMA,
      schemaName: 'process_model',
      signal,
      onText: (text) => onProgress({ stage, chars: text.length, nodes: countNodes(text) }),
    });
    usage = addUsage(usage, result.usage);
    const parsed = parseJsonLenient(result.text);
    const normalized = normalizeModel(parsed.value);
    return { ...normalized, truncated: parsed.truncated, aiModel: result.model, tokens: estimateTokens(result.text) };
  };

  let best = await twice(async () => {
    const first = await run('model', EXTRACTION_PROMPT, context);
    if (first.model.nodes.length === 0) throw new AiError('invalidOutput', 'The model found no process steps in this material.');
    return first;
  });
  onProgress({ stage: 'check', chars: 0, nodes: best.model.nodes.length });
  let validation = validateModel(best.model);

  const structural = [
    ...best.repairs.filter((repair) => repair.code === 'startAdded' || repair.code === 'endAdded').map(describeLooseEnd),
    ...validation.issues.filter((issue) => REPAIRABLE.has(issue.code)).map(describeIssue),
  ];
  if (best.truncated) {
    structural.unshift('The previous answer was cut off before it was complete. Make sure every path reaches an end event.');
  }
  // A diagram on its own states no rules beyond the steps it shows, in the order its author wants.
  const spoken = input.userNotes.trim() !== '' || input.sources.some((source) => source.kind !== 'diagram');
  const content = !spoken ? [] : await review(provider, input, fitted.sources, best.model, {
    signal,
    onProgress,
    onUsage: (used) => (usage = addUsage(usage, used)),
  });
  const listed = [...new Set([...structural.slice(0, 25), ...content])];

  // Missing cases that were added bring a few more things to remark on.
  const lowest = quality(best, validation) - (content.length > 0 ? REVIEW_ALLOWANCE : 0);
  const accept = (candidate: typeof best, floor: number): void => {
    const checked = validateModel(candidate.model);
    const better =
      checked.counts.error < validation.counts.error ||
      (checked.counts.error === validation.counts.error && quality(candidate, checked) >= floor);
    // Never trade a complete model for a smaller one that merely validates.
    const complete = countSteps(candidate.model) > 0 && countSteps(candidate.model) >= countSteps(best.model) * 0.7;
    if (!better || !complete) return;
    best = { ...candidate, repairs: [...best.repairs.filter((repair) => stillApplies(repair, candidate.model)), ...candidate.repairs] };
    validation = checked;
  };
  /** The first model is usable; a failed second pass must not lose it. */
  const attempt = async (improve: () => Promise<typeof best>, floor = lowest): Promise<void> => {
    try {
      accept(await improve(), floor);
    } catch (error) {
      if (isAbort(error)) throw error;
    }
  };

  // The model to repair takes room too. When it does not fit beside the
  // sources, it is repaired without them; a server would cut the request silently.
  // The answer has to hold all of the model again, and what was missing.
  const rewritten = best.tokens * 1.15;
  const rewrite = [true, false]
    .map((withSources) => ({ prompt: repairPrompt(best.model, listed, withSources), context: withSources ? context : '' }))
    .find(
      (request) =>
        estimateTokens(request.context) <= materialBudget(provider, system + request.prompt) &&
        estimateTokens(system + request.prompt + request.context) + MARGIN_TOKENS + rewritten <= provider.config.contextTokens,
    );
  if (listed.length > 0 && rewrite) {
    await attempt(() => run('repair', rewrite.prompt, rewrite.context));
  } else {
    // No room to write the model a second time: only what changes, a few problems at a time.
    const change = async (problems: string[], floor?: number): Promise<void> => {
      const request = changesRequest(best.model, problems);
      if (materialBudget(provider, request.system + request.prompt, CHANGE_TOKENS) < 0) return;
      const progress = { stage: 'repair', nodes: best.model.nodes.length } as const;
      onProgress({ ...progress, chars: 0 });
      await attempt(async () => {
        const answer = await twice(async () => {
          const result = await provider.chat({
            ...request,
            context: '',
            schema: CHANGES_SCHEMA,
            schemaName: 'model_changes',
            signal,
            onText: (text) => onProgress({ ...progress, chars: text.length }),
          });
          usage = addUsage(usage, result.usage);
          // Half of the changes would leave a model with loose ends.
          const parsed = parseJsonLenient(result.text);
          if (parsed.truncated) throw new AiError('invalidOutput', 'The list of changes is not complete.');
          return { changes: parsed.value, aiModel: result.model };
        });
        return { ...normalizeModel(applyChanges(best.model, answer.changes)), truncated: best.truncated, aiModel: answer.aiModel, tokens: best.tokens };
      }, floor);
    };
    for (let i = 0; i < listed.length; i += PROBLEMS_PER_CHANGE) await change(listed.slice(i, i + PROBLEMS_PER_CHANGE));
    // Steps put in one by one do not always join up; what is loose now gets one more go.
    const loose = validation.issues.filter((issue) => REPAIRABLE.has(issue.code)).map(describeIssue);
    if (content.length > 0 && loose.length > 0) await change(loose.slice(0, PROBLEMS_PER_CHANGE * 2), quality(best, validation));
  }

  // Which step needs which approval is easily got wrong, also with all the sources at hand.
  if (spoken) {
    try {
      const name = (id: string): string => best.model.nodes.find((node) => node.id === id)?.name || id;
      for (const pair of await stepsTooEarly(provider, best.model, signal, (used) => (usage = addUsage(usage, used)))) {
        const moved = putBehind(best.model, pair);
        if (!moved) continue;
        const { model, repairs } = normalizeModel(moved);
        const checked = validateModel(model);
        if (checked.counts.error > validation.counts.error || model.nodes.length < best.model.nodes.length) continue;
        const note: Repair = { code: 'approvalFirst', params: { step: name(pair.step), next: name(pair.next) } };
        best = { ...best, model, repairs: [...best.repairs, note, ...repairs] };
        validation = checked;
      }
    } catch (error) {
      if (isAbort(error)) throw error;
      // The order stays as the model has it.
    }
  }

  return {
    model: best.model,
    repairs: best.truncated ? [{ code: 'answerCutOff', params: {} }, ...best.repairs] : best.repairs,
    validation,
    sources: fitted.sources,
    usage,
    aiModel: best.aiModel,
  };
}

/**
 * What has to change for the model to say what a person wrote about it, as
 * `applyCorrection` takes it. The changes are not made here: the person looks at them first.
 */
export async function askCorrection(
  provider: AiProvider,
  { model, text, question }: { model: ProcessModel; text: string; question?: string },
  signal?: AbortSignal,
): Promise<unknown> {
  const request = [false, true]
    .map((lean) => correctionRequest(model, text, question, lean))
    .find(({ system, prompt }) => materialBudget(provider, system + prompt, CHANGE_TOKENS) >= 0);
  if (!request) throw new AiError('tooLong', 'The process model is too large for this model.');
  const ask = (extra: string): Promise<unknown> =>
    twice(async () => {
      const result = await provider.chat({ system: request.system, prompt: request.prompt + extra, context: '', schema: CORRECTION_SCHEMA, schemaName: 'model_changes', signal });
      const parsed = parseJsonLenient(result.text);
      // Half of the changes would leave a map with loose ends.
      if (parsed.truncated) throw new AiError('invalidOutput', 'The list of changes is not complete.');
      return parsed.value;
    });
  const errors = (candidate: ProcessModel) => validateModel(candidate).issues.filter((issue) => issue.severity === 'error');

  const first = await ask('');
  const known = new Set(errors(model).map(describeIssue));
  const broken = errors(applyCorrection(model, first)).map(describeIssue).filter((problem) => !known.has(problem));
  if (broken.length === 0) return first;
  // A flow without its start or its end leaves steps hanging, which a second look mostly puts right.
  try {
    const second = await ask(brokenCorrection(broken.slice(0, 10)));
    return errors(applyCorrection(model, second)).length < known.size + broken.length ? second : first;
  } catch (error) {
    if (isAbort(error)) throw error;
    return first;
  }
}

export interface ReportJob {
  /** A focus id from the catalogue, or `custom`. */
  focusId: string;
  /** Extra instructions; for a custom focus, the brief itself. */
  instructions: string;
}

export interface ReportInput {
  model: ProcessModel;
  sources: SourceDocument[];
  userNotes: string;
  /** `auto` (the model's language) or a BCP-47 code. */
  language: string;
}

export interface ReportResult {
  content: ReportContent;
  usage: Usage;
  aiModel: string;
  language: string;
}

export interface ReportCallbacks {
  onProgress?: (chars: number) => void;
  onStart?: () => void;
  signal?: AbortSignal;
}

/** Below this, notes would say less than the process model already does. */
const MIN_SOURCE_TOKENS = 1_000;

/** Condensed sources, kept so that the reports of one batch share them. */
const condensedFor = new WeakMap<AiProvider, { from: SourceDocument[]; sources: SourceDocument[] }>();

/** The sources condensed to `budget` tokens, or null when they cannot be. */
async function condenseForReport(
  provider: AiProvider,
  from: SourceDocument[],
  budget: number,
  room: number,
  signal: AbortSignal | undefined,
): Promise<{ sources: SourceDocument[]; usage: Usage } | null> {
  const known = condensedFor.get(provider);
  if (known?.from === from && estimateTokens(sourcesBlock(known.sources, '')) <= budget) return { sources: known.sources, usage: EMPTY_USAGE };
  // What a diagram showed is in the process model already.
  const transcripts = from.filter((source) => source.kind !== 'diagram');
  if (budget < MIN_SOURCE_TOKENS || transcripts.length === 0) return null;
  try {
    // A little under the limit: the briefs of the other reports differ in length.
    const fitted = await fitSources(provider, { sources: transcripts, userNotes: '' }, Math.floor(budget * 0.9), room, () => {}, signal);
    condensedFor.set(provider, { from, sources: fitted.sources });
    return fitted;
  } catch (error) {
    if (error instanceof AiError && error.kind === 'tooLong') return null;
    throw error;
  }
}

/** Parts of a report its reader would miss, named as in the schema. */
function missingParts(raw: unknown, content: ReportContent): string[] {
  const answer = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  // An empty list is an answer (a procedure may have no findings); a list that is not there is an omission.
  const omitted = (field: 'findings' | 'actions'): boolean => {
    const given = answer[field];
    return content[field].length === 0 && !(Array.isArray(given) && given.length === 0);
  };
  const missing: string[] = [];
  if (!content.executiveSummary) missing.push('executiveSummary');
  if (omitted('findings')) missing.push('findings');
  if (content.sections.length === 0) missing.push('sections');
  if (omitted('actions')) missing.push('actions');
  return missing;
}

export async function writeReport(
  provider: AiProvider,
  input: ReportInput,
  job: ReportJob,
  callbacks: ReportCallbacks = {},
): Promise<ReportResult> {
  const stats = computeStats(input.model);
  const focus = findFocus(job.focusId) ?? null;
  const system = reportSystem(input.language, input.model.language || 'en');
  const prompt = reportPrompt(focus, job.instructions);
  const budget = materialBudget(provider, system + prompt);
  let usage = EMPTY_USAGE;
  let context = reportContext(input.model, stats, input.sources, input.userNotes);
  let note = '';
  if (estimateTokens(context) > budget) {
    const withoutSources = (lean: boolean): string => reportContext(input.model, stats, [], input.userNotes, lean);
    const lean = estimateTokens(withoutSources(false)) > budget;
    const bare = withoutSources(lean);
    const left = budget - estimateTokens(bare);
    if (left < 0) throw new AiError('tooLong', 'The process model is too large for this model.');
    const fitted = await condenseForReport(provider, input.sources, left, budget, callbacks.signal);
    if (fitted) {
      usage = fitted.usage;
      context = reportContext(input.model, stats, fitted.sources, input.userNotes, lean);
    } else {
      // The model carries the essentials (descriptions, systems, issues per step).
      context = bare;
      note =
        '\n\nThe original sources are too long for this model and are not included. Base the analysis on the process model, and mention this in "limitations".';
    }
  }

  const language = input.language === 'auto' ? input.model.language || 'en' : input.language;
  const nodeIds = new Set(input.model.nodes.map((node) => node.id));
  const ask = async (extra: string) => {
    const result = await provider.chat({
      system,
      context,
      prompt: prompt + note + extra,
      schema: REPORT_SCHEMA,
      schemaName: 'process_report',
      signal: callbacks.signal,
      onStart: callbacks.onStart,
      onText: (text) => callbacks.onProgress?.(text.length),
    });
    usage = addUsage(usage, result.usage);
    const parsed = parseJsonLenient(result.text);
    // Half a report looks finished once its JSON is closed, so it must not be saved.
    if (parsed.truncated) {
      throw new AiError(result.interrupted ? 'network' : 'truncated', 'The answer was cut off before the report was complete.');
    }
    const content = normalizeReport(parsed.value, nodeIds);
    return { content, missing: missingParts(parsed.value, content), aiModel: result.model };
  };

  let answer = await twice(() => ask(''));
  if (answer.missing.length > 0) {
    const second = await ask(
      `\n\nA previous answer to this request had no usable ${answer.missing.map((part) => `"${part}"`).join(', ')}. Return the complete report, with every field named exactly as in the shape given.`,
    );
    if (second.missing.length <= answer.missing.length) answer = second;
  }
  // Without these it is not a report, however finished it looks.
  if (answer.missing.includes('executiveSummary') || answer.missing.includes('findings')) {
    throw new AiError('invalidOutput', `The model left out parts of the report: ${answer.missing.join(', ')}.`);
  }
  return { content: answer.content, usage, aiModel: answer.aiModel, language };
}

/**
 * Runs several report jobs. With Claude, the first request is given a head
 * start so it writes the shared sources to the prompt cache; the others then
 * read them from the cache at a fraction of the cost. Local servers handle
 * one request at a time, so their jobs run in sequence.
 */
export async function runReportJobs<T>(
  provider: AiProvider,
  jobs: T[],
  run: (job: T, onStart: () => void) => Promise<void>,
): Promise<void> {
  if (jobs.length === 0) return;
  const kind = providerInfo(provider.config.provider).kind;
  if (kind === 'local') {
    for (const job of jobs) await run(job, () => {});
    return;
  }

  let release: () => void = () => {};
  const warmed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = run(jobs[0], release).finally(release);
  await warmed;

  const queue = jobs.slice(1);
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) await run(job, () => {});
  });
  await Promise.all([first, ...workers]);
}
