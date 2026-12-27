/**
 * Runtime state: the current screen, the analysis in progress and the report
 * jobs. Finished work lives in the history store; what that store refuses is
 * held here until it can be stored. Unfinished report requests are kept for
 * the browser tab, so a reload does not lose them.
 */
import { create } from 'zustand';
import { analyze, runReportJobs, writeReport, type AnalyzeProgress } from '../ai/pipeline';
import { createProvider, isConfigured, providerInfo } from '../ai/registry';
import { resumable, type Answers, type ResumableProvider } from '../ai/resume';
import { AiError, EMPTY_USAGE, isAbort, type AiErrorKind } from '../ai/types';
import type { DiagramFormat } from '../core/export';
import type { SourceDocument } from '../core/import';
import type { ProcessModel } from '../core/model/types';
import type { Report } from '../core/report/types';
import { newId } from '../lib/util';
import { sampleModel, sampleTranscript } from '../samples/sample';
import { answersDocument, buildTemplate, type Answers as TemplateAnswers, type Template } from '../templates';
import {
  clearAnswers,
  clearHistory,
  deleteAnalysis,
  listAnalyses,
  loadAnalysis,
  loadAnswers,
  saveAnalysis,
  saveAnswers,
  summarize,
  type Analysis,
  type AnalysisSummary,
} from './history';
import { useSettings } from './settings';

export type Route =
  | { name: 'home' }
  | { name: 'setup' }
  | { name: 'settings' }
  | { name: 'working' }
  | { name: 'template'; id: string }
  | { name: 'analysis'; id: string };

export interface Failure {
  /** `interrupted`: the page was reloaded while the report was being written. */
  kind: AiErrorKind | 'interrupted' | 'unknown';
  message: string;
}

export interface Work {
  status: 'running' | 'error';
  stage: 'read' | AnalyzeProgress['stage'] | 'layout';
  progress: AnalyzeProgress | null;
  startedAt: number;
  error?: Failure;
  /** Whether trying again goes on from where the analysis stopped. */
  resumes?: boolean;
}

export interface ReportJob {
  id: string;
  analysisId: string;
  focusId: string;
  instructions: string;
  language: string;
  status: 'queued' | 'running' | 'error';
  /** Characters written so far, for the progress bar. */
  chars: number;
  error?: Failure;
}

export interface Toast {
  id: string;
  text: string;
  tone: 'ok' | 'error';
}

interface AnalysisRequest {
  sources: SourceDocument[];
  notes: string;
  format: DiagramFormat;
}

/** A state of the map to go back to. */
interface MapState {
  model: ProcessModel;
  revision?: string;
}

interface Session {
  route: Route;
  history: AnalysisSummary[];
  current: Analysis | null;
  /** Finished work the browser could not store, by analysis id. */
  unsaved: Record<string, Analysis>;
  /** What the corrections to a map replaced, by analysis id. Kept until the page is closed. */
  edits: Record<string, { past: MapState[]; future: MapState[] }>;
  work: Work | null;
  reportJobs: ReportJob[];
  toasts: Toast[];
}

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, '');
  if (path.startsWith('analysis/')) return { name: 'analysis', id: decodeURIComponent(path.slice('analysis/'.length)) };
  if (path.startsWith('template/')) return { name: 'template', id: decodeURIComponent(path.slice('template/'.length)) };
  if (path === 'settings' || path === 'setup' || path === 'working') return { name: path };
  return { name: 'home' };
}

function routeHash(route: Route): string {
  if (route.name === 'home') return '#/';
  if (route.name === 'analysis') return `#/analysis/${encodeURIComponent(route.id)}`;
  if (route.name === 'template') return `#/template/${encodeURIComponent(route.id)}`;
  return `#/${route.name}`;
}

const PENDING_KEY = 'superprocess.pendingReports';

const isPending = (job: ReportJob): boolean => job.status !== 'error' || job.error?.kind === 'interrupted';

