/**
 * The analysis pipeline: sources → process model → BPMN check → repair, and
 * model + sources → reports.
 */
import type { SourceDocument } from '../core/import';
import { normalizeModel, type Repair } from '../core/model/normalize';
import { computeStats } from '../core/model/stats';
import { isActivity, type ProcessModel } from '../core/model/types';
import { validateModel, type RuleCode, type ValidationResult } from '../core/model/validate';
import { findFocus } from '../core/report/focuses';
import { normalizeReport, type ReportContent } from '../core/report/types';
import { estimateTokens, parseJsonLenient } from './json';
import {
  EXTRACTION_PROMPT,
  describeIssue,
  describeLooseEnd,
  extractionSystem,
  notesRequest,
  repairPrompt,
  reportContext,
  reportPrompt,
  reportSystem,
  reviewRequest,
  sourcesBlock,
} from './prompts';
import { providerInfo } from './registry';
import { PROCESS_SCHEMA, REPORT_SCHEMA, REVIEW_SCHEMA } from './schemas';
import { AiError, EMPTY_USAGE, addUsage, isAbort, type AiProvider, type Usage } from './types';

export type AnalyzeStage = 'condense' | 'model' | 'check' | 'review' | 'repair';

export interface AnalyzeProgress {
  stage: AnalyzeStage;
  /** Characters of the answer generated so far. */
  chars: number;
  /** Process steps seen in the answer so far. */
  nodes: number;
  /** For `condense`: which part of how many is being read. */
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
        const result = await provider.chat({ system: request.system, context: '', prompt: request.prompt, signal });
        // Half a page of notes looks like a whole one: without this, the rest of the part would vanish.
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

/**
 * The rules a review found broken, worded for the repair prompt. Small models also
 * report problems that are not there; one without words from the material to
 * show for it is dropped before it can spoil a good model.
 */
function reviewProblems(list: unknown[], material: string): string[] {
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
      const faithful = (entry as Record<string, unknown> | null)?.faithful;
      if (faithful === true || faithful === 'true' || !text('problem') || !isQuoted(text('quote'))) return '';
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

/** Models slip now and then; what cannot be used at all is asked for once more. */
async function twice<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof AiError) || error.kind !== 'invalidOutput') throw error;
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
    return { ...normalized, truncated: parsed.truncated, aiModel: result.model };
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
  // The BPMN check cannot tell a tidy model from a true one; the AI compares it with the sources.
  const review = reviewRequest(best.model);
  const content: string[] = [];
  // A diagram on its own states no rules beyond the steps it shows.
  const spoken = input.userNotes.trim() !== '' || fitted.sources.some((source) => source.kind !== 'diagram');
  if (spoken && estimateTokens(context) <= materialBudget(provider, review.system + review.prompt, REVIEW_TOKENS)) {
    onProgress({ stage: 'review', chars: 0, nodes: best.model.nodes.length });
    let rules: unknown[] = [];
    try {
      // Small models sometimes stop after the first rule or two; a second go usually does the whole job.
      const expected = estimateTokens(context) / TOKENS_PER_RULE;
      for (let round = 0; round < 2 && (round === 0 || rules.length < expected); round++) {
        const result = await provider.chat({
          system: review.system,
          context,
          prompt: review.prompt,
          schema: REVIEW_SCHEMA,
          schemaName: 'model_review',
          signal,
          onText: (text) => onProgress({ stage: 'review', chars: text.length, nodes: best.model.nodes.length }),
        });
        usage = addUsage(usage, result.usage);
        const found = (parseJsonLenient(result.text).value as { rules?: unknown } | null)?.rules;
        if (Array.isArray(found) && found.length > rules.length) rules = found;
      }
    } catch (error) {
      if (isAbort(error)) throw error;
      // The model stands without its review.
    }
    content.push(...reviewProblems(rules, context));
  }
  const listed = [...new Set([...structural.slice(0, 25), ...content])];
  // The model to repair takes room too. When it does not fit beside the
  // sources, it is repaired without them; a server would cut the request silently.
  const attempt = [true, false]
    .map((withSources) => ({ prompt: repairPrompt(best.model, listed, withSources), context: withSources ? context : '' }))
    .find((request) => estimateTokens(request.context) <= materialBudget(provider, system + request.prompt));
  if (listed.length > 0 && attempt) {
    try {
      const repaired = await run('repair', attempt.prompt, attempt.context);
      const repairedValidation = validateModel(repaired.model);
      // Missing cases that were added bring a few more things to remark on.
      const allowance = content.length > 0 ? REVIEW_ALLOWANCE : 0;
      const better =
        repairedValidation.counts.error < validation.counts.error ||
        (repairedValidation.counts.error === validation.counts.error &&
          quality(repaired, repairedValidation) >= quality(best, validation) - allowance);
      // Never trade a complete model for a smaller one that merely validates.
      const complete = countSteps(repaired.model) > 0 && countSteps(repaired.model) >= countSteps(best.model) * 0.7;
      if (better && complete) {
        best = { ...repaired, repairs: [...best.repairs.filter((repair) => stillApplies(repair, repaired.model)), ...repaired.repairs] };
        validation = repairedValidation;
      }
    } catch (error) {
      if (isAbort(error)) throw error;
      // The first model is usable; a failed second pass must not lose it.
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
