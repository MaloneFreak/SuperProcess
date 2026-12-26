/** Finished work must survive a browser that cannot store it, a reload and a second start. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalyzeResult } from '../src/ai/pipeline';
import type { Answers } from '../src/ai/resume';
import type { AiProvider } from '../src/ai/types';
import type { Analysis } from '../src/state/history';

const db = new Map<string, Analysis>();
let diskFull = false;
let kept: Answers = {};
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
  loadAnswers: async () => structuredClone(kept),
  saveAnswers: async (answers: Answers) => {
    kept = structuredClone(answers);
  },
  clearAnswers: async () => {
    kept = {};
  },
  clearHistory: async () => {
    db.clear();
    kept = {};
  },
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
async function openPage(ai: 'anthropic' | 'ollama' = 'anthropic'): Promise<typeof import('../src/state/session')> {
  vi.resetModules();
  const { useSettings } = await import('../src/state/settings');
  const { defaultConfig } = await import('../src/ai/registry');
  useSettings.setState({ ai: { ...defaultConfig(ai), apiKey: 'k', model: 'm' } });
  return import('../src/state/session');
}

describe('work that must not be lost', () => {
  beforeEach(() => {
    db.clear();
    diskFull = false;
    kept = {};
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

  describe('an analysis that fails on the way', () => {
    /** Answers the AI gave; `last` fails the analysis after it was asked. */
    let given: string[] = [];
    const steps = (last: () => unknown) => async (provider: AiProvider) => {
      for (const prompt of ['notes 1', 'notes 2']) await provider.chat({ system: '', context: '', prompt });
      await last();
      return mapped();
    };
    const fail = (kind: 'network' | 'invalidOutput') => async () => {
      const { AiError } = await import('../src/ai/types');
      throw new AiError(kind, 'boom');
    };

    beforeEach(() => {
      given = [];
      vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
        given.push(JSON.stringify(JSON.parse(init.body)).match(/notes \d/)![0]);
        return new Response(`${JSON.stringify({ model: 'm', message: { content: 'fine' }, done: true, done_reason: 'stop' })}\n`, { status: 200 });
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('goes on from where it stopped, also after a reload', async () => {
      analyze.mockImplementation(steps(fail('network')));
      const page = await openPage('ollama');
      await page.startAnalysis(request);
      expect(page.useSession.getState().work).toMatchObject({ status: 'error', resumes: true });
      expect(given).toEqual(['notes 1', 'notes 2']);

      const reloaded = await openPage('ollama');
      await reloaded.startAnalysis(request);
      expect(given).toEqual(['notes 1', 'notes 2']);

      analyze.mockImplementation(steps(() => {}));
      reloaded.retryAnalysis();
      await vi.waitFor(() => expect(reloaded.useSession.getState().current).not.toBeNull());
      expect(given).toEqual(['notes 1', 'notes 2']);
      expect(kept).toEqual({});

      // A new analysis of the same meeting is a new one.
      await reloaded.startAnalysis(request);
      expect(given).toHaveLength(4);
    });

    it('asks again for the answer that could not be used', async () => {
      analyze.mockImplementation(steps(fail('invalidOutput')));
      const { retryAnalysis, startAnalysis, useSession } = await openPage('ollama');
      await startAnalysis(request);
      analyze.mockImplementation(steps(() => {}));
      retryAnalysis();
      await vi.waitFor(() => expect(useSession.getState().current).not.toBeNull());
      expect(given).toEqual(['notes 1', 'notes 2', 'notes 2']);
    });

    it('leaves nothing behind when all analyses are deleted', async () => {
      analyze.mockImplementation(steps(fail('network')));
      const { removeAllAnalyses, retryAnalysis, startAnalysis } = await openPage('ollama');
      await startAnalysis(request);
      await removeAllAnalyses();
      retryAnalysis();
      await vi.waitFor(() => expect(given).toHaveLength(4));
    });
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
    expect(useSession.getState().route).toEqual({ name: 'working' });
    await vi.waitFor(() => expect(analyze).toHaveBeenCalled());
    cancelAnalysis();
    await first;
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(useSession.getState().work).toBeNull();
  });
});
