/** Finished work must survive a browser that cannot store it, a reload and a second start. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalyzeResult } from '../src/ai/pipeline';
import type { Analysis } from '../src/state/history';

const db = new Map<string, Analysis>();
let diskFull = false;
vi.mock('../src/state/history', async (original) => ({
  ...(await original<typeof import('../src/state/history')>()),
  loadAnalysis: async (id: string) => db.get(id),
  saveAnalysis: async (analysis: Analysis) => {
    if (diskFull) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    db.set(analysis.id, analysis);
  },
  deleteAnalysis: async (id: string) => {
    db.delete(id);
  },
  listAnalyses: async () => [],
}));

const analyze = vi.fn();
const writeReport = vi.fn();
vi.mock('../src/ai/pipeline', async (original) => ({ ...(await original<typeof import('../src/ai/pipeline')>()), analyze, writeReport }));

const { sampleModel } = await import('../src/samples/sample');
const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
const mapped = (): AnalyzeResult => ({ model: sampleModel('en'), repairs: [], sources: [], usage, aiModel: 'm' }) as unknown as AnalyzeResult;
const request = { sources: [], notes: '', format: 'vsdx' as const };
const never = (): Promise<never> => new Promise(() => {});

/** Loads the app state afresh, as opening or reloading the page does. */
async function openPage(): Promise<typeof import('../src/state/session')> {
  vi.resetModules();
  const { useSettings } = await import('../src/state/settings');
  const { defaultConfig } = await import('../src/ai/registry');
  useSettings.setState({ ai: { ...defaultConfig('anthropic'), apiKey: 'k' } });
  return import('../src/state/session');
}

describe('work that must not be lost', () => {
  beforeEach(() => {
    db.clear();
    diskFull = false;
    sessionStorage.clear();
    location.hash = '';
    analyze.mockReset().mockImplementation(async () => mapped());
    writeReport.mockReset().mockImplementation(async () => ({ content: { title: 'Costs', findings: [] }, usage, aiModel: 'm', language: 'en' }));
  });

  it('keeps an analysis the browser could not store, and stores it later without the AI', async () => {
    const { startAnalysis, storeUnsaved, useSession } = await openPage();
    diskFull = true;
    await startAnalysis(request);
    const { current, work, route } = useSession.getState();
    expect(work).toBeNull();
    expect(current?.model.nodes.length).toBeGreaterThan(0);
    expect(route).toEqual({ name: 'analysis', id: current!.id });
    // It stays reachable after looking at something else.
    expect(useSession.getState().history.map((entry) => entry.id)).toEqual([current!.id]);

    expect(await storeUnsaved(current!.id)).toBe(false);
    diskFull = false;
    expect(await storeUnsaved(current!.id)).toBe(true);
    expect(db.has(current!.id)).toBe(true);
    expect(useSession.getState().unsaved).toEqual({});
    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it('keeps reports the browser could not store', async () => {
    const { openSample, startReports, storeUnsaved, useSession } = await openPage();
    await openSample();
    const { id } = useSession.getState().current!;
    diskFull = true;
    await startReports(id, ['cost', 'risk'].map((focusId) => ({ focusId, instructions: '' })), 'auto');
    expect(useSession.getState().reportJobs).toEqual([]);
    expect(useSession.getState().current?.reports.map((report) => report.focusId).sort()).toEqual(['cost', 'risk']);

    diskFull = false;
    await storeUnsaved(id);
    expect(db.get(id)?.reports).toHaveLength(2);
    expect(writeReport).toHaveBeenCalledTimes(2);
  });

  it('shows reports interrupted by a reload and writes them when asked', async () => {
    const before = await openPage();
    await before.openSample();
    const { id } = before.useSession.getState().current!;
    writeReport.mockImplementation(never);
    void before.startReports(id, [{ focusId: 'cost', instructions: 'Only freight' }], 'es');
    await vi.waitFor(() => expect(writeReport).toHaveBeenCalledTimes(1));

    const after = await openPage();
    const [job] = after.useSession.getState().reportJobs;
    expect(job).toMatchObject({ analysisId: id, focusId: 'cost', instructions: 'Only freight', language: 'es', status: 'error', error: { kind: 'interrupted' } });
    // Nothing is sent to the AI until the user asks for it.
    expect(writeReport).toHaveBeenCalledTimes(1);

    writeReport.mockImplementation(async () => ({ content: { title: 'Costs', findings: [] }, usage, aiModel: 'm', language: 'es' }));
    await after.openAnalysis(id);
    await after.retryReportJob(job.id);
    expect(db.get(id)?.reports.map((report) => report.instructions)).toEqual(['Only freight']);
    expect((await openPage()).useSession.getState().reportJobs).toEqual([]);
  });

  it('warns before leaving only while something would be lost', async () => {
    const { hasWorkAtRisk, openSample, startReports, useSession } = await openPage();
    await openSample();
    expect(hasWorkAtRisk()).toBe(false);
    writeReport.mockImplementation(never);
    void startReports(useSession.getState().current!.id, [{ focusId: 'cost', instructions: '' }], 'auto');
    expect(hasWorkAtRisk()).toBe(true);
    useSession.setState({ reportJobs: [] });
    expect(hasWorkAtRisk()).toBe(false);
  });

  it('runs one analysis at a time, which can always be cancelled', async () => {
    const { cancelAnalysis, navigate, startAnalysis, useSession } = await openPage();
    analyze.mockImplementation(
      (_provider, _input, _progress, signal: AbortSignal) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))),
    );
    const first = startAnalysis(request);
    navigate({ name: 'home' });
    void startAnalysis(request);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(useSession.getState().route).toEqual({ name: 'working' });
    cancelAnalysis();
    await first;
    expect(useSession.getState().work).toBeNull();
  });
});
