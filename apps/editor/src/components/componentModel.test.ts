import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { OpError, type CanvasDocument, type CanvasNode } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { HANDLER_ERROR, REQUIRED_ERROR } from '../inspector/parse';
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
  EVENT_OR_BINDING_ERROR,
  extractBlockReason,
  PACK_NAME_CLASH_ERROR,
  PAGE_NAME_CLASH_ERROR,
  propNameError,
  RESERVED_PROP_ERROR,
  targetLabel,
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

/** A ui-kit pack component in the palette (the code generator imports it as `Button`). */
const UI_KIT_BUTTON: PaletteEntry = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  category: '기본',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: { label: { type: 'text', label: '라벨', default: '버튼' } },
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

  it('leaves out a style a state or breakpoint layer also sets, keeping the node’s others', () => {
    const doc = makeDoc();
    doc.nodes.title = { ...doc.nodes.title!, states: { hover: { color: '#222222' } } };
    doc.nodes.box = {
      ...doc.nodes.box!,
      style: { background: '#ffffff', color: '#333333' },
      responsive: { mobile: { background: '#eeeeee' } },
    };
    const fields = collectExposeCandidates(doc, ['title', 'box'], null).map(
      (c) => `${c.node}:${c.field}`,
    );
    expect(fields).toEqual(['title:text', 'box:style.color', 'ko:text']);
  });

  it('leaves out every style of a pack instance its manifest styles through className', () => {
    const doc = makeDoc();
    doc.nodes.btn = frame('btn', {
      kind: 'instance',
      component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Button' },
      props: { label: 'Go' },
      style: { background: '#ffffff', color: '#000000' },
      layout: { mode: 'none' },
    });
    doc.nodes.s = { ...doc.nodes.s!, children: [...doc.nodes.s!.children, 'btn'] };
    const fields = (ids: string[]) =>
      collectExposeCandidates(doc, ids, [UI_KIT_BUTTON, WIDGET]).map((c) => `${c.node}:${c.field}`);
    expect(fields(['btn'])).toEqual(['btn:props.label']);
    // A pack the code generator does not know keeps its styles.
    doc.nodes.w = { ...doc.nodes.w!, style: { background: '#ffffff' } };
    expect(fields(['w'])).toContain('w:style.background');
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

describe('targetLabel', () => {
  it('names an exposed value the way the dialog labels its candidate', () => {
    const doc = makeDoc();
    const labels = collectExposeCandidates(doc, ['s'], [WIDGET]).map((c) => c.label);
    expect(targetLabel(doc, { node: 'title', field: 'text' }, [WIDGET])).toBe(labels[0]);
    expect(targetLabel(doc, { node: 'w', field: 'props.label' }, [WIDGET])).toBe('Widget · 글자');
    expect(targetLabel(doc, { node: 'box', field: 'style.background' }, null)).toBe(
      'Stack · 배경색',
    );
  });

  it('falls back to the prop or field name when nothing names it', () => {
    const doc = makeDoc();
    expect(targetLabel(doc, { node: 'w', field: 'props.variant' }, null)).toBe('Widget · variant');
    expect(targetLabel(doc, { node: 'box', field: 'style.paddingTop' }, null)).toBe(
      'Stack · style.paddingTop',
    );
  });

  it('says the node is gone when its target is missing', () => {
    expect(targetLabel(makeDoc(), { node: 'nope', field: 'text' }, null)).toBe(
      '(없는 노드) · text',
    );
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

  it('lets a component keep its own name or change only its case when renamed', () => {
    const doc = makeDoc();
    expect(componentNameError(doc, 'UserRow', 'c_row')).toBeNull();
    expect(componentNameError(doc, 'Userrow', 'c_row')).toBeNull();
    // Another component, or the page and pack rules, still refuse it.
    expect(componentNameError(doc, 'UserRow', 'c_other')).toBe(DUPLICATE_COMPONENT_ERROR);
    expect(componentNameError(doc, 'Home', 'c_row')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'userRow', 'c_row')).toBe(COMPONENT_NAME_ERROR);
  });

  it('refuses the names a page file declares: the page, <Page>View and <Page>ViewProps', () => {
    const doc = makeDoc();
    // Page keys in code-unit order: "a" (소개, no ASCII → Page1), "home" (Home), "team" (Team).
    doc.pages.team = { id: 'team', name: 'Team', route: '/team', root: 'root' };
    doc.pages.a = { id: 'a', name: '소개', route: '/about', root: 'root' };
    expect(componentNameError(doc, 'Team')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'TeamView')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'TeamViewProps')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'Home')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'Page1')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'Page1View')).toBe(PAGE_NAME_CLASH_ERROR);
    // Page2 would be the second page's name only if it had no ASCII letters.
    expect(componentNameError(doc, 'Page2')).toBeNull();
    expect(componentNameError(doc, 'TeamCard')).toBeNull();
    expect(componentNameError(doc, 'TeamViews')).toBeNull();
  });

  it('refuses a ui-kit component’s name from the manifests, before the runtime sends a palette', () => {
    const doc = makeDoc();
    expect(componentNameError(doc, 'Button')).toBe(PACK_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'Text')).toBe(PACK_NAME_CLASH_ERROR);
    // Another pack's component is not imported by generated code.
    expect(componentNameError(doc, 'Widget')).toBeNull();
  });

  it('compares component, page and pack names without case (one folder each on macOS)', () => {
    const doc = makeDoc();
    doc.pages.team = { id: 'team', name: 'Team', route: '/team', root: 'root' };
    // makeDoc has component UserRow.
    expect(componentNameError(doc, 'USERROW')).toBe(DUPLICATE_COMPONENT_ERROR);
    expect(componentNameError(doc, 'Userrow')).toBe(DUPLICATE_COMPONENT_ERROR);
    expect(componentNameError(doc, 'TEAM')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'Teamviewprops')).toBe(PAGE_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'BUTTON')).toBe(PACK_NAME_CLASH_ERROR);
    expect(componentNameError(doc, 'UserRows')).toBeNull();
    // The default name steps past a case-folded clash too.
    doc.nodes.title = { ...doc.nodes.title!, meta: { name: 'userrow' } };
    expect(defaultComponentName(doc, ['title'])).toBe('Userrow2');
  });

  it('starts past a page’s or a pack component’s name', () => {
    const doc = makeDoc();
    doc.pages.title = { id: 'title', name: 'Title', route: '/title', root: 'root' };
    expect(defaultComponentName(doc, ['title'])).toBe('Title2');
    doc.nodes.title = { ...doc.nodes.title!, meta: { name: 'Button' } };
    expect(defaultComponentName(doc, ['title'])).toBe('Button2');
  });

  it('checks a prop name as a unique JS identifier', () => {
    expect(propNameError('titleText', ['bodyText'])).toBeNull();
    expect(propNameError('', [])).toBe(REQUIRED_ERROR);
    expect(propNameError(' title', [])).toBe(HANDLER_ERROR);
    expect(propNameError('2title', [])).toBe(HANDLER_ERROR);
    expect(propNameError('class', [])).toBe(RESERVED_PROP_ERROR);
    expect(propNameError('bodyText', ['bodyText'])).toBe(DUPLICATE_PROP_ERROR);
  });

  it('refuses the names the IR keeps for React and Object.prototype', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'key', 'ref']) {
      expect(propNameError(name, [])).toBe(RESERVED_PROP_ERROR);
    }
    expect(propNameError('keyText', [])).toBeNull();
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

  it('names a component original’s top node apart from the page root', () => {
    const doc = makeDoc();
    expect(extractBlockReason(doc, ['root'], getParent, true)).toBe(
      '페이지 맨 바깥 요소는 컴포넌트로 만들 수 없습니다',
    );
    // cr is c_row's root: no parent, but not the page's.
    expect(extractBlockReason(doc, ['cr'], getParent, true)).toBe(
      '원본의 맨 위 요소는 컴포넌트로 만들 수 없습니다',
    );
    const inOriginal = (id: string) => (id === 'cr_t' ? 'cr' : getParent(id));
    expect(extractBlockReason(doc, ['cr_t', 'cr'], inOriginal, true)).toBe(
      '원본의 맨 위 요소는 컴포넌트로 만들 수 없습니다',
    );
    // An original whose top node is itself an instance of another component.
    doc.components.c_wrap = { id: 'c_wrap', name: 'Wrap', root: 'inst', props: [] };
    expect(detachBlockReason(doc, 'inst', () => undefined, true)).toBe(
      '원본의 맨 위 요소는 분리할 수 없습니다',
    );
  });

  it('blocks a selection with an event or a data binding anywhere inside it', () => {
    const doc = makeDoc();
    // w (inside s) binds variant to data.
    expect(extractBlockReason(doc, ['s'], getParent, true)).toBe(EVENT_OR_BINDING_ERROR);
    expect(extractBlockReason(doc, ['box'], getParent, true)).toBeNull();
    // An event on a descendant.
    doc.nodes.ko = { ...doc.nodes.ko!, events: { onClick: 'handleClick' } };
    expect(extractBlockReason(doc, ['box'], getParent, true)).toBe(EVENT_OR_BINDING_ERROR);
    // A binding in a style.
    doc.nodes.title = { ...doc.nodes.title!, style: { color: { bind: 'user.color' } } };
    expect(extractBlockReason(doc, ['title'], getParent, true)).toBe(EVENT_OR_BINDING_ERROR);
    // An empty events record is no event.
    doc.nodes.ko = { ...doc.nodes.ko!, events: {} };
    expect(extractBlockReason(doc, ['box'], getParent, true)).toBeNull();
  });

  it('blocks a binding in a descendant’s state or breakpoint layer', () => {
    const hover = makeDoc();
    hover.nodes.ko = { ...hover.nodes.ko!, states: { hover: { color: { bind: 'user.color' } } } };
    expect(extractBlockReason(hover, ['box'], getParent, true)).toBe(EVENT_OR_BINDING_ERROR);
    const mobile = makeDoc();
    mobile.nodes.ko = {
      ...mobile.nodes.ko!,
      responsive: { mobile: { background: { bind: 'user.bg' } } },
    };
    expect(extractBlockReason(mobile, ['box'], getParent, true)).toBe(EVENT_OR_BINDING_ERROR);
    // Fixed values in the same layers do not block.
    const fixed = makeDoc();
    fixed.nodes.ko = {
      ...fixed.nodes.ko!,
      states: { hover: { color: '#222222' } },
      responsive: { mobile: { background: '#eeeeee' } },
    };
    expect(extractBlockReason(fixed, ['box'], getParent, true)).toBeNull();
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

  it('has a Korean sentence, without the raw message, for each variant error code', () => {
    expect(errorText(new OpError('UNKNOWN_VARIANT', 'x'), 'f')).toEqual({
      message: '컴포넌트에 없는 변형입니다',
    });
    expect(errorText(new OpError('UNKNOWN_VARIANT_VALUE', 'x'), 'f')).toEqual({
      message: '컴포넌트에 없는 변형 옵션은 고를 수 없습니다',
    });
    expect(errorText(new OpError('TOO_MANY_VARIANT_COMBINATIONS', 'x'), 'f').message).toMatch(
      /^한 요소에 스타일을 준 축들의 옵션 조합이 64개를 넘습니다/,
    );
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
