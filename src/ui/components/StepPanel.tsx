/** The details of the selected step, and the corrections somebody can make to it. */
import { ArrowLeft, Diamond, Plus, RectangleHorizontal, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  canRemove,
  continueFrom,
  destinations,
  insertQuestion,
  insertStep,
  isQuestion,
  redirectFlow,
  removeNode,
  strandedNodes,
  updateFlowLabel,
  updateNode,
  type Answer,
  type Goal,
  type Who,
} from '../../core/model/edit';
import { isActivity, isGateway, type Flow, type ProcessModel, type ProcessNode } from '../../core/model/types';
import { translatorFor } from '../../i18n';
import type { Analysis } from '../../state/history';
import { Button, Field, Notice, Select, TextInput, Textarea } from './ui';

export type Correct = (change: (model: ProcessModel) => ProcessModel, done?: 'added' | 'removed') => void;

const END = '\u0000end';
const NEW = '\u0000new';

/** A text that is stored when the person leaves the field or presses Enter. */
function Draft({
  label,
  value,
  placeholder,
  required,
  multiline,
  onSave,
  testId,
}: {
  label: string;
  value: string;
  placeholder?: string;
  /** An emptied field goes back to what it said. */
  required?: boolean;
  multiline?: boolean;
  onSave: (value: string) => void;
  testId?: string;
}): ReactNode {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = (): void => {
    const clean = draft.replace(/\s+/g, ' ').trim();
    if (clean === value || (required && !clean)) setDraft(value);
    else onSave(clean);
  };
  return (
    <Field label={label}>
      {multiline ? (
        <Textarea rows={2} value={draft} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} onBlur={save} data-testid={testId} />
      ) : (
        <TextInput
          value={draft}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          data-testid={testId}
        />
      )}
    </Field>
  );
}

/** Chooses a lane, or names a new one. `onChange` gets null while the new one has no name. */
function WhoField({ label, model, value, onChange, live, testId }: { label: string; model: ProcessModel; value: Who; onChange: (who: Who | null) => void; live?: boolean; testId?: string }): ReactNode {
  const { t } = useTranslation();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const current = 'lane' in value ? value.lane : NEW;
  const save = (): void => {
    if (!live) return;
    if (name.trim()) onChange({ newLane: name.trim() });
    setNaming(false);
    setName('');
  };
  return (
    <div className="space-y-2">
      <Field label={label}>
        <Select
          value={naming ? NEW : current}
          data-testid={testId}
          onChange={(event) => {
            const chosen = event.target.value;
            setNaming(chosen === NEW);
            if (chosen !== NEW) onChange({ lane: chosen });
            else if (!live) onChange(name.trim() ? { newLane: name.trim() } : null);
          }}
        >
          {model.lanes.map((lane) => (
            <option key={lane.id} value={lane.id}>
              {lane.name}
            </option>
          ))}
          <option value={NEW}>{t('edit.newLane')}</option>
        </Select>
      </Field>
      {naming && (
        <TextInput
          autoFocus
          aria-label={t('edit.newLaneName')}
          placeholder={t('edit.newLanePlaceholder')}
          value={name}
          data-testid="new-lane"
          onChange={(event) => {
            setName(event.target.value);
            if (!live) onChange(event.target.value.trim() ? { newLane: event.target.value.trim() } : null);
          }}
          onBlur={save}
          onKeyDown={(event) => {
            if (!live || event.key !== 'Enter') return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
        />
      )}
    </div>
  );
}

function GoalSelect({
  label,
  model,
  from,
  value,
  exclude = [],
  inQuestion,
  withNew,
  onChange,
  testId,
}: {
  label: string;
  model: ProcessModel;
  from: string;
  value: string;
  exclude?: string[];
  /** For the answers to a new question after `from`. */
  inQuestion?: boolean;
  withNew?: boolean;
  onChange: (value: string) => void;
  testId?: string;
}): ReactNode {
  const { t } = useTranslation();
  const places = destinations(model, from, inQuestion).filter((place) => place.id === value || !exclude.includes(place.id));
  return (
    <Field label={label}>
      <Select value={value} onChange={(event) => onChange(event.target.value)} data-testid={testId}>
        {value === '' && <option value="">{t('edit.choose')}</option>}
        {withNew && <option value={NEW}>{t('edit.optionNewStep')}</option>}
        {places.map((place) => (
          <option key={place.id} value={place.id}>
            {place.name}
          </option>
        ))}
        <option value={END}>{t('edit.optionEnd')}</option>
      </Select>
    </Field>
  );
}

function FormShell({ title, ready, onCancel, onSubmit, children }: { title: string; ready: boolean; onCancel: () => void; onSubmit: () => void; children: ReactNode }): ReactNode {
  const { t } = useTranslation();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (ready) onSubmit();
  };
  return (
    <form onSubmit={submit} className="space-y-3.5" data-testid="add-form">
      <h3 className="flex items-start gap-2 text-[15px] leading-snug font-semibold">
        <button type="button" aria-label={t('common.back')} onClick={onCancel} className="-ml-1 rounded-md p-1 text-muted hover:text-fg">
          <ArrowLeft size={15} />
        </button>
        <span className="min-w-0 pt-px">{title}</span>
      </h3>
      {children}
      <div className="flex justify-end gap-2 pt-1">
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!ready} data-testid="add-submit">
          {t('edit.add')}
        </Button>
      </div>
    </form>
  );
}

