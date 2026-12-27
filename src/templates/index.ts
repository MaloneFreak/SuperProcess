/** Ready-made processes, adapted to a company by a few questions. No AI is involved. */
import type { SourceDocument } from '../core/import';
import type { ProcessModel } from '../core/model/types';
import { MapBuilder, say, type Answers, type Question, type Template, type TemplateLanguage } from './build';
import { TEMPLATES } from './library';

export { TEMPLATES, say };
export type { Answers, Question, Template, TemplateLanguage };

export function findTemplate(id: string): Template | undefined {
  return TEMPLATES.find((template) => template.id === id);
}

/** The answers a template comes with. */
export function presetAnswers(template: Template, language: TemplateLanguage): Answers {
  return {
    choice: Object.fromEntries(template.questions.map((question) => [question.id, question.preset])),
    amount: Object.fromEntries(template.questions.flatMap((question) => (question.amount ? [[question.id, say(question.amount.preset, language)]] : []))),
  };
}

function amountOf(question: Question, answers: Answers, language: TemplateLanguage): string {
  // An amount left empty would leave a hole in the question on the map.
  return question.amount ? answers.amount[question.id]?.trim() || say(question.amount.preset, language) : '';
}

export function buildTemplate(template: Template, answers: Answers, language: TemplateLanguage): ProcessModel {
  const question = (id: string): Question => template.questions.find((item) => item.id === id)!;
  const map = new MapBuilder(language);
  template.draw(map, {
    choice: (id) => answers.choice[id] ?? question(id).preset,
    amount: (id) => amountOf(question(id), answers, language),
  });
  return map.build({
    name: say(template.name, language),
    summary: say(template.summary, language),
    pool: say(['Our company', 'Nossa empresa', 'Nuestra empresa'], language),
  });
}

/** The answers as material, so that reports know what the map is based on. */
export function answersDocument(template: Template, answers: Answers, language: TemplateLanguage): SourceDocument {
  const intro = say(
    [
      'This map started from a ready-made template and was adapted with the answers below. No meeting was held about it.',
      'Este mapa partiu de um modelo pronto e foi ajustado com as respostas abaixo. Não houve reunião sobre ele.',
      'Este mapa partió de un modelo listo y se ajustó con las respuestas siguientes. No hubo una reunión sobre él.',
    ],
    language,
  );
  const lines = template.questions.map((question) => {
    const choice = answers.choice[question.id] ?? question.preset;
    const amount = question.amount?.option === choice ? ` (${say(question.amount.label, language)} ${amountOf(question, answers, language)})` : '';
    return `- ${say(question.text, language)} ${say(question.options[choice], language)}${amount}`;
  });
  return {
    name: say(['Answers to the template', 'Respostas do modelo', 'Respuestas del modelo'], language),
    kind: 'document',
    format: 'SuperProcess',
    text: [say(template.name, language), intro, ...lines].join('\n'),
  };
}
