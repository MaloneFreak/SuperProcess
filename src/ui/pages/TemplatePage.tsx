/** A ready-made process: a few questions on the left, the process they make on the right. */
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cx } from '../../lib/util';
import { navigate, openTemplate } from '../../state/session';
import { useSettings } from '../../state/settings';
import { buildTemplate, findTemplate, presetAnswers, say, type Answers, type Question, type Template } from '../../templates';
import { StepList } from '../components/StepList';
import { Button, Card, TextInput } from '../components/ui';

function QuestionField({ question, number, answers, onChange }: { question: Question; number: number; answers: Answers; onChange: (answers: Answers) => void }): ReactNode {
  const language = useSettings((state) => state.uiLanguage);
  const chosen = answers.choice[question.id];
  const { amount } = question;
  return (
    <fieldset className="min-w-0" data-question={question.id}>
      <legend className="mb-2 text-[15px] font-semibold">
        {number}. {say(question.text, language)}
      </legend>
      <div className={cx('grid gap-2', question.options.length === 2 && 'sm:grid-cols-2')}>
        {question.options.map((option, i) => (
          <label
            key={i}
            className={cx(
              'flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[10px] border px-3.5 py-2 text-sm transition-colors has-focus-visible:ring-2 has-focus-visible:ring-accent/40',
              i === chosen ? 'border-accent bg-accent-soft' : 'border-line-strong bg-panel hover:bg-panel2',
            )}
          >
            <input
              type="radio"
              name={question.id}
              checked={i === chosen}
              onChange={() => onChange({ ...answers, choice: { ...answers.choice, [question.id]: i } })}
              className="h-[18px] w-[18px] shrink-0 accent-accent focus:outline-none"
            />
            {say(option, language)}
          </label>
        ))}
      </div>
      {amount && amount.option === chosen && (
        <label className="mt-2.5 flex flex-wrap items-center gap-2.5 text-sm">
          {say(amount.label, language)}
          <TextInput
            className="max-w-36"
            maxLength={20}
            value={answers.amount[question.id] ?? ''}
            onChange={(event) => onChange({ ...answers, amount: { ...answers.amount, [question.id]: event.target.value } })}
            data-testid="amount"
          />
        </label>
      )}
    </fieldset>
  );
}

function Questions({ template }: { template: Template }): ReactNode {
  const { t } = useTranslation();
  const language = useSettings((state) => state.uiLanguage);
  const [answers, setAnswers] = useState<Answers>(() => presetAnswers(template, language));
  const [opening, setOpening] = useState(false);
  const model = useMemo(() => buildTemplate(template, answers, language), [template, answers, language]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6">
      <button type="button" onClick={() => navigate({ name: 'home' })} className="mb-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-fg">
        <ArrowLeft size={15} /> {t('templates.others')}
      </button>
      <h1 className="text-2xl font-semibold tracking-tight">{say(template.ask, language)}</h1>
      <p className="mt-1 mb-5 text-[15px] text-muted">{t('templates.hint')}</p>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card className="space-y-6 p-5 sm:p-6">
          {template.questions.map((question, i) => (
            <QuestionField key={question.id} question={question} number={i + 1} answers={answers} onChange={setAnswers} />
          ))}
        </Card>
        <Card className="p-5 sm:p-6 lg:sticky lg:top-20">
          <h2 className="mb-3 text-lg font-semibold">{t('templates.preview')}</h2>
          <StepList model={model} />
          <Button
            variant="primary"
            size="lg"
            className="mt-5 w-full"
            busy={opening}
            onClick={() => {
              setOpening(true);
              void openTemplate(template, answers).finally(() => setOpening(false));
            }}
            data-testid="open-template"
          >
            {t('templates.open')} <ArrowRight size={18} />
          </Button>
        </Card>
      </div>
    </div>
  );
}

export function TemplatePage({ id }: { id: string }): ReactNode {
  const template = findTemplate(id);
  useEffect(() => {
    if (!template) navigate({ name: 'home' });
  }, [template]);
  return template ? <Questions template={template} /> : null;
}