interface AddProps {
  model: ProcessModel;
  node: ProcessNode;
  flow: Flow;
  title: string;
  onCancel: () => void;
  onAdd: Correct;
}

/** Words that go onto the map are in the language of the map. */
const mapWords = (model: ProcessModel): TFunction => translatorFor(model.language);

function AddStep({ model, node, flow, title, onCancel, onAdd }: AddProps): ReactNode {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [who, setWho] = useState<Who | null>({ lane: node.lane });
  return (
    <FormShell title={title} ready={Boolean(name.trim() && who)} onCancel={onCancel} onSubmit={() => onAdd((latest) => insertStep(latest, flow.id, name.trim(), who!), 'added')}>
      <Field label={t('edit.nameWork')}>
        <TextInput autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder={t('edit.stepPlaceholder')} data-testid="new-step-name" />
      </Field>
      <WhoField label={t('edit.who')} model={model} value={who ?? { newLane: '' }} onChange={setWho} testId="new-step-who" />
    </FormShell>
  );
}

interface AnswerDraft {
  goal: string;
  name: string;
  who: Who | null;
  then: string;
}

function AddQuestion({ model, node, flow, title, onCancel, onAdd }: AddProps): ReactNode {
  const { t } = useTranslation();
  const [question, setQuestion] = useState('');
  // Yes goes on as before; what happens on No is what was missing.
  const [yes, setYes] = useState<AnswerDraft>({ goal: flow.to, name: '', who: { lane: node.lane }, then: flow.to });
  const [no, setNo] = useState<AnswerDraft>({ goal: '', name: '', who: { lane: node.lane }, then: flow.to });
  const words = mapWords(model);

  const complete = (draft: AnswerDraft): boolean => draft.goal !== '' && (draft.goal !== NEW || Boolean(draft.name.trim() && draft.who));
  const goalOf = (value: string): Goal => (value === END ? { end: words('edit.end') } : { node: value });
  const answer = (draft: AnswerDraft, label: string): Answer =>
    draft.goal === NEW ? { label, step: draft.name.trim(), who: draft.who!, then: goalOf(draft.then) } : { label, ...goalOf(draft.goal) };

  const branch = (id: 'yes' | 'no', label: string, draft: AnswerDraft, set: (draft: AnswerDraft) => void, other: AnswerDraft): ReactNode => (
    <div className="space-y-2">
      <GoalSelect label={label} model={model} from={node.id} value={draft.goal} exclude={[other.goal]} inQuestion withNew onChange={(goal) => set({ ...draft, goal })} testId={`${id}-goal`} />
      {draft.goal === NEW && (
        <div className="space-y-3 rounded-xl border border-line bg-panel2 p-3">
          <Field label={t('edit.stepName')}>
            <TextInput autoFocus value={draft.name} onChange={(event) => set({ ...draft, name: event.target.value })} placeholder={t('edit.stepPlaceholder')} data-testid={`${id}-name`} />
          </Field>
          <WhoField label={t('edit.who')} model={model} value={draft.who ?? { newLane: '' }} onChange={(who) => set({ ...draft, who })} testId={`${id}-who`} />
          <GoalSelect label={t('edit.thenGoesTo')} model={model} from={node.id} inQuestion value={draft.then} onChange={(then) => set({ ...draft, then })} testId={`${id}-then`} />
        </div>
      )}
    </div>
  );

  return (
    <FormShell
      title={title}
      ready={Boolean(question.trim()) && complete(yes) && complete(no)}
      onCancel={onCancel}
      onSubmit={() => onAdd((latest) => insertQuestion(latest, flow.id, question.trim(), [answer(yes, words('edit.yes')), answer(no, words('edit.no'))]), 'added')}
    >
      <Field label={t('edit.nameQuestion')}>
        <TextInput autoFocus value={question} onChange={(event) => setQuestion(event.target.value)} placeholder={t('edit.questionPlaceholder')} data-testid="question-name" />
      </Field>
      {branch('yes', t('edit.ifYes'), yes, setYes, no)}
      {branch('no', t('edit.ifNo'), no, setNo, yes)}
    </FormShell>
  );
}

