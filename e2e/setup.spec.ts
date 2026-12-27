import { expect, test, type Page } from '@playwright/test';
import { MODEL, setUpWithoutAi } from './helpers';

const HEADERS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

/** Stands in for Gemini: it knows one key, and maps the process with the fixture model. */
async function mockGemini(page: Page): Promise<{ models: string[] }> {
  const asked = { models: [] as string[] };
  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HEADERS });
    // Google answers a key it does not know with a 404 that names no key.
    if (request.headers().authorization !== 'Bearer good-key') return route.fulfill({ status: 404, headers: HEADERS, body: '[{"error":{"code":404,"message":"Not found"}}]' });
    if (request.url().endsWith('/models')) {
      const ids = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
      return route.fulfill({ status: 200, headers: HEADERS, contentType: 'application/json', body: JSON.stringify({ data: ids.map((id) => ({ id: `models/${id}` })) }) });
    }
    const body = JSON.parse(request.postData() ?? '{}') as { model: string; messages: { content: string }[] };
    asked.models.push(body.model);
    let content = MODEL;
    if (body.messages[0].content.startsWith('You check a process model')) content = '{"rules":[]}';
    if (body.messages[0].content.startsWith('You check the order of steps')) content = '{"approvals":[]}';
    const chunk = { model: body.model, choices: [{ delta: { content }, finish_reason: 'stop' }] };
    return route.fulfill({ status: 200, headers: { ...HEADERS, 'content-type': 'text/event-stream' }, body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n` });
  });
  return asked;
}

test('connects the free AI by pasting a key, and maps the sample meeting', async ({ page }) => {
  const asked = await mockGemini(page);
  await page.goto('/');
  await page.getByTestId('setup-next').click();

  // What happens to the meeting comes before anything else.
  await expect(page.getByTestId('free-ai-notice')).toContainText('improve its products');
  await expect(page.getByTestId('free-ai-continue')).toBeDisabled();
  await page.getByTestId('free-ai-understood').check();
  await page.getByTestId('free-ai-continue').click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Paste the key here' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Google’s page' })).toHaveAttribute('href', 'https://aistudio.google.com/apikey');

  await page.getByTestId('gemini-key').fill('half-a-key');
  await expect(page.getByTestId('gemini-error')).toContainText('did not accept this key');
  await expect(page.getByTestId('gemini-continue')).toBeDisabled();
  await page.getByTestId('gemini-key').fill(' good-key ');
  await expect(page.getByTestId('gemini-connected')).toBeVisible();
  await page.getByTestId('gemini-continue').click();

  await page.getByTestId('setup-sample').click();
  await expect(page.getByTestId('analysis-title')).toHaveText('Supplier invoice payment', { timeout: 20_000 });
  expect(new Set(asked.models)).toEqual(new Set(['gemini-3.5-flash-lite']));
});

test('confidential meetings lead to paid Gemini or a local AI', async ({ page }) => {
  await page.route('http://localhost:11434/**', (route) => route.fulfill({ status: 404, headers: HEADERS }));
  await page.goto('/');
  await page.getByTestId('setup-next').click();
  await page.getByTestId('ai-protected').click();
  await page.getByTestId('protected-paid').click();
  await expect(page.getByRole('link', { name: 'Open your Google projects' })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByTestId('protected-local').click();
  await expect(page.getByRole('button', { name: /Local AI/ })).toHaveAttribute('aria-pressed', 'true');
});

test('someone who skipped the AI is guided to it from the start screen', async ({ page }) => {
  await mockGemini(page);
  await setUpWithoutAi(page);
  await page.getByTestId('connect-ai').click();
  await page.getByTestId('free-ai-understood').check();
  await page.getByTestId('free-ai-continue').click();
  await page.getByTestId('gemini-key').fill('good-key');
  await page.getByTestId('gemini-continue').click();
  await page.getByTestId('setup-start').click();
  await expect(page.getByTestId('dropzone')).toBeVisible();
  await expect(page.getByTestId('demo-banner')).toHaveCount(0);
});

test.describe('in Europe', () => {
  test.use({ timezoneId: 'Europe/Madrid' });
  test('says that Google only allows the paid tier', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('setup-next').click();
    await expect(page.getByTestId('free-ai-notice')).toContainText('only allow the paid tier');
  });
});
