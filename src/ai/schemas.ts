/**
 * JSON Schemas for the two structured answers the AI gives.
 *
 * They stay inside the subset every provider's strict mode accepts: every
 * property is required, no object allows extra properties, and there are no
 * numeric or length constraints.
 */
import { EVENT_KINDS, LOOP_KINDS, NODE_TYPES } from '../core/model/types';
import { HORIZONS, LEVELS, SEVERITIES } from '../core/report/types';
import type { JsonSchema } from './types';

type Props = Record<string, JsonSchema>;

const object = (properties: Props): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const string = (description?: string): JsonSchema => (description ? { type: 'string', description } : { type: 'string' });
const strings = (description?: string): JsonSchema => ({
  type: 'array',
  items: { type: 'string' },
  ...(description ? { description } : {}),
});
const boolean = (description: string): JsonSchema => ({ type: 'boolean', description });
const array = (items: JsonSchema, description?: string): JsonSchema => ({
  type: 'array',
  items,
  ...(description ? { description } : {}),
});
const choice = (values: readonly string[], description?: string): JsonSchema => ({
  type: 'string',
  enum: [...values],
  ...(description ? { description } : {}),
});

export const PROCESS_SCHEMA: JsonSchema = object({
  name: string('Name of the process.'),
  summary: string('Two to four sentences: what triggers the process, the main path, the outcomes.'),
  language: string('BCP-47 code of the language used for names and descriptions.'),
  pool: string('Organisation or unit that owns the process.'),
  lanes: array(object({ id: string(), name: string('Role, team, department or system.') })),
  nodes: array(
    object({
      id: string(),
      type: choice(NODE_TYPES),
      name: string('Label shown on the diagram.'),
      lane: string('Id of the lane that performs this node.'),
      eventKind: choice(EVENT_KINDS, 'For events; "none" otherwise.'),
      attachedTo: string('Boundary events: id of the activity it is attached to; "" otherwise.'),
      interrupting: { type: 'boolean', description: 'Boundary events: false if the activity continues.' },
      loop: choice(LOOP_KINDS),
      description: string('What happens in this step.'),
      systems: strings('Applications and tools used.'),
      inputs: strings('Documents and data consumed.'),
      outputs: strings('Documents and data produced.'),
      duration: string('Processing or waiting time as stated in the sources.'),
      issues: strings('Problems mentioned for this step.'),
    }),
  ),
  flows: array(
    object({
      from: string('Id of the source node.'),
      to: string('Id of the target node.'),
      label: string('Condition, for flows leaving a gateway.'),
      isDefault: { type: 'boolean' },
    }),
  ),
  externals: array(object({ id: string(), name: string() }), 'Outside parties that only exchange messages.'),
  messageFlows: array(
    object({ from: string('Node id or external id.'), to: string('Node id or external id.'), label: string('What is sent.') }),
  ),
  assumptions: strings(),
  openQuestions: strings(),
});

const changesSchema = (details: Props, first: Props = {}): JsonSchema =>
  object({
    ...first,
    lanes: array(object({ id: string(), name: string() }), 'New lanes only.'),
    nodes: array(
      object({
        id: string('A new id for a new node; the id it has for a node to change.'),
        type: choice(NODE_TYPES),
        name: string('Label shown on the diagram.'),
        lane: string('Id of the lane that performs this node.'),
        eventKind: choice(EVENT_KINDS, 'For events; "none" otherwise.'),
        attachedTo: string('Boundary events: id of the activity it is attached to; "" otherwise.'),
        description: string('What happens in this step, in one sentence.'),
        ...details,
      }),
      'Nodes to add or change, never the ones that stay as they are.',
    ),
    removeNodes: strings('Ids of nodes to take out.'),
    flows: array(
      object({ from: string(), to: string(), label: string('Condition, for flows leaving a gateway.') }),
      'Flows to add or relabel.',
    ),
    removeFlows: array(object({ from: string(), to: string() }), 'Flows to take out.'),
  });

/** A correction to a model, for when there is no room to write the whole model again. */
export const CHANGES_SCHEMA = changesSchema({});

/**
 * A correction in the words of somebody who knows the process, who may also say
 * how long a step takes. Small models put a newcomer's work in the lane of
 * somebody else unless they first write down who has no lane yet.
 */
