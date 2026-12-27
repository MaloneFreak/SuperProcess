/** Finished work is kept when the browser, the page or a stored record fails. */
import { expect, test, type Page } from '@playwright/test';
import { MODEL, isCheck, mockAnthropic, setUpWithClaude, setUpWithoutAi } from './helpers';

async function analyzeSample(page: Page): Promise<void> {
  await page.getByTestId('use-sample').click();
  await page.getByTestId('analyze').click();
}

test('an analysis the browser cannot store is shown and can be stored later', async ({ page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if ((window as unknown as { diskFull?: boolean }).diskFull) throw new DOMException('Disk full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  const requests = await mockAnthropic(page);
  await setUpWithClaude(page);
  await page.evaluate(() => Object.assign(window, { diskFull: true }));
  await analyzeSample(page);
  await expect(page.getByTestId('analysis-title')).toHaveText('Supplier invoice payment', { timeout: 20_000 });

  // It stays in the history list, and survives looking at other screens.
  await page.getByRole('button', { name: 'All analyses' }).click();
  await expect(page.getByTestId('history')).toContainText('Not saved');
  await page.getByTestId('history').getByText('Supplier invoice payment').click();

  await page.getByTestId('save-again').click();
  await expect(page.getByTestId('toast')).toContainText('still');
  await page.evaluate(() => Object.assign(window, { diskFull: false }));
  await page.getByTestId('save-again').click();
  await expect(page.getByTestId('unsaved')).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId('analysis-title')).toHaveText('Supplier invoice payment');
  // Storing it again did not ask the AI again.
  expect(requests.filter((r) => !isCheck(r.body))).toHaveLength(1);
});

test('reloading while reports are written warns first and keeps the requests', async ({ page }) => {
  const options = { delay: 300 };
  await mockAnthropic(page, options);
  await setUpWithClaude(page);
  await analyzeSample(page);
  await expect(page.getByTestId('analysis-title')).toBeVisible({ timeout: 20_000 });

  const warnings: string[] = [];
  page.on('dialog', (dialog) => {
    warnings.push(dialog.type());
    void dialog.accept();
  });
  options.delay = 60_000;
  await page.getByTestId('focus-picker').click();
  for (const focus of ['cost', 'audit']) await page.locator(`[data-focus=${focus}]`).click();
  await page.keyboard.press('Escape');
  await page.getByTestId('generate-reports').click();
  await expect(page.getByTestId('report-job')).toHaveCount(2);

  await page.reload();
  expect(warnings).toEqual(['beforeunload']);
  await expect(page.getByTestId('report-job')).toHaveCount(2);
  await expect(page.getByTestId('report-job').first()).toContainText('interrupted');

  options.delay = 0;
  for (const left of [1, 0]) {
    await page.getByTestId('report-job').first().getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('report-job')).toHaveCount(left);
  }
  await expect(page.getByTestId('report-row')).toHaveCount(2);

  // With nothing pending, leaving is silent.
  await page.reload();
  await expect(page.getByTestId('report-row')).toHaveCount(2);
  expect(warnings).toHaveLength(1);
});

test('a second analysis cannot start while one is running', async ({ page }) => {
  const requests = await mockAnthropic(page, { delay: 60_000 });
  await setUpWithClaude(page);
  await analyzeSample(page);
  await expect(page.getByTestId('work-stages')).toBeVisible();
  await page.getByRole('button', { name: 'Home' }).click();
  await page.getByTestId('use-sample').click();
  await expect(page.getByTestId('analyze')).toBeDisabled();

  await page.getByTestId('show-progress').click();
  await page.getByTestId('cancel-analysis').click();
  await page.getByTestId('use-sample').click();
  await expect(page.getByTestId('analyze')).toBeEnabled();
  expect(requests).toHaveLength(1);
});

for (const [damage, record] of [
  ['a broken model', { id: 'sample-en', title: 'Damaged', model: {} }],
  ['no model', { id: 'sample-en', title: 'Damaged' }],
] as const) {
  test(`a record with ${damage} does not take the app down`, async ({ page }) => {
    await setUpWithoutAi(page);
    await page.getByTestId('open-sample').click();
    await expect(page.getByTestId('analysis-title')).toBeVisible();
    await page.evaluate(async (damaged) => {
      const open = indexedDB.open('superprocess');
      const db = await new Promise<IDBDatabase>((resolve) => (open.onsuccess = () => resolve(open.result)));
      const write = db.transaction('analyses', 'readwrite');
      write.objectStore('analyses').put(damaged, 'sample-en');
      await new Promise((resolve) => (write.oncomplete = resolve));
      db.close();
    }, record);
    await page.reload();
    await expect(page.getByTestId('open-settings')).toBeVisible();
    await expect(page.getByTestId('page-error')).toBeVisible();

    // The rest of the app works, and the damaged record can be deleted.
    await page.getByRole('button', { name: 'All analyses' }).click();
    page.on('dialog', (dialog) => void dialog.accept());
    await page.getByTestId('history').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('history')).toHaveCount(0);
    await page.getByTestId('open-sample').click();
    await expect(page.getByTestId('analysis-title')).toBeVisible();
  });
}

test('an analysis that failed goes on from where it stopped, also after a reload', async ({ page }) => {
  // A local AI that takes the notes of a long meeting and fails to make the map of them, once.
  let failures = 1;
  const asked = { notes: 0, maps: 0 };
  await page.route('http://localhost:11434/**', async (route) => {
    const url = route.request().url();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    const answer = (body: object, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.endsWith('/api/version')) return answer({ version: '0.12.6' });
    if (url.endsWith('/api/tags')) return answer({ models: [{ name: 'gemma3:4b', size: 3_300_000_000 }] });
    const { format, messages } = JSON.parse(route.request().postData() ?? '{}') as { format?: object; messages: { content: string }[] };
    const isMap = messages[0].content.startsWith('You are a senior business process analyst');
    if (!format) asked.notes++;
    else if (isMap) asked.maps++;
    if (isMap && failures-- > 0) return answer({ error: 'out of memory' }, 400);
    return answer({ model: 'gemma3:4b', message: { content: format ? MODEL : 'Ana checks the order.' }, done: true, done_reason: 'stop' });
  });
  await page.goto('/');
  await page.getByTestId('setup-next').click();
  await page.getByTestId('ai-other').click();
  await page.getByRole('button', { name: /Local AI/ }).click();
  await expect(page.getByText('gemma3:4b', { exact: true }).first()).toBeVisible();
  await page.getByTestId('setup-next').click();
  await page.getByTestId('setup-start').click();

  const analyzeMeeting = async (): Promise<void> => {
    const text = Array.from({ length: 900 }, (_, i) => `Ana: line ${i}, we check the invoice against the order and file it.`).join('\n');
    await page.getByTestId('file-input').setInputFiles([{ name: 'meeting.txt', mimeType: 'text/plain', buffer: Buffer.from(text) }]);
    await page.getByTestId('analyze').click();
  };
  await analyzeMeeting();
  await expect(page.getByTestId('work-error')).toContainText('out of memory');
  await expect(page.getByTestId('work-resumes')).toContainText('goes on from where it stopped');
  const { notes } = asked;
  expect(notes).toBeGreaterThan(1);

  await page.goto('/');
  await page.reload();
  await analyzeMeeting();
  await expect(page.getByTestId('analysis-title')).toHaveText('Supplier invoice payment', { timeout: 20_000 });
  expect(asked).toEqual({ notes, maps: 2 });
});
