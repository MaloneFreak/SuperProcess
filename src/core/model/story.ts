/**
 * The process as a numbered list of steps, for people who do not read
 * diagrams: who does what, in which order, and what happens at each question.
 *
 * This is exact work on the graph and needs no AI. Whatever the shape of the
 * map, every step is told: the longest way through the process gives the order,
 * a short side path ("if not approved: tell the requester, end") is told where
 * it leaves, and everything else is a jump to a numbered step.
 */
import { indexFlows, isActivity, isGateway, type Flow, type ProcessModel, type ProcessNode } from './types';

export interface StoryEntry {
  id: string;
  who: string;
  name: string;
}

/** Where a path leads after the steps told with it. */
export type StoryGoal = { step: number; back: boolean } | { end: string } | { open: true };

export interface StoryPath {
  /** The answer that leads here, or the event that starts the path. */
  label: string;
  /** Steps told in passing, without a number of their own. */
  aside: StoryEntry[];
  goal: StoryGoal;
}

export type StoryNote =
  | { kind: 'question'; id: string; name: string; paths: StoryPath[] }
  /** Whichever of several events comes first decides. */
  | { kind: 'first'; paths: StoryPath[] }
  | { kind: 'parallel'; steps: number[] }
  /** Something that can happen while the step is being done. */
  | { kind: 'interrupt'; id: string; path: StoryPath }
  | { kind: 'goal'; goal: StoryGoal };

export interface StoryStep extends StoryEntry {
  number: number;
  kind: 'work' | 'wait' | 'decide';
  duration: string;
  /** Starts only when everything that runs side by side before it is done. */
  joins: boolean;
  notes: StoryNote[];
}

export interface Story {
  starts: string[];
  steps: StoryStep[];
}

/** Side paths longer than this get numbers of their own. */
const MAX_ASIDE = 2;