export const CORRECTION_SCHEMA = changesSchema(
  { duration: string('Processing or waiting time, only when the correction states it; "" otherwise.') },
  {
    people: array(
      object({ name: string(), lane: string('Id of the lane with this same name in the model; "new" when none has it. A similar role is somebody else.') }),
      'Every person, role or area the correction names.',
    ),
    settled: strings('Entries of "assumptions" and "openQuestions" that the correction answers or contradicts, copied literally.'),
    path: string('The path a case takes once the model is corrected, in one sentence, with who does what.'),
  },
);

const reviewSchema = (verdict: Props): JsonSchema =>
  object({
    rules: array(
      object({
        quote: string('The words of the source that state the rule, copied literally. One sentence at most.'),
        correctedBy: string('Words from later in the sources that change or withdraw this rule, copied literally. Empty when nobody did.'),
        path: string('Names of the steps such a case passes in the model, in the order of the flows, from the one concerned to the end event, e.g. "Amount above 5,000? > Approve order > Send order > Order sent". Empty when the model has no such path.'),
        ...verdict,
        problem: string('When it does not: what the model gets wrong or leaves out. Otherwise empty.'),
        fix: string('When it does not: the change to make, that is which node or flow to add, move or remove. Otherwise empty.'),
      }),
      'Every rule the sources state, in the order of the sources, 25 at most.',
    ),
  });

export const REVIEW_SCHEMA = reviewSchema({ faithful: boolean('Whether that path does what the quote says.') });

/**
 * For material that is compared part by part. "different" is a verdict of its
 * own because one part cannot tell a mistake from a rule that was changed in another.
 */
export const PART_REVIEW_SCHEMA = reviewSchema({
  verdict: choice(
    ['faithful', 'missing', 'different'],
    'Whether that path does what the quote says. "missing": the model has no step or gateway for this rule. "different": it has one, with another amount, deadline, order, person or outcome.',
  ),
});

export const ORDER_SCHEMA: JsonSchema = object({
  approvals: array(
    object({
      line: { type: 'integer', description: 'Number of the line.' },
      allows: string('What the second step gives permission for, in a few words, e.g. "paying the invoice".'),
      firstStep: string('What the first step does, in a few words.'),
      tooEarly: boolean('Whether the first step already does what the second one gives permission for. False when it prepares, checks, requests or documents it.'),
    }),
    'Every line whose second step is an approval, authorisation or permission. Empty when there are none.',
  ),
});

export const REPORT_SCHEMA: JsonSchema = object({
  title: string(),
  executiveSummary: string('The conclusions a decision maker needs, in three to six sentences.'),
  score: object({
    value: { type: 'integer', description: '0 to 100.' },
    label: string('Two or three words that characterise the score.'),
    rationale: string(),
  }),
  dimensions: array(object({ name: string(), score: { type: 'integer', description: '0 to 100.' }, comment: string() })),
  metrics: array(
    object({ label: string(), value: string(), note: string('Basis of the figure; say so if it is an estimate.') }),
    'Key figures relevant to this angle.',
  ),
  findings: array(
    object({
      id: string('F1, F2, …'),
      title: string(),
      severity: choice(SEVERITIES),
      category: string(),
      steps: strings('Ids of the process nodes concerned.'),
      description: string(),
      evidence: string('Quote or reference from the sources or the model.'),
      impact: string(),
      recommendation: string(),
    }),
  ),
  sections: array(
    object({
      heading: string(),
      body: string('Plain text; lines starting with "- " are bullet points.'),
      table: object({ columns: strings(), rows: array(strings()) }),
    }),
  ),
  actions: array(
    object({
      title: string(),
      description: string(),
      priority: choice(LEVELS),
      effort: choice(LEVELS),
      impact: choice(LEVELS),
      horizon: choice(HORIZONS),
      findings: strings('Ids of the findings this action addresses.'),
    }),
  ),
  openQuestions: strings(),
  limitations: string(),
});

/**
 * A schema in compact type notation, to put in a prompt. Many servers and
 * models ignore a schema or cannot be held to one, and only fill in the fields
 * the prompt names.
 */
export function describeSchema(schema: JsonSchema, indent = ''): string {
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
  if (schema.type === 'array') return `Array<${describeSchema(schema.items as JsonSchema, indent)}>`;
  if (schema.type !== 'object') return String(schema.type);
  const inner = `${indent}  `;
  const fields = Object.entries(schema.properties as Props).map(([name, value]) => {
    const note = typeof value.description === 'string' ? ` // ${value.description}` : '';
    return `${inner}"${name}": ${describeSchema(value, inner)}${note}`;
  });
  return `{\n${fields.join('\n')}\n${indent}}`;
}