/** The report requests a reload interrupted. They wait for the user: writing them again may cost money. */
function restoreReportJobs(): ReportJob[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((job) => job && [job.id, job.analysisId, job.focusId, job.instructions, job.language].every((value) => typeof value === 'string'))
      .map((job: ReportJob) => ({
        id: job.id,
        analysisId: job.analysisId,
        focusId: job.focusId,
        instructions: job.instructions,
        language: job.language,
        status: 'error',
        chars: 0,
        error: { kind: 'interrupted', message: '' },
      }));
  } catch {
    return [];
  }
}

export const useSession = create<Session>(() => ({
  route: typeof location !== 'undefined' ? parseRoute(location.hash) : { name: 'home' },
  history: [],
  current: null,
  unsaved: {},
  edits: {},
  work: null,
  reportJobs: restoreReportJobs(),
  toasts: [],
}));

const set = useSession.setState;
const get = useSession.getState;

let pendingSaved = '';
useSession.subscribe(({ reportJobs }) => {
  const pending = JSON.stringify(
    reportJobs.filter(isPending).map(({ id, analysisId, focusId, instructions, language }) => ({ id, analysisId, focusId, instructions, language })),
  );
  // Progress updates arrive many times a second and change nothing here.
  if (pending === pendingSaved) return;
  pendingSaved = pending;
  try {
    sessionStorage.setItem(PENDING_KEY, pending);
  } catch {
    // Without storage the warning before leaving the page still applies.
  }
});

/** Whether closing or reloading the page now would lose something. */
export function hasWorkAtRisk(): boolean {
  const { work, reportJobs, unsaved } = get();
  return work?.status === 'running' || reportJobs.some((job) => job.status !== 'error') || Object.keys(unsaved).length > 0;
}

export function navigate(route: Route): void {
  const hash = routeHash(route);
  if (location.hash !== hash) location.hash = hash;
  set({ route });
}

export function toast(text: string, tone: Toast['tone'] = 'ok'): void {
  const id = newId();
  set((state) => ({ toasts: [...state.toasts, { id, text, tone }] }));
  setTimeout(() => set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) })), tone === 'error' ? 8000 : 3500);
}

export function toFailure(error: unknown): Failure {
  if (error instanceof AiError) return { kind: error.kind, message: error.message };
  return { kind: 'unknown', message: error instanceof Error ? error.message : String(error) };
}

