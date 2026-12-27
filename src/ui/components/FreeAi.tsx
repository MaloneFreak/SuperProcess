/** The guided way to a first AI: what happens to the material, then a Google key in three steps. */
import { ArrowLeft, ArrowRight, Check, CircleAlert, ExternalLink } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { connectGemini, providerInfo } from '../../ai/registry';
import { isAbort, type ProviderConfig } from '../../ai/types';
import { toFailure, type Failure } from '../../state/session';
import { failureText } from '../errors';
import { KeyInput } from './AiConfig';
import { Badge, Button, Notice, Spinner } from './ui';

const BILLING_URL = 'https://aistudio.google.com/projects';
/** A pasted key arrives at once; a typed one gets a moment to be finished. */
const PASTE_DELAY_MS = 500;

/** Google's terms allow only the paid tier in most of Europe. The time zone is a hint, so it adds a warning and blocks nothing. */
function maybeInEurope(): boolean {
  return Intl.DateTimeFormat().resolvedOptions().timeZone?.startsWith('Europe/') ?? false;
}

export function StepTitle({ title, text }: { title: string; text: string }): ReactNode {
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
      <p className="mt-2 leading-relaxed text-muted">{text}</p>
    </div>
  );
}

const LINK = 'text-sm font-medium text-accent hover:underline';

