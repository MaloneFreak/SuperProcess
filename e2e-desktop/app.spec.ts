import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { MODEL } from '../e2e/helpers';
import { startFakeOllama } from './fakeOllama';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACKAGED = process.env.SUPERPROCESS_DESKTOP_APP;

let profile: string;
let running: ElectronApplication | null = null;
let problems: string[];

/** Opens the app on this test's own profile, so the user's data is never touched. */
async function launch(...extra: string[]): Promise<{ app: ElectronApplication; page: Page }> {
  const args = [`--user-data-dir=${profile}`, '--lang=en-US', ...extra];
  const app = await electron.launch(PACKAGED ? { executablePath: PACKAGED, args } : { args: [ROOT, ...args] });
  running = app;
  const page = await app.firstWindow();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // The setup looks for Ollama at its usual address first, where nothing may answer.
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
  return { app, page };
}

async function quit(): Promise<void> {
  const app = running;
  running = null;
  await app?.close();
}

/**
 * The native "Save as" window cannot be automated. The page falls back to a
 * plain download, which the main process writes to a known file.
 */
async function saveWithoutDialog(app: ElectronApplication, page: Page, path: string, trigger: () => Promise<void>): Promise<Buffer> {
  await page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  const saved = app.evaluate(
    ({ session }, target) =>
      new Promise<string>((resolve) => {
        session.defaultSession.once('will-download', (_event, item) => {
          item.setSavePath(target);
          item.once('done', (_done, state) => resolve(state));
        });
      }),
    path,
  );
  // Once a later call returns, the listener above is in place.
  await app.evaluate(() => undefined);
  await trigger();
  expect(await saved).toBe('completed');
  return readFileSync(path);
}

test.beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'superprocess-desktop-'));
  problems = [];
  if (!PACKAGED) expect(existsSync(join(ROOT, 'dist/index.html')), 'run `npm run build` first').toBe(true);
});

test.afterEach(async () => {
  await quit();
  // Windows releases the profile's files a moment after the app exits.
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  expect(problems, 'no errors in the window console').toEqual([]);
});

test('opens a visible, isolated window and shows the sample process', async () => {
  const { app, page } = await launch();
  await page.getByTestId('setup-next').click();
  expect(page.url()).toMatch(/^app:\/\/superprocess\//);
  expect(await page.title()).toContain('SuperProcess');
  expect(await app.evaluate(({ app: main }) => main.isPackaged)).toBe(!!PACKAGED);
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.isVisible())))
    .toEqual([true]);
  // The page is an ordinary web page: it has no way into Node.js.
  expect(await page.evaluate(() => [typeof (globalThis as Record<string, unknown>).require, typeof (globalThis as Record<string, unknown>).process])).toEqual(['undefined', 'undefined']);

  await page.getByTestId('setup-skip').click();
  await page.getByTestId('setup-start').click();
  await page.getByTestId('open-sample').click();
  // The sample is stored before it is shown, and a new profile's first writes can be slow.
  await expect(page.getByTestId('analysis-title')).toHaveText('Supplier invoice payment', { timeout: 20_000 });
  await expect(page.locator('[data-testid=diagram] svg .sp-node')).toHaveCount(24);
});

test('maps a process with a local AI, saves it and keeps it after a restart', async () => {
  const ollama = await startFakeOllama(MODEL);
  try {
    const { app, page } = await launch();
    await page.getByTestId('setup-next').click();
    await page.getByTestId('ai-other').click();
    await page.getByRole('button', { name: /Local AI/ }).click();
    await page.getByRole('textbox').first().fill(ollama.url);
    await expect(page.getByText('Ollama 0.12.6 is running.')).toBeVisible();
    await page.getByRole('button', { name: 'Test connection' }).click();
    await expect(page.getByTestId('ai-test-ok')).toContainText('qwen3:8b');
    await page.getByTestId('setup-next').click();
    await page.getByTestId('setup-start').click();

    await page.getByTestId('file-input').setInputFiles({
      name: 'invoices.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Ana: the clerk checks the invoice, then the manager approves it.'),
    });
    await expect(page.getByTestId('file-list')).toContainText('invoices.txt');
    await page.getByTestId('analyze').click();
    await expect(page.getByTestId('analysis-title')).toHaveText('Supplier invoice payment', { timeout: 20_000 });
    await expect(page.locator('[data-testid=diagram] svg .sp-node')).toHaveCount(24);

    // The server refuses preflights and sends no CORS headers; the shell made up for it.
    expect(ollama.requests).toContain('OPTIONS /api/chat');
    expect(ollama.chats[0].model).toBe('qwen3:8b');
    expect(ollama.chats[0].messages[1].content).toContain('the clerk checks the invoice');

    const file = await saveWithoutDialog(app, page, join(profile, 'saved.vsdx'), () => page.getByTestId('save-diagram').click());
    expect(Object.keys(unzipSync(new Uint8Array(file)))).toContain('visio/pages/page1.xml');
  } finally {
    await ollama.close();
  }

  await quit();
  const { page } = await launch();
  await expect(page.getByTestId('history')).toContainText('24 steps');
  await page.getByTestId('history').getByText('Supplier invoice payment').click();
  await expect(page.locator('[data-testid=diagram] svg .sp-node')).toHaveCount(24);
});

test('opens links in the system browser, not in the app', async () => {
  const { app, page } = await launch();
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { opened: string[] }).opened = opened;
    shell.openExternal = async (url) => {
      opened.push(url);
    };
  });
  await page.getByTestId('setup-next').click();
  await page.getByTestId('free-ai-understood').check();
  await page.getByTestId('free-ai-continue').click();
  await page.getByRole('link', { name: 'Open Google’s page' }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(['https://aistudio.google.com/apikey']);
  expect(app.windows()).toHaveLength(1);
  expect(page.url()).toMatch(/^app:\/\/superprocess\//);
});

test('contacts no server on the internet by itself', async () => {
  const log = join(profile, 'network.json');
  const ollama = await startFakeOllama(MODEL);
  try {
    const { page } = await launch(`--log-net-log=${log}`);
    await expect(page.getByTestId('setup-next')).toBeVisible();
    // A request that is sure to be made shows that the log works.
    await page.evaluate((url) => fetch(url).then((response) => response.text()), `${ollama.url}/api/version`);
    // Chromium's own requests, such as its dictionary download, start with the app.
    await page.waitForTimeout(3000);
    await quit();
  } finally {
    await ollama.close();
  }

  const urls = [...readFileSync(log, 'utf8').matchAll(/"url":"((?:https?|wss?):[^"]+)"/g)].map(([, url]) => url);
  expect(urls).toContain(`${ollama.url}/api/version`);
  expect(urls.filter((url) => !['localhost', '127.0.0.1'].includes(new URL(url).hostname))).toEqual([]);
});
