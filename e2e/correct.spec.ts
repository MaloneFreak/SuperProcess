import { expect, test, type Page } from '@playwright/test';
import { isCorrection, mockAnthropic, setUpWithClaude, setUpWithoutAi } from './helpers';

const nodes = (page: Page) => page.locator('[data-testid=diagram] svg .sp-node');
const step = (page: Page, id: string) => page.locator(`.sp-node[data-id="${id}"]`);

/** What an AI makes of "then it goes back to accounts payable". */
const REJECTED = {
  people: [{ name: 'Accounts payable', lane: 'ap' }],
  settled: ['What happens when an approver rejects an invoice was not discussed; no rejection path is modelled.'],
  path: '',
  lanes: [],
  nodes: [
    { id: 'g4', type: 'exclusiveGateway', name: 'Invoice approved?', lane: 'mgr' },
    { id: 't14', type: 'userTask', name: 'Correct invoice', lane: 'ap' },
  ],
  removeNodes: [],
  flows: [
    { from: 't5', to: 'g4', label: '' },
    { from: 'g4', to: 'g3', label: 'Yes' },
    { from: 'g4', to: 't14', label: 'No' },
    { from: 't14', to: 't3', label: '' },
  ],
  removeFlows: [{ from: 't5', to: 'g3' }],
};

async function openMap(page: Page): Promise<void> {
  await setUpWithClaude(page);
  await page.getByTestId('use-sample').click();
  await page.getByTestId('analyze').click();
  await expect(nodes(page)).toHaveCount(24, { timeout: 20_000 });
}

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
});

test('answers an open question, compares before and after, and accepts', async ({ page }) => {
  const seen = await mockAnthropic(page, { corrections: [REJECTED, REJECTED] });
  await openMap(page);
  await page.locator('[data-tab=pending]').click();
  await expect(page.getByTestId('reply')).toHaveCount(3);
  await page.getByTestId('reply').first().click();
  await expect(page.getByTestId('correct-label')).toContainText('rejects an invoice?');
  await expect(page.getByTestId('correct-text')).toBeFocused();
  await expect(page.getByTestId('correct-submit')).toBeDisabled();
  await page.getByTestId('correct-text').fill('It goes back to accounts payable to be corrected.');
  await page.getByTestId('correct-text').press('Enter');

  const proposal = page.getByTestId('proposal');
  await expect(proposal).toBeVisible();
  await expect(proposal.locator('[data-change=added]')).toHaveCount(2);
  await expect(proposal).toContainText('If “No”, goes to “Correct invoice”');
  const asked = seen.filter((request) => isCorrection(request.body));
  expect(asked).toHaveLength(1);
  expect(JSON.stringify(asked[0].body.messages)).toContain('It goes back to accounts payable');

  // The map shown is what it would become, and the old one is a click away.
  await expect(nodes(page)).toHaveCount(26);
  await expect(page.getByTestId('undo')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Before' }).click();
  await expect(nodes(page)).toHaveCount(24);
  await proposal.locator('[data-change=added]').last().click();
  await expect(step(page, 't14')).toBeInViewport();

  // On a phone the map is above the list, and comes into view.
  await page.setViewportSize({ width: 390, height: 800 });
  await proposal.locator('[data-change=added]').first().scrollIntoViewIfNeeded();
  await proposal.locator('[data-change=added]').first().click();
  await expect(step(page, 'g4')).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 800 });

  // Put aside, nothing has changed and the words are still there.
  await page.getByTestId('discard').click();
  await expect(nodes(page)).toHaveCount(24);
  await expect(page.getByTestId('correct-text')).toHaveValue('It goes back to accounts payable to be corrected.');
  await page.getByTestId('correct-submit').click();
  await page.getByTestId('accept').click();
  await expect(page.getByTestId('toast').last()).toContainText('Map corrected');
  await expect(nodes(page)).toHaveCount(26);
  await expect(page.getByTestId('reply')).toHaveCount(2);
  await expect(page.getByText('no rejection path is modelled')).toHaveCount(0);
  await expect(page.getByTestId('correct-text')).toHaveValue('');

  // It is a correction like any other: undone in one step, and stored.
  await page.getByTestId('undo').click();
  await expect(nodes(page)).toHaveCount(24);
  await expect(page.getByTestId('reply')).toHaveCount(3);
  await page.getByTestId('redo').click();
  // What is on screen has been stored.
  await expect(nodes(page)).toHaveCount(26);
  await page.reload();
  await expect(nodes(page)).toHaveCount(26);
});

test('says when nothing would change, when the AI fails, and can be stopped', async ({ page }) => {
  await mockAnthropic(page, { corrections: [{}, {}, 401, REJECTED], delay: 700 });
  await openMap(page);
  const write = async (text: string): Promise<void> => {
    await page.getByTestId('correct-text').fill(text);
    await page.getByTestId('correct-submit').click();
  };
  await write('What a nice day');
  await expect(page.getByTestId('correct-unchanged')).toBeVisible();
  await expect(page.getByTestId('drop-question')).toHaveCount(0);

  // A question that is settled can leave the list without changing the map.
  await page.locator('[data-tab=pending]').click();
  await page.getByTestId('reply').nth(1).click();
  await write('Nobody, it waits.');
  await page.getByTestId('drop-question').click();
  await expect(page.getByTestId('reply')).toHaveCount(2);
  await expect(nodes(page)).toHaveCount(24);

  await write('The manager may say no.');
  await expect(page.getByTestId('correct-failed')).toContainText('API key');
  await expect(page.getByTestId('correct-text')).toHaveValue('The manager may say no.');

  await page.getByTestId('correct-submit').click();
  await page.getByTestId('correct-cancel').click();
  await expect(page.getByTestId('correct-submit')).toBeEnabled();
  await page.waitForTimeout(1_000);
  await expect(page.getByTestId('proposal')).toHaveCount(0);
});

test('leads to the AI settings when none is connected', async ({ page }) => {
  await setUpWithoutAi(page);
  await page.getByTestId('open-sample').click();
  await expect(page.getByTestId('correct-text')).toHaveCount(0);
  await page.locator('[data-tab=pending]').click();
  await expect(page.getByTestId('reply')).toHaveCount(0);
  // On a phone the page stays as wide as the screen.
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByTestId('correct-connect').click();
  await expect(page).toHaveURL(/settings/);
});
