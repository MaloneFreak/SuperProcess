import { expect } from 'vitest';
import { tellStory, type StoryGoal, type StoryPath } from '../src/core/model/story';
import { isActivity, type ProcessModel } from '../src/core/model/types';

/** Everything that must hold for the story of any map. */
export function checkStory(model: ProcessModel): void {
  const story = tellStory(model);
  const paths: StoryPath[] = story.steps.flatMap((step) => step.notes.flatMap((note) => (note.kind === 'interrupt' ? [note.path] : 'paths' in note ? note.paths : [])));
  const goals: StoryGoal[] = [...paths.map((path) => path.goal), ...story.steps.flatMap((step) => step.notes.flatMap((note) => (note.kind === 'goal' ? [note.goal] : [])))];
  expect(story.steps.map((step) => step.number)).toEqual(story.steps.map((_, i) => i + 1));
  const mentioned = new Set([...story.steps.map((step) => step.id), ...paths.flatMap((path) => path.aside.map((step) => step.id))]);
  for (const node of model.nodes) if (isActivity(node.type)) expect(mentioned, node.id).toContain(node.id);
  for (const goal of goals) if ('step' in goal) expect(goal.step).toBeLessThanOrEqual(story.steps.length);
  // Only what the map leaves open is told as open.
  const loose = model.nodes.some((node) => node.type !== 'endEvent' && !model.flows.some((flow) => flow.from === node.id));
  if (!loose) expect(goals.filter((goal) => 'open' in goal)).toEqual([]);
}
