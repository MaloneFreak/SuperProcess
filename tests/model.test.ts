import { describe, expect, it } from 'vitest';
import { normalizeModel } from '../src/core/model/normalize';
import { computeStats } from '../src/core/model/stats';
import { validateModel } from '../src/core/model/validate';
import { purchaseRaw, tangledRaw } from './fixtures/models';

const codes = (raw: unknown): string[] => validateModel(normalizeModel(raw).model).issues.map((i) => i.code);

describe('normalizeModel', () => {
  it('accepts aliased fields, type names and lanes referenced by name', () => {
    const { model, repairs } = normalizeModel({
      process: {
        title: 'Refund',
        steps: [
          { key: 'A', kind: 'Start', label: 'Refund requested', role: 'Agent' },
          { key: 'B', nodeType: 'USER_TASK', title: 'Check order', actor: 'Agent', tools: 'CRM; ERP' },
          { key: 'C', type: 'decision', text: 'Eligible?', performer: 'Agent' },
          { key: 'D', type: 'Service Task', name: 'Refund payment', swimlane: 'Finance' },
          { key: 'E', type: 'end', name: 'Refund paid', lane: 'Finance' },
          { key: 'F', type: 'end', name: 'Refund denied', lane: 'Agent' },
        ],
        edges: [
          { source: 'A', target: 'B' },
          { src: 'B', dst: 'C' },
          { sourceRef: 'C', targetRef: 'D', condition: 'Yes' },
          { from: 'C', to: 'F', name: 'No' },
          { from: 'Refund payment', to: 'E' },
        ],
      },
    });
    expect(model.name).toBe('Refund');
    expect(model.lanes.map((l) => l.name)).toEqual(['Agent', 'Finance']);
    expect(model.nodes.map((n) => n.type)).toEqual(['startEvent', 'userTask', 'exclusiveGateway', 'serviceTask', 'endEvent', 'endEvent']);
    expect(model.nodes[1].systems).toEqual(['CRM', 'ERP']);
    expect(model.flows).toHaveLength(5);
    expect(model.flows[2].label).toBe('Yes');
    expect(repairs.filter((r) => r.code === 'laneCreated')).toHaveLength(2);
    expect(validateModel(model).counts.error).toBe(0);
  });

  it('adds missing start and end events and drops dangling flows', () => {
    const { model, repairs } = normalizeModel({
      lanes: ['Ops'],
      nodes: [
        { id: 'a', type: 'task', name: 'Do A', lane: 'Ops' },
        { id: 'b', type: 'task', name: 'Do B', lane: 'Ops' },
      ],
      flows: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'ghost' },
        { from: 'a', to: 'b' },
        { from: 'a', to: 'a' },
      ],
    });
    expect(model.nodes.map((n) => n.type)).toEqual(['task', 'task', 'startEvent', 'endEvent']);
    expect(model.flows).toHaveLength(3);
    expect(repairs.map((r) => r.code).sort()).toEqual(['duplicateFlowRemoved', 'endAdded', 'flowDropped', 'selfLoopRemoved', 'startAdded']);
    expect(validateModel(model).counts.error).toBe(0);
  });

  it('names generated events in the model language', () => {
    const { model } = normalizeModel({
      language: 'pt-BR',
      nodes: [{ id: 'a', type: 'task', name: 'Conferir nota', lane: 'Fiscal' }],
    });
    expect(model.nodes.filter((n) => n.type !== 'task').map((n) => n.name)).toEqual(['Início', 'Fim']);
  });

  it('removes gateways that neither split nor merge and bridges their flows', () => {
    const { model } = normalizeModel({
      nodes: [
        { id: 's', type: 'startEvent', lane: 'L' },
        { id: 'g', type: 'exclusiveGateway', lane: 'L' },
        { id: 't', type: 'task', name: 'T', lane: 'L' },
        { id: 'e', type: 'endEvent', lane: 'L' },
      ],
      flows: [
        { from: 's', to: 'g' },
        { from: 'g', to: 't', label: 'always' },
        { from: 't', to: 'e' },
      ],
    });
    expect(model.nodes.map((n) => n.id)).toEqual(['s', 't', 'e']);
    expect(model.flows).toContainEqual(expect.objectContaining({ from: 's', to: 't', label: 'always' }));
  });

  it('fixes events used in the wrong place and invalid event kinds', () => {
    const { model } = normalizeModel({
      nodes: [
        { id: 's', type: 'startEvent', eventKind: 'error', lane: 'L' },
        { id: 'w', type: 'intermediateCatchEvent', lane: 'L', name: 'Milestone' },
        { id: 'x', type: 'endEvent', eventKind: 'timer', lane: 'L' },
        { id: 't', type: 'task', name: 'T', lane: 'L' },
        { id: 'b', type: 'boundaryEvent', attachedTo: 'nowhere', lane: 'L', name: 'Lost' },
        { id: 'e', type: 'endEvent', lane: 'L' },
      ],
      flows: [
        { from: 's', to: 'w' },
        { from: 'w', to: 'x' },
        { from: 'x', to: 't' },
        { from: 't', to: 'e' },
        { from: 'b', to: 'e' },
      ],
    });
    const byId = new Map(model.nodes.map((n) => [n.id, n]));
    expect(byId.get('s')?.eventKind).toBe('none');
    expect(byId.get('w')?.type).toBe('intermediateThrowEvent');
    expect(byId.get('x')?.type).toBe('intermediateThrowEvent');
    // A boundary event without a host becomes a start of its own path.
    expect(byId.get('b')?.type).toBe('startEvent');
    expect(validateModel(model).counts.error).toBe(0);
  });

  it('leads rework that returns to the start event to the first step', () => {
    const { model, repairs } = normalizeModel({
      lanes: ['Ops'],
      nodes: [
        { id: 's', type: 'startEvent', name: 'Request received', lane: 'Ops' },
        { id: 'a', type: 'task', name: 'Check request', lane: 'Ops' },
        { id: 'g', type: 'exclusiveGateway', name: 'Complete?', lane: 'Ops' },
        { id: 'b', type: 'task', name: 'Ask for details', lane: 'Ops' },
        { id: 'e', type: 'endEvent', name: 'Request accepted', lane: 'Ops' },
      ],
      flows: [
        { from: 's', to: 'a' },
        { from: 'a', to: 'g' },
        { from: 'g', to: 'e', label: 'Yes' },
        { from: 'g', to: 'b', label: 'No' },
        { from: 'b', to: 's' },
      ],
    });
    expect(model.nodes.map((n) => n.type)).toEqual(['startEvent', 'task', 'exclusiveGateway', 'task', 'endEvent']);
    expect(model.flows.find((f) => f.from === 'b')?.to).toBe('a');
    expect(repairs).toEqual([{ code: 'startReentry', params: { from: 'Ask for details', node: 'Request received', to: 'Check request' } }]);
    expect(validateModel(model).counts.error).toBe(0);
  });

  it('gives a gateway that merges and splits a second gateway for the merge', () => {
    const { model, repairs } = normalizeModel({
      lanes: ['Ops'],
      nodes: [
        { id: 's', type: 'startEvent', name: 'Order received', lane: 'Ops' },
        { id: 'a', type: 'task', name: 'Check order', lane: 'Ops' },
        { id: 'g', type: 'exclusiveGateway', name: 'Complete?', lane: 'Ops' },
        { id: 'b', type: 'task', name: 'Ask for details', lane: 'Ops' },
        { id: 'e', type: 'endEvent', name: 'Order accepted', lane: 'Ops' },
      ],
      flows: [
        { from: 's', to: 'a' },
        { from: 'a', to: 'g' },
        { from: 'g', to: 'e', label: 'Yes' },
        { from: 'g', to: 'b', label: 'No' },
        { from: 'b', to: 'g' },
      ],
    });
    const merge = model.nodes.find((n) => n.id === 'g_merge');
    expect(merge).toMatchObject({ type: 'exclusiveGateway', name: '', lane: model.nodes[0].lane });
    expect(model.flows.map((f) => `${f.from}>${f.to}`).sort()).toEqual(['a>g_merge', 'b>g_merge', 'g>b', 'g>e', 'g_merge>g', 's>a']);
    expect(repairs).toEqual([{ code: 'gatewaySplit', params: { node: 'Complete?' } }]);
    expect(validateModel(model).issues.filter((i) => i.severity !== 'info')).toEqual([]);
  });

  it('reports a gateway that merges and splits in a model that was not corrected', () => {
    const { model } = normalizeModel(purchaseRaw);
    const gateway = model.nodes.find((n) => n.type === 'exclusiveGateway' && model.flows.filter((f) => f.from === n.id).length > 1)!;
    const [first] = model.flows.filter((f) => f.from === gateway.id);
    const mixed = { ...model, flows: [...model.flows, { id: 'back', from: first.to, to: gateway.id, label: '', isDefault: false }] };
    expect(validateModel(mixed).issues.map((i) => i.code)).toContain('gatewayMixed');
  });

  it('gives a process that is one closed loop a start', () => {
    const { model, repairs } = normalizeModel({
      lanes: ['Ops'],
      nodes: [
        { id: 'a', type: 'task', name: 'Plan', lane: 'Ops' },
        { id: 'g', type: 'exclusiveGateway', name: 'Go on?', lane: 'Ops' },
        { id: 'e', type: 'endEvent', name: 'Stopped', lane: 'Ops' },
      ],
      flows: [
        { from: 'a', to: 'g' },
        { from: 'g', to: 'a', label: 'Yes' },
        { from: 'g', to: 'e', label: 'No' },
      ],
    });
    const start = model.nodes.find((n) => n.type === 'startEvent');
    expect(model.flows.filter((f) => f.from === start?.id).map((f) => f.to)).toEqual(['a']);
    expect(repairs).toEqual([{ code: 'startAdded', params: { node: 'Plan' } }]);
    expect(validateModel(model).counts.error).toBe(0);
  });

  it('turns message flows round that no event or task of that type can have', () => {
    const { model, repairs } = normalizeModel({
      lanes: ['Ops'],
      externals: [{ id: 'c', name: 'Customer' }],
      nodes: [
        { id: 's', type: 'startEvent', name: 'Request received', lane: 'Ops' },
        { id: 'a', type: 'task', name: 'Check request', lane: 'Ops' },
        { id: 't', type: 'sendTask', name: 'Send answer', lane: 'Ops' },
        { id: 'e', type: 'endEvent', name: 'Done', lane: 'Ops' },
      ],
      flows: [
        { from: 's', to: 'a' },
        { from: 'a', to: 't' },
        { from: 't', to: 'e' },
      ],
      messageFlows: [
        { from: 's', to: 'c', label: 'Request' },
        { from: 'c', to: 't', label: 'Answer' },
        { from: 'c', to: 'a', label: 'Details' },
      ],
    });
    const [external] = model.externals;
    expect(model.messageFlows.map((m) => [m.from, m.to, m.label])).toEqual([
      [external.id, 's', 'Request'],
      ['t', external.id, 'Answer'],
      [external.id, 'a', 'Details'],
    ]);
    expect(repairs).toEqual([
      { code: 'messageFlowReversed', params: { from: 'Customer', to: 'Request received' } },
      { code: 'messageFlowReversed', params: { from: 'Send answer', to: 'Customer' } },
    ]);
  });

  it('keeps only message flows between a step and an external party', () => {
    const { model, repairs } = normalizeModel({
      ...purchaseRaw,
      externals: [...purchaseRaw.externals, { id: 'bank', name: 'Bank' }],
      messageFlows: [...purchaseRaw.messageFlows, { from: 't1', to: 't2' }, { from: 'sup', to: 'g1' }],
    });
    expect(model.messageFlows).toHaveLength(3);
    expect(model.externals.map((e) => e.name)).toEqual(['Supplier']);
    expect(repairs.filter((r) => r.code === 'messageFlowDropped')).toHaveLength(2);
    expect(repairs).toContainEqual({ code: 'externalRemoved', params: { name: 'Bank' } });
  });

  it('produces XML-safe unique ids', () => {
    const { model } = normalizeModel({
      nodes: [
        { id: '1 start', type: 'startEvent', lane: 'A B' },
        { id: '1 start', type: 'task', name: 'X', lane: 'A B' },
        { id: 'fim#', type: 'endEvent', lane: 'A B' },
      ],
      flows: [{ from: '1 start', to: 'fim#' }],
    });
    const ids = [...model.nodes.map((n) => n.id), ...model.lanes.map((l) => l.id), ...model.flows.map((f) => f.id)];
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z_][\w.-]*$/);
  });

  it('survives garbage', () => {
    for (const input of [null, 42, 'text', [], { nodes: 'nope' }, { nodes: [null, 3, {}] }]) {
      const { model } = normalizeModel(input);
      expect(model.nodes).toHaveLength(0);
    }
  });
});

