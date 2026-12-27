/**
 * What is different between two versions of a map, step by step and path by
 * path, so that somebody who does not read BPMN can check a correction before
 * accepting it.
 */
import { isGateway, type ProcessModel, type ProcessNode } from './types';

/** A path as people see it: from one step to the next, past the points where paths come together. */
export interface Path {
  from: ProcessNode;
  to: ProcessNode;
  label: string;
  /** The flows it is made of. */
  flows: string[];
}

export type Difference =
  /** Somebody who does work and was not on the map. */
  | { kind: 'laneAdded'; name: string }
  | { kind: 'laneRenamed'; name: string; before: string }
  /** A step, question or end that is new, with the paths into it and out of it. */
  | { kind: 'added'; node: ProcessNode; lane: string; from: Path[]; to: Path[] }
  | { kind: 'removed'; node: ProcessNode }
  | { kind: 'renamed'; node: ProcessNode; before: string }
  | { kind: 'moved'; node: ProcessNode; lane: string; before: string }
  | { kind: 'duration'; node: ProcessNode; before: string }
  /** Its description, systems or the like, when that is all that changed. */
  | { kind: 'details'; node: ProcessNode }
  | { kind: 'pathAdded'; path: Path }
  | { kind: 'pathRemoved'; path: Path }
  | { kind: 'answer'; path: Path; before: string }
  /** An assumption or an open question that is no longer one. */
  | { kind: 'settled'; note: string };

/** A gateway that only brings paths together says nothing a reader has to check. */
function joins(model: ProcessModel, node: ProcessNode): boolean {
  return isGateway(node.type) && !node.name && model.flows.filter((flow) => flow.from === node.id).length === 1;
}

function pathsOf(model: ProcessModel): Path[] {
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  const joint = new Set(model.nodes.filter((node) => joins(model, node)).map((node) => node.id));
  const paths: Path[] = [];
  for (const flow of model.flows) {
    if (joint.has(flow.from)) continue;
    const seen = new Set<string>();
    const flows = [flow.id];
    let target = flow.to;
    while (joint.has(target) && !seen.has(target)) {
      seen.add(target);
      const next = model.flows.find((other) => other.from === target)!;
      flows.push(next.id);
      target = next.to;
    }
    const from = byId.get(flow.from);
    const to = byId.get(target);
    if (from && to) paths.push({ from, to, label: flow.label, flows });
  }
  return paths;
}

const key = (path: Path): string => `${path.from.id}\u0000${path.to.id}`;

/** The labels between the same two steps: both answers of a question may lead to one. */
const labels = (paths: Path[]): Map<string, string> => {
  const all = new Map<string, string>();
  for (const path of paths) {
    const known = all.get(key(path));
    all.set(key(path), known === undefined ? path.label : [known, path.label].sort().join(' / '));
  }
  return all;
};

export function compareModels(before: ProcessModel, after: ProcessModel): Difference[] {
  const old = new Map(before.nodes.map((node) => [node.id, node]));
  const now = new Map(after.nodes.map((node) => [node.id, node]));
  const oldLanes = new Map(before.lanes.map((lane) => [lane.id, lane.name]));
  const newLanes = new Map(after.lanes.map((lane) => [lane.id, lane.name]));
  const oldPaths = pathsOf(before);
  const newPaths = pathsOf(after);
  const oldLabels = labels(oldPaths);
  const newLabels = labels(newPaths);
  const list: Difference[] = [];

  for (const lane of after.lanes) {
    const was = oldLanes.get(lane.id);
    if (was === undefined) list.push({ kind: 'laneAdded', name: lane.name });
    else if (was !== lane.name) list.push({ kind: 'laneRenamed', name: lane.name, before: was });
  }

  for (const node of after.nodes) {
    const was = old.get(node.id);
    if (!was) {
      if (!joins(after, node)) {
        list.push({
          kind: 'added',
          node,
          lane: newLanes.get(node.lane) ?? '',
          from: newPaths.filter((path) => path.to.id === node.id),
          to: newPaths.filter((path) => path.from.id === node.id),
        });
      }
      continue;
    }
    const listed = list.length;
    if (was.name !== node.name) list.push({ kind: 'renamed', node, before: was.name });
    if (was.lane !== node.lane) list.push({ kind: 'moved', node, lane: newLanes.get(node.lane) ?? '', before: oldLanes.get(was.lane) ?? '' });
    if (was.duration !== node.duration) list.push({ kind: 'duration', node, before: was.duration });
    const details = ({ id: _id, name: _name, lane: _lane, duration: _duration, ...rest }: ProcessNode): string => JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
    if (list.length === listed && details(was) !== details(node)) list.push({ kind: 'details', node });
  }

  // A path to or from a new step is told with the step.
  const told = new Set<string>();
  for (const path of newPaths) {
    if (!old.has(path.from.id) || !old.has(path.to.id) || told.has(key(path))) continue;
    told.add(key(path));
    const was = oldLabels.get(key(path));
    if (was === undefined) list.push({ kind: 'pathAdded', path });
    else if (was !== newLabels.get(key(path))) list.push({ kind: 'answer', path: { ...path, label: newLabels.get(key(path))! }, before: was });
  }

  for (const node of before.nodes) if (!now.has(node.id) && !joins(before, node)) list.push({ kind: 'removed', node });

  // A new step put into a path does not take the path away.
  const leadsOn = (from: string, to: string): boolean => {
    const queue = [from];
    const seen = new Set(queue);
    while (queue.length > 0) {
      const id = queue.pop()!;
      for (const path of newPaths) {
        if (path.from.id !== id) continue;
        if (path.to.id === to) return true;
        if (!old.has(path.to.id) && !seen.has(path.to.id)) {
          seen.add(path.to.id);
          queue.push(path.to.id);
        }
      }
    }
    return false;
  };
  for (const path of oldPaths) {
    if (!now.has(path.from.id) || !now.has(path.to.id) || newLabels.has(key(path)) || told.has(key(path))) continue;
    told.add(key(path));
    if (!leadsOn(path.from.id, path.to.id)) list.push({ kind: 'pathRemoved', path });
  }

  for (const notes of ['assumptions', 'openQuestions'] as const) {
    for (const note of before[notes]) if (!after[notes].includes(note)) list.push({ kind: 'settled', note });
  }
  return list;
}

/** The flows of `model` that lead somewhere else, or say something else, in `other`. */
export function changedFlows(model: ProcessModel, other: ProcessModel): string[] {
  const known = labels(pathsOf(other));
  const paths = pathsOf(model);
  const own = labels(paths);
  const same = (path: Path): boolean => known.get(key(path)) === own.get(key(path));
  const kept = new Set(paths.filter(same).flatMap((path) => path.flows));
  return [...new Set(paths.filter((path) => !same(path)).flatMap((path) => path.flows))].filter((id) => !kept.has(id));
}