export function tellStory(model: ProcessModel): Story {
  const { incoming, outgoing, byId } = indexFlows(model);
  const lanes = new Map(model.lanes.map((lane) => [lane.id, lane.name]));
  const out = (id: string): Flow[] => outgoing.get(id) ?? [];
  const into = (id: string): Flow[] => incoming.get(id) ?? [];
  const isSplit = (node: ProcessNode): boolean => isGateway(node.type) && out(node.id).length > 1;
  const isJoint = (node: ProcessNode): boolean => isGateway(node.type) && out(node.id).length === 1;
  const asks = (node: ProcessNode): boolean => isSplit(node) && (node.type === 'exclusiveGateway' || node.type === 'inclusiveGateway');
  const entry = (node: ProcessNode): StoryEntry => ({ id: node.id, who: lanes.get(node.lane) ?? '', name: node.name });

  /** The node a path really leads to, past the points where paths only come together. */
  const landing = (flow: Flow): ProcessNode => {
    let node = byId.get(flow.to)!;
    for (const seen = new Set<string>(); isJoint(node) && !seen.has(node.id); node = byId.get(out(node.id)[0].to)!) seen.add(node.id);
    return node;
  };
  /** The paths that really lead to a node, from before those points. */
  const arrivals = (id: string, seen = new Set<string>()): Flow[] =>
    into(id).flatMap((flow) => {
      const from = byId.get(flow.from)!;
      if (!isJoint(from)) return [flow];
      if (seen.has(from.id)) return [];
      seen.add(from.id);
      return arrivals(from.id, seen);
    });

  // ── The main way out of each question ───────────────────────────────────
  const reachable = (from: string): Set<string> => {
    const seen = new Set([from]);
    // A set is walked in the order things are added to it, while they are added.
    for (const id of seen) for (const flow of out(id)) seen.add(flow.to);
    return seen;
  };
  const mainFlow = new Map<string, Flow>();
  for (const node of model.nodes) {
    if (!asks(node)) continue;
    const ways = out(node.id).map((flow) => {
      const ahead = reachable(flow.to);
      return { flow, returns: ahead.has(node.id), work: [...ahead].filter((id) => isActivity(byId.get(id)!.type)).length };
    });
    // Forward rather than back, and the way with the most work left in it.
    mainFlow.set(node.id, ways.reduce((best, way) => (best.returns !== way.returns ? (best.returns ? way : best) : way.work > best.work ? way : best)).flow);
  }

  // ── Side paths short enough to be told in passing ───────────────────────
  const hosts = new Set(model.nodes.map((node) => node.attachedTo).filter(Boolean));
  const isSide = (flow: Flow): boolean => {
    const from = byId.get(flow.from)!;
    return from.type === 'boundaryEvent' || (asks(from) && mainFlow.get(from.id) !== flow);
  };
  const plain = (node: ProcessNode): boolean => (isActivity(node.type) || node.type === 'intermediateThrowEvent') && !hosts.has(node.id) && out(node.id).length === 1;
  const asides = new Map<string, ProcessNode[]>();
  const inPassing = new Set<string>();
  for (const flow of model.flows.filter(isSide)) {
    const first = landing(flow);
    if (asides.has(first.id) || !plain(first) || !arrivals(first.id).every(isSide)) continue;
    const chain = [first];
    let next = landing(out(first.id)[0]);
    while (plain(next) && arrivals(next.id).length === 1 && chain.length <= MAX_ASIDE) {
      chain.push(next);
      next = landing(out(next.id)[0]);
    }
    const last = out(chain.at(-1)!.id)[0];
    const intoParallel = byId.get(last.to)!.type === 'parallelGateway';
    if (chain.length > MAX_ASIDE || isSplit(next) || chain.includes(next) || intoParallel) continue;
    asides.set(first.id, chain);
    for (const node of chain) inPassing.add(node.id);
  }

  // ── Questions told with the step before them ────────────────────────────
  const belongsToStep = (gateway: ProcessNode, seen = new Set<string>()): boolean => {
    const before = arrivals(gateway.id);
    if (before.length !== 1 || seen.has(gateway.id)) return false;
    seen.add(gateway.id);
    const from = byId.get(before[0].from)!;
    if (isSplit(from)) return asks(from) && mainFlow.get(from.id) === before[0] && belongsToStep(from, seen);
    return from.type !== 'startEvent' && from.type !== 'boundaryEvent' && out(from.id).length === 1 && !inPassing.has(from.id);
  };
  const told = new Set(model.nodes.filter((node) => isSplit(node) && belongsToStep(node)).map((node) => node.id));

  // ── Order and numbers ───────────────────────────────────────────────────
  const visited = new Set<string>();
  const order: ProcessNode[] = [];
  const visit = (node: ProcessNode): void => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const main = mainFlow.get(node.id);
    const events = model.nodes.filter((other) => other.attachedTo === node.id);
    // Finished last means told first, so what should come next is visited last.
    const next = [...events, ...out(node.id).filter((flow) => flow !== main).reverse().map((flow) => byId.get(flow.to)!), ...(main ? [byId.get(main.to)!] : [])];
    next.forEach(visit);
    order.push(node);
  };
  const rounds = [
    model.nodes.filter((node) => node.type === 'startEvent'),
    // Steps nothing leads to are told at the end.
    model.nodes.filter((node) => into(node.id).length === 0 && node.type !== 'boundaryEvent'),
    model.nodes,
  ];
  const sequence = rounds.flatMap((roots) => {
    order.length = 0;
    [...roots].reverse().forEach(visit);
    return [...order].reverse();
  });
  const numbered = sequence.filter((node) => {
    if (isGateway(node.type)) return isSplit(node) && !told.has(node.id);
    return node.type !== 'startEvent' && node.type !== 'endEvent' && node.type !== 'boundaryEvent' && !inPassing.has(node.id);
  });
  const number = new Map(numbered.map((node, i) => [node.id, i + 1]));

  // ── What happens after each step ────────────────────────────────────────
  const goalOf = (node: ProcessNode, here: number): StoryGoal => {
    if (node.type === 'endEvent') return { end: node.name };
    const step = number.get(node.id);
    return step === undefined ? { open: true } : { step, back: step <= here };
  };
  const pathOf = (flow: Flow | undefined, label: string, here: number): StoryPath => {
    if (!flow) return { label, aside: [], goal: { open: true } };
    const first = landing(flow);
    const chain = asides.get(first.id);
    if (!chain || !isSide(flow)) return { label, aside: [], goal: goalOf(first, here) };
    return { label, aside: chain.map(entry), goal: goalOf(landing(out(chain.at(-1)!.id)[0]), here) };
  };
  const sideBySide = (flows: Flow[], here: number): StoryNote[] => {
    const goals = flows.map((flow) => goalOf(landing(flow), here));
    const steps = [...new Set(goals.flatMap((goal) => ('step' in goal ? goal.step : [])))].sort((a, b) => a - b);
    return [...(steps.length > 1 ? [{ kind: 'parallel' as const, steps }] : []), ...goals.filter((goal) => steps.length < 2 || !('step' in goal)).map((goal): StoryNote => ({ kind: 'goal', goal }))];
  };
  const split = (gateway: ProcessNode, here: number): StoryNote[] => {
    const flows = out(gateway.id);
    if (gateway.type === 'eventBasedGateway') return [{ kind: 'first', paths: flows.map((flow) => pathOf(flow, landing(flow).name || flow.label, here)) }];
    if (!asks(gateway)) return sideBySide(flows, here);
    const main = mainFlow.get(gateway.id)!;
    const next = landing(main);
    const goesOn = told.has(next.id);
    // The answer that simply leads to the next step goes without saying.
    const shown = flows.filter((flow) => flow !== main || !(goesOn || number.get(next.id) === here + 1));
    const paths = shown.map((flow) => pathOf(flow, flow.label, here));
    return [{ kind: 'question', id: gateway.id, name: gateway.name, paths }, ...(goesOn ? split(next, here) : [])];
  };
  const after = (node: ProcessNode, here: number): StoryNote[] => {
    if (isGateway(node.type)) return split(node, here);
    const flows = out(node.id);
    if (flows.length > 1) {
      // Several paths out of a step, with no question on the map that says which one.
      if (!flows.some((flow) => flow.label)) return sideBySide(flows, here);
      return [{ kind: 'question', id: node.id, name: '', paths: flows.map((flow) => pathOf(flow, flow.label, here)) }];
    }
    if (flows.length === 0) return [{ kind: 'goal', goal: { open: true } }];
    const next = landing(flows[0]);
    if (told.has(next.id)) return split(next, here);
    const goal = goalOf(next, here);
    return 'step' in goal && goal.step === here + 1 ? [] : [{ kind: 'goal', goal }];
  };

  return {
    starts: model.nodes.filter((node) => node.type === 'startEvent' && node.name).map((node) => node.name),
    steps: numbered.map((node, i) => {
      const here = i + 1;
      const interrupts = model.nodes
        .filter((event) => event.attachedTo === node.id)
        .map((event): StoryNote => ({ kind: 'interrupt', id: event.id, path: pathOf(out(event.id)[0], event.name, here) }));
      const joint = into(node.id).length === 1 ? byId.get(into(node.id)[0].from)! : null;
      return {
        ...entry(node),
        number: here,
        kind: isGateway(node.type) ? 'decide' : node.type === 'intermediateCatchEvent' ? 'wait' : 'work',
        duration: node.duration,
        joins: joint?.type === 'parallelGateway' && isJoint(joint) && into(joint.id).length > 1,
        notes: [...interrupts, ...after(node, here)],
      };
    }),
  };
}