function Info({ label, items, icon }: { label: string; items: string[]; icon?: ReactNode }): ReactNode {
  if (items.length === 0) return null;
  return (
    <div>
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="mt-1">
        <ul className="space-y-1 text-[13px] leading-relaxed">
          {items.map((item, i) => (
            <li key={i} className="flex gap-2">
              {icon}
              {item}
            </li>
          ))}
        </ul>
      </dd>
    </div>
  );
}

function nameLabel(t: TFunction, node: ProcessNode): string {
  if (isActivity(node.type)) return t('edit.nameWork');
  if (isGateway(node.type)) return t('edit.nameQuestion');
  if (node.type === 'startEvent') return t('edit.nameStart');
  if (node.type === 'endEvent') return t('edit.nameEnd');
  return t('edit.nameMoment');
}

export function StepPanel({ node, analysis, onCorrect }: { node: ProcessNode; analysis: Analysis; onCorrect: Correct }): ReactNode {
  const { t } = useTranslation();
  const { model } = analysis;
  const [adding, setAdding] = useState<{ kind: 'step' | 'question'; flow: string } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const pathsTitle = useId();

  const out = model.flows.filter((flow) => flow.from === node.id);
  const question = isQuestion(model, node);
  const work = isActivity(node.type);
  const gateway = isGateway(node.type);
  const title = node.name || t(`nodeType.${node.type}`);
  const findings = analysis.reports.flatMap((report) => report.content.findings.filter((finding) => finding.steps.includes(node.id)));
  const set = (fields: Parameters<typeof updateNode>[2]): void => onCorrect((latest) => updateNode(latest, node.id, fields));
  const goalOf = (latest: ProcessModel, goal: string): Goal => (goal === END ? { end: mapWords(latest)('edit.end') } : { node: goal });
  const lead = (flow: Flow, goal: string): void => onCorrect((latest) => redirectFlow(latest, flow.id, goalOf(latest, goal)));
  const placeName = (flow: Flow): string => destinations(model, node.id).find((place) => place.id === flow.to)?.name ?? '';

  const addingFlow = adding && out.find((flow) => flow.id === adding.flow);
  if (addingFlow) {
    const known = Boolean(node.name);
    const props: AddProps = {
      model,
      node,
      flow: addingFlow,
      title:
        adding.kind === 'step'
          ? known ? t('edit.newStepAfter', { node: node.name }) : t('edit.newStep')
          : known ? t('edit.newQuestionAfter', { node: node.name }) : t('edit.newQuestion'),
      onCancel: () => setAdding(null),
      onAdd: (change, done) => {
        setAdding(null);
        onCorrect(change, done);
      },
    };
    return adding.kind === 'step' ? <AddStep {...props} /> : <AddQuestion {...props} />;
  }

  const remove = (keep?: string): void => onCorrect((latest) => removeNode(latest, node.id, keep), 'removed');
  const pathHead = question ? t('edit.answers') : node.type === 'parallelGateway' ? t('edit.together') : t('edit.paths');

  return (
    <div className="space-y-3.5" data-testid="step-details">
      <div>
        <h3 className="text-base leading-snug font-semibold">{title}</h3>
        {node.name && <p className="text-xs text-muted">{t(`nodeType.${node.type}`)}</p>}
      </div>

      {strandedNodes(model).some((item) => item.id === node.id) && (
        <Notice tone="warn" icon={<TriangleAlert size={16} className="text-warn" />}>
          {t('edit.stranded')}
        </Notice>
      )}

      {gateway && !question ? (
        <p className="text-[13px] text-muted">{t(out.length > 1 ? 'edit.split' : 'edit.joint')}</p>
      ) : (
        <Draft label={nameLabel(t, node)} value={node.name} required onSave={(name) => set({ name })} testId="step-name" />
      )}

      {/* A deadline belongs to whoever does the step it is set for. */}
      {node.type !== 'boundaryEvent' && (!gateway || question) && (
        <WhoField label={t(work ? 'edit.who' : question ? 'edit.whoDecides' : 'edit.whoArea')} model={model} value={{ lane: node.lane }} live onChange={(who) => who && set({ who })} testId="step-who" />
      )}

      {work && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Draft label={t('edit.duration')} value={node.duration} placeholder={t('edit.durationPlaceholder')} onSave={(duration) => set({ duration })} testId="step-duration" />
            <Draft
              label={t('edit.systems')}
              value={node.systems.join(', ')}
              placeholder={t('edit.systemsPlaceholder')}
              onSave={(systems) => set({ systems: systems.split(',').map((name) => name.trim()).filter(Boolean) })}
              testId="step-systems"
            />
          </div>
          <Draft label={t('edit.description')} value={node.description} multiline onSave={(description) => set({ description })} testId="step-description" />
        </>
      )}

      {out.length === 0 && node.type !== 'endEvent' && (
        <GoalSelect label={t('edit.goesTo')} model={model} from={node.id} value="" onChange={(goal) => onCorrect((latest) => continueFrom(latest, node.id, goalOf(latest, goal)))} testId="goes-to" />
      )}

      {out.length === 1 && (
        <GoalSelect label={t('edit.goesTo')} model={model} from={node.id} value={out[0].to} onChange={(goal) => lead(out[0], goal)} testId="goes-to" />
      )}

      {out.length > 1 && (
        <div role="group" aria-labelledby={pathsTitle} className="space-y-2">
          <h4 id={pathsTitle} className="text-[13px] font-semibold">
            {pathHead}
          </h4>
          {out.map((flow, i) => (
            <div key={flow.id} className="space-y-2.5 rounded-xl border border-line bg-panel2 p-3" data-testid="path">
              {question && <Draft label={t('edit.answer', { number: i + 1 })} value={flow.label} onSave={(label) => onCorrect((latest) => updateFlowLabel(latest, flow.id, label))} />}
              <GoalSelect
                label={t('edit.answerGoesTo')}
                model={model}
                from={node.id}
                value={flow.to}
                exclude={out.filter((other) => other !== flow).map((other) => other.to)}
                onChange={(goal) => lead(flow, goal)}
              />
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" icon={<Plus size={14} />} onClick={() => setAdding({ kind: 'step', flow: flow.id })}>
                  {t('edit.addHere')}
                </Button>
                <Button size="sm" icon={<Plus size={14} />} onClick={() => setAdding({ kind: 'question', flow: flow.id })}>
                  {t('edit.askHere')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {out.length === 1 && (
        <div className="space-y-2 border-t border-line pt-3.5">
          <h4 className="text-[13.5px] font-semibold">{t('edit.missing')}</h4>
          <Button className="w-full justify-start" icon={<RectangleHorizontal size={16} className="text-info" />} onClick={() => setAdding({ kind: 'step', flow: out[0].id })} data-testid="add-step">
            {t('edit.addStep')}
          </Button>
          <Button className="w-full justify-start" icon={<Diamond size={16} className="text-warn" />} onClick={() => setAdding({ kind: 'question', flow: out[0].id })} data-testid="add-question">
            {t('edit.addQuestion')}
          </Button>
        </div>
      )}

      {(node.inputs.length > 0 || node.outputs.length > 0 || node.issues.length > 0 || findings.length > 0) && (
        <dl className="space-y-3 border-t border-line pt-3.5">
          <Info label={t('result.fieldInputs')} items={node.inputs} />
          <Info label={t('result.fieldOutputs')} items={node.outputs} />
          <Info label={t('result.fieldIssues')} items={node.issues} icon={<TriangleAlert size={14} className="mt-1 shrink-0 text-warn" />} />
          <Info label={t('result.fieldFindings')} items={findings.map((finding) => finding.title)} />
        </dl>
      )}

      {canRemove(model, node) &&
        (choosing ? (
          <div className="space-y-2 rounded-xl border border-line p-3" data-testid="keep-path">
            <h4 className="text-[13.5px] font-semibold">{t('edit.keepWhich')}</h4>
            <p className="text-xs leading-relaxed text-muted">{t('edit.keepHint')}</p>
            {out.map((flow, i) => (
              <Button key={flow.id} size="sm" className="h-auto min-h-8 w-full justify-start py-1.5 text-left whitespace-normal" onClick={() => remove(flow.id)}>
                {t('edit.keepPath', { label: flow.label || t('edit.answer', { number: i + 1 }), target: placeName(flow) })}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => setChoosing(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => (question ? setChoosing(true) : remove())}
            className="-ml-1 inline-flex items-center gap-2 rounded-lg px-1 py-1.5 text-[13.5px] font-medium text-bad hover:underline"
            data-testid="remove-step"
          >
            <Trash2 size={15} />
            {t(question ? 'edit.removeQuestion' : node.type === 'endEvent' ? 'edit.removeEnd' : 'edit.remove')}
          </button>
        ))}
    </div>
  );
}
