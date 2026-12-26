/** Keeps a page that cannot be drawn, such as a damaged analysis, from taking the whole app down. */
import { ArrowLeft, CircleAlert, RotateCcw } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { navigate, type Route } from '../../state/session';
import { Button, Card } from './ui';

function PageError({ route, error }: { route: Route; error: Error }): ReactNode {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-xl px-4 py-16" data-testid="page-error">
      <Card className="p-8 text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-bad-soft text-bad">
          <CircleAlert size={28} />
        </span>
        <h1 className="mt-4 text-xl font-semibold">{t(route.name === 'analysis' ? 'pageError.analysisTitle' : 'pageError.title')}</h1>
        <p className="mt-2 leading-relaxed text-muted">{t(route.name === 'analysis' ? 'pageError.analysisText' : 'pageError.text')}</p>
        <p className="mt-2 text-xs break-words text-faint">{error.message}</p>
        <div className="mt-6 flex justify-center">
          {route.name === 'home' ? (
            <Button variant="primary" onClick={() => location.reload()} icon={<RotateCcw size={16} />}>
              {t('pageError.reload')}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => navigate({ name: 'home' })} icon={<ArrowLeft size={16} />}>
              {t('result.allAnalyses')}
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}

/** Give it a `key` that changes with the page, so that leaving the page clears the error. */
export class ErrorBoundary extends Component<{ route: Route; children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render(): ReactNode {
    return this.state.error ? <PageError route={this.props.route} error={this.state.error} /> : this.props.children;
  }
}
