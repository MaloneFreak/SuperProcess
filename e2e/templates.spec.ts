import { expect, test } from '@playwright/test';
import { mockAnthropic, setUpWithClaude, setUpWithoutAi } from './helpers';

test('makes a map from a ready-made process without an AI', async ({ page }) => {
  await setUpWithoutAi(page);
  await expect(page.locator('[data-template]')).toHaveCount(6);
  await page.locator('[data-template=purchasing]').click();

  // What the answers change shows at once.
  const steps = page.getByTestId('step-list');
  await expect(steps).toContainText('Amount above 5,000?');
  await page.getByTestId('amount').fill('800');
  await expect(steps).toContainText('Amount above 800?');
  await page.locator('[data-question=approver]').getByText('The owner', { exact: true }).click();
  await expect(steps).not.toContainText('Amount above');
  await expect(steps).toContainText('Owner: review the purchase');
  await expect(page.getByTestId('amount')).toHaveCount(0);
  await page.locator('[data-question=quotes]').getByText('No, just one').click();
  await expect(steps).toContainText('Purchasing: ask for the quote');

  await page.getByTestId('open-template').click();
  await expect(page.getByTestId('analysis-title')).toHaveText('Purchasing');
  await expect(page.locator('.sp-node').filter({ hasText: 'Ask for the quote' })).toHaveCount(1);
  await expect(page.locator('.sp-band-name').filter({ hasText: 'Area manager' })).toHaveCount(0);

  // A step in the list is found on the map, and corrected from there.
  await steps.locator('[data-step=pay]').click();
  await expect(steps.locator('[data-step=pay]')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('correct-step').click();
  await page.getByTestId('step-name').fill('Pay by bank transfer');
  await page.getByTestId('step-name').press('Enter');
  await page.locator('[data-tab=steps]').click();
  await expect(steps).toContainText('Finance: pay by bank transfer');

  await page.reload();
  await expect(steps).toContainText('Finance: pay by bank transfer');
  await page.getByRole('button', { name: 'All analyses' }).click();
  await expect(page.getByTestId('history')).toContainText('Purchasing');
});

test('prints the steps on a page of their own', async ({ page }) => {
  await page.addInitScript(() => {
    // Every frame starts with this script; the dialog itself cannot be automated.
    window.print = () => {
      (window.top as unknown as { printed: string }).printed = document.body.innerText;
    };
  });
  await setUpWithoutAi(page);
  await page.getByTestId('open-sample').click();
  await page.getByTestId('print-steps').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed?: string }).printed ?? '')).toContain('Treasury: generate payment file');
  const printed = await page.evaluate(() => (window as unknown as { printed: string }).printed);
  expect(printed).toContain('Supplier invoice payment');
  expect(printed).toContain('Starts when: Invoice received.');
  expect(printed).not.toContain('Print the steps');
});

test('tells the AI that a report is about a template', async ({ page }) => {
  const requests = await mockAnthropic(page);
  await setUpWithClaude(page);
  await page.locator('[data-template=sales]').click();
  await page.getByTestId('open-template').click();
  await page.getByTestId('focus-picker').click();
  await page.locator('[data-focus=cost]').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('generate-reports').click();
  await expect(page.getByTestId('report-row')).toHaveCount(1, { timeout: 30_000 });
  const context = requests[0].body.messages[0].content[0].text;
  expect(context).toContain('started from a ready-made template');
  expect(context).toContain('- When does the customer pay? Before the delivery');
});

test('opens a page at its top on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await setUpWithoutAi(page);
  await page.getByTestId('open-sample').click();
  await expect(page.getByTestId('analysis-title')).toBeInViewport();
  await expect(page.getByTestId('analysis-title')).toHaveText('Supplier invoice payment');
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('an unknown template leads back to the start screen', async ({ page }) => {
  await setUpWithoutAi(page);
  await page.goto('/#/template/nothing');
  await expect(page.getByTestId('dropzone')).toBeVisible();
});
