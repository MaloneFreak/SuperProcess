/**
 * Corrections somebody makes to the map by hand. Each one takes a model and
 * returns the corrected model; the layout is made anew from it, so nothing has
 * to be drawn. What no longer fits, such as a question with one answer left,
 * is tidied up on the way.
 *
 * A correction that does not apply (the step is gone, the path exists already)
 * returns the model it was given.
 */
import { normalizeModel } from './normalize';
import { indexFlows, isGateway, type Flow, type NodeType, type ProcessModel, type ProcessNode } from './types';

/** Who does a step: a lane that exists, or a new one by its name. */
export type Who = { lane: string } | { newLane: string };

/** Where a path goes: to a step that exists, or to a new end of the process. */
export type Goal = { node: string } | { end: string };

/** Where the answer to a new question leads. */
export type Answer = { label: string } & (Goal | { step: string; who: Who; then: Goal });

export interface NodeFields {
  name?: string;
  who?: Who;
  description?: string;
  duration?: string;
  systems?: string[];
}

/** When a question goes, its answer is left on the path that took its place. */
export function withoutStrayAnswers(before: ProcessModel, after: ProcessModel): ProcessModel {
  const flows = after.flows.map((flow) => {
    const only = !after.flows.some((other) => other !== flow && other.from === flow.from);
    return only && !before.flows.some((old) => old.from === flow.from && old.label === flow.label) ? { ...flow, label: '' } : flow;
  });
  return { ...after, flows };
}

function edited(model: ProcessModel, change: (draft: ProcessModel) => boolean): ProcessModel {
  const draft = structuredClone(model);
  if (!change(draft)) return model;
  return withoutStrayAnswers(model, normalizeModel(draft, { looseEnds: false }).model);
}

