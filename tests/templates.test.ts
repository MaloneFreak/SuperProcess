import { mkdirSync, writeFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { layoutProcess } from '../src/core/layout/layout';
import { tellStory } from '../src/core/model/story';
import { storyText } from '../src/core/model/storyText';
import { validateModel } from '../src/core/model/validate';
import { renderSvg } from '../src/core/render/svg';
import { getTheme } from '../src/core/render/theme';
import { initI18n, translatorFor } from '../src/i18n';
import { TEMPLATES, answersDocument, buildTemplate, findTemplate, presetAnswers, type Answers, type Template, type TemplateLanguage } from '../src/templates';
import { checkStory } from './checkStory';

const LANGUAGES: TemplateLanguage[] = ['en', 'pt-BR', 'es'];
const OUT = process.env.SP_RENDER_DIR;

beforeAll(() => {
  initI18n('en');
});

/** Every way of answering the questions of a template. */
function everyAnswer(template: Template, language: TemplateLanguage): Answers[] {
  const preset = presetAnswers(template, language);
  return template.questions.reduce<Answers[]>(
    (all, question) => all.flatMap((answers) => question.options.map((_, i) => ({ ...answers, choice: { ...answers.choice, [question.id]: i } }))),
    [preset],
  );
}

describe('ready-made processes', () => {
  for (const template of TEMPLATES) {
    for (const language of LANGUAGES) {
      it(`${template.id} makes a clean map in ${language}, whatever the answers`, () => {
        const maps = new Set<string>();
        for (const answers of everyAnswer(template, language)) {
          const model = buildTemplate(template, answers, language);
          const issues = validateModel(model).issues.filter((issue) => issue.severity !== 'info');
          expect(issues, JSON.stringify(answers)).toEqual([]);
          expect(JSON.stringify(model)).not.toContain('undefined');
          expect(Object.keys(layoutProcess(model).nodes)).toHaveLength(model.nodes.length);
          checkStory(model);
          maps.add(JSON.stringify(model));
        }
        // Every question makes a difference.
        expect(maps.size).toBe(everyAnswer(template, language).length);

        if (OUT) {
          mkdirSync(OUT, { recursive: true });
          const model = buildTemplate(template, presetAnswers(template, language), language);
          const { start, steps } = storyText(tellStory(model), language, translatorFor(language));
          writeFileSync(`${OUT}/${template.id}-${language}.svg`, renderSvg(model, layoutProcess(model), { theme: getTheme('color') }));
          writeFileSync(`${OUT}/${template.id}-${language}.txt`, [start, ...steps.map((step) => [`${step.number}. ${step.who}: ${step.what}`, ...step.notes].join('\n     '))].join('\n'));
        }
      });
    }
  }

  it('puts the amount in the question, and the usual one when it is left empty', () => {
    const template = findTemplate('purchasing')!;
    const preset = presetAnswers(template, 'pt-BR');
    const names = (amount: string): string[] => buildTemplate(template, { ...preset, amount: { approver: amount } }, 'pt-BR').nodes.map((node) => node.name);
    expect(names('R$ 800')).toContain('Valor acima de R$ 800?');
    expect(names('  ')).toContain('Valor acima de R$ 5.000?');
  });

  it('writes the answers down as material for reports', () => {
    const template = findTemplate('purchasing')!;
    const { text } = answersDocument(template, presetAnswers(template, 'pt-BR'), 'pt-BR');
    expect(text).toContain('- Quem aprova as compras? O gerente, e o dono também nas compras grandes (O dono aprova acima de R$ 5.000)');
    expect(text).toContain('- Quem paga a nota? O financeiro');
  });
});
