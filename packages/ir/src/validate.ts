import {
  fieldFits,
  findComponentCycles,
  isComponentName,
  localComponentOf,
  walk,
} from './components';
import { lookup, nodeTokenRefs } from './document';
import { documentSchema } from './schema';
import type { CanvasDocument, CanvasNode, NodeId } from './types';

export type ValidationCode =
  | 'SCHEMA'
  | 'ID_MISMATCH'
  | 'MISSING_CHILD'
  | 'MISSING_PAGE_ROOT'
  | 'MISSING_COMPONENT_ROOT'
  | 'MULTIPLE_PARENTS'
  | 'CYCLE'
  | 'ORPHAN_NODE'
  | 'INSTANCE_WITHOUT_COMPONENT'
  | 'MISSING_COMPONENT'
  | 'MISSING_TOKEN'
  | 'INVALID_EVENT_HANDLER'
  | 'COMPONENT_CYCLE'
  | 'UNKNOWN_INSTANCE_PROP'
  | 'INVALID_COMPONENT_PROP'
  | 'INVALID_COMPONENT_NAME'
  | 'DUPLICATE_COMPONENT_NAME';

export interface ValidationIssue {
  code: ValidationCode;
  /** Path from the document root, e.g. ['nodes', 'n_1', 'children', 0]. */
  path: (string | number)[];
  message: string;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with yield let static implements interface package private ' +
    'protected public await arguments eval undefined NaN Infinity'
  ).split(' '),
);

/** A JS identifier usable as a prop name (`onCreate`), excluding reserved words. */
export function isValidHandlerName(name: string): boolean {
  return IDENTIFIER.test(name) && !RESERVED.has(name);
}

/**
 * Names a component prop cannot take on top of the handler rules: React keeps
 * `key` and `ref` for itself, and generated code reads `props.<name>`, which
 * for an `Object.prototype` member gives the inherited value when the prop is
 * not passed. A literal list, so browser and server agree.
 */
