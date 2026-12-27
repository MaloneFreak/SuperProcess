/**
 * Changes to a model, as an AI writes them: only what is new, different or
 * gone. A small context window has no room to write a whole model again.
 */
import { strandedNodes, withoutStrayAnswers } from './edit';
import { normalizeModel } from './normalize';
import { isActivity, isGateway } from './types';
import type { Flow, NodeType, ProcessModel } from './types';

type Entry = Record<string, unknown>;

function entries(value: unknown): Entry[] {
  return Array.isArray(value) ? value.filter((entry): entry is Entry => typeof entry === 'object' && entry !== null && !Array.isArray(entry)) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

const pair = (from: unknown, to: unknown): string => `${text(from).toLowerCase()}\u0000${text(to).toLowerCase()}`;

/**
 * The model with `changes` made to it, in the raw shape `normalizeModel` takes
 * and still has to check. Nodes with a known id are updated field by field, so
 * what the answer leaves out is kept.
 */
export function applyChanges(model: ProcessModel, changes: unknown): Entry {
  const given = (typeof changes === 'object' && changes !== null ? changes : {}) as Entry;
  const removed = new Set((Array.isArray(given.removeNodes) ? given.removeNodes : []).map((id) => text(id).toLowerCase()));

  const nodes = new Map<string, Entry>(model.nodes.map((node) => [node.id.toLowerCase(), { ...node }]));
  const added = new Set<string>();
  // Now and then a node ends up in the list of flows, next to the flow that leads to it.
  const strayed = entries(given.flows).filter((entry) => text(entry.id) && text(entry.type) && !text(entry.to));
  for (const entry of [...entries(given.nodes), ...strayed]) {
    const id = text(entry.id).toLowerCase();
    if (!id) continue;
    const known = nodes.get(id);
    if (!known) added.add(id);
    const filled = Object.entries(entry).filter(([, value]) => value !== '' && value !== null && !(Array.isArray(value) && value.length === 0));
    nodes.set(id, { ...known, ...Object.fromEntries(filled), id: known?.id ?? text(entry.id) });
    removed.delete(id);
  }
  for (const id of removed) nodes.delete(id);
  // A deadline goes with the step it was set for.
  for (const [id, node] of nodes) {
    const host = nodes.get(text(node.attachedTo).toLowerCase());
    if (node.type === 'boundaryEvent' && !(host && isActivity(text(host.type) as NodeType))) nodes.delete(id);
  }

  const gone = new Set(entries(given.removeFlows).map((flow) => pair(flow.from, flow.to)));
  const fresh = entries(given.flows).filter((flow) => nodes.has(text(flow.from).toLowerCase()) && nodes.has(text(flow.to).toLowerCase()));
  const replaced = new Set(fresh.map((flow) => pair(flow.from, flow.to)));

  // A step or decision put after another takes the place of the flow that left
  // it, which is easily forgotten: a step with one way out would then have two.
  const next = new Map<string, string[]>();
  for (const flow of fresh) {
    const from = text(flow.from).toLowerCase();
    next.set(from, [...(next.get(from) ?? []), text(flow.to).toLowerCase()]);
  }
  const bypassed = (flow: Flow): boolean => {
    const from = flow.from.toLowerCase();
    const type = text(nodes.get(from)?.type) as NodeType;
    if (isGateway(type)) return false;
    const queue = (next.get(from) ?? []).filter((id) => added.has(id));
    // What follows a decision is up to its branches, as long as the old target is still reached.
    const decides = queue.some((id) => isGateway(text(nodes.get(id)?.type) as NodeType));
    const reached = (entry: { from: unknown; to: unknown }): boolean => text(entry.to).toLowerCase() === flow.to.toLowerCase() && text(entry.from).toLowerCase() !== from;
    if (decides && (fresh as { from: unknown; to: unknown }[]).concat(model.flows).some(reached)) return true;
    const seen = new Set(queue);
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      for (const target of next.get(id) ?? []) {
        if (target === flow.to.toLowerCase()) return true;
        if (added.has(target) && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
    return false;
  };
  const kept = model.flows.filter(
    (flow) =>
      nodes.has(flow.from.toLowerCase()) &&
      nodes.has(flow.to.toLowerCase()) &&
      !gone.has(pair(flow.from, flow.to)) &&
      !replaced.has(pair(flow.from, flow.to)) &&
      !bypassed(flow),
  );

  const external = new Set(model.externals.map((party) => party.id.toLowerCase()));
  const known = (ref: string): boolean => nodes.has(ref.toLowerCase()) || external.has(ref.toLowerCase());
  return {
    ...model,
    lanes: [...model.lanes, ...entries(given.lanes).filter((lane) => !model.lanes.some((old) => old.id.toLowerCase() === text(lane.id).toLowerCase()))],
    nodes: [...nodes.values()],
    flows: [...kept, ...fresh],
    messageFlows: model.messageFlows.filter((flow) => known(flow.from) && known(flow.to)),
  };
}

/**
 * The model with a correction made to it that a person asked for. A path that
 * stops halfway is closed; a step nothing leads to any more stays as it is, for
 * the person to connect again or delete. What was an assumption or an open
 * question until now leaves the notes.
 */
export function applyCorrection(model: ProcessModel, changes: unknown): ProcessModel {
  const given = (typeof changes === 'object' && changes !== null ? changes : {}) as Entry;
  const settled = new Set((Array.isArray(given.settled) ? given.settled : []).map((note) => text(note).toLowerCase()));
  const open = (notes: string[]): string[] => notes.filter((note) => !settled.has(note.trim().toLowerCase()));
  const noted = settled.size > 0 ? { ...model, assumptions: open(model.assumptions), openQuestions: open(model.openQuestions) } : model;
  const lists = [given.nodes, given.removeNodes, given.flows, given.removeFlows];
  if (!lists.some((list) => Array.isArray(list) && list.length > 0)) return noted;
  const raw = applyChanges(noted, changes);
  const asIs = normalizeModel(raw, { looseEnds: false }).model;
  const result = strandedNodes(asIs).length > 0 ? asIs : normalizeModel(raw).model;
  return withoutStrayAnswers(model, result);
}
