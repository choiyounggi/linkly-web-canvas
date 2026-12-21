// Change sets: the op log cut into the units a person reads in the history.
// A structural edit (component, token or pack change) is always a set of its
// own; other edits join the open set until 5 idle minutes or an explicit close.
import type { Op, OpType } from './types';

/** Op types whose edit always becomes a change set of its own. */
export const STRUCTURAL_OP_TYPES: ReadonlySet<OpType> = new Set<OpType>([
  'addComponent',
  'removeComponent',
  'setComponent',
  'setToken',
  'renameToken',
  'setPack',
]);

/** Quiet time after which the next edit starts a new change set. */
export const CHANGE_SET_IDLE_MS = 300_000;

/** Longest edit label the server stores. */
export const EVENT_LABEL_MAX = 200;

export const isStructuralOp = (op: Op): boolean => STRUCTURAL_OP_TYPES.has(op.t);

/** `label` cut to EVENT_LABEL_MAX characters (ending in …), never splitting a surrogate pair. */
export function clipEventLabel(label: string): string {
  if (label.length <= EVENT_LABEL_MAX) return label;
  let end = EVENT_LABEL_MAX - 1;
  const last = label.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${label.slice(0, end)}…`;
}

/** The op types in order, like the editor's default undo label, clipped to EVENT_LABEL_MAX. */
export const opTypesLabel = (ops: readonly Op[]): string =>
  clipEventLabel(ops.map((op) => op.t).join(', '));

export interface ChangeImpact {
  nodes: string[];
  components: string[];
  tokens: string[];
  packs: string[];
}

/** What `op` touches, read from the op alone (the document is not consulted). */
export function opImpact(op: Op): ChangeImpact {
  const impact: ChangeImpact = { nodes: [], components: [], tokens: [], packs: [] };
  switch (op.t) {
    case 'insert':
      impact.nodes = op.nodes.map((node) => node.id);
      break;
    case 'remove':
    case 'move':
    case 'setStyle':
    case 'setLayout':
    case 'setText':
    case 'setProps':
    case 'setEvent':
    case 'setMeta':
      impact.nodes = [op.id];
      break;
    case 'addPage':
      impact.nodes = op.nodes.map((node) => node.id);
      break;
    case 'addComponent':
      impact.nodes = op.nodes.map((node) => node.id);
      impact.components = [op.component.id];
      break;
    case 'removeComponent':
    case 'setComponent':
      impact.components = [op.id];
      break;
    case 'setToken':
      impact.tokens = [op.name];
      break;
    case 'renameToken':
      impact.tokens = [op.from, op.to];
      break;
    case 'setPack':
      impact.packs = [op.id];
      break;
    case 'removePage':
      break;
  }
  return impact;
}

/** One stored op as the grouping reads it. */
export interface OpLogEntry {
  seq: number;
  op: Op;
  /** Ops of one edit share it; rows from before edits were recorded use `batch:<batchId>`. */
  eventId: string;
  /** The edit's name; null for rows from before edits were recorded. */
  label: string | null;
  /** When the op was stored, in ms. */
  at: number;
}

export interface ChangeSet {
  /** The first seq, as a string. */
  id: string;
  name: string;
  kind: 'structural' | 'edit';
  firstSeq: number;
  lastSeq: number;
  opCount: number;
  startedAt: number;
  endedAt: number;
  /** No later edit can join it. */
  closed: boolean;
  impact: ChangeImpact;
}

interface Edit {
  entries: OpLogEntry[];
  structural: boolean;
}

const editName = (edit: Edit): string =>
  edit.entries[0]?.label ?? opTypesLabel(edit.entries.map((entry) => entry.op));

function mergeImpact(entries: readonly OpLogEntry[]): ChangeImpact {
  const sets = {
    nodes: new Set<string>(),
    components: new Set<string>(),
    tokens: new Set<string>(),
    packs: new Set<string>(),
  };
  for (const entry of entries) {
    const impact = opImpact(entry.op);
    for (const key of ['nodes', 'components', 'tokens', 'packs'] as const) {
      for (const value of impact[key]) sets[key].add(value);
    }
  }
  return {
    nodes: [...sets.nodes],
    components: [...sets.components],
    tokens: [...sets.tokens],
    packs: [...sets.packs],
  };
}

function toChangeSet(edits: readonly Edit[], closed: boolean): ChangeSet {
  const entries = edits.flatMap((edit) => edit.entries);
  const first = entries[0]!;
  const last = entries.at(-1)!;
  const structural = edits[0]!.structural;
  const name = editName(edits[0]!);
  return {
    id: String(first.seq),
    name: edits.length > 1 ? `${name} 외 ${edits.length - 1}개` : name,
    kind: structural ? 'structural' : 'edit',
    firstSeq: first.seq,
    lastSeq: last.seq,
    opCount: entries.length,
    startedAt: first.at,
    endedAt: last.at,
    closed,
    impact: mergeImpact(entries),
  };
}

/**
 * Cuts `log` (in seq order) into change sets, oldest first. `closes` are the
 * seqs after which the user closed the open set; `now` decides whether the
 * last set has gone idle.
 */
export function groupChangeSets(
  log: readonly OpLogEntry[],
  closes: readonly number[],
  now: number,
  idleMs: number = CHANGE_SET_IDLE_MS,
): ChangeSet[] {
  // ① A run of the same eventId is one edit.
  const edits: Edit[] = [];
  for (const entry of log) {
    const current = edits.at(-1);
    if (current !== undefined && current.entries[0]!.eventId === entry.eventId) {
      current.entries.push(entry);
      current.structural ||= isStructuralOp(entry.op);
    } else {
      edits.push({ entries: [entry], structural: isStructuralOp(entry.op) });
    }
  }

  const closedBetween = (afterSeq: number, beforeSeq: number): boolean =>
    closes.some((seq) => seq >= afterSeq && seq < beforeSeq);

  const groups: { edits: Edit[]; structural: boolean }[] = [];
  for (const edit of edits) {
    const open = groups.at(-1);
    const previous = open?.edits.at(-1)?.entries.at(-1);
    const joins =
      !edit.structural &&
      open !== undefined &&
      !open.structural &&
      previous !== undefined &&
      edit.entries[0]!.at - previous.at < idleMs &&
      !closedBetween(previous.seq, edit.entries[0]!.seq);
    if (joins) open.edits.push(edit);
    else groups.push({ edits: [edit], structural: edit.structural });
  }

  return groups.map((group, index) => {
    if (index < groups.length - 1) return toChangeSet(group.edits, true);
    const last = group.edits.at(-1)!.entries.at(-1)!;
    const closed =
      group.structural || now - last.at >= idleMs || closes.some((seq) => seq >= last.seq);
    return toChangeSet(group.edits, closed);
  });
}
