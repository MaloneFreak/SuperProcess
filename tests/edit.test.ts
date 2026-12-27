import { describe, expect, it } from 'vitest';
import { layoutProcess } from '../src/core/layout/layout';
import { canRemove, destinations, insertQuestion, insertStep, isQuestion, redirectFlow, removeNode, strandedNodes, updateFlowLabel, updateNode } from '../src/core/model/edit';
import { normalizeModel } from '../src/core/model/normalize';
import type { ProcessModel, ProcessNode } from '../src/core/model/types';
import { validateModel } from '../src/core/model/validate';
import { getTheme } from '../src/core/render/theme';
import { renderSvg } from '../src/core/render/svg';
import { sampleModel } from '../src/samples/sample';
import { purchaseRaw } from './fixtures/models';

const sample = sampleModel('pt-BR');
const purchase = normalizeModel(purchaseRaw).model;

const paths = (model: ProcessModel): string[] => model.flows.map((flow) => `${flow.from}>${flow.to}${flow.label ? `[${flow.label}]` : ''}`);
const flow = (model: ProcessModel, from: string, to: string): string => model.flows.find((item) => item.from === from && item.to === to)!.id;
const node = (model: ProcessModel, id: string): ProcessNode => model.nodes.find((item) => item.id === id)!;
const errors = (model: ProcessModel): string[] => validateModel(model).issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code);
const added = (before: ProcessModel, after: ProcessModel): ProcessNode[] => after.nodes.filter((item) => !before.nodes.some((old) => old.id === item.id));

