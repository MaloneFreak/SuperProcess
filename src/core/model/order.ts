/**
 * Steps in the wrong order: work that is done first and approved afterwards.
 * Finding which steps follow each other, and putting one behind the other, is
 * exact work on the graph; whether a step needed the other one is a question of
 * meaning, and the only part left to the AI.
 */
import { isActivity, isGateway } from './types';
import type { Flow, ProcessModel, ProcessNode } from './types';

/** Work, and the step that comes next with nothing but decisions in between. */
export interface StepPair {
  step: string;
  next: string;
}

function graph(model: ProcessModel): { node: Map<string, ProcessNode>; out: (id: string) => Flow[]; into: (id: string) => Flow[] } {
  const node = new Map(model.nodes.map((entry) => [entry.id, entry]));
  const outgoing = new Map<string, Flow[]>();
  const incoming = new Map<string, Flow[]>();
  for (const flow of model.flows) {
    outgoing.set(flow.from, [...(outgoing.get(flow.from) ?? []), flow]);
    incoming.set(flow.to, [...(incoming.get(flow.to) ?? []), flow]);
  }
  return { node, out: (id) => outgoing.get(id) ?? [], into: (id) => incoming.get(id) ?? [] };
}

/** Everything reached from `start`, itself included, nearest first. Nothing is looked for beyond the nodes in `stop`. */
function reach(start: string, out: (id: string) => Flow[], stop: readonly string[] = []): string[] {
  const seen = new Set([start]);
  // A set is walked in the order things are added to it, while they are added.
  for (const id of seen) if (!stop.includes(id)) for (const flow of out(id)) seen.add(flow.to);
  return [...seen];
}

/**
 * The pairs `putBehind` can turn round. Steps in a loop are left out: there,
 * each comes before the other.
 */
export function followingSteps(model: ProcessModel): StepPair[] {
  const { node, out } = graph(model);
  const pairs: StepPair[] = [];
  for (const step of model.nodes) {
    if (!isActivity(step.type)) continue;
    const seen = new Set(out(step.id).map((flow) => flow.to));
    for (const id of seen) {
      const type = node.get(id)?.type;
      if (type && isGateway(type)) for (const flow of out(id)) seen.add(flow.to);
      else if (type && isActivity(type) && putBehind(model, { step: step.id, next: id })) pairs.push({ step: step.id, next: id });
    }
  }
  return pairs;
}

/**
 * The model with `step` moved behind `next` and behind the decision whether
 * `next` is needed at all, or null when there is no telling where it should go.
 */
export function putBehind(model: ProcessModel, { step, next }: StepPair): ProcessModel | null {
  const { node, out, into } = graph(model);
  const [leaving, ...others] = out(step);
  // Deadlines are set for the time a step takes where it is.
  if (!leaving || others.length > 0 || into(step).length === 0 || model.nodes.some((entry) => entry.attachedTo === step)) return null;
  const first = leaving.to;
  if (reach(first, out).includes(step)) return null;

  // The place where the case that needs `next` and the one that does not come together again.
  const after = reach(next, out).slice(1);
  const around = first === next ? [] : reach(first, out, [next]).filter((id) => id !== next);
  const meeting = first === next ? after.slice(0, out(next).length === 1 ? 1 : 0) : after.filter((id) => around.includes(id));
  const join = meeting.find((id) => meeting.every((other) => reach(id, out).includes(other)));
  if (!join) return null;
  // Behind an approval with two answers, only the reader knows which one is a yes.
  if (first === next && isGateway(node.get(join)!.type) && out(join).length > 1) return null;
  // A case that ends without coming to the meeting place would lose the step.
  if (reach(first, out, [next, join]).some((id) => id !== next && id !== join && out(id).length === 0)) return null;

  const between = new Set(reach(first, out, [join]).filter((id) => id !== join));
  const arriving = into(join).filter((flow) => between.has(flow.from));
  const merges = isGateway(node.get(join)!.type) && out(join).length === 1 && arriving.length === into(join).length;
  const flows = model.flows
    .filter((flow) => flow !== leaving)
    .map((flow) => {
      if (flow.to === step) return { ...flow, to: first };
      if (merges ? flow.from === join : arriving.includes(flow)) return merges ? { ...flow, from: step } : { ...flow, to: step };
      return flow;
    });
  return { ...model, flows: [...flows, merges ? { ...leaving, from: join, to: step } : { ...leaving, to: join }] };
}
