/** Building blocks for the ready-made processes: texts in the interface languages, questions and a small map builder. */
import { normalizeModel } from '../core/model/normalize';
import type { ProcessModel } from '../core/model/types';

/** A text in English, Brazilian Portuguese and Spanish. */
export type Text = readonly [en: string, pt: string, es: string];

export type TemplateLanguage = 'en' | 'pt-BR' | 'es';

const COLUMN: Record<TemplateLanguage, 0 | 1 | 2> = { en: 0, 'pt-BR': 1, es: 2 };

export const say = (text: Text, language: TemplateLanguage): string => text[COLUMN[language]];

export interface Question {
  id: string;
  text: Text;
  options: readonly Text[];
  /** The option that is chosen until the person picks another one. */
  preset: number;
  /** An amount one of the options asks for. */
  amount?: { option: number; label: Text; preset: Text };
}

export interface Answers {
  choice: Record<string, number>;
  amount: Record<string, string>;
}

export interface Template {
  id: string;
  name: Text;
  /** From where to where the process goes. */
  span: Text;
  /** The heading over the questions. */
  ask: Text;
  summary: Text;
  questions: readonly Question[];
  draw: (map: MapBuilder, answers: { choice: (id: string) => number; amount: (id: string) => string }) => void;
}

const YES: Text = ['Yes', 'Sim', 'Sí'];
const NO: Text = ['No', 'Não', 'No'];

/** Writes down a map step by step. Who does a step becomes a lane the first time somebody is named. */
export class MapBuilder {
  private readonly lanes = new Map<string, string>();
  private readonly nodes: object[] = [];
  private readonly flows: object[] = [];

  constructor(private readonly language: TemplateLanguage) {}

  start(id: string, who: Text, name: Text, next: string): void {
    this.node(id, 'startEvent', who, name);
    this.flow(id, next);
  }

  step(id: string, who: Text, name: Text, next: string): void {
    this.node(id, 'userTask', who, name);
    this.flow(id, next);
  }

  wait(id: string, who: Text, until: Text, next: string): void {
    this.node(id, 'intermediateCatchEvent', who, until, 'timer');
    this.flow(id, next);
  }

  ask(id: string, who: Text, question: Text, yes: string, no: string): void {
    this.node(id, 'exclusiveGateway', who, question);
    this.flow(id, yes, say(YES, this.language));
    this.flow(id, no, say(NO, this.language));
  }

  end(id: string, who: Text, name: Text): void {
    this.node(id, 'endEvent', who, name);
  }

  build(head: { name: string; summary: string; pool: string }): ProcessModel {
    const lanes = [...this.lanes].map(([name, id]) => ({ id, name }));
    return normalizeModel({ ...head, language: this.language, lanes, nodes: this.nodes, flows: this.flows }).model;
  }

  private node(id: string, type: string, who: Text, name: Text, eventKind = 'none'): void {
    const lane = say(who, this.language);
    if (!this.lanes.has(lane)) this.lanes.set(lane, `who${this.lanes.size + 1}`);
    this.nodes.push({ id, type, eventKind, name: say(name, this.language), lane: this.lanes.get(lane) });
  }

  private flow(from: string, to: string, label = ''): void {
    this.flows.push({ from, to, label });
  }
}
