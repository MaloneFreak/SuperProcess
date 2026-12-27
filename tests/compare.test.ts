import { describe, expect, it } from 'vitest';
import { applyCorrection } from '../src/core/model/changes';
import { changedFlows, compareModels, type Difference } from '../src/core/model/compare';
import { insertStep, removeNode, updateNode } from '../src/core/model/edit';
import type { ProcessModel } from '../src/core/model/types';
import { sampleModel } from '../src/samples/sample';

const model = sampleModel('en');
const kinds = (after: ProcessModel): string[] => compareModels(model, after).map((item) => item.kind);
const only = <K extends Difference['kind']>(after: ProcessModel, kind: K): Extract<Difference, { kind: K }>[] =>
  compareModels(model, after).filter((item): item is Extract<Difference, { kind: K }> => item.kind === kind);

const rejected = {
  people: [{ name: 'Accounts payable', lane: 'ap' }],
  settled: [model.assumptions[0].toUpperCase()],
  nodes: [
    { id: 'g4', type: 'exclusiveGateway', name: 'Invoice approved?', lane: 'mgr' },
    { id: 't14', type: 'userTask', name: 'Correct invoice', lane: 'ap' },
  ],
  flows: [
    { from: 't5', to: 'g4' },
    { from: 'g4', to: 'g3', label: 'Yes' },
    { from: 'g4', to: 't14', label: 'No' },
    { from: 't14', to: 't3' },
  ],
  removeFlows: [{ from: 't5', to: 'g3' }],
};

describe('applyCorrection', () => {
  it('leaves the model alone when there is nothing to change', () => {
    for (const nothing of [null, 'no', {}, { people: [{ name: 'X', lane: 'new' }], path: 'Same.', nodes: [], flows: [] }]) {
      expect(applyCorrection(model, nothing)).toBe(model);
    }
  });

  it('takes what is settled off the notes', () => {
    const after = applyCorrection(model, rejected);
    expect(after.assumptions).toEqual(model.assumptions.slice(1));
    expect(after.openQuestions).toEqual(model.openQuestions);
    expect(applyCorrection(model, { settled: [model.openQuestions[1]] }).openQuestions).toHaveLength(model.openQuestions.length - 1);
  });

  it('closes a path that stops, but gives a step nothing leads to no start of its own', () => {
    const open = applyCorrection(model, { nodes: [{ id: 'n', type: 'task', name: 'Stop', lane: 'mgr' }], flows: [{ from: 'g3', to: 'n', label: 'Fraud' }] });
    expect(open.flows.some((flow) => flow.from === 'n')).toBe(true);
    const loose = applyCorrection(model, { flows: [{ from: 't7', to: 't8' }], removeFlows: [{ from: 't7', to: 'w1' }] });
    expect(loose.nodes.filter((node) => node.type === 'startEvent')).toHaveLength(1);
    expect(loose.nodes.some((node) => node.id === 'w1')).toBe(true);
  });

  it('finds a node that was written into the list of flows', () => {
    const after = applyCorrection(model, {
      ...rejected,
      nodes: rejected.nodes.slice(0, 1),
      flows: [...rejected.flows.slice(0, 3), { id: 't14', type: 'userTask', name: 'Correct invoice', lane: 'ap' }, rejected.flows[3]],
    });
    expect(after.nodes.find((node) => node.id === 't14')).toMatchObject({ name: 'Correct invoice', type: 'userTask' });
    expect(compareModels(applyCorrection(model, rejected), after)).toEqual([]);
  });
});

describe('compareModels', () => {
  it('finds nothing between a model and itself', () => {
    expect(compareModels(model, structuredClone(model))).toEqual([]);
    expect(changedFlows(model, structuredClone(model))).toEqual([]);
  });

  it('tells a new question with the paths into and out of it, and nothing twice', () => {
    const after = applyCorrection(model, rejected);
    expect(kinds(after)).toEqual(['added', 'added', 'settled']);
    const [question, task] = only(after, 'added');
    expect(question.lane).toBe('Cost centre manager');
    expect(question.from.map((path) => path.from.id)).toEqual(['t5']);
    expect(question.to.map((path) => [path.label, path.to.id])).toEqual([['Yes', 'g3'], ['No', 't14']]);
    // The point where the paths come together is not worth a word.
    expect(task.to.map((path) => path.to.id)).toEqual(['t3']);
  });

  it('marks the flows that are different on each side', () => {
    const after = applyCorrection(model, rejected);
    const ends = (of: ProcessModel, ids: string[]): string[] => of.flows.filter((flow) => ids.includes(flow.id)).map((flow) => `${flow.from}>${flow.to}`);
    expect(ends(model, changedFlows(model, after))).toEqual(['t5>g3']);
    expect(ends(after, changedFlows(after, model))).toEqual(expect.arrayContaining(['t5>g4', 'g4>g3', 'g4>t14']));
    expect(ends(after, changedFlows(after, model))).not.toContain('s1>t1');
  });

  it('names what was changed on a step', () => {
    expect(only(updateNode(model, 'g3', { name: 'Amount above 5,000?' }), 'renamed')[0]).toMatchObject({ before: 'Amount above 10,000?' });
    expect(only(updateNode(model, 't3', { who: { lane: 'req' } }), 'moved')[0]).toMatchObject({ lane: 'Requester', before: 'Accounts payable' });
    expect(kinds(updateNode(model, 't3', { who: { newLane: 'Board' } }))).toEqual(['laneAdded', 'moved']);
    expect(only(updateNode(model, 't5', { duration: '2 days' }), 'duration')[0].node.duration).toBe('2 days');
    expect(kinds(updateNode(model, 't5', { description: 'By e-mail.' }))).toEqual(['details']);
    // A step with a new name usually has a new description too; one line is enough.
    expect(kinds(updateNode(model, 't5', { name: 'Sign invoice', description: 'By e-mail.' }))).toEqual(['renamed']);
  });

  it('names what is gone, and does not take a step put into a path for the end of the path', () => {
    const without = removeNode(model, 'w1');
    expect(only(without, 'removed').map((item) => item.node.id)).toEqual(['w1']);
    expect(only(without, 'pathAdded').map((item) => [item.path.from.id, item.path.to.id])).toEqual([['t7', 't8']]);
    const flow = model.flows.find((item) => item.from === 't8')!;
    expect(kinds(insertStep(model, flow.id, 'Check file', { lane: 'tre' }))).toEqual(['added']);
    const past = applyCorrection(model, { flows: [{ from: 't7', to: 't8' }], removeFlows: [{ from: 't7', to: 'w1' }] });
    expect(kinds(past)).toEqual(['pathAdded', 'pathRemoved']);
  });

  it('tells a corrected answer from a new path', () => {
    const flow = model.flows.find((item) => item.from === 'g3' && item.to === 't6')!;
    const after = { ...model, flows: model.flows.map((item) => (item === flow ? { ...item, label: 'Above' } : item)) };
    expect(only(after, 'answer')[0]).toMatchObject({ before: 'Yes', path: { label: 'Above' } });
  });
});
