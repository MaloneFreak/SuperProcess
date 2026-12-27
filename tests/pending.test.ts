import { describe, expect, it } from 'vitest';
import { continueFrom } from '../src/core/model/edit';
import { normalizeModel } from '../src/core/model/normalize';
import { pendingPoints } from '../src/core/model/pending';
import type { ProcessModel } from '../src/core/model/types';
import en from '../src/i18n/locales/en.json';
import { sampleModel } from '../src/samples/sample';
import { TEMPLATES, buildTemplate, presetAnswers } from '../src/templates';

/** A map as somebody could leave it: nothing is tidied up on the way in. */
function map(nodes: [string, string, string?][], flows: [string, string, string?][]): ProcessModel {
  const raw = {
    name: 'Test',
    language: 'en',
    lanes: [{ id: 'a', name: 'Office' }],
    nodes: nodes.map(([id, type, name = id]) => ({ id, type, name, lane: 'a' })),
    flows: flows.map(([from, to, label = ''], i) => ({ id: `f${i}`, from, to, label })),
  };
  return normalizeModel(raw, { looseEnds: false }).model;
}

const points = (model: ProcessModel): string[] => pendingPoints(model).map(({ code, name }) => (name ? `${code}: ${name}` : code));

describe('what is still missing on a map', () => {
  it('is nothing for the sample and the templates', () => {
    expect(points(sampleModel('en'))).toEqual([]);
    for (const template of TEMPLATES) expect(points(buildTemplate(template, presetAnswers(template, 'en'), 'en')), template.id).toEqual([]);
  });

  it('names the step where the work stops, not the ones before it', () => {
    const model = map([['s', 'startEvent'], ['Ask', 'userTask'], ['Wait', 'userTask'], ['Ok?', 'exclusiveGateway'], ['e', 'endEvent']], [['s', 'Ask'], ['Ask', 'Ok?'], ['Ok?', 'e', 'Yes'], ['Ok?', 'Wait', 'No']]);
    expect(points(model)).toEqual(['stuck: Wait']);
  });

  it('is settled by saying what comes next', () => {
    const model = map([['s', 'startEvent'], ['Ask', 'userTask']], [['s', 'Ask']]);
    const settled = continueFrom(model, 'Ask', { end: 'Done' });
    expect(settled.nodes.at(-1)).toMatchObject({ type: 'endEvent', name: 'Done', lane: 'a' });
    expect(points(settled)).toEqual([]);
    // It is not for steps that go on already, and nothing leads into a start.
    expect(continueFrom(settled, 'Ask', { end: 'Again' })).toBe(settled);
    expect(continueFrom(model, 'Ask', { node: 's' })).toBe(model);
    expect(continueFrom(model, 'Ask', { node: 'Ask' })).toBe(model);
  });

  it('names the first step nothing leads to, not the ones after it', () => {
    const model = map([['s', 'startEvent'], ['Ask', 'userTask'], ['Lost', 'userTask'], ['Next', 'userTask'], ['e', 'endEvent']], [['s', 'Ask'], ['Ask', 'e'], ['Lost', 'Next'], ['Next', 'e']]);
    expect(points(model)).toEqual(['nothingLeads: Lost']);
  });

  it('tells a circle once', () => {
    const model = map([['s', 'startEvent'], ['Ok?', 'exclusiveGateway'], ['One', 'userTask'], ['Two', 'userTask'], ['e', 'endEvent']], [['s', 'Ok?'], ['Ok?', 'e', 'Yes'], ['Ok?', 'One', 'No'], ['One', 'Two'], ['Two', 'One']]);
    expect(points(model).filter((point) => point.startsWith('neverEnds'))).toHaveLength(1);
  });

  it('asks for the answers and the question of a decision', () => {
    const model = map([['s', 'startEvent'], ['Ok?', 'exclusiveGateway'], ['g', 'exclusiveGateway', ''], ['One', 'userTask'], ['Two', 'userTask'], ['e', 'endEvent']], [['s', 'Ok?'], ['Ok?', 'g'], ['Ok?', 'e'], ['g', 'One', 'Yes'], ['g', 'Two', 'No'], ['One', 'e'], ['Two', 'e']]);
    expect(points(model).sort()).toEqual(['noAnswers: Ok?', 'noQuestion']);
  });

  it('has words for every point', () => {
    const words = en.pending as Record<string, string>;
    for (const code of ['noStart', 'noEnd', 'nothingLeads', 'stuck', 'neverEnds', 'noAnswers', 'noQuestion', 'severalPaths', 'unnamed']) {
      expect(words[code], code).toBeTruthy();
      expect(words[`${code}Text`], code).toBeTruthy();
    }
  });
});
