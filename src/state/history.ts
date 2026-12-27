/**
 * Analyses are stored in IndexedDB on the user's device: a light index for the
 * history list plus one record per analysis with its model, sources and reports.
 */
import { createStore, del, get, set } from 'idb-keyval';
import type { Answers } from '../ai/resume';
import type { Usage } from '../ai/types';
import type { SourceDocument } from '../core/import';
import type { Repair } from '../core/model/normalize';
import type { ProcessModel } from '../core/model/types';
import { validateModel } from '../core/model/validate';
import type { Report } from '../core/report/types';
import type { DiagramFormat } from './settings';

export interface Analysis {
  id: string;
  createdAt: string;
  title: string;
  /** The material the process was mapped from, as it was sent to the AI. */
  sources: SourceDocument[];
  userNotes: string;
  /** Output format chosen when the analysis was started. */
  format: DiagramFormat;
  model: ProcessModel;
  /** Changes with every correction made by hand. Absent while the map is as the AI made it. */
  revision?: string;
  repairs: Repair[];
  aiModel: string;
  usage: Usage;
  reports: Report[];
  sample?: boolean;
}

export interface AnalysisSummary {
  id: string;
  createdAt: string;
  title: string;
  files: string[];
  format: DiagramFormat;
  steps: number;
  lanes: number;
  reports: number;
  score: number;
  sample?: boolean;
}

const store = createStore('superprocess', 'analyses');
const INDEX_KEY = '__index__';

export function summarize(analysis: Analysis): AnalysisSummary {
  return {
    id: analysis.id,
    createdAt: analysis.createdAt,
    title: analysis.title,
    files: analysis.sources.map((source) => source.name),
    format: analysis.format,
    steps: analysis.model.nodes.length,
    lanes: analysis.model.lanes.length,
    reports: analysis.reports.length,
    score: validateModel(analysis.model).score,
    sample: analysis.sample,
  };
}

/**
 * Reads the index, making up for damaged entries: one of them must not hide
 * the others, nor stop new analyses from being saved.
 */
async function readIndex(): Promise<AnalysisSummary[]> {
  const index: unknown = await get(INDEX_KEY, store);
  if (!Array.isArray(index)) return [];
  const text = (value: unknown, fallback: string): string => (typeof value === 'string' && value ? value : fallback);
  const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return index
    .filter((entry): entry is Partial<AnalysisSummary> & { id: string } => typeof entry?.id === 'string')
    .map((entry) => ({
      id: entry.id,
      createdAt: Number.isNaN(Date.parse(text(entry.createdAt, ''))) ? new Date(0).toISOString() : entry.createdAt!,
      title: text(entry.title, entry.id),
      files: Array.isArray(entry.files) ? entry.files.filter((file) => typeof file === 'string') : [],
      format: text(entry.format, 'vsdx') as DiagramFormat,
      steps: count(entry.steps),
      lanes: count(entry.lanes),
      reports: count(entry.reports),
      score: count(entry.score),
      sample: entry.sample === true || undefined,
    }));
}

export async function listAnalyses(): Promise<AnalysisSummary[]> {
  const index = await readIndex();
  return [...index].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function loadAnalysis(id: string): Promise<Analysis | undefined> {
  return get<Analysis>(id, store);
}

export async function saveAnalysis(analysis: Analysis): Promise<void> {
  await set(analysis.id, analysis, store);
  const index = await readIndex();
  await set(INDEX_KEY, [summarize(analysis), ...index.filter((entry) => entry.id !== analysis.id)], store);
}

export async function deleteAnalysis(id: string): Promise<void> {
  await del(id, store);
  const index = await readIndex();
  await set(INDEX_KEY, index.filter((entry) => entry.id !== id), store);
}

/** Answers of an analysis that did not finish. They are of no use once the user has moved on. */
const ANSWERS_KEY = '__answers__';
const KEEP_ANSWERS_MS = 24 * 60 * 60 * 1000;

/** Deletes the answers instead when they are too old. */
export async function loadAnswers(): Promise<Answers> {
  const saved = await get<{ at: number; answers: Answers }>(ANSWERS_KEY, store);
  if (saved && Date.now() - saved.at < KEEP_ANSWERS_MS) return saved.answers;
  if (saved) await clearAnswers();
  return {};
}

export async function saveAnswers(answers: Answers): Promise<void> {
  await set(ANSWERS_KEY, { at: Date.now(), answers }, store);
}

export async function clearAnswers(): Promise<void> {
  await del(ANSWERS_KEY, store);
}

export async function clearHistory(): Promise<void> {
  const index = await readIndex();
  await Promise.all([...index.map((entry) => del(entry.id, store)), clearAnswers()]);
  await set(INDEX_KEY, [], store);
}