const RESERVED_PROP_NAMES = new Set([
  'key',
  'ref',
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'toLocaleString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

/** A name a component can expose a value under (`title`). */
export function isValidPropName(name: string): boolean {
  return isValidHandlerName(name) && !RESERVED_PROP_NAMES.has(name);
}

/**
 * Structural and reference checks on a schema-valid document. Returns an
 * empty array when the document is consistent.
 */
export function validateDocument(doc: CanvasDocument): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (code: ValidationCode, path: (string | number)[], message: string): void => {
    issues.push({ code, path, message });
  };

  const roots: NodeId[] = [];
  const refCount = new Map<NodeId, number>();
  const ref = (id: NodeId): void => {
    refCount.set(id, (refCount.get(id) ?? 0) + 1);
  };

  for (const [key, page] of Object.entries(doc.pages)) {
    if (page.id !== key)
      add('ID_MISMATCH', ['pages', key, 'id'], `page key ${key} ≠ id ${page.id}`);
    if (lookup(doc.nodes, page.root) === undefined) {
      add('MISSING_PAGE_ROOT', ['pages', key, 'root'], `page root ${page.root} does not exist`);
    } else {
      roots.push(page.root);
      ref(page.root);
    }
  }
  for (const [key, component] of Object.entries(doc.components)) {
    if (component.id !== key) {
      add('ID_MISMATCH', ['components', key, 'id'], `component key ${key} ≠ id ${component.id}`);
    }
    if (lookup(doc.nodes, component.root) === undefined) {
      add(
        'MISSING_COMPONENT_ROOT',
        ['components', key, 'root'],
        `component root ${component.root} does not exist`,
      );
    } else {
      roots.push(component.root);
      ref(component.root);
    }
  }

  for (const [key, node] of Object.entries(doc.nodes)) {
    const at = ['nodes', key];
    if (node.id !== key) add('ID_MISMATCH', [...at, 'id'], `node key ${key} ≠ id ${node.id}`);
    node.children.forEach((child, i) => {
      if (lookup(doc.nodes, child) === undefined) {
        add('MISSING_CHILD', [...at, 'children', i], `child ${child} does not exist`);
      } else {
        ref(child);
      }
    });
    if (node.kind === 'instance' && node.component === undefined) {
      add('INSTANCE_WITHOUT_COMPONENT', [...at, 'component'], `instance ${key} has no component`);
    }
    if (node.component?.source === 'local' && !Object.hasOwn(doc.components, node.component.id)) {
      add(
        'MISSING_COMPONENT',
        [...at, 'component', 'id'],
        `local component ${node.component.id} does not exist`,
      );
    }
    for (const { name, path } of nodeTokenRefs(node)) {
      if (!Object.hasOwn(doc.tokens, name)) {
        add('MISSING_TOKEN', [...at, ...path], `token ${name} does not exist`);
      }
    }
    for (const [event, handler] of Object.entries(node.events ?? {})) {
      if (!isValidHandlerName(handler)) {
        add(
          'INVALID_EVENT_HANDLER',
          [...at, 'events', event],
          `handler ${JSON.stringify(handler)} is not a JS identifier`,
        );
      }
    }
  }

  for (const [id, count] of refCount) {
    if (count > 1)
      add('MULTIPLE_PARENTS', ['nodes', id], `node ${id} is referenced ${count} times`);
  }

  // Cycles: iterative three-colour DFS over every node, reporting each back edge.
  const inCycle = new Set<NodeId>();
  const colour = new Map<NodeId, 'grey' | 'black'>();
  for (const start of Object.keys(doc.nodes)) {
    if (colour.has(start)) continue;
    const path: NodeId[] = [];
    const frames: { id: NodeId; next: number }[] = [{ id: start, next: 0 }];
    colour.set(start, 'grey');
    path.push(start);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1] as { id: NodeId; next: number };
      const children = lookup(doc.nodes, frame.id)?.children ?? [];
      if (frame.next >= children.length) {
        colour.set(frame.id, 'black');
        frames.pop();
        path.pop();
        continue;
      }
      const i = frame.next++;
      const child = children[i] as NodeId;
      if (lookup(doc.nodes, child) === undefined) continue;
      const state = colour.get(child);
      if (state === 'grey') {
        const loop = path.slice(path.indexOf(child));
        for (const id of loop) inCycle.add(id);
        add('CYCLE', ['nodes', frame.id, 'children', i], `cycle: ${[...loop, child].join(' → ')}`);
      } else if (state === undefined) {
        colour.set(child, 'grey');
        path.push(child);
        frames.push({ id: child, next: 0 });
      }
    }
  }

  // Orphans: nodes no page or component root reaches (cycle members already reported).
  const reached = new Set<NodeId>();
  const queue = [...roots];
  while (queue.length > 0) {
    const id = queue.pop() as NodeId;
    if (reached.has(id)) continue;
    reached.add(id);
    for (const child of lookup(doc.nodes, id)?.children ?? []) {
      if (lookup(doc.nodes, child) !== undefined) queue.push(child);
    }
  }
  for (const id of Object.keys(doc.nodes)) {
    if (!reached.has(id) && !inCycle.has(id)) {
      add('ORPHAN_NODE', ['nodes', id], `node ${id} is not reachable from any page or component`);
    }
  }

  validateComponents(doc, add);
  return issues;
}