export function FreeAiNotice({ onBack, onContinue, onProtected, onOther, onSkip }: { onBack: () => void; onContinue: () => void; onProtected: () => void; onOther: () => void; onSkip: () => void }): ReactNode {
  const { t } = useTranslation();
  const [understood, setUnderstood] = useState(false);
  return (
    <div className="space-y-6">
      <StepTitle title={t('guide.noticeTitle')} text={t('guide.noticeText')} />
      <div className="rounded-xl bg-warn-soft px-5 py-4" data-testid="free-ai-notice">
        <h2 className="text-[15px] font-semibold">{t('guide.dataTitle')}</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed">
          <li>{t('guide.dataImprove')}</li>
          <li>{t('guide.dataReviewers')}</li>
          <li>{t('guide.dataConfidential')}</li>
          {maybeInEurope() && <li>{t('guide.dataEurope')}</li>}
        </ul>
        <a className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline" href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">
          {t('guide.terms')} <ExternalLink size={12} />
        </a>
      </div>
      <label className="flex cursor-pointer items-start gap-3 text-sm leading-relaxed">
        <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-accent" data-testid="free-ai-understood" />
        {t('guide.understood')}
      </label>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <button type="button" className={LINK} onClick={onProtected} data-testid="ai-protected">
          {t('guide.confidential')}
        </button>
        <div className="flex-1" />
        <Button variant="primary" size="lg" disabled={!understood} onClick={onContinue} icon={<ArrowRight size={17} />} data-testid="free-ai-continue">
          {t('common.continue')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={onBack} icon={<ArrowLeft size={16} />}>
          {t('common.back')}
        </Button>
        <div className="flex-1" />
        <button type="button" className={LINK} onClick={onOther} data-testid="ai-other">
          {t('guide.other')}
        </button>
        <Button variant="ghost" title={t('setup.skipHint')} onClick={onSkip} data-testid="setup-skip">
          {t('setup.skip')}
        </Button>
      </div>
    </div>
  );
}

export function ProtectedAi({ onBack, onPaid, onLocal }: { onBack: () => void; onPaid: () => void; onLocal: () => void }): ReactNode {
  const { t } = useTranslation();
  const options = [
    { id: 'paid', title: t('guide.paidTitle'), tag: t('guide.paidTag'), text: t('guide.paidText'), action: t('guide.paidAction'), onClick: onPaid },
    { id: 'local', title: t('guide.localTitle'), tag: t('guide.localTag'), text: t('guide.localText'), action: t('guide.localAction'), onClick: onLocal },
  ];
  return (
    <div className="space-y-5">
      <StepTitle title={t('guide.protectedTitle')} text={t('guide.protectedText')} />
      {options.map((option) => (
        <section key={option.id} className="rounded-xl border border-line-strong p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">{option.title}</h2>
            <Badge tone="ok">{option.tag}</Badge>
          </div>
          <p className="mt-1.5 mb-4 text-sm leading-relaxed text-muted">{option.text}</p>
          <Button onClick={option.onClick} data-testid={`protected-${option.id}`}>
            {option.action}
          </Button>
        </section>
      ))}
      <Button variant="ghost" onClick={onBack} icon={<ArrowLeft size={16} />}>
        {t('common.back')}
      </Button>
    </div>
  );
}

type Connection = { status: 'idle' } | { status: 'busy' } | { status: 'ok'; config: ProviderConfig } | { status: 'error'; failure: Failure };

function OutLink({ href, children }: { href: string; children: ReactNode }): ReactNode {
  return (
    <a className="mt-2.5 inline-flex h-10 items-center gap-2 rounded-[10px] border border-line-strong bg-panel px-4 text-sm font-medium hover:bg-panel2" href={href} target="_blank" rel="noreferrer">
      {children} <ExternalLink size={14} />
    </a>
  );
}

export function GeminiSteps({ paid, initialKey, onBack, onConnected }: { paid: boolean; initialKey: string; onBack: () => void; onConnected: (config: ProviderConfig) => void }): ReactNode {
  const { t } = useTranslation();
  const [key, setKey] = useState(initialKey);
  const [attempt, setAttempt] = useState(0);
  const [connection, setConnection] = useState<Connection>({ status: 'idle' });

  // Pasting the key is all there is to do: it is checked, and a model chosen, by itself.
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setConnection({ status: 'busy' });
      connectGemini(key, abort.signal).then(
        (config) => !abort.signal.aborted && setConnection({ status: 'ok', config }),
        (error: unknown) => !abort.signal.aborted && !isAbort(error) && setConnection({ status: 'error', failure: toFailure(error) }),
      );
    }, PASTE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [key, attempt]);

  const wrongKey = connection.status === 'error' && ['auth', 'noModelList'].includes(connection.failure.kind);
  const steps = [
    { title: t('guide.openTitle'), text: t('guide.openText'), body: <OutLink href={providerInfo('gemini').keyUrl!}>{t('guide.openAction')}</OutLink> },
    { title: t('guide.copyTitle'), text: t('guide.copyText') },
    ...(paid ? [{ title: t('guide.billingTitle'), text: t('guide.billingText'), body: <OutLink href={BILLING_URL}>{t('guide.billingAction')}</OutLink> }] : []),
    {
      title: t('guide.pasteTitle'),
      text: t('guide.pasteText'),
      body: (
        <div className="mt-2.5">
          <KeyInput
            value={key}
            onChange={(next) => {
              setKey(next);
              setConnection({ status: 'idle' });
            }}
            aria-label={t('guide.pasteTitle')}
            data-testid="gemini-key"
          />
          <div className="mt-2 text-[13px]" aria-live="polite">
            {connection.status === 'idle' && <span className="text-muted">{t('ai.keyStored', { provider: 'Google' })}</span>}
            {connection.status === 'busy' && (
              <span className="inline-flex items-center gap-2 text-muted">
                <Spinner size={15} /> {t('guide.checking')}
              </span>
            )}
            {connection.status === 'ok' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-ok" data-testid="gemini-connected">
                <Check size={16} /> {t('guide.connected')}
              </span>
            )}
            {connection.status === 'error' && (
              <Notice tone="bad" icon={<CircleAlert size={16} className="text-bad" />}>
                <p data-testid="gemini-error">{wrongKey ? t('guide.wrongKey') : failureText(t, connection.failure, '', false)}</p>
                <button type="button" className="mt-1 font-medium text-accent hover:underline" onClick={() => setAttempt(attempt + 1)}>
                  {t('common.retry')}
                </button>
              </Notice>
            )}
          </div>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <StepTitle title={t(paid ? 'guide.stepsTitlePaid' : 'guide.stepsTitle')} text={t('guide.stepsText')} />
      <ol className="space-y-6">
        {steps.map((step, i) => (
          <li key={step.title} className="flex gap-4">
            <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent">
              {i + 1}
            </span>
            <div className="min-w-0 flex-1 pt-1">
              <h2 className="text-[15px] font-semibold">{step.title}</h2>
              <p className="mt-0.5 text-sm leading-relaxed text-muted">{step.text}</p>
              {step.body}
            </div>
          </li>
        ))}
      </ol>
      <div className="flex items-center justify-between gap-2 border-t border-line pt-5">
        <Button variant="ghost" onClick={onBack} icon={<ArrowLeft size={16} />}>
          {t('common.back')}
        </Button>
        <Button
          variant="primary"
          size="lg"
          disabled={connection.status !== 'ok'}
          onClick={() => connection.status === 'ok' && onConnected(connection.config)}
          icon={<ArrowRight size={17} />}
          data-testid="gemini-continue"
        >
          {t('common.continue')}
        </Button>
      </div>
    </div>
  );
}
