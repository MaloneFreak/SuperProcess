import { describe, expect, it } from 'vitest';
import { applyChanges } from '../src/core/model/changes';
import { normalizeModel } from '../src/core/model/normalize';
import type { ProcessModel } from '../src/core/model/types';
import { validateModel } from '../src/core/model/validate';

const { model } = normalizeModel({
  name: 'Refund',
  lanes: [{ id: 'fin', name: 'Finance' }],
  nodes: [
    { id: 's', type: 'startEvent', name: 'Item returned', lane: 'fin' },
    { id: 'w', type: 'receiveTask', name: 'Wait for form', lane: 'fin', systems: ['SAP'] },
    { id: 'b', type: 'boundaryEvent', eventKind: 'timer', name: '15 days', attachedTo: 'w', lane: 'fin' },
    { id: 'p', type: 'userTask', name: 'Pay refund', lane: 'fin', description: 'By transfer.' },
    { id: 'e', type: 'endEvent', name: 'Refund paid', lane: 'fin' },
    { id: 'x', type: 'endEvent', name: 'Return abandoned', lane: 'fin' },
  ],
  flows: [
    { from: 's', to: 'w' },
    { from: 'w', to: 'p' },
    { from: 'b', to: 'x' },
    { from: 'p', to: 'e' },
  ],
  externals: [{ id: 'cust', name: 'Customer' }],
  messageFlows: [{ from: 'cust', to: 'w', label: 'Form' }],
});

const changed = (changes: unknown): ProcessModel => normalizeModel(applyChanges(model, changes)).model;
const flows = (result: ProcessModel): string[] => result.flows.map((flow) => `${flow.from}>${flow.to}`).sort();

const approval = {
  lanes: [{ id: 'mgr', name: 'Manager' }],
  nodes: [
    { id: 'g', type: 'exclusiveGateway', name: 'Above 800?', lane: 'fin', eventKind: 'none', attachedTo: '', description: '' },
    { id: 'a', type: 'userTask', name: 'Approve refund', lane: 'mgr', eventKind: 'none', attachedTo: '', description: '' },
  ],
  removeNodes: [],
  flows: [
    { from: 'w', to: 'g', label: '' },
    { from: 'g', to: 'a', label: 'Yes' },
    { from: 'g', to: 'p', label: 'No' },
    { from: 'a', to: 'p', label: '' },
  ],
  removeFlows: [{ from: 'w', to: 'p' }],
};

describe('changes to a model', () => {
  it('add a rule and keep everything else', () => {
    const result = changed(approval);
    expect(flows(result)).toEqual(['a>p', 'b>x', 'g>a', 'g>p', 'p>e', 's>w', 'w>g']);
    expect(result.lanes.map((lane) => lane.name)).toEqual(['Finance', 'Manager']);
    expect(result.nodes.find((node) => node.id === 'w')?.systems).toEqual(['SAP']);
    expect(result.messageFlows).toHaveLength(1);
    expect(validateModel(result).issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });

  it('take out the flow a new step was put into, also when that was forgotten', () => {
    expect(flows(changed({ ...approval, removeFlows: [] }))).toEqual(flows(changed(approval)));
  });

  it('leave a second way out alone when it does not lead back to the first', () => {
    const result = applyChanges(model, { nodes: [{ id: 'n', type: 'task', name: 'Tell customer' }], flows: [{ from: 'w', to: 'n' }, { from: 'n', to: 'e' }] });
    expect((result.flows as { from: string; to: string }[]).filter((flow) => flow.from === 'w').map((flow) => flow.to)).toEqual(['p', 'n']);
  });

  it('let a new decision take over from the flow that left the step before it', () => {
    const start = applyChanges(model, { nodes: [{ id: 'n', type: 'task', name: 'Ask for photos' }], flows: [{ from: 's', to: 'n' }, { from: 'n', to: 'p' }, { from: 'p', to: 'x' }] });
    const known = normalizeModel(start).model;
    const result = applyChanges(known, {
      nodes: [{ id: 'g', type: 'exclusiveGateway', name: 'Photos usable?' }],
      flows: [{ from: 'n', to: 'g' }, { from: 'g', to: 'x', label: 'No' }, { from: 'g', to: 'w', label: 'Yes' }],
    });
    expect((result.flows as { from: string; to: string }[]).filter((flow) => flow.from === 'n').map((flow) => flow.to)).toEqual(['g']);
  });

  it('update a node without losing what the answer leaves out', () => {
    const node = changed({ nodes: [{ id: 'P', type: 'userTask', name: 'Pay refund by card', description: '' }] }).nodes.find((entry) => entry.id === 'p');
    expect(node).toMatchObject({ name: 'Pay refund by card', description: 'By transfer.', lane: 'fin' });
  });

  it('take a node out with its flows, its messages and its deadlines', () => {
    const raw = applyChanges(model, { removeNodes: ['w'], flows: [{ from: 's', to: 'p' }] });
    expect((raw.nodes as { id: string }[]).map((node) => node.id)).toEqual(['s', 'p', 'e', 'x']);
    expect((raw.flows as { from: string; to: string }[]).map((flow) => `${flow.from}>${flow.to}`)).toEqual(['p>e', 's>p']);
    expect(raw.messageFlows).toEqual([]);
  });

  it.each([null, 'nothing', [], { nodes: 'none', flows: [null, 3], removeFlows: {} }])('ignore an answer that is none: %j', (answer) => {
    expect(changed(answer)).toEqual(model);
  });
});
