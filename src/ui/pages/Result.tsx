/** The result of an analysis: diagram, BPMN check, notes, saving and reports. */
import { ArrowLeft, Check, ChevronDown, CircleAlert, Download, Info, Pencil, Printer, Redo2, TriangleAlert, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { isConfigured } from '../../ai/registry';
import { exportDiagram, type DiagramFormat } from '../../core/export';
import { layoutProcess } from '../../core/layout/layout';
import { changedFlows } from '../../core/model/compare';
import { strandedNodes } from '../../core/model/edit';
import { tellStory } from '../../core/model/story';
import { storyPage, storyText } from '../../core/model/storyText';
import { computeStats } from '../../core/model/stats';
import type { Repair } from '../../core/model/normalize';
import { isActivity, type ProcessModel } from '../../core/model/types';
import { validateModel, type Severity } from '../../core/model/validate';
import { formatDate } from '../../core/report/document';
import { renderSvg } from '../../core/render/svg';
import { DIAGRAM_STYLES, getTheme, type DiagramStyle } from '../../core/render/theme';
import { translatorFor } from '../../i18n';
import { printPage } from '../../lib/print';
import { saveFile } from '../../lib/save';
import { cx } from '../../lib/util';
import type { Analysis } from '../../state/history';
import { editMap, findAnalysis, navigate, stepThroughEdits, storeUnsaved, toast, updateAnalysis, useSession } from '../../state/session';
import { DIAGRAM_FORMATS, isDark, useSettings } from '../../state/settings';
import { CorrectionBar, ProposalPanel, useCorrection } from '../components/Correction';
import { DiagramViewer } from '../components/DiagramViewer';
import { ReportsPanel } from '../components/Reports';
import { StepList } from '../components/StepList';
import { StepPanel } from '../components/StepPanel';
import { Badge, Button, Card, Notice, Segmented, Spinner, type Tone } from '../components/ui';

type Tab = 'steps' | 'overview' | 'quality' | 'notes' | 'step';

/** What a correction did, with the node types by the names the user knows. */
function repairText(t: TFunction, { code, params }: Repair): string {
  if (code !== 'typeCoerced') return t(`repair.${code}`, params);
  return t('repair.typeCoerced', { ...params, from: t(`nodeType.${params.from}`), to: t(`nodeType.${params.to}`) });
}

const SEVERITY_TONE: Record<Severity, Tone> = { error: 'bad', warning: 'warn', info: 'info' };
const SEVERITY_ICON = { error: CircleAlert, warning: TriangleAlert, info: Info };

function SaveButton({ analysis, onSave, busy }: { analysis: Analysis; onSave: (format: DiagramFormat) => void; busy: boolean }): ReactNode {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent): void => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div ref={box} className="relative flex">
      <Button variant="primary" busy={busy} className="rounded-r-none" onClick={() => onSave(analysis.format)} icon={<Download size={16} />} data-testid="save-diagram">
        {t('result.saveAs', { format: t(`format.${analysis.format}`) })}
      </Button>
      <Button variant="primary" className="rounded-l-none border-l border-white/25 px-2.5" aria-label={t('result.otherFormats')} aria-expanded={open} onClick={() => setOpen(!open)} data-testid="save-menu">
        <ChevronDown size={16} />
      </Button>
      {open && (
        <div className="absolute top-full right-0 z-30 mt-2 w-72 animate-rise rounded-xl border border-line bg-panel p-1.5 shadow-pop" role="menu">
          {DIAGRAM_FORMATS.map((format) => (
            <button
              key={format}
              type="button"
              role="menuitem"
              data-format={format}
              onClick={() => {
                setOpen(false);
                onSave(format);
              }}
              className="block w-full rounded-lg px-3 py-2 text-left hover:bg-panel2"
            >
              <span className="block text-sm font-medium">{t(`format.${format}`)}</span>
              <span className="block text-xs leading-snug text-muted">{t(`format.${format}Hint`)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }): ReactNode {
  return (
    <div className="rounded-xl border border-line bg-panel2 px-3 py-2.5">
      <div className="text-xl leading-tight font-semibold tabular-nums">{value}</div>
      <div className="text-xs leading-snug text-muted">{label}</div>
    </div>
  );
}

function ListBlock({ title, items }: { title: string; items: string[] }): ReactNode {
  const { t } = useTranslation();
  return (
    <div>
      <h3 className="mb-1.5 text-[13px] font-semibold">{title}</h3>
      {items.length === 0 ? (
        <p className="text-[13px] text-faint">{t('common.none')}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item, i) => (
            <li key={i} className="flex gap-2 text-[13px] leading-relaxed text-muted">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-line-strong" />
              {item}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ResultPage({ id }: { id: string }): ReactNode {
  const { t } = useTranslation();
  const settings = useSettings();
  const current = useSession((state) => state.current);
  const unsaved = useSession((state) => id in state.unsaved);
  const edits = useSession((state) => state.edits[id]);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<Error | null>(null);
  const [storing, setStoring] = useState(false);
  const [tab, setTab] = useState<Tab>('steps');
  const [selected, setSelected] = useState<string | null>(null);
  /** What the last correction added. */
  const [fresh, setFresh] = useState<string[]>([]);
  /** The version of the map shown while a correction waits for an answer, and the step to look at. */
  const [comparing, setComparing] = useState<'before' | 'after'>('after');
  const [shown, setShown] = useState<string | null>(null);
  const mapBox = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const analysis = current?.id === id ? current : null;

  useEffect(() => {
    let cancelled = false;
    setMissing(false);
    setSelected(null);
    setFresh([]);
    setTab('steps');
    if (useSession.getState().current?.id !== id) {
      findAnalysis(id).then(
        (loaded) => {
          if (cancelled) return;
          if (loaded) useSession.setState({ current: loaded });
          else setMissing(true);
        },
        (error: unknown) => {
          if (!cancelled) setFailure(error instanceof Error ? error : new Error(String(error)));
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [id]);

  const model = analysis?.model;
  const correction = useCorrection(id, model);
  const { proposal } = correction;
  const layout = useMemo(() => (model ? layoutProcess(model) : null), [model]);
  const validation = useMemo(() => (model ? validateModel(model) : null), [model]);
  const stats = useMemo(() => (model ? computeStats(model) : null), [model]);
  const dark = isDark(settings.theme);
  const theme = getTheme(settings.diagramStyle, dark);
  const proposed = useMemo(() => (proposal ? layoutProcess(proposal.model) : null), [proposal]);
  // What the correction does, on the map as it would be and as it is.
  const marks = useMemo(() => {
    if (!model || !proposal) return null;
    const list = proposal.differences;
    const changed = list.flatMap((item) => (item.kind === 'renamed' || item.kind === 'moved' || item.kind === 'duration' || item.kind === 'details' ? [item.node.id] : []));
    return {
      after: [...changed, ...list.flatMap((item) => (item.kind === 'added' ? [item.node.id] : [])), ...changedFlows(proposal.model, model)],
      before: [...changed, ...list.flatMap((item) => (item.kind === 'removed' ? [item.node.id] : [])), ...changedFlows(model, proposal.model)],
    };
  }, [model, proposal]);
  useEffect(() => {
    if (!proposal) return;
    setComparing('after');
    setSelected(null);
    setFresh([]);
    const first = proposal.differences.find((item) => item.kind === 'added') ?? proposal.differences.find((item) => 'node' in item && item.kind !== 'removed');
    setShown(first && 'node' in first ? first.node.id : (proposal.differences.flatMap((item) => ('path' in item ? [item.path.from.id] : []))[0] ?? null));
  }, [proposal]);
  const old = !proposal || comparing === 'before';
  const map = old ? model : proposal.model;
  const mapLayout = old ? layout : proposed;
  const svg = useMemo(() => {
    if (!map || !mapLayout) return '';
    const green = { color: dark ? '#4ade80' : '#15803d' };
    const red = { color: dark ? '#f87171' : '#c2271f' };
    const highlights = marks
      ? Object.fromEntries(marks[comparing].map((item) => [item, comparing === 'after' ? green : red]))
      : { ...(selected ? { [selected]: { color: dark ? '#818cf8' : '#4f46e5' } } : {}), ...Object.fromEntries(fresh.map((nodeId) => [nodeId, green])) };
    return renderSvg(map, mapLayout, { theme, interactive: true, highlights });
  }, [map, mapLayout, theme, selected, fresh, dark, marks, comparing]);

  const canUndo = (edits?.past.length ?? 0) > 0;
  const canRedo = (edits?.future.length ?? 0) > 0;
  const step = useCallback(
    (direction: 'undo' | 'redo'): void => {
      setFresh([]);
      void stepThroughEdits(id, direction);
    },
    [id],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      // In a field the keys undo what was typed, and a dialog covers the map.
      if ((event.target as Element).closest?.('input, textarea, select') || document.querySelector('[role=dialog]')) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      if (proposal) return;
      step(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [step, proposal]);

  const cutOff = analysis?.repairs.some((repair) => repair.code === 'answerCutOff');
  const corrections = analysis?.repairs.filter((repair) => repair.code !== 'answerCutOff') ?? [];

  // Shown by the error boundary, like a record that cannot be drawn.
  if (failure) throw failure;
  if (analysis && !model) throw new Error('The record has no process model.');
  if (missing) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <p className="text-muted">{t('result.notFound')}</p>
        <Button className="mt-4" onClick={() => navigate({ name: 'home' })} icon={<ArrowLeft size={16} />}>
          {t('result.allAnalyses')}
        </Button>
      </div>
    );
  }
  if (!analysis || !model || !layout || !map || !mapLayout || !validation || !stats) {
    return (
      <div className="flex justify-center py-24">
        <Spinner size={28} />
      </div>
    );
  }

  const save = async (format: DiagramFormat): Promise<void> => {
    setSaving(true);
    try {
      const file = await exportDiagram(format, model, layout, settings.diagramStyle);
      if (await saveFile(file.blob, file.fileName)) toast(t('result.saved', { name: file.fileName }));
    } catch (error) {
      toast(t('error.unknown', { message: error instanceof Error ? error.message : String(error) }), 'error');
    } finally {
      setSaving(false);
    }
  };

  const print = (): void => {
    // The words around the steps are in the language of the map.
    const words = translatorFor(model.language);
    printPage(storyPage(analysis.title, storyText(tellStory(model), model.language, words), words));
  };

  const storeAgain = async (): Promise<void> => {
    setStoring(true);
    const stored = await storeUnsaved(analysis.id);
    setStoring(false);
    if (stored) toast(t('result.stored'));
    else toast(t('result.storeFailed'), 'error');
  };

  const rename = (title: string): void => {
    setEditing(false);
    const clean = title.trim();
    if (clean && clean !== analysis.title) {
      void updateAnalysis(analysis.id, (latest) => ({ ...latest, title: clean, model: { ...latest.model, name: clean } }));
    }
  };

  const select = (nodeId: string | null): void => {
    setSelected(nodeId);
    if (nodeId) setTab('step');
  };
  const correct = async (change: (model: ProcessModel) => ProcessModel, done?: 'added' | 'removed' | 'accepted'): Promise<void> => {
    let result;
    try {
      result = await editMap(analysis.id, change);
    } catch {
      result = null;
    }
    if (!result) {
      if (done) toast(t('edit.failed'), 'error');
      return;
    }
    const known = new Set(result.before.nodes.map((node) => node.id));
    const added = result.after.nodes.filter((node) => !known.has(node.id));
    setFresh(added.map((node) => node.id));
    const next = added.find((node) => isActivity(node.type)) ?? added[0];
    if (done === 'added' && next) setSelected(next.id);
    if (done === 'removed') setSelected(null);
    const loose = new Set(strandedNodes(result.before).map((node) => node.id));
    const stranded = strandedNodes(result.after).find((node) => !loose.has(node.id) && node.name);
    if (stranded) toast(t('edit.strandedToast', { node: stranded.name }), 'error');
    else if (done) toast(t(done === 'accepted' ? 'correct.accepted' : done === 'added' ? 'edit.added' : 'edit.removed'));
  };
  const accept = (): void => {
    void correct(correction.accepted, 'accepted');
    correction.clear();
  };
  const ready = isConfigured(settings.ai);
  const selectedNode = model.nodes.find((node) => node.id === selected);
  const findings = validation.issues.length;
  const tabs: { id: Tab; label: string; badge?: ReactNode }[] = [
    { id: 'steps', label: t('result.tabSteps') },
    { id: 'overview', label: t('result.tabOverview') },
    {
      id: 'quality',
      label: t('result.tabQuality'),
      badge: <Badge tone={validation.counts.error > 0 ? 'bad' : validation.counts.warning > 0 ? 'warn' : 'ok'}>{validation.score}</Badge>,
    },
    { id: 'notes', label: t('result.tabNotes') },
    { id: 'step', label: t('result.tabStep') },
  ];

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-5 sm:px-6">
      <button type="button" onClick={() => navigate({ name: 'home' })} className="mb-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-fg">
        <ArrowLeft size={15} /> {t('result.allAnalyses')}
      </button>

      {cutOff && (
        <div className="mb-4" data-testid="cut-off">
          <Notice tone="warn" icon={<TriangleAlert size={16} className="text-warn" />}>
            {t('repair.answerCutOff')}
          </Notice>
        </div>
      )}

      {unsaved && (
        <div className="mb-4" data-testid="unsaved">
          <Notice tone="warn" icon={<TriangleAlert size={16} className="text-warn" />}>
            <div className="flex flex-wrap items-center gap-3">
              <span className="min-w-0 flex-1">{t('result.unsaved')}</span>
              <Button size="sm" busy={storing} onClick={() => void storeAgain()} data-testid="save-again">
                {t('result.storeAgain')}
              </Button>
            </div>
          </Notice>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 basis-full lg:flex-1 lg:basis-0">
          {editing ? (
            <input
              autoFocus
              defaultValue={analysis.title}
              onBlur={(event) => rename(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') rename(event.currentTarget.value);
                if (event.key === 'Escape') setEditing(false);
              }}
              className="w-full max-w-xl rounded-lg border border-accent bg-panel px-2 py-1 text-2xl font-semibold tracking-tight focus:outline-none"
            />
          ) : (
            <h1 className="group flex items-center gap-2 text-2xl font-semibold tracking-tight">
              <span className="min-w-0 wrap-anywhere" data-testid="analysis-title">
                {analysis.title}
              </span>
              <button type="button" aria-label={t('result.rename')} title={t('result.rename')} onClick={() => setEditing(true)} className="rounded-md p-1 text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:text-fg focus:opacity-100">
                <Pencil size={15} />
              </button>
              {analysis.sample && <Badge tone="accent">{t('home.sample')}</Badge>}
            </h1>
          )}
          <p className="mt-0.5 truncate text-[13px] text-muted">
            {formatDate(analysis.createdAt, settings.uiLanguage)}
            {analysis.aiModel && ` · ${t('result.mappedBy', { model: analysis.aiModel })}`}
          </p>
        </div>
        <Segmented<DiagramStyle>
          label={t('style.label')}
          value={settings.diagramStyle}
          onChange={(value) => settings.update({ diagramStyle: value })}
          options={DIAGRAM_STYLES.map((style) => ({ value: style, label: t(`style.${style}`) }))}
        />
        <Button onClick={print} icon={<Printer size={16} />} data-testid="print-steps">
          {t('story.print')}
        </Button>
        <SaveButton analysis={analysis} onSave={(format) => void save(format)} busy={saving} />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex flex-col gap-3 lg:h-[calc(100vh-250px)] lg:min-h-[480px]">
          <div ref={mapBox} className="h-[460px] scroll-mt-16 lg:h-auto lg:min-h-0 lg:flex-1">
            <DiagramViewer
              svg={svg}
              width={mapLayout.width}
              height={mapLayout.height}
              background={theme.background}
              onSelect={proposal ? undefined : select}
              reveal={mapLayout.nodes[(proposal ? shown : selected) ?? '']}
            >
              {proposal ? (
                <div className="absolute top-3 left-3 flex flex-wrap items-center gap-2">
                  <Segmented<'before' | 'after'>
                    label={t('correct.view')}
                    value={comparing}
                    onChange={setComparing}
                    options={[
                      { value: 'before', label: t('correct.showBefore') },
                      { value: 'after', label: t('correct.showAfter') },
                    ]}
                  />
                  <span className={cx('inline-flex h-9 items-center gap-2 rounded-[10px] px-3 text-[13px] font-medium', old ? 'bg-bad-soft text-bad' : 'bg-ok-soft text-ok')}>
                    <span className={cx('h-3 w-3 rounded border-2', old ? 'border-bad' : 'border-ok')} />
                    {t(old ? 'correct.legendBefore' : 'correct.legendAfter')}
                  </span>
                </div>
              ) : fresh.length > 0 ? (
                <span className="absolute top-3 left-3 inline-flex h-9 items-center gap-2 rounded-[10px] bg-ok-soft px-3 text-[13px] font-medium text-ok" data-testid="fresh">
                  <span className="h-3 w-3 rounded border-2 border-ok" />
                  {t('edit.fresh')}
                </span>
              ) : (
                !selected && (
                  <span className="pointer-events-none absolute bottom-3 left-3 inline-flex h-9 items-center gap-2 rounded-[10px] border border-line bg-panel px-3 text-[13px] text-muted shadow-card">
                    <Pencil size={14} />
                    {t('edit.clickHint')}
                  </span>
                )
              )}
              {!proposal && (canUndo || canRedo) && (
                <div className="absolute top-3 right-3 flex gap-0.5 rounded-xl border border-line bg-panel p-1 shadow-card">
                  <Button size="sm" variant="ghost" disabled={!canUndo} onClick={() => step('undo')} icon={<Undo2 size={15} />} data-testid="undo">
                    {t('edit.undo')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={!canRedo} onClick={() => step('redo')} icon={<Redo2 size={15} />} data-testid="redo">
                    {t('edit.redo')}
                  </Button>
                </div>
              )}
            </DiagramViewer>
          </div>
          <CorrectionBar
            correction={correction}
            onAnswered={() => {
              void correct(correction.accepted);
              correction.clear();
            }}
          />
        </div>

        <Card className="flex max-h-[calc(100vh-250px)] min-h-[320px] flex-col overflow-hidden lg:min-h-[480px]">
          {proposal ? (
            <ProposalPanel
              before={model}
              proposal={proposal}
              onShow={(nodeId, gone) => {
                setComparing(gone ? 'before' : 'after');
                setShown(nodeId);
                // On a phone the map is further up.
                mapBox.current?.scrollIntoView({ block: 'nearest' });
              }}
              onAccept={accept}
              onDiscard={correction.cancel}
            />
          ) : (
            <>
              <div className="flex overflow-x-auto border-b border-line px-1.5 pt-2" role="tablist">
                {tabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    data-tab={item.id}
                    onClick={() => setTab(item.id)}
                    className={cx(
                      '-mb-px inline-flex shrink-0 items-center gap-1.5 rounded-t-lg border-b-2 px-2 py-2 text-[13px] font-medium whitespace-nowrap',
                      tab === item.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg',
                    )}
                  >
                    {item.label}
                    {item.badge}
                  </button>
                ))}
              </div>

              {/* Another tab or step starts at its top. */}
              <div key={tab === 'step' ? `step ${selected}` : tab} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                {tab === 'steps' && (
                  <>
                    <StepList model={model} selected={selected} onSelect={setSelected} onCorrect={() => setTab('step')} />
                    <p className="text-xs text-faint">{t('story.hint')}</p>
                  </>
                )}

                {tab === 'overview' && (
                  <>
                    {model.summary && <p className="text-[13.5px] leading-relaxed text-muted">{model.summary}</p>}
                    <div className="grid grid-cols-2 gap-2">
                      <Stat label={t('result.statActivities')} value={stats.activities} />
                      <Stat label={t('result.statDecisions')} value={stats.decisions} />
                      <Stat label={t('result.statLanes')} value={stats.lanes} />
                      <Stat label={t('result.statHandoffs')} value={stats.handoffs} />
                      <Stat label={t('result.statSystems')} value={stats.systems.length} />
                      <Stat label={t('result.statLoops')} value={stats.loops} />
                      <Stat label={t('result.statExternals')} value={stats.externals} />
                      <Stat label={t('result.statIssues')} value={stats.stepsWithIssues} />
                    </div>
                    <ListBlock title={t('result.sources')} items={analysis.sources.map((source) => `${source.name} (${source.format})`)} />
                  </>
                )}

                {tab === 'quality' && (
                  <>
                    <div className="flex items-center gap-4 rounded-xl border border-line bg-panel2 px-4 py-3">
                      <div className={cx('text-4xl font-bold tabular-nums', validation.counts.error > 0 ? 'text-bad' : validation.score >= 85 ? 'text-ok' : 'text-warn')} data-testid="bpmn-score">
                        {validation.score}
                      </div>
                      <div>
                        <div className="text-sm font-semibold">{t('result.qualityScore')}</div>
                        <div className="text-xs text-muted">{t('result.qualityChecked', { count: validation.rulesChecked })}</div>
                      </div>
                    </div>
                    {findings === 0 ? (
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
                                onClick={() => setSelected(issue.nodeIds[0] ?? null)}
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
                    {corrections.length > 0 && <ListBlock title={t('result.repairsTitle')} items={corrections.map((repair) => repairText(t, repair))} />}
                  </>
                )}

                {tab === 'notes' && (
                  <>
                    {ready && model.openQuestions.length > 0 ? (
                      <div>
                        <h3 className="text-[13px] font-semibold">{t('result.openQuestions')}</h3>
                        <p className="mt-1 mb-2.5 text-[13px] leading-relaxed text-muted">{t('correct.questionsHint')}</p>
                        <ul className="space-y-2">
                          {model.openQuestions.map((question, i) => (
                            <li key={i} className={cx('flex items-center gap-3 rounded-xl border px-3 py-2.5', question === correction.question ? 'border-accent' : 'border-line')}>
                              <span className="min-w-0 flex-1 text-[13px] leading-relaxed">{question}</span>
                              <Button size="sm" onClick={() => correction.answer(question)} data-testid="reply">
                                {t('correct.reply')}
                              </Button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <ListBlock title={t('result.openQuestions')} items={model.openQuestions} />
                    )}
                    <ListBlock title={t('result.assumptions')} items={model.assumptions} />
                  </>
                )}

                {tab === 'step' && (selectedNode ? <StepPanel key={selectedNode.id} node={selectedNode} analysis={analysis} onCorrect={(change, done) => void correct(change, done)} /> : <p className="text-[13px] text-muted">{t('result.stepHint')}</p>)}
              </div>
            </>
          )}
        </Card>
      </div>

      <div className="mt-5">
        <ReportsPanel analysis={analysis} layout={layout} />
      </div>
    </div>
  );
}