describe('corrections by hand', () => {
  it('leave the model they are given untouched', () => {
    const before = structuredClone(sample);
    updateNode(sample, 't5', { name: 'X', who: { newLane: 'Diretoria' } });
    removeNode(sample, 't5');
    insertStep(sample, flow(sample, 't5', 'g3'), 'X', { lane: 'mgr' });
    expect(sample).toEqual(before);
  });

  it('change what a step says and who does it', () => {
    const result = updateNode(sample, 't5', { name: 'Aprovar pagamento', duration: '1 dia', systems: ['ERP', 'E-mail'], who: { lane: 'cfo' } });
    expect(node(result, 't5')).toMatchObject({ name: 'Aprovar pagamento', duration: '1 dia', systems: ['ERP', 'E-mail'], lane: 'cfo', issues: node(sample, 't5').issues });
    expect(paths(result)).toEqual(paths(sample));
  });

  it('add somebody new, and use the lane that exists when the name is known', () => {
    const result = updateNode(sample, 't6', { who: { newLane: 'Diretoria' } });
    expect(result.lanes.map((lane) => lane.name)).toContain('Diretoria');
    // Nobody is left in the lane of the finance director.
    expect(result.lanes.map((lane) => lane.name)).not.toContain('Diretor financeiro');
    expect(node(updateNode(sample, 't6', { who: { newLane: 'tesouraria' } }), 't6').lane).toBe('tre');
  });

  it('do not take a name for the id of something else', () => {
    const lane = updateNode(sample, 't6', { who: { newLane: 'AP' } });
    expect(node(lane, 't1').lane).toBe('ap');
    expect(node(lane, 't6').lane).not.toBe('ap');
    const named = updateNode(sample, 's1', { name: 'T7' });
    expect(paths(named)).toEqual(paths(sample));
  });

  it('put a step after another', () => {
    const result = insertStep(sample, flow(sample, 't7', 'w1'), 'Avisar tesouraria', { lane: 'ap' });
    const [step] = added(sample, result);
    expect(step).toMatchObject({ name: 'Avisar tesouraria', lane: 'ap' });
    expect(paths(result)).toEqual(expect.arrayContaining([`t7>${step.id}`, `${step.id}>w1`]));
    expect(paths(result)).not.toContain('t7>w1');
    expect(errors(result)).toEqual([]);
  });

  it('put a step on one answer of a question, and keep the answer', () => {
    const result = insertStep(sample, flow(sample, 'g2', 't4'), 'Ligar para o fornecedor', { lane: 'ap' });
    const [step] = added(sample, result);
    expect(paths(result)).toEqual(expect.arrayContaining([`g2>${step.id}[Não]`, `${step.id}>t4`]));
  });

  it('add the rule the meeting left open: what happens when the manager refuses', () => {
    const result = insertQuestion(sample, flow(sample, 't5', 'g3'), 'Gestor aprovou a nota?', [
      { label: 'Sim', node: 'g3' },
      { label: 'Não', step: 'Corrigir nota fiscal', who: { lane: 'ap' }, then: { node: 't3' } },
    ]);
    const [question, step] = added(sample, result);
    expect(question).toMatchObject({ type: 'exclusiveGateway', lane: 'mgr' });
    expect(paths(result)).toEqual(expect.arrayContaining([`t5>${question.id}`, `${question.id}>g3[Sim]`, `${question.id}>${step.id}[Não]`, `${step.id}>t3`]));
    expect(errors(result)).toEqual([]);
    expect(validateModel(result).score).toBeGreaterThanOrEqual(98);
  });

  it('let an answer end the process', () => {
    const result = insertQuestion(sample, flow(sample, 't5', 'g3'), 'Aprovou?', [
      { label: 'Sim', node: 'g3' },
      { label: 'Não', end: 'Nota recusada' },
    ]);
    expect(added(sample, result).map((item) => item.type)).toEqual(['exclusiveGateway', 'endEvent']);
    expect(errors(result)).toEqual([]);
  });

  it('refuse a question whose answers lead to the same place', () => {
    const same = insertQuestion(sample, flow(sample, 't5', 'g3'), 'Aprovou?', [
      { label: 'Sim', node: 'g3' },
      { label: 'Não', node: 'g3' },
    ]);
    expect(same).toBe(sample);
    expect(redirectFlow(sample, flow(sample, 'g3', 't6'), { node: 'g3m' })).toBe(sample);
    expect(redirectFlow(sample, flow(sample, 't5', 'g3'), { node: 's1' })).toBe(sample);
  });

  it('correct an amount and an answer', () => {
    const amount = updateNode(sample, 'g3', { name: 'Valor acima de 5.000?' });
    expect(node(amount, 'g3').name).toBe('Valor acima de 5.000?');
    expect(paths(updateFlowLabel(sample, flow(sample, 'g3', 't6'), 'Acima'))).toContain('g3>t6[Acima]');
  });

  it('take a step out and join its neighbours', () => {
    const result = removeNode(sample, 'w1');
    expect(paths(result)).toContain('t7>t8');
    expect(result.nodes).toHaveLength(sample.nodes.length - 1);
    expect(errors(result)).toEqual([]);
  });

  it('take a question out that has nothing left to decide', () => {
    const result = removeNode(sample, 't6');
    expect(result.nodes.map((item) => item.id)).not.toEqual(expect.arrayContaining(['g3']));
    expect(paths(result)).toContain('t5>t7');
    expect(result.lanes.map((lane) => lane.id)).not.toContain('cfo');
    expect(errors(result)).toEqual([]);
  });

  it('take a question out with the steps only the other answers led to', () => {
    const result = removeNode(sample, 'g2', flow(sample, 'g2', 't5'));
    expect(paths(result)).toContain('t3>t5');
    for (const id of ['g2', 't4', 'e1']) expect(node(result, id)).toBeUndefined();
    expect(result.messageFlows.some((message) => message.from === 't4')).toBe(false);
    expect(errors(result)).toEqual([]);
    expect(removeNode(sample, 'g2')).toBe(sample);
  });

  it('take a deadline out with the step it was set for, and an empty branch with its last step', () => {
    const late = removeNode(purchase, 't5');
    for (const id of ['t5', 'b1', 't5b']) expect(node(late, id)).toBeUndefined();
    expect(errors(late)).toEqual([]);
    const single = removeNode(purchase, 't8');
    expect(single.nodes.filter((item) => item.type === 'parallelGateway')).toEqual([]);
    expect(errors(single)).toEqual([]);
  });

  it('keep the start, and an end that is the only way out', () => {
    expect(canRemove(sample, node(sample, 's1'))).toBe(false);
    expect(canRemove(sample, node(sample, 'e2'))).toBe(false);
    expect(removeNode(sample, 'e2')).toBe(sample);
    expect(canRemove(purchase, node(purchase, 'e3'))).toBe(true);
    expect(errors(removeNode(purchase, 'e3'))).toEqual([]);
  });

  it('change the order of steps one path at a time', () => {
    // t11 > t12 > t13 becomes t11 > t13 > t12.
    let model = redirectFlow(sample, flow(sample, 't11', 't12'), { node: 't13' });
    expect(strandedNodes(model).map((item) => item.id)).toEqual(['t12']);
    expect(model.nodes.filter((item) => item.type === 'startEvent')).toHaveLength(1);
    expect(errors(model)).toContain('noIncoming');
    expect(() => layoutProcess(model)).not.toThrow();
    model = redirectFlow(model, flow(model, 't13', 'e2'), { node: 't12' });
    model = redirectFlow(model, flow(model, 't12', 't13'), { node: 'e2' });
    expect(strandedNodes(model)).toEqual([]);
    expect(errors(model)).toEqual([]);
  });

  it('offer the places a path can lead to by names people can tell apart', () => {
    const list = destinations(sample, 't5');
    const names = list.map((item) => item.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('Aprovar nota');
    expect(names).not.toContain('Nota fiscal recebida');
    // A path to "Programar pagamento" joins the others that lead there.
    expect(list.find((item) => item.name === 'Programar pagamento')?.id).toBe('g3m');
    expect(destinations(sample, 't7').map((item) => item.name)).toEqual(expect.arrayContaining(['Aprovar nota (Gestor do centro de custo)', 'Aprovar nota (Diretor financeiro)']));
    expect(destinations(sample, 't5', true).map((item) => item.id)).toContain('t5');
    for (const model of [sample, purchase]) {
      for (const item of model.flows) expect(destinations(model, item.from).filter((place) => place.id === item.to), item.id).toHaveLength(1);
    }
  });

  it('always leave a map that can be drawn', () => {
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const pick = <T,>(items: T[]): T => items[random(items.length)];
    for (let round = 0; round < 30; round++) {
      let model = round % 2 ? sample : purchase;
      for (let i = 0; i < 8; i++) {
        const target = pick(model.nodes);
        const path = pick(model.flows);
        const place = pick(destinations(model, path.from));
        const loose = strandedNodes(model).length;
        const kind = random(5);
        if (kind === 0) model = removeNode(model, target.id, isQuestion(model, target) ? model.flows.find((item) => item.from === target.id)!.id : undefined);
        else if (kind === 1) model = insertStep(model, path.id, `Etapa ${round}.${i}`, random(2) ? { newLane: `Área ${i}` } : { lane: model.lanes[0].id });
        else if (kind === 2) model = insertQuestion(model, path.id, `Pergunta ${round}.${i}?`, [{ label: 'Sim', node: path.to }, { label: 'Não', step: 'Refazer', who: { lane: model.lanes[0].id }, then: { node: place.id } }]);
        else if (kind === 3) model = redirectFlow(model, path.id, { node: place.id });
        else model = updateNode(model, target.id, { who: { lane: pick(model.lanes).id } });
        if (kind !== 3 && loose === 0) expect(strandedNodes(model), `round ${round}.${i}`).toEqual([]);
        expect(renderSvg(model, layoutProcess(model), { theme: getTheme('color', false) })).not.toContain('NaN');
        // Making the same model again changes nothing, so undo and saving are exact.
        expect(normalizeModel(model, { looseEnds: false }).model).toEqual(model);
      }
    }
  });
});
