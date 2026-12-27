/** The process as numbered sentences, for people who do not read diagrams. */
import { Pencil } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { tellStory } from '../../core/model/story';
import { storyText, type StepText } from '../../core/model/storyText';
import type { ProcessModel } from '../../core/model/types';
import { cx } from '../../lib/util';
import { Button } from './ui';

function StepBody({ step }: { step: StepText }): ReactNode {
  return (
    <>
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[13px] font-semibold tabular-nums">{step.number}</span>
      <span className="min-w-0 flex-1">
        <span className="block py-0.5 text-sm leading-6">
          <strong className="font-semibold">{step.who}:</strong> {step.what}
        </span>
        {step.notes.map((note, i) => (
          <span key={i} className="block text-[13px] leading-relaxed text-muted">
            {note}
          </span>
        ))}
      </span>
    </>
  );
}

export function StepList({ model, selected, onSelect, onCorrect }: { model: ProcessModel; selected?: string | null; onSelect?: (id: string) => void; onCorrect?: () => void }): ReactNode {
  const { t } = useTranslation();
  const { start, steps } = useMemo(() => storyText(tellStory(model), model.language, t), [model, t]);
  if (steps.length === 0) return <p className="text-[13px] text-muted">{t('story.empty')}</p>;
  return (
    <div data-testid="step-list">
      {start && <p className="mb-2 text-[13.5px] text-muted">{start}</p>}
      <ol className={cx(onSelect ? '-mx-2 space-y-0.5' : 'space-y-2.5')}>
        {steps.map((step) => {
          const active = step.id === selected;
          return (
            <li key={step.id} className={cx(onSelect && 'rounded-xl', active && 'bg-accent-soft')}>
              {onSelect ? (
                <button type="button" aria-pressed={active} data-step={step.id} onClick={() => onSelect(step.id)} className={cx('flex w-full gap-3 rounded-xl px-2 py-1.5 text-left', !active && 'hover:bg-panel2')}>
                  <StepBody step={step} />
                </button>
              ) : (
                <div className="flex gap-3">
                  <StepBody step={step} />
                </div>
              )}
              {active && onCorrect && (
                <Button size="sm" className="mb-2 ml-12" icon={<Pencil size={14} />} onClick={onCorrect} data-testid="correct-step">
                  {t('story.fix')}
                </Button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