/** Local component checks: props, overrides on instances, and cycles. */
function validateComponents(
  doc: CanvasDocument,
  add: (code: ValidationCode, path: (string | number)[], message: string) => void,
): void {
  const namedBy = new Map<string, string>();
  for (const [key, component] of Object.entries(doc.components)) {
    const at = ['components', key, 'name'];
    if (!isComponentName(component.name)) {
      add('INVALID_COMPONENT_NAME', at, `${JSON.stringify(component.name)} is not PascalCase`);
    }
    // Case is ignored: each name is a src/components/<Name>/ folder.
    const folded = component.name.toLowerCase();
    const first = namedBy.get(folded);
    if (first === undefined) namedBy.set(folded, key);
    else
      add('DUPLICATE_COMPONENT_NAME', at, `component ${first} is already named ${component.name}`);
  }

  for (const [key, component] of Object.entries(doc.components)) {
    const tree = new Map(walk(doc.nodes, component.root).map((node) => [node.id, node]));
    const names = new Set<string>();
    const targets = new Set<string>();
    component.props.forEach(({ name, target }, i) => {
      const at = ['components', key, 'props', i];
      const node = tree.get(target.node);
      const targetKey = JSON.stringify([target.node, target.field]);
      let problem: string | undefined;
      if (!isValidPropName(name)) problem = `prop name ${JSON.stringify(name)} is not valid`;
      else if (names.has(name)) problem = `prop ${name} appears twice`;
      else if (node === undefined) problem = `prop ${name} targets ${target.node} outside the tree`;
      else if (!fieldFits(node, target.field)) {
        problem = `prop ${name}: ${target.node} (${node.kind}) has no ${target.field}`;
      } else if (targets.has(targetKey)) {
        problem = `prop ${name} shares its target ${target.node} ${target.field}`;
      }
      names.add(name);
      targets.add(targetKey);
      if (problem !== undefined) add('INVALID_COMPONENT_PROP', at, problem);
    });
  }

  for (const [key, node] of Object.entries(doc.nodes)) {
    const componentId = localComponentOf(node);
    const component = componentId === undefined ? undefined : lookup(doc.components, componentId);
    if (component === undefined) continue;
    const exposed = new Set(component.props.map((prop) => prop.name));
    for (const prop of Object.keys(node.props)) {
      if (!exposed.has(prop)) {
        add(
          'UNKNOWN_INSTANCE_PROP',
          ['nodes', key, 'props', prop],
          `component ${component.id} does not expose ${prop}`,
        );
      }
    }
  }

  for (const cycle of findComponentCycles(doc)) {
    add(
      'COMPONENT_CYCLE',
      ['components', cycle[0] as string],
      `component cycle: ${cycle.join(' → ')}`,
    );
  }
}

export type ParseResult =
  { ok: true; doc: CanvasDocument } | { ok: false; issues: ValidationIssue[] };

const isEmpty = (record: object): boolean => Object.keys(record).length === 0;

/** Copy of `record` without the entries whose value is an empty object. */
const withoutEmpty = <T extends object>(record: T): T =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => !isEmpty(value))) as T;

/**
 * Drops empty containers (`meta: {}`, `events: {}`, `responsive: {}`,
 * `responsive.tablet: {}`, `states.hover: {}`, …). The op engine never leaves
 * them behind, so without this an op and its inverse would not give back the
 * parsed document.
 */
function normalizeNode(node: CanvasNode): CanvasNode {
  const out: CanvasNode = { ...node };
  if (out.responsive !== undefined) out.responsive = withoutEmpty(out.responsive);
  if (out.states !== undefined) out.states = withoutEmpty(out.states);
  for (const key of ['responsive', 'states', 'events', 'meta'] as const) {
    const value = out[key];
    if (value !== undefined && isEmpty(value)) delete out[key];
  }
  return out;
}

/**
 * zod schema check, then validateDocument. Each issue carries its path. The
 * returned document has its empty containers removed (see normalizeNode).
 */
export function parseDocument(json: unknown): ParseResult {
  const parsed = documentSchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        code: 'SCHEMA',
        path: issue.path.map((p) => (typeof p === 'symbol' ? String(p) : p)),
        message: issue.message,
      })),
    };
  }
  const doc: CanvasDocument = {
    ...parsed.data,
    nodes: Object.fromEntries(
      Object.entries(parsed.data.nodes).map(([key, node]) => [key, normalizeNode(node)]),
    ),
  };
  const issues = validateDocument(doc);
  return issues.length === 0 ? { ok: true, doc } : { ok: false, issues };
}
