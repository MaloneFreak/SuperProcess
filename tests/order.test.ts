import { describe, expect, it } from 'vitest';
import { normalizeModel } from '../src/core/model/normalize';
import { followingSteps, putBehind } from '../src/core/model/order';
import type { ProcessModel } from '../src/core/model/types';
import { validateModel } from '../src/core/model/validate';

const TYPES: Record<string, string> = { s: 'startEvent', e: 'endEvent', x: 'endEvent', g: 'exclusiveGateway', m: 'exclusiveGateway' };

/** A model from its flows, written as "from>to" or "from>to>label". Short ids stand for events and gateways, words for tasks. */
function build(flows: string, extra: { id: string }[] = []): ProcessModel {
  const parsed = flows.split(' ').map((flow) => {
    const [from, to, label = ''] = flow.split('>');
    return { from, to, label };
  });
  const ids = new Set(parsed.flatMap(({ from, to }) => [from, to]));
  for (const { id } of extra) ids.delete(id);
  const nodes = [...ids].map((id) => ({ id, type: id.length > 2 ? 'task' : TYPES[id[0]], name: id === 'm' ? '' : id, lane: 'l' }));
  return normalizeModel({ name: 'P', lanes: [{ id: 'l', name: 'L' }], nodes: [...nodes, ...extra], flows: parsed }).model;
}

const flows = (model: ProcessModel | null): string[] | undefined =>
  model?.flows.map((flow) => `${flow.from}>${flow.to}${flow.label ? `>${flow.label}` : ''}`).sort();
const sorted = (text: string): string[] => text.split(' ').sort();
const pay = { step: 'pay', next: 'approve' };

describe('work done before its approval', () => {
  it('goes behind the approval and behind the question whether one is needed', () => {
    const model = build('s>pay pay>g g>approve>big g>tell>small approve>tell tell>e');
    const moved = putBehind(model, pay);
    expect(flows(moved)).toEqual(sorted('s>g g>approve>big g>pay>small approve>pay pay>tell tell>e'));
    expect(validateModel(normalizeModel(moved).model).counts.error).toBe(0);
  });

  it('goes behind the gateway where the two cases meet', () => {
    const model = build('s>pay pay>g g>approve>big g>m>small approve>m m>tell tell>e');
    expect(flows(putBehind(model, pay))).toEqual(sorted('s>g g>approve>big g>m>small approve>m m>pay pay>tell tell>e'));
  });

  it('leaves alone the cases that come from elsewhere', () => {
    const model = build('s>g0 g0>pay>refund g0>swap>exchange swap>tell pay>g g>approve>big g>tell>small approve>tell tell>e');
    expect(flows(putBehind(model, pay))).toEqual(sorted('s>g0 g0>g>refund g0>swap>exchange swap>tell g>approve>big g>pay>small approve>pay pay>tell tell>e'));
  });

  it('is not done at all when the approval is refused', () => {
    const model = build('s>pay pay>g g>approve>big g>tell>small approve>g2 g2>tell>yes g2>refuse>no refuse>x tell>e');
    expect(flows(putBehind(model, pay))).toEqual(sorted('s>g g>approve>big g>pay>small approve>g2 g2>pay>yes g2>refuse>no refuse>x pay>tell tell>e'));
  });

  it('changes places with an approval that always follows', () => {
    expect(flows(putBehind(build('s>pay pay>approve approve>tell tell>e'), pay))).toEqual(sorted('s>approve approve>pay pay>tell tell>e'));
  });

  it.each([
    ['the step is part of a loop', 's>pay pay>g g>approve>big g>tell>small approve>g2 g2>pay>no g2>tell>yes tell>e'],
    ['only the reader knows which answer is a yes', 's>pay pay>approve approve>g g>tell>yes g>x>no tell>e'],
    ['a case ends without meeting the other', 's>pay pay>g g>approve>big g>x>small approve>e'],
    ['the step has two ways out', 's>pay pay>approve pay>tell approve>e tell>e'],
  ])('stays where it is when %s', (_, text) => {
    const model = build(text);
    expect(putBehind(model, pay)).toBeNull();
    expect(followingSteps(model)).not.toContainEqual(pay);
  });

  it('stays where it is when a deadline is set for it', () => {
    const timer = { id: 'late', type: 'boundaryEvent', eventKind: 'timer', attachedTo: 'pay', name: '2 days', lane: 'l' };
    expect(putBehind(build('s>pay pay>approve approve>tell tell>e late>x', [timer]), pay)).toBeNull();
  });

  it('is looked for among steps with nothing but decisions in between', () => {
    const model = build('s>pay pay>g g>approve>big g>tell>small approve>tell tell>e');
    expect(followingSteps(model)).toEqual([{ step: 'pay', next: 'approve' }, { step: 'approve', next: 'tell' }]);
  });
});
