import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { OpError, type CanvasDocument, type CanvasNode } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { HANDLER_ERROR, REQUIRED_ERROR, RESERVED_ERROR } from '../inspector/parse';
import { frame, text } from '../store/testDocument';
import {
  collectExposeCandidates,
  COMPONENT_NAME_ERROR,
  componentNameError,
  defaultComponentName,
  detachBlockReason,
  DUPLICATE_COMPONENT_ERROR,
  DUPLICATE_PROP_ERROR,
  errorText,
  extractBlockReason,
  propNameError,
  toCamelCase,
  toPascalCase,
  uniqueName,
} from './componentModel';

const WIDGET: PaletteEntry = {
  pack: '@test/pack',
  name: 'Widget',
  category: 'test',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: {
    label: { type: 'text', label: '글자', default: '버튼' },
    variant: { type: 'enum', options: ['primary', 'ghost'], default: 'primary' },
    disabled: { type: 'boolean', default: false },
    count: { type: 'number' },
    onClick: { type: 'event', signature: '() => void' },
    items: { type: 'data', shape: 'array' },
    content: { type: 'slot' },
  },
};

const widget = (id: string, props: CanvasNode['props'] = {}): CanvasNode =>
  frame(id, {
    kind: 'instance',
    component: { source: 'pack', pack: '@test/pack', name: 'Widget' },
    props,
    layout: { mode: 'none' },
  });

/**
 * root ─ s ─┬─ title (text "Title", color #111)
 *           ├─ body (text "Body", color token)
 *           ├─ w (Widget, variant bound to data)
 *           └─ box (background #fff) ─ ko (text "제목")
 * root ─ inst (instance of local c_row "UserRow")    c_row's tree: cr ─ cr_t
 * root ─ lockedBox (locked) ─ inLocked
 */
function makeDoc(): CanvasDocument {
  const nodes: Record<string, CanvasNode> = {
    root: frame('root', { children: ['s', 'inst', 'lockedBox'] }),
    s: frame('s', { children: ['title', 'body', 'w', 'box'] }),
    title: { ...text('title', 'Title'), style: { color: '#111111' } },
    body: { ...text('body', 'Body'), style: { color: { token: 'color.text' } } },
    w: widget('w', { label: 'Save', variant: { bind: 'user.kind' } }),
    box: frame('box', { style: { background: '#ffffff' }, children: ['ko'] }),
    ko: text('ko', '제목'),
    inst: frame('inst', {
      kind: 'instance',
      component: { source: 'local', id: 'c_row' },
      layout: { mode: 'none' },
      style: { background: '#000000' },
    }),
    lockedBox: frame('lockedBox', { meta: { locked: true }, children: ['inLocked'] }),
    inLocked: text('inLocked', 'x'),
    cr: frame('cr', { children: ['cr_t'] }),
    cr_t: text('cr_t', 'Row'),
  };
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes,
    components: { c_row: { id: 'c_row', name: 'UserRow', root: 'cr', props: [] } },
    tokens: {},
  };
}

const PARENTS: Record<string, string> = {
  s: 'root',
  title: 's',
  body: 's',
  w: 's',
  box: 's',
  ko: 'box',
  inst: 'root',
  lockedBox: 'root',
  inLocked: 'lockedBox',
};
const getParent = (id: string) => PARENTS[id];

describe('case helpers', () => {
  it('turns labels into PascalCase and camelCase identifiers', () => {
    expect(toPascalCase('user row 2')).toBe('UserRow2');
    expect(toPascalCase('UserRow')).toBe('UserRow');
    expect(toCamelCase('Hello, world!')).toBe('helloWorld');
    expect(toCamelCase('<section>')).toBe('section');
  });

  it('gives "" when nothing ASCII is left and drops leading digits', () => {
    expect(toPascalCase('제목')).toBe('');
    expect(toCamelCase('')).toBe('');
    expect(toPascalCase('1st row')).toBe('StRow');
  });

  it('adds 2, 3, … until the name is free', () => {
    const taken = new Set(['Card', 'Card2']);
    expect(uniqueName('Card', (name) => taken.has(name))).toBe('Card3');
    expect(uniqueName('Row', (name) => taken.has(name))).toBe('Row');
  });
});