/** An id nothing in the model has: lanes, nodes, flows and partners share one set of them. */
function freshId(model: ProcessModel, prefix: string): string {
  const used = new Set([...model.lanes, ...model.nodes, ...model.flows, ...model.externals, ...model.messageFlows].map((item) => item.id.toLowerCase()));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function laneOf(draft: ProcessModel, who: Who): string {
  if ('lane' in who) return who.lane;
  const name = who.newLane.trim();
  const known = draft.lanes.find((lane) => lane.name.toLowerCase() === name.toLowerCase());
  if (known) return known.id;
  const lane = { id: freshId(draft, 'lane_new'), name };
  draft.lanes.push(lane);
  return lane.id;
}

function addNode(draft: ProcessModel, type: NodeType, name: string, lane: string): string {
  const id = freshId(draft, 'new');
  draft.nodes.push({
    id,
    type,
    name,
    lane,
    eventKind: 'none',
    attachedTo: '',
    interrupting: true,
    loop: 'none',
    description: '',
    systems: [],
    inputs: [],
    outputs: [],
    duration: '',
    issues: [],
  });
  return id;
}

function addFlow(draft: ProcessModel, from: string, to: string, label = ''): void {
  draft.flows.push({ id: freshId(draft, 'f_new'), from, to, label, isDefault: false });
}

const reach = (draft: ProcessModel, goal: Goal, lane: string): string => ('node' in goal ? goal.node : addNode(draft, 'endEvent', goal.end, lane));

/** Whether a path may lead to the node: nothing flows into a start event or a deadline. */
const canEnter = (node: ProcessNode | undefined): boolean => node !== undefined && node.type !== 'startEvent' && node.type !== 'boundaryEvent';

/** The nodes some path from a start event leads to, deadlines of a step included. */
function reached(model: ProcessModel): Set<string> {
  const { outgoing } = indexFlows(model);
  const seen = new Set(model.nodes.filter((node) => node.type === 'startEvent').map((node) => node.id));
  const queue = [...seen];
  while (queue.length > 0) {
    const id = queue.pop()!;
    const next = [...(outgoing.get(id) ?? []).map((flow) => flow.to), ...model.nodes.filter((node) => node.attachedTo === id).map((node) => node.id)];
    for (const target of next) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return seen;
}

/** The steps nothing leads to. */
export function strandedNodes(model: ProcessModel): ProcessNode[] {
  const seen = reached(model);
  return model.nodes.filter((node) => !seen.has(node.id));
}

/** A gateway that asks something, as opposed to one where paths come together or run side by side. */
export function isQuestion(model: ProcessModel, node: ProcessNode): boolean {
  return (node.type === 'exclusiveGateway' || node.type === 'inclusiveGateway') && model.flows.filter((flow) => flow.from === node.id).length > 1;
}

export function updateNode(model: ProcessModel, id: string, fields: NodeFields): ProcessModel {
  return edited(model, (draft) => {
    const node = draft.nodes.find((item) => item.id === id);
    if (!node) return false;
    const { who, ...plain } = fields;
    Object.assign(node, plain);
    if (who) node.lane = laneOf(draft, who);
    return true;
  });
}

export function updateFlowLabel(model: ProcessModel, flowId: string, label: string): ProcessModel {
  return edited(model, (draft) => {
    const flow = draft.flows.find((item) => item.id === flowId);
    if (!flow) return false;
    flow.label = label;
    return true;
  });
}

/** Leads a path somewhere else. A step it no longer reaches stays on the map, to be connected again. */
export function redirectFlow(model: ProcessModel, flowId: string, goal: Goal): ProcessModel {
  return edited(model, (draft) => {
    const flow = draft.flows.find((item) => item.id === flowId);
    if (!flow) return false;
    if ('node' in goal) {
      const taken = draft.flows.some((item) => item !== flow && item.from === flow.from && item.to === goal.node);
      if (taken || goal.node === flow.from || !canEnter(draft.nodes.find((node) => node.id === goal.node))) return false;
    }
    flow.to = reach(draft, goal, draft.nodes.find((node) => node.id === flow.from)!.lane);
    return true;
  });
}

/** Says what comes after a step where the work stops. */
export function continueFrom(model: ProcessModel, id: string, goal: Goal): ProcessModel {
  return edited(model, (draft) => {
    const node = draft.nodes.find((item) => item.id === id);
    if (!node || node.type === 'endEvent' || draft.flows.some((flow) => flow.from === id)) return false;
    if ('node' in goal && (goal.node === id || !canEnter(draft.nodes.find((item) => item.id === goal.node)))) return false;
    addFlow(draft, id, reach(draft, goal, node.lane));
    return true;
  });
}

/** Puts a step in the middle of a path. */
export function insertStep(model: ProcessModel, flowId: string, name: string, who: Who): ProcessModel {
  return edited(model, (draft) => {
    const flow = draft.flows.find((item) => item.id === flowId);
    if (!flow) return false;
    const step = addNode(draft, 'userTask', name, laneOf(draft, who));
    addFlow(draft, step, flow.to);
    flow.to = step;
    return true;
  });
}

/** Puts a question in the middle of a path, with a way on for each answer. */
export function insertQuestion(model: ProcessModel, flowId: string, question: string, answers: [Answer, Answer]): ProcessModel {
  return edited(model, (draft) => {
    const flow = draft.flows.find((item) => item.id === flowId);
    const [first, second] = answers;
    if (!flow || ('node' in first && 'node' in second && first.node === second.node)) return false;
    const goals = answers.map((answer) => ('step' in answer ? answer.then : answer));
    if (goals.some((goal) => 'node' in goal && !canEnter(draft.nodes.find((node) => node.id === goal.node)))) return false;
    const lane = draft.nodes.find((node) => node.id === flow.from)!.lane;
    const gateway = addNode(draft, 'exclusiveGateway', question, lane);
    flow.to = gateway;
    for (const answer of answers) {
      if (!('step' in answer)) {
        addFlow(draft, gateway, reach(draft, answer, lane), answer.label);
        continue;
      }
      const step = addNode(draft, 'userTask', answer.step, laneOf(draft, answer.who));
      addFlow(draft, gateway, step, answer.label);
      addFlow(draft, step, reach(draft, answer.then, draft.nodes.find((node) => node.id === step)!.lane));
    }
    return true;
  });
}

/** Whether the map still makes sense without the node. */
export function canRemove(model: ProcessModel, node: ProcessNode): boolean {
  if (node.type === 'startEvent') return false;
  if (isGateway(node.type)) return isQuestion(model, node);
  if (node.type !== 'endEvent') return true;
  // The paths that ended there need another way to go.
  const into = model.flows.filter((flow) => flow.to === node.id);
  return into.every((flow) => model.flows.some((other) => other.from === flow.from && other.to !== node.id));
}

/**
 * Takes a node out and joins what came before it to what came after. Of a
 * question, the path `keep` stays; the steps only the other answers led to go.
 */
export function removeNode(model: ProcessModel, id: string, keep?: string): ProcessModel {
  const target = model.nodes.find((node) => node.id === id);
  if (!target || !canRemove(model, target)) return model;
  return edited(model, (draft) => {
    const before = reached(draft);
    const type = new Map(draft.nodes.map((node) => [node.id, node.type]));
    const into = draft.flows.filter((flow) => flow.to === id);
    const out = draft.flows.filter((flow) => flow.from === id && (!isGateway(target.type) || flow.id === keep));
    if (isGateway(target.type) && out.length === 0) return false;

    const joined: Flow[] = into.flatMap((flow) =>
      out
        // A branch that runs side by side with others and has nothing left in it goes altogether.
        .filter((next) => !(type.get(flow.from) === 'parallelGateway' && type.get(next.to) === 'parallelGateway'))
        .map((next, i) => ({ ...flow, id: i === 0 ? flow.id : `${flow.id}_${i + 1}`, to: next.to })),
    );
    const attached = new Set(draft.nodes.filter((node) => node.attachedTo === id).map((node) => node.id));
    const drop = (gone: (nodeId: string) => boolean): void => {
      draft.nodes = draft.nodes.filter((node) => !gone(node.id));
      draft.flows = draft.flows.filter((flow) => !gone(flow.from) && !gone(flow.to));
      draft.messageFlows = draft.messageFlows.filter((flow) => !gone(flow.from) && !gone(flow.to));
    };
    drop((nodeId) => nodeId === id || attached.has(nodeId));
    draft.flows.push(...joined);
    const after = reached(draft);
    drop((nodeId) => before.has(nodeId) && !after.has(nodeId));
    return true;
  });
}

export interface Destination {
  id: string;
  name: string;
}

/**
 * Where a path from `from` may lead, by the names people know. Where paths
 * come together before a step, the path joins them there. A question put after
 * `from` may lead `back` to it.
 */
export function destinations(model: ProcessModel, from: string, back = false): Destination[] {
  const { incoming, outgoing, byId } = indexFlows(model);
  const lanes = new Map(model.lanes.map((lane) => [lane.id, lane.name]));
  const named = model.nodes.filter((node) => node.name && (back || node.id !== from) && canEnter(node));
  const list = named.map((node) => {
    const into = incoming.get(node.id)!;
    const joint = into.length === 1 ? byId.get(into[0].from)! : undefined;
    const joins = joint && joint.id !== from && joint.type === 'exclusiveGateway' && !joint.name && outgoing.get(joint.id)!.length === 1;
    const twin = named.some((other) => other !== node && other.name.toLowerCase() === node.name.toLowerCase());
    return { id: joins ? joint.id : node.id, name: twin && lanes.get(node.lane) ? `${node.name} (${lanes.get(node.lane)})` : node.name };
  });
  // Any other place a path leads to now is listed by what comes after it.
  for (const flow of outgoing.get(from) ?? []) {
    if (list.some((item) => item.id === flow.to)) continue;
    const seen = new Set<string>();
    let next = byId.get(flow.to);
    while (next && !next.name && !seen.has(next.id)) {
      seen.add(next.id);
      next = byId.get(outgoing.get(next.id)?.[0]?.to ?? '');
    }
    const name = next?.name || flow.to;
    const same = list.findIndex((item) => item.name === name);
    if (same >= 0) list[same] = { id: flow.to, name };
    else list.push({ id: flow.to, name });
  }
  return list;
}
