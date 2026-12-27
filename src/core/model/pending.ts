/**
 * What is still missing for the map to tell the whole story, for people who do
 * not know BPMN. It is the part of the BPMN check that somebody who knows the
 * work can settle; matters of notation stay in the check itself.
 */
import type { ProcessModel } from './types';
import { validateModel, type RuleCode, type ValidationIssue } from './validate';

export type PendingCode = 'noStart' | 'noEnd' | 'nothingLeads' | 'stuck' | 'neverEnds' | 'noAnswers' | 'noQuestion' | 'severalPaths' | 'unnamed';

export interface PendingPoint {
  code: PendingCode;
  /** The step to correct, if it is about one. */
  nodeId: string | null;
  name: string;
}

const POINTS: Partial<Record<RuleCode, PendingCode>> = {
  noStartEvent: 'noStart',
  noEndEvent: 'noEnd',
  noIncoming: 'nothingLeads',
  unreachable: 'nothingLeads',
  noOutgoing: 'stuck',
  boundaryNoOutgoing: 'stuck',
  cannotReachEnd: 'neverEnds',
  splitFlowsUnlabeled: 'noAnswers',
  splitUnnamed: 'noQuestion',
  implicitSplit: 'severalPaths',
  unnamedActivity: 'unnamed',
};

/** Rules that also fail for every step around the one that is wrong, and the rules that name that one. */
const CONSEQUENCES: Partial<Record<RuleCode, RuleCode[]>> = {
  unreachable: ['noStartEvent', 'noIncoming'],
  cannotReachEnd: ['noEndEvent', 'noOutgoing', 'boundaryNoOutgoing'],
};

export function pendingPoints(model: ProcessModel, issues: ValidationIssue[] = validateModel(model).issues): PendingPoint[] {
  const found = new Set(issues.map((issue) => issue.code));
  const told = new Set<string>();
  const names = new Map(model.nodes.map((node) => [node.id, node.name]));
  return issues.flatMap((issue) => {
    const code = POINTS[issue.code];
    if (!code) return [];
    const causes = CONSEQUENCES[issue.code];
    // Without a cause of its own it is a circle, and one of its steps is enough.
    if (causes && (causes.some((cause) => found.has(cause)) || told.has(issue.code))) return [];
    told.add(issue.code);
    const nodeId = issue.nodeIds[0] ?? null;
    return [{ code, nodeId, name: (nodeId && names.get(nodeId)) || '' }];
  });
}