describe('collectExposeCandidates', () => {
  it('lists text, pack props and set colors through the descendants, in order', () => {
    const list = collectExposeCandidates(makeDoc(), ['s'], [WIDGET]);
    expect(
      list.map(({ node, field, label, preview, defaultName }) => [
        node,
        field,
        label,
        preview,
        defaultName,
      ]),
    ).toEqual([
      ['title', 'text', 'Title · 글자', 'Title', 'titleText'],
      ['title', 'style.color', 'Title · 글자색', '#111111', 'titleColor'],
      ['body', 'text', 'Body · 글자', 'Body', 'bodyText'],
      ['w', 'props.label', 'Widget · 글자', 'Save', 'widgetLabel'],
      // Unset props preview their spec default, or nothing without one.
      ['w', 'props.disabled', 'Widget · disabled', 'false', 'widgetDisabled'],
      ['w', 'props.count', 'Widget · count', '', 'widgetCount'],
      ['box', 'style.background', 'Stack · 배경색', '#ffffff', 'stackBackground'],
      ['ko', 'text', '제목 · 글자', '제목', 'textText'],
    ]);
  });

  it('lists in document order whatever order the nodes were selected in', () => {
    const doc = makeDoc();
    const fields = (ids: string[]) =>
      collectExposeCandidates(doc, ids, null).map((c) => `${c.node}:${c.field}`);
    expect(fields(['body', 'title'])).toEqual(fields(['title', 'body']));
    expect(fields(['body', 'title'])[0]).toBe('title:text');
    // Default names follow document order too.
    const names = collectExposeCandidates(doc, ['body', 'title'], null).map((c) => c.defaultName);
    expect(names).toEqual(['titleText', 'titleColor', 'bodyText']);
  });

  it('shortens a long or multi-line preview to 24 characters', () => {
    const doc = makeDoc();
    doc.nodes.title = text('title', `첫 줄\n${'가'.repeat(30)}`);
    const [first] = collectExposeCandidates(doc, ['title'], null);
    expect(first?.preview).toBe(`첫 줄 ${'가'.repeat(20)}…`);
  });

  it('leaves out tokens, bindings, event / data / slot props and a local instance’s props', () => {
    const list = collectExposeCandidates(makeDoc(), ['s', 'inst'], [WIDGET]);
    const fields = list.map((candidate) => `${candidate.node}:${candidate.field}`);
    expect(fields).not.toContain('body:style.color');
    expect(fields).not.toContain('w:props.variant');
    expect(fields).not.toContain('w:props.onClick');
    expect(fields).not.toContain('w:props.items');
    expect(fields).not.toContain('w:props.content');
    // The local instance still offers its own (placement-level) background, never props.*.
    expect(fields.filter((field) => field.startsWith('inst:'))).toEqual(['inst:style.background']);
  });

  it('numbers repeated default names and gives nothing for no nodes, unknown ids or no palette', () => {
    const doc = makeDoc();
    doc.nodes.s = { ...doc.nodes.s!, children: ['title', 'body', 'title2'] };
    doc.nodes.title2 = text('title2', 'Title');
    const names = collectExposeCandidates(doc, ['s'], null).map((c) => c.defaultName);
    expect(names).toEqual(['titleText', 'titleColor', 'bodyText', 'titleText2']);
    expect(collectExposeCandidates(doc, [], [WIDGET])).toEqual([]);
    expect(collectExposeCandidates(doc, ['missing'], [WIDGET])).toEqual([]);
    // Without the palette a pack instance offers nothing.
    expect(collectExposeCandidates(doc, ['w'], null)).toEqual([]);
  });
});

