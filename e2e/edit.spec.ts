import { expect, test, type Page } from '@playwright/test';
import { download, mockAnthropic, setUpWithClaude, setUpWithoutAi, usePlainDownloads } from './helpers';

const nodes = (page: Page) => page.locator('[data-testid=diagram] svg .sp-node');
const step = (page: Page, id: string) => page.locator(`.sp-node[data-id="${id}"]`);

test.beforeEach(async ({ context, page }) => {
  await usePlainDownloads(context);
  page.on('pageerror', (error) => {
    throw error;
  });
});

test('corrects a step, adds the rule that was missing, and undoes it', async ({ page }) => {
  await setUpWithoutAi(page);
  await page.getByTestId('open-sample').click();
  await expect(nodes(page)).toHaveCount(24);
  await expect(page.getByTestId('undo')).toHaveCount(0);

  // The amount was heard wrong.
  await step(page, 'g3').click();
  await page.getByTestId('step-name').fill('Amount above 5,000?');
  await page.getByTestId('step-name').press('Enter');
  await expect(step(page, 'g3')).toContainText('5,000');

  // A field left empty goes back to what it said.
  await step(page, 't5').click();
  await page.getByTestId('step-name').fill('');
  await page.getByTestId('step-name').blur();
  await expect(page.getByTestId('step-name')).toHaveValue('Approve invoice');

  // What happens when the manager says no was never discussed.
  const frame = page.getByTestId('diagram').locator('..');
  const before = (await step(page, 't5').boundingBox())!;
  await page.getByTestId('add-question').click();
  await expect(page.getByTestId('add-submit')).toBeDisabled();
  await page.getByTestId('question-name').fill('Invoice approved?');
  await page.getByTestId('no-goal').selectOption({ label: 'New step…' });
  await page.getByTestId('no-name').fill('Correct invoice');
  await page.getByTestId('no-who').selectOption({ label: 'Accounts payable' });
  await page.getByTestId('no-then').selectOption({ label: 'Match invoice, PO and receipt' });
  await page.getByTestId('add-submit').click();
  await expect(nodes(page)).toHaveCount(26);
  await expect(page.getByTestId('fresh')).toBeVisible();
  // The new step is selected and in view, and the map did not jump back to its start.
  await expect(page.getByTestId('step-name')).toHaveValue('Correct invoice');
  await expect(page.getByTestId('undo')).toBeInViewport();
  const box = (await frame.boundingBox())!;
  const added = (await page.locator('.sp-node', { hasText: 'Correct invoice' }).boundingBox())!;
  expect(added.x).toBeGreaterThanOrEqual(box.x);
  expect(added.x + added.width).toBeLessThanOrEqual(box.x + box.width);
  expect(Math.abs((await step(page, 't5').boundingBox())!.x - before.x)).toBeLessThan(box.width);

  await page.getByTestId('undo').click();
  await expect(nodes(page)).toHaveCount(24);
  await expect(step(page, 'g3')).toContainText('5,000');
  await page.keyboard.press('Control+z');
  await expect(step(page, 'g3')).toContainText('10,000');
  await expect(page.getByTestId('undo')).toBeDisabled();
  await page.getByTestId('redo').click();
  await page.getByTestId('redo').click();
  await expect(nodes(page)).toHaveCount(26);

  // The correction is stored, and is in the files.
  await page.reload();
  await expect(nodes(page)).toHaveCount(26);
  await page.getByTestId('save-menu').click();
  const file = await download(page, () => page.locator('[role=menuitem][data-format=bpmn]').click());
  expect(file.bytes.toString('utf8')).toContain('Correct invoice');
});

test('adds somebody new, deletes a step and a question, and leaves nothing hanging', async ({ page }) => {
  await setUpWithoutAi(page);
  await page.getByTestId('open-sample').click();
  await step(page, 't5').click();
  await page.getByTestId('step-who').selectOption({ label: 'Another person or area…' });
  await page.getByTestId('new-lane').fill('Board');
  await page.getByTestId('new-lane').press('Enter');
  await expect(page.locator('[data-testid=diagram] svg')).toContainText('Board');
  await expect(page.getByTestId('step-who').locator('option:checked')).toHaveText('Board');

  await page.getByTestId('remove-step').click();
  await expect(nodes(page)).toHaveCount(23);

  await step(page, 'g2').click();
  await page.getByTestId('remove-step').click();
  await page.getByTestId('keep-path').getByRole('button', { name: /^Yes:/ }).click();
  await expect(step(page, 't4')).toHaveCount(0);
  await page.locator('[data-tab=pending]').click();
  await page.getByTestId('bpmn-check').locator('summary').click();
  await expect(page.getByTestId('bpmn-score')).toHaveText('99');

  // A path led past a step leaves the step to be connected again, and says so.
  await step(page, 't1').click();
  await page.getByTestId('goes-to').selectOption({ label: 'Match invoice, PO and receipt' });
  await expect(page.getByTestId('toast').last()).toContainText('Nothing leads to');

  // It is also on the list of what is still missing, which leads to the step.
  await page.locator('[data-tab=pending]').click();
  const point = page.getByTestId('pending-point').first();
  await expect(point).toContainText('Nothing leads to “PO number on invoice?');
  await point.getByTestId('settle').click();
  await expect(page.getByTestId('step-name')).toBeVisible();
});

test('says which reports were written before a correction', async ({ page }) => {
  await mockAnthropic(page);
  await setUpWithClaude(page);
  await page.getByTestId('use-sample').click();
  await page.getByTestId('analyze').click();
  await expect(nodes(page)).toHaveCount(24, { timeout: 20_000 });
  await page.locator('[data-focus]').first().click();
  await page.getByTestId('generate-reports').click();
  await expect(page.getByTestId('report-row')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('report-outdated')).toHaveCount(0);

  await step(page, 't3').click();
  await page.getByTestId('step-duration').fill('1 hour');
  await page.getByTestId('step-duration').press('Enter');
  await expect(page.getByTestId('report-outdated')).toBeVisible();
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('report-outdated')).toHaveCount(0);
});
