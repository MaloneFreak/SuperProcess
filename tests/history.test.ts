import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sampleModel } from '../src/samples/sample';
import { listAnalyses, loadAnswers, saveAnalysis, saveAnswers, type Analysis } from '../src/state/history';

const db = new Map<string, unknown>();
vi.mock('idb-keyval', () => ({
  createStore: () => null,
  get: async (key: string) => db.get(key),
  set: async (key: string, value: unknown) => void db.set(key, value),
  del: async (key: string) => void db.delete(key),
}));

const analysis = (id: string): Analysis => ({
  id,
  createdAt: '2026-01-01T00:00:00Z',
  title: 'Good',
  sources: [],
  userNotes: '',
  format: 'vsdx',
  model: sampleModel('en'),
  repairs: [],
  aiModel: 'm',
  usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
  reports: [],
});

describe('history', () => {
  beforeEach(() => db.clear());

  it('lists and saves analyses although other entries are damaged', async () => {
    db.set('__index__', [null, 'x', { title: 'No id' }, { id: 'b1' }, { id: 'b2', createdAt: 5, files: 'a.txt', format: 'nope' }]);
    await saveAnalysis(analysis('a1'));
    const entries = await listAnalyses();
    expect(entries.map((entry) => entry.id).sort()).toEqual(['a1', 'b1', 'b2']);
    for (const entry of entries) {
      expect(typeof entry.createdAt).toBe('string');
      expect(Array.isArray(entry.files)).toBe(true);
    }
    // A damaged entry can still be told apart and deleted.
    expect(entries.find((entry) => entry.id === 'b1')?.title).toBe('b1');
  });

  it('keeps the answers of an unfinished analysis for a day and then deletes them', async () => {
    const hour = 60 * 60 * 1000;
    const answers = { a: [{ text: 'notes', model: 'm' }] };
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    await saveAnswers(answers);
    now.mockReturnValue(23 * hour);
    expect(await loadAnswers()).toEqual(answers);
    now.mockReturnValue(24 * hour);
    expect(await loadAnswers()).toEqual({});
    expect(db.size).toBe(0);
    now.mockRestore();
  });

  it('survives an index that is not a list', async () => {
    db.set('__index__', { broken: true });
    expect(await listAnalyses()).toEqual([]);
    await saveAnalysis(analysis('a1'));
    expect(await listAnalyses()).toHaveLength(1);
  });
});
