/** The words for a story: one heading per step and a sentence for everything that can happen after it. */
import type { TFunction } from 'i18next';
import type { Story, StoryGoal, StoryNote, StoryPath, StoryStep } from './story';

export interface StepText {
  id: string;
  number: number;
  who: string;
  /** What is done, worded to follow the name of who does it. */
  what: string;
  notes: string[];
}

/** "Approve invoice" in the middle of a sentence. Names in capitals, such as "ERP", stay as they are. */
function inSentence(name: string, language: string): string {
  // In German every noun has a capital, and a step often starts with one.
  if (language.startsWith('de') || !/^\p{Lu}[\p{Ll}\s]/u.test(name)) return name;
  return name[0].toLowerCase() + name.slice(1);
}

function goalText(goal: StoryGoal, t: TFunction): string {
  if ('step' in goal) return t(goal.back ? 'story.backTo' : 'story.goTo', { step: goal.step });
  if ('end' in goal) return goal.end ? t('story.endsAs', { end: goal.end }) : t('story.ends');
  return t('story.open');
}

const closed = (text: string): string => text + (/[.?!…]$/.test(text) ? '' : '.');
const sentence = (text: string): string => closed(text[0].toUpperCase() + text.slice(1));

function pathText(path: StoryPath, language: string, t: TFunction): string {
  const aside = path.aside.map((step) => t('story.aside', { what: inSentence(step.name, language), who: step.who }));
  return [...aside, goalText(path.goal, t)].join(t('story.then'));
}

function noteText(note: StoryNote, language: string, t: TFunction): string[] {
  switch (note.kind) {
    case 'goal':
      if ('step' in note.goal) return [sentence(t('story.after', { goal: goalText(note.goal, t) }))];
      return [sentence('end' in note.goal && note.goal.end ? t('story.endHere', { end: note.goal.end }) : goalText(note.goal, t))];
    case 'parallel':
      return [t('story.parallel', { steps: new Intl.ListFormat(t('story.locale'), { type: 'conjunction' }).format(note.steps.map(String)) })];
    case 'first':
      return note.paths.map((path) => t('story.happens', { event: path.label, path: closed(pathText(path, language, t)) }));
    case 'interrupt':
      return [t('story.happens', { event: note.path.label, path: closed(pathText(note.path, language, t)) })];
    case 'question': {
      const answers = note.paths.map((path) => {
        const plain = [t('edit.yes'), t('edit.no')].find((word) => word.toLowerCase() === path.label.trim().toLowerCase());
        const answer = plain ? plain.toLowerCase() : path.label ? t('story.quoted', { text: path.label }) : t('story.noAnswer');
        return t('story.if', { answer, path: closed(pathText(path, language, t)) });
      });
      return [[note.name, ...answers].filter(Boolean).join(' ')];
    }
  }
}

function headline(step: StoryStep, language: string, t: TFunction): string {
  if (step.kind === 'wait') return inSentence(t('story.wait', { event: step.name }), t('story.locale'));
  if (step.kind === 'decide') return step.name || inSentence(t('story.decide'), t('story.locale'));
  return step.name ? inSentence(step.name, language) : inSentence(t('story.unnamed'), t('story.locale'));
}

export interface StoryText {
  start: string;
  steps: StepText[];
}

/** `language` is the one the map is written in; `t` gives the words around it. */
export function storyText(story: Story, language: string, t: TFunction): StoryText {
  return {
    start: story.starts.length > 0 ? t('story.start', { events: story.starts.join('; ') }) : '',
    steps: story.steps.map((step) => ({
      id: step.id,
      number: step.number,
      who: step.who,
      what: headline(step, language, t),
      notes: [
        ...(step.joins ? [t('story.joins')] : []),
        ...step.notes.flatMap((note) => {
          // A question that is a step of its own has its name in the heading already.
          const own = note.kind === 'question' && note.id === step.id ? { ...note, name: '' } : note;
          return noteText(own, language, t);
        }),
      ],
    })),
  };
}

const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A page to print and put on the wall. */
export function storyPage(title: string, { start, steps }: StoryText, t: TFunction): string {
  const items = steps.map(({ who, what, notes }) => `<li><b>${esc(who)}</b>: ${esc(what)}${notes.map((note) => `<p>${esc(note)}</p>`).join('')}</li>`);
  return `<!doctype html>
<html lang="${t('story.locale')}">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
@page{margin:18mm}
body{margin:0;color:#141925;font:13pt/1.45 Inter,system-ui,"Segoe UI",Arial,sans-serif}
h1{margin:0 0 4pt;font-size:22pt;line-height:1.2}
.start{margin:0 0 14pt;color:#3d465c}
ol{margin:0;padding-left:26pt}
li{margin:0 0 9pt;padding-left:4pt;break-inside:avoid}
li p{margin:2pt 0 0;font-size:11pt;color:#3d465c}
</style>
</head>
<body>
<h1>${esc(title)}</h1>
<p class="start">${esc(start)}</p>
<ol>${items.join('')}</ol>
</body>
</html>`;
}