describe('component and prop names', () => {
  it('starts from one node’s label in PascalCase, else Component, numbered past taken names', () => {
    const doc = makeDoc();
    expect(defaultComponentName(doc, ['title'])).toBe('Title');
    expect(defaultComponentName(doc, ['title', 'body'])).toBe('Component');
    expect(defaultComponentName(doc, ['ko'])).toBe('Component');
    expect(defaultComponentName(doc, ['inst'])).toBe('UserRow2');
    expect(defaultComponentName(doc, [])).toBe('Component');
  });

  it('accepts a free PascalCase name and refuses others with the dialog’s sentences', () => {
    const doc = makeDoc();
    expect(componentNameError(doc, 'ProfileCard')).toBeNull();
    expect(componentNameError(doc, 'userRow')).toBe(COMPONENT_NAME_ERROR);
    expect(componentNameError(doc, 'User Row')).toBe(COMPONENT_NAME_ERROR);
    expect(componentNameError(doc, '')).toBe(COMPONENT_NAME_ERROR);
    expect(componentNameError(doc, 'UserRow')).toBe(DUPLICATE_COMPONENT_ERROR);
  });

  it('checks a prop name as a unique JS identifier', () => {
    expect(propNameError('titleText', ['bodyText'])).toBeNull();
    expect(propNameError('', [])).toBe(REQUIRED_ERROR);
    expect(propNameError(' title', [])).toBe(HANDLER_ERROR);
    expect(propNameError('2title', [])).toBe(HANDLER_ERROR);
    expect(propNameError('class', [])).toBe(RESERVED_ERROR);
    expect(propNameError('bodyText', ['bodyText'])).toBe(DUPLICATE_PROP_ERROR);
  });
});

describe('block reasons', () => {
  it('lets a selection through, including nodes that are not siblings', () => {
    const doc = makeDoc();
    expect(extractBlockReason(doc, ['title'], getParent, true)).toBeNull();
    expect(extractBlockReason(doc, ['title', 'ko'], getParent, true)).toBeNull();
    expect(detachBlockReason(doc, 'inst', getParent, true)).toBeNull();
  });

  it('blocks editing off, page roots and locked nodes, and detaching a non-instance', () => {
    const doc = makeDoc();
    expect(extractBlockReason(doc, ['title'], getParent, false)).toMatch(/불러오는/);
    expect(extractBlockReason(doc, ['root'], getParent, true)).toMatch(/맨 바깥/);
    expect(extractBlockReason(doc, ['inLocked'], getParent, true)).toBe('잠긴 노드가 있습니다');
    expect(detachBlockReason(doc, 'title', getParent, true)).toMatch(/인스턴스가 아닙니다/);
    expect(detachBlockReason(doc, 'inst', getParent, false)).toMatch(/불러오는/);
    doc.nodes.inst = { ...doc.nodes.inst!, meta: { locked: true } };
    expect(detachBlockReason(doc, 'inst', getParent, true)).toBe('잠긴 노드입니다');
  });

  it('treats an empty or vanished selection as nothing selected', () => {
    const doc = makeDoc();
    expect(extractBlockReason(doc, [], getParent, true)).toBe('선택한 요소가 없습니다');
    expect(extractBlockReason(doc, ['gone'], getParent, true)).toBe('선택한 요소가 없습니다');
    expect(detachBlockReason(doc, 'gone', getParent, true)).toMatch(/인스턴스가 아닙니다/);
  });
});

describe('errorText', () => {
  it('has a Korean sentence for each component error code', () => {
    expect(errorText(new OpError('NOT_SIBLINGS', 'x'), 'f')).toEqual({
      message: '같은 부모 안에 나란히 있는 노드만 묶을 수 있습니다',
    });
    expect(errorText(new OpError('LOCKED', 'x'), 'f').message).toBe('잠긴 노드가 있습니다');
    expect(errorText(new OpError('DUPLICATE_NAME', 'x'), 'f').message).toBe(
      DUPLICATE_COMPONENT_ERROR,
    );
    expect(errorText(new OpError('COMPONENT_CYCLE', 'x'), 'f').message).toBe(
      '컴포넌트가 자기 자신을 포함하게 됩니다',
    );
    expect(errorText(new OpError('PROP_TARGET_IN_USE', 'x'), 'f').message).toMatch(/옮길 수 없/);
  });

  it('falls back with the raw message for other errors and non-errors', () => {
    expect(
      errorText(new OpError('INVALID_OP', 'bad prop'), '컴포넌트를 만들지 못했습니다'),
    ).toEqual({
      message: '컴포넌트를 만들지 못했습니다',
      detail: 'INVALID_OP: bad prop',
    });
    expect(errorText('TRANSACTION_ACTIVE', 'f')).toEqual({
      message: 'f',
      detail: 'TRANSACTION_ACTIVE',
    });
    expect(errorText(null, 'f')).toEqual({ message: 'f', detail: 'null' });
  });
});