export async function refreshHistory(): Promise<void> {
  let stored = get().history;
  try {
    stored = await listAnalyses();
  } catch {
    // A store that cannot be read must not hide what is already listed.
  }
  const { unsaved } = get();
  const held = Object.values(unsaved).map((analysis) => summarize(analysis));
  const history = [...held, ...stored.filter((entry) => !(entry.id in unsaved))];
  set({ history: history.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
}

/** An analysis from the history, or the newer copy still waiting to be stored. */
export async function findAnalysis(id: string): Promise<Analysis | undefined> {
  return get().unsaved[id] ?? loadAnalysis(id);
}

export async function openAnalysis(id: string): Promise<void> {
  if (get().current?.id === id) return;
  set({ current: (await findAnalysis(id)) ?? null });
}

function withoutUnsaved(id: string): Record<string, Analysis> {
  const { [id]: _stored, ...rest } = get().unsaved;
  return rest;
}

/**
 * Stores an analysis. When the browser refuses (disk full, private window),
 * the analysis is held in memory instead: it took an AI request to make.
 */
async function store(analysis: Analysis): Promise<boolean> {
  let stored = true;
  try {
    await saveAnalysis(analysis);
    set({ unsaved: withoutUnsaved(analysis.id) });
  } catch {
    stored = false;
    set((state) => ({ unsaved: { ...state.unsaved, [analysis.id]: analysis } }));
  }
  await refreshHistory();
  return stored;
}

let writes: Promise<unknown> = Promise.resolve();

/** Runs changes to the history store one after another. */
function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const result = writes.then(run, run);
  writes = result;
  return result;
}

/** Tries again to store an analysis the browser refused. Returns whether it worked. */
export function storeUnsaved(id: string): Promise<boolean> {
  return enqueue(async () => {
    const analysis = get().unsaved[id];
    return analysis ? store(analysis) : true;
  });
}

/**
 * Applies a change to an analysis, whether or not it is the one on screen.
 * Changes are applied one after another: reports that finish at the same
 * moment must each see the other's result instead of overwriting it.
 */
export function updateAnalysis(id: string, change: (analysis: Analysis) => Analysis): Promise<void> {
  return enqueue(async () => {
    const base = get().current?.id === id ? get().current : await findAnalysis(id);
    if (!base) return;
    const next = change(base);
    if (next === base) return;
    await store(next);
    if (get().current?.id === id) set({ current: next });
  });
}

const KEEP_EDITS = 100;

/**
 * Corrects the map of an analysis by hand. Returns the map before and after,
 * or null when nothing changed.
 */
export async function editMap(id: string, change: (model: ProcessModel) => ProcessModel): Promise<{ before: ProcessModel; after: ProcessModel } | null> {
  let result: { before: ProcessModel; after: ProcessModel } | null = null;
  await updateAnalysis(id, (latest) => {
    const model = change(latest.model);
    if (JSON.stringify(model) === JSON.stringify(latest.model)) return latest;
    result = { before: latest.model, after: model };
    const past = get().edits[id]?.past ?? [];
    set((state) => ({ edits: { ...state.edits, [id]: { past: [...past, { model: latest.model, revision: latest.revision }].slice(-KEEP_EDITS), future: [] } } }));
    return { ...latest, model, revision: newId() };
  });
  return result;
}

/** Goes one correction back, or forward again. */
export function stepThroughEdits(id: string, direction: 'undo' | 'redo'): Promise<void> {
  return updateAnalysis(id, (latest) => {
    const { past, future } = get().edits[id] ?? { past: [], future: [] };
    const target = direction === 'undo' ? past.at(-1) : future[0];
    if (!target) return latest;
    const now: MapState = { model: latest.model, revision: latest.revision };
    const edits = direction === 'undo' ? { past: past.slice(0, -1), future: [now, ...future] } : { past: [...past, now], future: future.slice(1) };
    set((state) => ({ edits: { ...state.edits, [id]: edits } }));
    // Renaming the analysis is not a correction, so it stays.
    return { ...latest, model: { ...target.model, name: latest.model.name }, revision: target.revision };
  });
}

export async function removeAnalysis(id: string): Promise<void> {
  set({ unsaved: withoutUnsaved(id) });
  await deleteAnalysis(id);
  if (get().current?.id === id) set({ current: null });
  await refreshHistory();
}

/** Deletes every analysis, and what is kept of one that did not finish. */
export async function removeAllAnalyses(): Promise<void> {
  answers = null;
  await clearHistory();
  set({ current: null, unsaved: {} });
  await refreshHistory();
}

let controller: AbortController | null = null;
let lastRequest: AnalysisRequest | null = null;
/** What the AI answered so far in an analysis that has not finished. Also in the browser's store, for after a reload. */
let answers: Answers | null = null;
let keeping: Promise<unknown> = Promise.resolve();

/** Without the store, the copy in memory still serves until the page is closed. */
function keepAnswers(change: () => Promise<void>): void {
  keeping = keeping.then(change).catch(() => {});
}

/** Failures that say nothing about the answers received before them. */
const PASSING: ReadonlySet<Failure['kind']> = new Set(['auth', 'rateLimit', 'noCredit', 'network', 'overloaded', 'server', 'modelNotFound', 'badRequest']);

export async function startAnalysis(request: AnalysisRequest): Promise<void> {
  // One at a time: a second one would take over the progress screen and the cancel button.
  if (get().work?.status === 'running') {
    navigate({ name: 'working' });
    return;
  }
  lastRequest = request;
  const settings = useSettings.getState();
  controller = new AbortController();
  const startedAt = Date.now();
  set({ work: { status: 'running', stage: 'read', progress: null, startedAt } });
  navigate({ name: 'working' });

  let provider: ResumableProvider | null = null;
  try {
    if (!isConfigured(settings.ai)) throw new AiError('notConfigured', 'No AI provider is configured.');
    // A store that does not answer must not hold up the analysis.
    const noAnswers = new Promise<Answers>((resolve) => setTimeout(() => resolve({}), 2_000));
    const kept = (answers ??= await Promise.race([loadAnswers().catch((): Answers => ({})), noAnswers]));
    provider = resumable(createProvider(settings.ai), kept, () => keepAnswers(() => saveAnswers(kept)));
    const result = await analyze(
      provider,
      { sources: request.sources, userNotes: request.notes, language: settings.outputLanguage },
      (progress) => set({ work: { status: 'running', stage: progress.stage, progress, startedAt } }),
      controller.signal,
    );
    answers = null;
    keepAnswers(clearAnswers);
    set({ work: { status: 'running', stage: 'layout', progress: null, startedAt } });
    const analysis: Analysis = {
      id: newId(),
      createdAt: new Date().toISOString(),
      title: result.model.name || request.sources[0]?.name || 'Process',
      sources: result.sources,
      userNotes: request.notes,
      format: request.format,
      model: result.model,
      repairs: result.repairs,
      aiModel: result.aiModel,
      usage: result.usage,
      reports: [],
    };
    await enqueue(() => store(analysis));
    set({ current: analysis, work: null });
    navigate({ name: 'analysis', id: analysis.id });
  } catch (error) {
    if (isAbort(error)) {
      set({ work: null });
      navigate({ name: 'home' });
      return;
    }
    const failure = toFailure(error);
    // Trying again with the answer that could not be used would fail again.
    if (!PASSING.has(failure.kind)) provider?.forgetLast();
    const resumes = Object.keys(answers ?? {}).length > 0;
    set({ work: { status: 'error', stage: get().work?.stage ?? 'read', progress: null, startedAt, error: failure, resumes } });
  } finally {
    controller = null;
  }
}

export function cancelAnalysis(): void {
  if (controller) controller.abort();
  else {
    set({ work: null });
    navigate({ name: 'home' });
  }
}

export function retryAnalysis(): void {
  if (lastRequest) void startAnalysis(lastRequest);
}

/** Opens the built-in example, creating it in the history on first use. */
export async function openSample(): Promise<void> {
  const language = useSettings.getState().uiLanguage;
  const id = `sample-${language}`;
  let analysis = await findAnalysis(id);
  if (!analysis) {
    const model = sampleModel(language);
    const sample: Analysis = {
      id,
      createdAt: new Date().toISOString(),
      title: model.name,
      sources: [sampleTranscript(language)],
      userNotes: '',
      format: useSettings.getState().diagramFormat,
      model,
      repairs: [],
      aiModel: '',
      usage: EMPTY_USAGE,
      reports: [],
      sample: true,
    };
    await enqueue(() => store(sample));
    analysis = sample;
  }
  set({ current: analysis });
  navigate({ name: 'analysis', id });
}

/** Makes a map from a template and the answers given to its questions, and opens it. */
export async function openTemplate(template: Template, answers: TemplateAnswers): Promise<void> {
  const { uiLanguage, diagramFormat } = useSettings.getState();
  const model = buildTemplate(template, answers, uiLanguage);
  const analysis: Analysis = {
    id: newId(),
    createdAt: new Date().toISOString(),
    title: model.name,
    sources: [answersDocument(template, answers, uiLanguage)],
    userNotes: '',
    format: diagramFormat,
    model,
    repairs: [],
    aiModel: '',
    usage: EMPTY_USAGE,
    reports: [],
  };
  await enqueue(() => store(analysis));
  set({ current: analysis });
  navigate({ name: 'analysis', id: analysis.id });
}

const reportControllers = new Map<string, AbortController>();

export interface ReportRequest {
  focusId: string;
  instructions: string;
}

/** Queues one report per request and writes them, several at a time. */
export async function startReports(analysisId: string, requests: ReportRequest[], language: string): Promise<void> {
  const settings = useSettings.getState();
  const analysis = get().current?.id === analysisId ? get().current : await findAnalysis(analysisId);
  if (!analysis || requests.length === 0) return;

  const jobs: ReportJob[] = requests.map((request) => ({
    id: newId(),
    analysisId,
    focusId: request.focusId,
    instructions: request.instructions,
    language,
    status: 'queued',
    chars: 0,
  }));
  set((state) => ({ reportJobs: [...state.reportJobs, ...jobs] }));
  const patch = (id: string, change: Partial<ReportJob>): void =>
    set((state) => ({ reportJobs: state.reportJobs.map((job) => (job.id === id ? { ...job, ...change } : job)) }));

  let provider;
  try {
    if (!isConfigured(settings.ai)) throw new AiError('notConfigured', 'No AI provider is configured.');
    provider = createProvider(settings.ai);
  } catch (error) {
    for (const job of jobs) patch(job.id, { status: 'error', error: toFailure(error) });
    return;
  }

  await runReportJobs(provider, jobs, async (job, onStart) => {
    // The job may have been dismissed while it was waiting.
    if (!get().reportJobs.some((item) => item.id === job.id)) {
      onStart();
      return;
    }
    const abort = new AbortController();
    reportControllers.set(job.id, abort);
    patch(job.id, { status: 'running' });
    try {
      const result = await writeReport(
        provider,
        { model: analysis.model, sources: analysis.sources, userNotes: analysis.userNotes, language },
        { focusId: job.focusId, instructions: job.instructions },
        { signal: abort.signal, onStart, onProgress: (chars) => patch(job.id, { chars }) },
      );
      const report: Report = {
        id: newId(),
        focusId: job.focusId,
        instructions: job.instructions,
        language: result.language,
        createdAt: new Date().toISOString(),
        model: result.aiModel,
        revision: analysis.revision,
        content: result.content,
      };
      await updateAnalysis(analysisId, (latest) => ({ ...latest, reports: [...latest.reports, report] }));
      set((state) => ({ reportJobs: state.reportJobs.filter((item) => item.id !== job.id) }));
    } catch (error) {
      if (isAbort(error)) set((state) => ({ reportJobs: state.reportJobs.filter((item) => item.id !== job.id) }));
      else patch(job.id, { status: 'error', error: toFailure(error) });
    } finally {
      reportControllers.delete(job.id);
    }
  });
}

/** Writes a report again that a reload interrupted. */
export async function retryReportJob(id: string): Promise<void> {
  const job = get().reportJobs.find((item) => item.id === id);
  if (!job) return;
  dismissReportJob(id);
  await startReports(job.analysisId, [{ focusId: job.focusId, instructions: job.instructions }], job.language);
}

/** Cancels a running job or removes a waiting or failed one. */
export function dismissReportJob(id: string): void {
  const running = reportControllers.get(id);
  if (running) running.abort();
  else set((state) => ({ reportJobs: state.reportJobs.filter((job) => job.id !== id) }));
}

export async function deleteReport(analysisId: string, reportId: string): Promise<void> {
  await updateAnalysis(analysisId, (analysis) => ({
    ...analysis,
    reports: analysis.reports.filter((report) => report.id !== reportId),
  }));
}

/** Whether the configured AI runs on the user's machine (for error wording). */
export function aiIsLocal(): boolean {
  return providerInfo(useSettings.getState().ai.provider).kind === 'local';
}