describe('validateModel', () => {
  it('passes the well-formed samples', () => {
    for (const raw of [purchaseRaw, tangledRaw]) {
      const result = validateModel(normalizeModel(raw).model);
      expect(result.counts.error, JSON.stringify(result.issues)).toBe(0);
      expect(result.score).toBeGreaterThanOrEqual(85);
    }
  });

  it('flags modelling mistakes', () => {
    const raw = {
      lanes: ['L'],
      nodes: [
        { id: 's', type: 'startEvent', name: 'Go', lane: 'L' },
        { id: 't', type: 'task', name: 'Work', lane: 'L' },
        { id: 'u', type: 'task', name: '', lane: 'L' },
        { id: 'v', type: 'task', name: 'Other', lane: 'L' },
        { id: 'g', type: 'exclusiveGateway', name: '', lane: 'L' },
        { id: 'p', type: 'parallelGateway', lane: 'L' },
        { id: 'e', type: 'endEvent', name: 'Done', lane: 'L' },
      ],
      flows: [
        { from: 's', to: 't' },
        { from: 't', to: 'u' },
        { from: 't', to: 'v' },
        { from: 'u', to: 'g' },
        { from: 'v', to: 'g' },
        { from: 'g', to: 'p' },
        { from: 'g', to: 'e' },
        { from: 'p', to: 'e', label: 'x' },
        { from: 'p', to: 't', label: 'y' },
      ],
    };
    expect(codes(raw)).toEqual(
      expect.arrayContaining(['implicitSplit', 'unnamedActivity', 'splitFlowsUnlabeled', 'splitUnnamed', 'parallelFlowLabeled', 'implicitMerge']),
    );
  });

  it('detects parts that can never finish', () => {
    const raw = {
      lanes: ['L'],
      nodes: [
        { id: 's', type: 'startEvent', lane: 'L', name: 'Go' },
        { id: 'a', type: 'task', name: 'A', lane: 'L' },
        { id: 'b', type: 'task', name: 'B', lane: 'L' },
        { id: 'g', type: 'exclusiveGateway', name: 'Q?', lane: 'L' },
        { id: 'e', type: 'endEvent', lane: 'L', name: 'End' },
      ],
      flows: [
        { from: 's', to: 'g' },
        { from: 'g', to: 'e', label: 'yes' },
        { from: 'g', to: 'a', label: 'no' },
        { from: 'a', to: 'b' },
        { from: 'b', to: 'a' },
      ],
    };
    expect(codes(raw)).toContain('cannotReachEnd');
  });
});

describe('computeStats', () => {
  it('counts the facts of the purchase process', () => {
    const stats = computeStats(normalizeModel(purchaseRaw).model);
    expect(stats).toMatchObject({
      activities: 10,
      gateways: 5,
      lanes: 4,
      externals: 1,
      decisions: 2,
      parallelSplits: 1,
      loops: 2,
      automatedSteps: 1,
      messageExchanges: 3,
      stepsWithIssues: 1,
    });
    expect(stats.systems).toEqual(['E-mail', 'ERP', 'Spreadsheet']);
    expect(stats.handoffs).toBeGreaterThan(4);
  });
});
