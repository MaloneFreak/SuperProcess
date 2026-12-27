/** What is still missing on the map, in plain words, with the BPMN check folded away below it. */
import { Check, CircleAlert, Info, TriangleAlert } from 'lucide-react';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Repair } from '../../core/model/normalize';
import type { PendingPoint } from '../../core/model/pending';
import type { ProcessModel } from '../../core/model/types';
import type { Severity, ValidationResult } from '../../core/model/validate';
import { cx } from '../../lib/util';
import { Badge, Button, ListBlock, type Tone } from './ui';

/** What a correction did, with the node types by the names the user knows. */
function repairText(t: TFunction, { code, params }: Repair): string {
  if (code !== 'typeCoerced') return t(`repair.${code}`, params);
  return t('repair.typeCoerced', { ...params, from: t(`nodeType.${params.from}`), to: t(`nodeType.${params.to}`) });
}

const SEVERITY_TONE: Record<Severity, Tone> = { error: 'bad', warning: 'warn', info: 'info' };
const SEVERITY_ICON = { error: CircleAlert, warning: TriangleAlert, info: Info };

function Point({ title, text, active, children }: { title: string; text?: string; active?: boolean; children?: ReactNode }): ReactNode {
  return (
    <li className={cx('rounded-xl border px-3.5 py-3', active ? 'border-accent' : 'border-line')} data-testid="pending-point">
      <p className="text-sm leading-snug font-semibold">{title}</p>
      {text && <p className="mt-1 text-[13px] leading-relaxed text-muted">{text}</p>}
      {children && <div className="mt-2.5">{children}</div>}
    </li>
  );
}

function BpmnCheck({ validation, repairs, onShow }: { validation: ValidationResult; repairs: Repair[]; onShow: (id: string) => void }): ReactNode {
  const { t } = useTranslation();
  return (
    <details className="border-t border-line pt-3" data-testid="bpmn-check">
      <summary className="cursor-pointer text-[13px] font-medium text-muted hover:text-fg">{t('pending.bpmn')}</summary>
      <div className="mt-3 space-y-4">
        <div className="flex items-center gap-4 rounded-xl border border-line bg-panel2 px-4 py-3">
          <div className={cx('text-4xl font-bold tabular-nums', validation.counts.error > 0 ? 'text-bad' : validation.score >= 85 ? 'text-ok' : 'text-warn')} data-testid="bpmn-score">
            {validation.score}
          </div>
          <div>
            <div className="text-sm font-semibold">{t('result.qualityScore')}</div>
            <div className="text-xs text-muted">{t('result.qualityChecked', { count: validation.rulesChecked })}</div>
          </div>
        </div>
        {validation.issues.length === 0 ? (
          <p className="flex items-center gap-2 text-[13px] font-medium text-ok">
            <Check size={16} /> {t('result.qualityClean')}
          </p>
        ) : (
          <ul className="space-y-2">
            {validation.issues.map((issue, i) => {
              const Icon = SEVERITY_ICON[issue.severity];
              return (
                <li key={i}>
                  <button
                    type="button"
                    disabled={issue.nodeIds.length === 0}
                    onClick={() => onShow(issue.nodeIds[0])}
                    className="flex w-full items-start gap-2.5 rounded-xl border border-line px-3 py-2.5 text-left enabled:hover:bg-panel2"
                  >
                    <Icon size={16} className={cx('mt-0.5 shrink-0', issue.severity === 'error' ? 'text-bad' : issue.severity === 'warning' ? 'text-warn' : 'text-info')} />
                    <span className="min-w-0 flex-1 text-[13px] leading-relaxed">{t(`validation.${issue.code}`, issue.params)}</span>
                    <Badge tone={SEVERITY_TONE[issue.severity]}>{t(`result.severity${issue.severity[0].toUpperCase()}${issue.severity.slice(1)}`)}</Badge>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {repairs.length > 0 && <ListBlock title={t('result.repairsTitle')} items={repairs.map((repair) => repairText(t, repair))} />}
      </div>
    </details>
  );
}

export function PendingPanel({
  model,
  points,
  validation,
  repairs,
  answering,
  onAnswer,
  onShow,
  onCorrect,
}: {
  model: ProcessModel;
  points: PendingPoint[];
  validation: ValidationResult;
  repairs: Repair[];
  /** The open question being answered. */
  answering: string;
  /** Missing while no AI is connected: the answer is worked into the map by it. */
  onAnswer?: (question: string) => void;
  onShow: (id: string) => void;
  onCorrect: (id: string) => void;
}): ReactNode {
  const { t } = useTranslation();
  const questions = model.openQuestions;
  return (
    <>
      {points.length + questions.length === 0 ? (
        <p className="flex items-center gap-2 text-sm font-medium text-ok">
          <Check size={17} className="shrink-0" /> {t('pending.nothing')}
        </p>
      ) : (
        <ul className="space-y-2.5">
          {points.map(({ code, nodeId, name }, i) => (
            <Point key={`${code} ${nodeId ?? i}`} title={t(`pending.${code}`, { name: name || t('pending.noName') })} text={t(`pending.${code}Text`)}>
              {nodeId && (
                <Button size="sm" onClick={() => onCorrect(nodeId)} data-testid="settle">
                  {t('pending.settle')}
                </Button>
              )}
            </Point>
          ))}
          {questions.map((question) => (
            <Point key={question} title={question} text={t('pending.question')} active={question === answering}>
              {onAnswer && (
                <Button size="sm" onClick={() => onAnswer(question)} data-testid="reply">
                  {t('correct.reply')}
                </Button>
              )}
            </Point>
          ))}
        </ul>
      )}
      {model.assumptions.length > 0 && <ListBlock title={t('pending.assumptions')} items={model.assumptions} />}
      <BpmnCheck validation={validation} repairs={repairs} onShow={onShow} />
    </>
  );
}
