/**
 * Correcting the map in one's own words: the person writes what is wrong, the
 * AI works out the changes, and the map changes only once the person has seen
 * them and accepts.
 */
import { Check, CircleStop, Clock, CornerDownRight, Diamond, Info, Pencil, RectangleHorizontal, Sparkles, Trash2, TriangleAlert, UserRound, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { askCorrection } from '../../ai/pipeline';
import { createProvider, isConfigured } from '../../ai/registry';
import { isAbort } from '../../ai/types';
import { applyCorrection } from '../../core/model/changes';
import { compareModels, type Difference, type Path } from '../../core/model/compare';
import { strandedNodes } from '../../core/model/edit';
import { isActivity, isEvent, isGateway, type ProcessModel, type ProcessNode } from '../../core/model/types';
import { aiIsLocal, navigate, toFailure, type Failure } from '../../state/session';
import { useSettings } from '../../state/settings';
import { failureText } from '../errors';
import { Button, IconButton, Notice, Textarea } from './ui';

type Answer = { status: 'idle' | 'asking' | 'unchanged' } | { status: 'failed'; failure: Failure } | { status: 'proposed'; changes: unknown };

export interface Proposal {
  model: ProcessModel;
  differences: Difference[];
}

export interface Correction {
  text: string;
  setText: (text: string) => void;
  /** The open question the person is answering, if any. */
  question: string;
  answer: (question: string) => void;
  status: Answer['status'];
  failure: Failure | null;
  /** What the map would become. Worked out from the map as it is now, whatever changed while the AI was answering. */
  proposal: Proposal | null;
  input: RefObject<HTMLTextAreaElement | null>;
  submit: () => void;
  /** Stops asking, or puts the proposal aside; what was written stays. */
  cancel: () => void;
  /** Makes a correction to `latest` that has been accepted. */
  accepted: (latest: ProcessModel) => ProcessModel;
  /** Starts over with an empty field. */
  clear: () => void;
}

const withoutQuestion = (model: ProcessModel, question: string): ProcessModel =>
  question ? { ...model, openQuestions: model.openQuestions.filter((item) => item !== question) } : model;

export function useCorrection(id: string, model: ProcessModel | undefined): Correction {
  const [text, setText] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer>({ status: 'idle' });
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const cancel = useCallback((): void => {
    controller.current?.abort();
    controller.current = null;
    setAnswer({ status: 'idle' });
  }, []);
  const clear = useCallback((): void => {
    cancel();
    setText('');
    setQuestion('');
  }, [cancel]);
  // Another map, or none: the answer would come for the wrong one.
  useEffect(() => clear, [id, clear]);

  const changes = answer.status === 'proposed' ? answer.changes : null;
  const proposal = useMemo(() => {
    if (!model || !changes) return null;
    const corrected = applyCorrection(model, changes);
    return { model: corrected, differences: compareModels(model, corrected) };
  }, [model, changes]);

  const submit = async (): Promise<void> => {
    if (!model || !text.trim() || answer.status === 'asking') return;
    const abort = new AbortController();
    controller.current = abort;
    setAnswer({ status: 'asking' });
    try {
      const given = await askCorrection(createProvider(useSettings.getState().ai), { model, text, question }, abort.signal);
      if (abort.signal.aborted) return;
      // A question struck off the list without anything on the map to show for it would lose the answer.
      const same = compareModels(model, applyCorrection(model, given)).every((item) => item.kind === 'settled');
      setAnswer(same ? { status: 'unchanged' } : { status: 'proposed', changes: given });
    } catch (error) {
      if (!abort.signal.aborted && !isAbort(error)) setAnswer({ status: 'failed', failure: toFailure(error) });
    }
  };

  return {
    text,
    setText,
    question,
    answer: (next) => {
      cancel();
      setQuestion(next);
      input.current?.focus();
    },
    status: answer.status,
    failure: answer.status === 'failed' ? answer.failure : null,
    proposal,
    input,
    submit: () => void submit(),
    cancel,
    accepted: (latest) => withoutQuestion(changes ? applyCorrection(latest, changes) : latest, question),
    clear,
  };
}

/** Below the map: where the person writes what is wrong. `onAnswered` takes the question off the list. */
export function CorrectionBar({ correction, onAnswered }: { correction: Correction; onAnswered: () => void }): ReactNode {
  const { t } = useTranslation();
  const ai = useSettings((state) => state.ai);
  const id = useId();
  const { status, question, failure } = correction;

  if (!isConfigured(ai)) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-panel px-4 py-3 shadow-card">
        <p className="min-w-0 flex-1 basis-60 text-[13px] text-muted">{t('correct.needAi')}</p>
        <Button size="sm" onClick={() => navigate({ name: 'settings' })} icon={<Sparkles size={15} />} data-testid="correct-connect">
          {t('correct.connect')}
        </Button>
      </div>
    );
  }
  return (
    <form
      className="rounded-xl border border-line bg-panel p-3.5 shadow-card"
      onSubmit={(event) => {
        event.preventDefault();
        correction.submit();
      }}
    >
      <div className="mb-2 flex items-start gap-2">
        <label htmlFor={id} className="min-w-0 flex-1 text-[13px] leading-snug font-semibold" data-testid="correct-label">
          {question || t('correct.label')}
        </label>
        {question && (
          <IconButton label={t('correct.notThisQuestion')} className="-my-1.5 h-7 w-7" onClick={() => correction.answer('')}>
            <X size={15} />
          </IconButton>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2.5 sm:flex-nowrap">
        <Textarea
          ref={correction.input}
          id={id}
          rows={2}
          maxLength={2000}
          value={correction.text}
          disabled={status === 'asking'}
          placeholder={question ? t('correct.answerPlaceholder') : t('correct.placeholder')}
          className="resize-none"
          onChange={(event) => correction.setText(event.target.value)}
          onKeyDown={(event) => {
            // While an accent or a word is being composed, Enter belongs to the keyboard.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            correction.submit();
          }}
          data-testid="correct-text"
        />
        {status === 'asking' ? (
          <Button key="cancel" onClick={correction.cancel} data-testid="correct-cancel">
            {t('common.cancel')}
          </Button>
        ) : (
          <Button key="submit" type="submit" variant="primary" disabled={!correction.text.trim()} data-testid="correct-submit">
            {t('correct.submit')}
          </Button>
        )}
      </div>
      <div role="status">
        {status === 'asking' && <p className="mt-2 animate-pulse text-[13px] text-muted">{t('correct.asking')}</p>}
        {status === 'unchanged' && (
          <div className="mt-2.5" data-testid="correct-unchanged">
            <Notice tone="info" icon={<Info size={16} className="text-info" />}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="min-w-0 flex-1 basis-60">{question ? t('correct.unchangedAnswer') : t('correct.unchanged')}</span>
                {question && (
                  <Button size="sm" onClick={onAnswered} data-testid="drop-question">
                    {t('correct.dropQuestion')}
                  </Button>
                )}
              </div>
            </Notice>
          </div>
        )}
        {failure && (
          <div className="mt-2.5" data-testid="correct-failed">
            <Notice tone="bad" icon={<TriangleAlert size={16} className="text-bad" />}>
              {failureText(t, failure, ai.model, aiIsLocal())}
            </Notice>
          </div>
        )}
      </div>
    </form>
  );
}

/** The name of a step, with who does it where two have the same name. */
function called(t: TFunction, model: ProcessModel, node: ProcessNode): string {
  if (!node.name) return node.type === 'endEvent' ? t('edit.end') : t(`nodeType.${node.type}`);
  const twin = model.nodes.some((other) => other.id !== node.id && other.name.toLowerCase() === node.name.toLowerCase());
  const lane = model.lanes.find((item) => item.id === node.lane)?.name;
  return twin && lane ? `${node.name} (${lane})` : node.name;
}

interface Line {
  icon: LucideIcon;
  title: string;
  text: string[];
  /** The step to show on the map, and whether only the old map has it. */
  node?: string;
  gone?: boolean;
}

const iconOf = (node: ProcessNode): LucideIcon => (isGateway(node.type) ? Diamond : node.type === 'endEvent' ? CircleStop : isActivity(node.type) ? RectangleHorizontal : Clock);

/** A difference in the words of the person, not of BPMN. */
function describe(t: TFunction, before: ProcessModel, after: ProcessModel, difference: Difference): Line {
  const name = (node: ProcessNode): string => called(t, after, node);
  const along = (path: Path, model: ProcessModel): string => {
    const [from, to] = [called(t, model, path.from), called(t, model, path.to)];
    return path.label ? t('correct.pathIf', { from, to, answer: path.label }) : t('correct.path', { from, to });
  };
  switch (difference.kind) {
    case 'laneAdded':
      return { icon: UserRound, title: t('correct.laneAdded'), text: [difference.name] };
    case 'laneRenamed':
      return { icon: UserRound, title: t('correct.laneRenamed'), text: [t('correct.nowIs', { before: difference.before, after: difference.name })] };
    case 'added': {
      const { node, lane, from, to } = difference;
      const kind = isGateway(node.type) ? (node.name ? 'addedQuestion' : 'addedSplit') : node.type === 'endEvent' ? 'addedEnd' : isEvent(node.type) ? 'addedMoment' : 'addedStep';
      const host = after.nodes.find((item) => item.id === node.attachedTo);
      const who = isGateway(node.type) || isActivity(node.type) ? lane : '';
      return {
        icon: iconOf(node),
        title: t(`correct.${kind}`),
        text: [
          ...(node.name ? [who ? t(isGateway(node.type) ? 'correct.whoDecides' : 'correct.whoDoes', { step: node.name, who }) : node.name] : []),
          ...(host ? [t('correct.during', { step: name(host) })] : []),
          ...from.map((path) => (path.label ? t('correct.afterIf', { step: name(path.from), answer: path.label }) : t('correct.after', { step: name(path.from) }))),
          ...to.map((path) => (path.label ? t('correct.thenIf', { step: name(path.to), answer: path.label }) : t('correct.then', { step: name(path.to) }))),
        ],
        node: node.id,
      };
    }
    case 'removed':
      return { icon: Trash2, title: t(isGateway(difference.node.type) ? 'correct.removedQuestion' : 'correct.removed'), text: [called(t, before, difference.node)], node: difference.node.id, gone: true };
    case 'renamed':
      return { icon: Pencil, title: t('correct.renamed'), text: [t('correct.nowIs', { before: difference.before || t(`nodeType.${difference.node.type}`), after: name(difference.node) })], node: difference.node.id };
    case 'moved':
      return { icon: UserRound, title: t('correct.moved'), text: [t('correct.movedText', { step: difference.node.name || name(difference.node), who: difference.lane, before: difference.before })], node: difference.node.id };
    case 'duration':
      return {
        icon: Clock,
        title: t('correct.duration'),
        text: [`${name(difference.node)}: ${difference.node.duration || t('common.none')}`, ...(difference.before ? [t('correct.was', { before: difference.before })] : [])],
        node: difference.node.id,
      };
    case 'details':
      return { icon: Pencil, title: t('correct.details'), text: [name(difference.node), ...(difference.node.description ? [difference.node.description] : [])], node: difference.node.id };
    case 'pathAdded':
      return { icon: CornerDownRight, title: t('correct.pathAdded'), text: [along(difference.path, after)], node: difference.path.from.id };
    case 'pathRemoved':
      return { icon: CornerDownRight, title: t('correct.pathRemoved'), text: [along(difference.path, before)], node: difference.path.from.id, gone: true };
    case 'answer':
      return { icon: CornerDownRight, title: t('correct.answer'), text: [along(difference.path, after), ...(difference.before ? [t('correct.was', { before: difference.before })] : [])], node: difference.path.from.id };
    case 'settled':
      return { icon: Check, title: t('correct.settled'), text: [difference.note] };
  }
}

/** Beside the map: what would change, for the person to accept or put aside. */
export function ProposalPanel({
  before,
  proposal,
  onShow,
  onAccept,
  onDiscard,
}: {
  before: ProcessModel;
  proposal: Proposal;
  /** Brings a step into view, on the old map when only that has it. */
  onShow: (nodeId: string, gone: boolean) => void;
  onAccept: () => void;
  onDiscard: () => void;
}): ReactNode {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  // On a phone the panel is below the map, and the answer would go unnoticed.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.parentElement?.scrollIntoView({ block: 'nearest' });
  }, []);
  const hung = new Set(strandedNodes(before).map((node) => node.id));
  const stranded = strandedNodes(proposal.model).filter((node) => !hung.has(node.id) && node.name);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="proposal">
      <h2 ref={heading} tabIndex={-1} className="px-4 pt-4 text-lg font-semibold tracking-tight focus:outline-none">
        {t('correct.title')}
      </h2>
      <p className="px-4 pt-1.5 text-[13px] leading-relaxed text-muted">{t('correct.hint')}</p>
      <ul className="mt-2 min-h-0 flex-1 divide-y divide-line overflow-y-auto px-2">
        {proposal.differences.map((difference, i) => {
          const { icon: Icon, title, text, node, gone } = describe(t, before, proposal.model, difference);
          return (
            <li key={i} className="py-1">
              <button type="button" disabled={!node} onClick={() => node && onShow(node, gone ?? false)} className="flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left enabled:hover:bg-panel2" data-change={difference.kind}>
                <Icon size={16} className={gone ? 'mt-0.5 shrink-0 text-bad' : 'mt-0.5 shrink-0 text-ok'} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold">{title}</span>
                  {text.map((line, n) => (
                    <span key={n} className="block text-[13px] leading-relaxed text-muted">
                      {line}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="space-y-3 border-t border-line p-4">
        {stranded.length > 0 && (
          <Notice tone="warn" icon={<TriangleAlert size={16} className="text-warn" />}>
            {t('correct.stranded', { steps: stranded.map((node) => `“${called(t, proposal.model, node)}”`).join(', ') })}
          </Notice>
        )}
        <p className="text-[13px] leading-relaxed text-muted">{t('correct.again')}</p>
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={onDiscard} data-testid="discard">
            {t('correct.discard')}
          </Button>
          <Button variant="primary" onClick={onAccept} data-testid="accept">
            {t('correct.accept')}
          </Button>
        </div>
      </div>
    </div>
  );
}
