// Component variants: axis definitions, variant styles on nodes, instance
// values, setComponent cleanup and undo, resolveInstance's order, detach,
// extract and document validation.
import { describe, expect, it } from 'vitest';
import { resolveInstance } from './components';
import { tokenUsages } from './document';
import { OpError } from './errors';
import { createSequentialIdGenerator, type IdGenerator } from './id';
import { isValidPropName } from './names';
import { applyOp, applyOps } from './ops';
import { planDetachInstance, planExtractComponent, planRenameVariant } from './plans';
import { deepFreeze, node, sampleDocument } from './test-helpers';
import type { CanvasDocument, CanvasNode, ComponentDef, Op, VariantDef } from './types';
import { parseDocument, validateDocument } from './validate';
import { chosenOption } from './variants';

const SIZE: VariantDef = { name: 'size', options: ['sm', 'md', 'lg'], default: 'md' };
const TONE: VariantDef = { name: 'tone', options: ['light', 'dark'], default: 'light' };

/**
 * Component `btn` (Button): b_root (frame) ─┬─ b_label (text, exposed as `label`)
 *                                          └─ b_icon (frame, no variant styles)
 * axes size (sm|md|lg, default md) and tone (light|dark, default light).
 */
const BUTTON: ComponentDef = {
  id: 'btn',
  name: 'Button',
  root: 'b_root',
  props: [{ name: 'label', target: { node: 'b_label', field: 'text' } }],
  variants: [SIZE, TONE],
};
const buttonNodes = (): CanvasNode[] => [
  node('b_root', {
    style: { background: '#fff', paddingTop: 8 },
    variantStyles: {
      size: { sm: { paddingTop: 4 }, lg: { paddingTop: 16 } },
      tone: { dark: { background: '#000' } },
    },
    children: ['b_label', 'b_icon'],
  }),
  node('b_label', {
    kind: 'text',
    text: 'Go',
    layout: { mode: 'none' },
    style: { color: '#111' },
    variantStyles: { tone: { dark: { color: '#fff' } } },
  }),
  node('b_icon', { style: { width: 16 } }),
];

const instance = (id: string, props: Record<string, unknown> = {}): CanvasNode =>
  node(id, {
    kind: 'instance',
    component: { source: 'local', id: 'btn' },
    layout: { mode: 'none' },
    props,
  });

/** sampleDocument + Button + instances i_sm (size sm, tone dark) and i_plain (no values) in `free`. */
function withButton(component: ComponentDef = BUTTON, nodes = buttonNodes()): CanvasDocument {
  return applyOps(sampleDocument(), [
    { t: 'addComponent', component, nodes },
    {
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [instance('i_sm', { size: 'sm', tone: 'dark' })],
    },
    { t: 'insert', parent: 'free', index: 1, nodes: [instance('i_plain')] },
  ]).doc;
}

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof OpError) return error.code;
    throw error;
  }
  return undefined;
};

/** Applies op and its inverse; the result must equal the start document. */
const roundTrip = (doc: CanvasDocument, op: Op): CanvasDocument => {
  const { doc: next, inverse } = applyOp(doc, op);
  expect(validateDocument(next)).toEqual([]);
  expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  return next;
};

const addButton = (component: Partial<ComponentDef>, nodes = buttonNodes()): Op => ({
  t: 'addComponent',
  component: { ...BUTTON, ...component },
  nodes,
});

const setVariants = (variants: VariantDef[], extra: Partial<Op> = {}): Op =>
  ({ t: 'setComponent', id: 'btn', patch: { variants }, ...extra }) as Op;

describe('variant axis definitions', () => {
  it('accepts two axes and keeps them on the component', () => {
    const doc = withButton();
    expect(doc.components['btn']?.variants).toEqual([SIZE, TONE]);
    expect(validateDocument(doc)).toEqual([]);
  });

  it.each<[string, VariantDef[]]>([
    ['an axis twice, case ignored', [SIZE, { ...TONE, name: 'Size' }]],
    ['an axis with an exposed prop name, case ignored', [{ ...SIZE, name: 'Label' }]],
  ])('refuses %s with DUPLICATE_NAME', (_, variants) => {
    const op = addButton({ variants }, plainNodes());
    expect(codeOf(() => applyOp(sampleDocument(), op))).toBe('DUPLICATE_NAME');
  });

  it.each<[string, VariantDef]>([
    ['one option', { name: 'size', options: ['sm'], default: 'sm' }],
    ['nine options', { name: 'size', options: 'abcdefghi'.split(''), default: 'a' }],
    ['an option starting with a digit', { name: 'size', options: ['1x', 'md'], default: 'md' }],
    ['an option with a dash', { name: 'size', options: ['x-l', 'md'], default: 'md' }],
    [
      'an option of 33 characters',
      { name: 'size', options: [`a${'b'.repeat(32)}`, 'md'], default: 'md' },
    ],
    ['options differing only in case', { name: 'size', options: ['sm', 'SM'], default: 'sm' }],
    ['a default outside the options', { name: 'size', options: ['sm', 'md'], default: 'lg' }],
    ['a reserved axis name', { name: 'key', options: ['sm', 'md'], default: 'md' }],
    [
      'an axis name that is not an identifier',
      { name: 'my-size', options: ['sm', 'md'], default: 'md' },
    ],
  ])('refuses %s with INVALID_OP', (_, axis) => {
    const op = addButton({ variants: [axis] }, plainNodes());
    expect(codeOf(() => applyOp(sampleDocument(), op))).toBe('INVALID_OP');
  });

  it.each(['children', 'className', 'style'])(
    'refuses %s as an axis name and as an exposed prop name with INVALID_OP',
    (name) => {
      const axis = { ...SIZE, name };
      const add = addButton({ props: [], variants: [axis] }, plainNodes());
      expect(codeOf(() => applyOp(sampleDocument(), add))).toBe('INVALID_OP');
      const props = [{ name, target: { node: 'b_label', field: 'text' as const } }];
      const expose: Op = { t: 'setComponent', id: 'btn', patch: { props } };
      expect(codeOf(() => applyOp(withButton(), expose))).toBe('INVALID_OP');
      expect(isValidPropName(name)).toBe(false);
      expect(isValidPropName(`${name}Text`)).toBe(true);
    },
  );

  it('refuses a fourth axis', () => {
    const axes = ['a', 'b', 'c', 'd'].map((name) => ({ name, options: ['x', 'y'], default: 'x' }));
    expect(
      codeOf(() => applyOp(sampleDocument(), addButton({ variants: axes }, plainNodes()))),
    ).toBe('INVALID_OP');
  });

  it('accepts the limits: three axes, 2 and 8 options, a 32-character option', () => {
    const variants: VariantDef[] = [
      { name: 'a', options: ['x', 'y'], default: 'y' },
      { name: 'b', options: 'abcdefgh'.split(''), default: 'h' },
      { name: 'c', options: [`a${'b'.repeat(31)}`, 'Z9'], default: 'Z9' },
    ];
    const doc = applyOp(sampleDocument(), addButton({ variants }, plainNodes())).doc;
    expect(doc.components['btn']?.variants).toEqual(variants);
  });

  it('refuses a new exposed prop with an axis name (setComponent props)', () => {
    const props = [
      ...BUTTON.props,
      { name: 'Tone', target: { node: 'b_root', field: 'style.background' as const } },
    ];
    expect(
      codeOf(() => applyOp(withButton(), { t: 'setComponent', id: 'btn', patch: { props } })),
    ).toBe('DUPLICATE_NAME');
  });

  it('does not store an empty axis list', () => {
    const added = applyOp(sampleDocument(), addButton({ variants: [] }, plainNodes())).doc;
    expect(added.components['btn']).not.toHaveProperty('variants');
    const cleared = applyOp(withButton(), setVariants([])).doc;
    expect(cleared.components['btn']).not.toHaveProperty('variants');
  });
});

/** Button nodes without variant styles. */
function plainNodes(): CanvasNode[] {
  return buttonNodes().map((n) => {
    const copy = { ...n };
    delete copy.variantStyles;
    return copy;
  });
}

describe('setStyle with a variant', () => {
  it('sets one option layer and its inverse takes it back', () => {
    const next = roundTrip(withButton(), {
      t: 'setStyle',
      id: 'b_icon',
      variant: { axis: 'size', option: 'lg' },
      patch: { width: 24 },
    });
    expect(next.nodes['b_icon']?.variantStyles).toEqual({ size: { lg: { width: 24 } } });
    expect(next.nodes['b_icon']?.style).toEqual({ width: 16 });
  });

  it('drops the emptied layer, axis and key', () => {
    const next = roundTrip(withButton(), {
      t: 'setStyle',
      id: 'b_label',
      variant: { axis: 'tone', option: 'dark' },
      patch: { color: null },
    });
    expect(next.nodes['b_label']).not.toHaveProperty('variantStyles');
  });

  it('refuses a node outside every component with UNKNOWN_VARIANT', () => {
    const op: Op = {
      t: 'setStyle',
      id: 'hero',
      variant: { axis: 'size', option: 'sm' },
      patch: { width: 1 },
    };
    expect(codeOf(() => applyOp(withButton(), op))).toBe('UNKNOWN_VARIANT');
  });

  it.each([
    ['an axis the component lacks', { axis: 'shape', option: 'sm' }],
    ['an option the axis lacks', { axis: 'size', option: 'xl' }],
  ])('refuses %s with UNKNOWN_VARIANT', (_, variant) => {
    const op: Op = { t: 'setStyle', id: 'b_icon', variant, patch: { width: 1 } };
    expect(codeOf(() => applyOp(withButton(), op))).toBe('UNKNOWN_VARIANT');
  });

  it.each([
    ['bp', { bp: 'tablet' as const }],
    ['state', { state: 'hover' as const }],
  ])('refuses a variant combined with %s as INVALID_OP', (_, scope) => {
    const op = {
      t: 'setStyle',
      id: 'b_icon',
      variant: { axis: 'size', option: 'sm' },
      ...scope,
      patch: { width: 1 },
    } as Op;
    expect(codeOf(() => applyOp(withButton(), op))).toBe('INVALID_OP');
  });

  it('counts a token in a variant layer as used', () => {
    const doc = applyOp(withButton(), {
      t: 'setStyle',
      id: 'b_icon',
      variant: { axis: 'tone', option: 'dark' },
      patch: { background: { token: 'color.primary' } },
    }).doc;
    expect(tokenUsages(doc, 'color.primary')).toContainEqual({
      nodeId: 'b_icon',
      path: ['variantStyles', 'tone', 'dark', 'background'],
    });
    expect(codeOf(() => applyOp(doc, { t: 'setToken', name: 'color.primary', value: null }))).toBe(
      'TOKEN_IN_USE',
    );
    const missing: Op = {
      t: 'setStyle',
      id: 'b_icon',
      variant: { axis: 'tone', option: 'dark' },
      patch: { background: { token: 'nope' } },
    };
    expect(codeOf(() => applyOp(doc, missing))).toBe('TOKEN_NOT_FOUND');
  });
});

describe('variant combinations', () => {
  const axis = (name: string, count: number): VariantDef => ({
    name,
    options: 'abcdefgh'.slice(0, count).split(''),
    default: 'a',
  });
  const styleOn = (axisName: string): Op => ({
    t: 'setStyle',
    id: 'b_icon',
    variant: { axis: axisName, option: 'a' },
    patch: { width: 1 },
  });
  const withAxes = (variants: VariantDef[]): CanvasDocument =>
    applyOp(sampleDocument(), addButton({ variants }, plainNodes())).doc;

  it('allows exactly 64 combinations on one node', () => {
    const doc = withAxes([axis('p', 4), axis('q', 4), axis('r', 4)]);
    const next = applyOps(doc, [styleOn('p'), styleOn('q'), styleOn('r')]).doc;
    expect(Object.keys(next.nodes['b_icon']?.variantStyles ?? {})).toEqual(['p', 'q', 'r']);
  });

  it('refuses a style that takes a node past 64 combinations', () => {
    const doc = applyOps(withAxes([axis('p', 8), axis('q', 8), axis('r', 2)]), [
      styleOn('p'),
      styleOn('q'),
    ]).doc;
    expect(codeOf(() => applyOp(doc, styleOn('r')))).toBe('TOO_MANY_VARIANT_COMBINATIONS');
  });

  it('refuses an added option that takes a node past 64', () => {
    const doc = applyOps(withAxes([axis('p', 4), axis('q', 4), axis('r', 4)]), [
      styleOn('p'),
      styleOn('q'),
      styleOn('r'),
    ]).doc;
    const grown = [axis('p', 5), axis('q', 4), axis('r', 4)];
    expect(codeOf(() => applyOp(doc, setVariants(grown)))).toBe('TOO_MANY_VARIANT_COMBINATIONS');
  });

  it('does not count axes the node has no style on', () => {
    const doc = applyOp(withAxes([axis('p', 8), axis('q', 8), axis('r', 8)]), styleOn('p')).doc;
    expect(validateDocument(doc)).toEqual([]);
  });
});

describe('instance variant values', () => {
  it('sets an option on an instance and undoes it', () => {
    const next = roundTrip(withButton(), { t: 'setProps', id: 'i_plain', patch: { size: 'lg' } });
    expect(next.nodes['i_plain']?.props).toEqual({ size: 'lg' });
  });

  it.each<[string, unknown]>([
    ['an option the axis lacks', 'xl'],
    ['an option of another axis', 'dark'],
    ['a token', { token: 'space.4' }],
    ['a binding', { bind: 'user.size' }],
    ['a number', 1],
  ])('refuses %s with UNKNOWN_VARIANT_VALUE', (_, value) => {
    const op: Op = { t: 'setProps', id: 'i_plain', patch: { size: value } };
    expect(codeOf(() => applyOp(withButton(), op))).toBe('UNKNOWN_VARIANT_VALUE');
  });

  it('still refuses a key that is neither a prop nor an axis', () => {
    const op: Op = { t: 'setProps', id: 'i_plain', patch: { shape: 'sm' } };
    expect(codeOf(() => applyOp(withButton(), op))).toBe('UNKNOWN_INSTANCE_PROP');
  });

  it('always allows deleting a value', () => {
    const next = roundTrip(withButton(), { t: 'setProps', id: 'i_sm', patch: { size: null } });
    expect(next.nodes['i_sm']?.props).toEqual({ tone: 'dark' });
  });

  it('refuses an inserted instance with a bad value', () => {
    const op: Op = {
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [instance('i_bad', { size: 'xl' })],
    };
    expect(codeOf(() => applyOp(withButton(), op))).toBe('UNKNOWN_VARIANT_VALUE');
  });
});

describe('setComponent and variant cleanup', () => {
  it('removing an axis drops its node styles and instance values; undo puts them back', () => {
    const doc = withButton();
    const { doc: next, inverse } = applyOp(doc, setVariants([SIZE]));
    expect(next.nodes['b_root']?.variantStyles).toEqual({
      size: { sm: { paddingTop: 4 }, lg: { paddingTop: 16 } },
    });
    expect(next.nodes['b_label']).not.toHaveProperty('variantStyles');
    expect(next.nodes['i_sm']?.props).toEqual({ size: 'sm' });
    expect(validateDocument(next)).toEqual([]);
    expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  });

  it('removing an option drops its layer and the instances that chose it', () => {
    const doc = applyOp(withButton(), { t: 'setProps', id: 'i_plain', patch: { size: 'lg' } }).doc;
    const smaller = { ...SIZE, options: ['sm', 'md'] };
    const { doc: next, inverse } = applyOp(doc, setVariants([smaller, TONE]));
    expect(next.nodes['b_root']?.variantStyles?.['size']).toEqual({ sm: { paddingTop: 4 } });
    expect(next.nodes['i_plain']?.props).toEqual({});
    expect(next.nodes['i_sm']?.props).toEqual({ size: 'sm', tone: 'dark' });
    expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  });

  it('drops a removed axis value even when a new exposed prop takes its name; undo restores it', () => {
    const labelAxis: VariantDef = { name: 'label', options: ['sm', 'md'], default: 'md' };
    const doc = applyOps(sampleDocument(), [
      addButton({ props: [], variants: [labelAxis] }, plainNodes()),
      { t: 'insert', parent: 'free', index: 0, nodes: [instance('i_x', { label: 'sm' })] },
    ]).doc;
    const swap: Op = { t: 'setComponent', id: 'btn', patch: { props: BUTTON.props, variants: [] } };
    const { doc: next, inverse } = applyOp(doc, swap);
    expect(next.nodes['i_x']?.props).toEqual({});
    expect(validateDocument(next)).toEqual([]);
    expect(applyOp(next, inverse).doc.nodes['i_x']?.props).toEqual({ label: 'sm' });
    expect(applyOp(next, inverse).doc).toStrictEqual(doc);
    const given = applyOp(doc, { ...swap, instanceProps: { i_x: { label: 'Hi' } } }).doc;
    expect(given.nodes['i_x']?.props).toEqual({ label: 'Hi' });
  });

  it('changing only a default removes nothing', () => {
    const doc = withButton();
    const next = roundTrip(doc, setVariants([{ ...SIZE, default: 'lg' }, TONE]));
    expect(next.nodes['b_root']).toBe(doc.nodes['b_root']);
    expect(next.nodes['i_sm']).toBe(doc.nodes['i_sm']);
    expect(next.components['btn']?.variants?.[0]?.default).toBe('lg');
  });

  it('an empty axis list removes every variant style and value; undo restores all', () => {
    const doc = withButton();
    const next = roundTrip(doc, setVariants([]));
    expect(next.nodes['b_root']).not.toHaveProperty('variantStyles');
    expect(next.nodes['i_sm']?.props).toEqual({});
  });

  it('adds axes to a component that had none and undoes it', () => {
    const doc = applyOp(sampleDocument(), addButton({ variants: [] }, plainNodes())).doc;
    const next = roundTrip(doc, setVariants([TONE]));
    expect(next.components['btn']?.variants).toEqual([TONE]);
  });

  it('replaces node variant styles with variantStyles and undoes it', () => {
    const next = roundTrip(
      withButton(),
      setVariants([SIZE, TONE], {
        variantStyles: { b_icon: { size: { sm: { width: 8 } } }, b_root: null },
      } as Partial<Op>),
    );
    expect(next.nodes['b_icon']?.variantStyles).toEqual({ size: { sm: { width: 8 } } });
    expect(next.nodes['b_root']).not.toHaveProperty('variantStyles');
  });

  it('refuses variantStyles for a node outside the tree, or on an unknown axis', () => {
    const outside = {
      t: 'setComponent',
      id: 'btn',
      patch: {},
      variantStyles: { hero: null },
    } as Op;
    expect(codeOf(() => applyOp(withButton(), outside))).toBe('INVALID_OP');
    const unknown = {
      t: 'setComponent',
      id: 'btn',
      patch: {},
      variantStyles: { b_icon: { shape: { round: { width: 1 } } } },
    } as Op;
    expect(codeOf(() => applyOp(withButton(), unknown))).toBe('UNKNOWN_VARIANT');
  });

  it('refuses instanceProps with a value outside the new options', () => {
    const op = setVariants([SIZE, TONE], {
      instanceProps: { i_plain: { size: 'xl' } },
    } as Partial<Op>);
    expect(codeOf(() => applyOp(withButton(), op))).toBe('UNKNOWN_VARIANT_VALUE');
  });
});

describe('nodes with variant styles move only inside their component', () => {
  it('refuses inserting one into a page', () => {
    const op: Op = {
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [node('stray', { variantStyles: { size: { sm: { width: 1 } } } })],
    };
    expect(codeOf(() => applyOp(withButton(), op))).toBe('UNKNOWN_VARIANT');
  });

  it('refuses moving one out of its component', () => {
    const doc = applyOp(withButton(), {
      t: 'setStyle',
      id: 'b_icon',
      variant: { axis: 'size', option: 'sm' },
      patch: { width: 8 },
    }).doc;
    const op: Op = { t: 'move', id: 'b_icon', parent: 'free', index: 0 };
    expect(codeOf(() => applyOp(doc, op))).toBe('UNKNOWN_VARIANT');
  });

  it('inserts one inside the component and moves it within, both undoable', () => {
    const inserted = roundTrip(withButton(), {
      t: 'insert',
      parent: 'b_icon',
      index: 0,
      nodes: [node('dot', { variantStyles: { tone: { dark: { opacity: 0.5 } } } })],
    });
    roundTrip(inserted, { t: 'move', id: 'dot', parent: 'b_root', index: 0 });
  });
});

describe('resolveInstance with variants', () => {
  it('applies the chosen options over the base style', () => {
    const { nodes } = resolveInstance(withButton(), 'i_sm');
    expect(nodes['b_root']?.style).toEqual({ background: '#000', paddingTop: 4 });
    expect(nodes['b_label']?.style).toEqual({ color: '#fff' });
  });

  it('uses each axis default when the instance chose nothing', () => {
    const doc = withButton();
    expect(resolveInstance(doc, 'i_plain').nodes['b_root']).toBe(doc.nodes['b_root']);
    const lgDefault = applyOp(doc, setVariants([{ ...SIZE, default: 'lg' }, TONE])).doc;
    expect(resolveInstance(lgDefault, 'i_plain').nodes['b_root']?.style).toEqual({
      background: '#fff',
      paddingTop: 16,
    });
  });

  it('merges axes in definition order, later axes winning', () => {
    const nodes = buttonNodes();
    nodes[0] = {
      ...(nodes[0] as CanvasNode),
      variantStyles: {
        size: { sm: { background: '#111' } },
        tone: { dark: { background: '#222' } },
      },
    };
    const sizeFirst = withButton(BUTTON, nodes);
    expect(resolveInstance(sizeFirst, 'i_sm').nodes['b_root']?.style.background).toBe('#222');
    const toneFirst = withButton({ ...BUTTON, variants: [TONE, SIZE] }, nodes);
    expect(resolveInstance(toneFirst, 'i_sm').nodes['b_root']?.style.background).toBe('#111');
  });

  it('lets an instance style override win over the variant style', () => {
    const exposed: ComponentDef = {
      ...BUTTON,
      props: [
        ...BUTTON.props,
        { name: 'bg', target: { node: 'b_root', field: 'style.background' } },
      ],
    };
    const doc = applyOp(withButton(exposed), {
      t: 'setProps',
      id: 'i_sm',
      patch: { bg: '#f00' },
    }).doc;
    expect(resolveInstance(doc, 'i_sm').nodes['b_root']?.style).toEqual({
      background: '#f00',
      paddingTop: 4,
    });
  });

  it('ignores a stored value that is not an option', () => {
    const doc = withButton();
    const broken: CanvasDocument = {
      ...doc,
      nodes: { ...doc.nodes, i_plain: instance('i_plain', { size: 'xl' }) },
    };
    expect(resolveInstance(broken, 'i_plain').nodes['b_root']).toBe(doc.nodes['b_root']);
  });
});

describe('chosenOption', () => {
  it('uses a value that is one of the axis options', () => {
    expect(chosenOption(SIZE, { size: 'lg' })).toBe('lg');
  });

  it.each<[string, unknown]>([
    ['a number', 1],
    ['null', null],
    ["another axis's option", 'dark'],
    ['an object', { token: 'sm' }],
    ['an option in another case', 'SM'],
  ])('falls back to the default for %s', (_, value) => {
    expect(chosenOption(SIZE, { size: value })).toBe('md');
  });

  it('falls back to the default when the instance has no value', () => {
    expect(chosenOption(SIZE, {})).toBe('md');
    expect(chosenOption(SIZE, { tone: 'sm' })).toBe('md');
  });
});

let plans = 0;
const freshIds = (): IdGenerator => {
  const tag = `v${plans++}`;
  const next = createSequentialIdGenerator();
  return (prefix) => `${tag}${next(prefix)}`;
};

describe('planDetachInstance with variants', () => {
  it('bakes the chosen options into the copies and drops variantStyles', () => {
    const doc = deepFreeze(withButton());
    const ops = planDetachInstance(doc, { id: 'i_sm', newId: freshIds() });
    const next = applyOps(doc, ops).doc;
    expect(validateDocument(next)).toEqual([]);
    const insert = ops[1] as Extract<Op, { t: 'insert' }>;
    const [root, label, icon] = insert.nodes;
    expect(root?.style).toEqual({ background: '#000', paddingTop: 4 });
    expect(label?.style).toEqual({ color: '#fff' });
    expect(icon?.style).toEqual({ width: 16 });
    expect(insert.nodes.some((n) => n.variantStyles !== undefined)).toBe(false);
  });

  it('bakes the defaults for an instance that chose nothing', () => {
    const doc = withButton(BUTTON, [
      { ...(buttonNodes()[0] as CanvasNode), variantStyles: { size: { md: { paddingTop: 12 } } } },
      ...buttonNodes().slice(1),
    ]);
    const insert = planDetachInstance(doc, { id: 'i_plain', newId: freshIds() })[1] as Extract<
      Op,
      { t: 'insert' }
    >;
    expect(insert.nodes[0]?.style).toEqual({ background: '#fff', paddingTop: 12 });
  });

  it("keeps the instance's own variant styles (the outer component's axes) on the copy root", () => {
    const doc = deepFreeze(withCard());
    const ops = planDetachInstance(doc, { id: 'c_btn', newId: freshIds() });
    const { doc: next, inverses } = applyOps(doc, ops);
    expect(validateDocument(next)).toEqual([]);
    const copyRoot = (ops[1] as Extract<Op, { t: 'insert' }>).nodes[0] as CanvasNode;
    expect(next.nodes[copyRoot.id]?.variantStyles).toEqual({ size: { lg: { width: 200 } } });
    expect(next.nodes['c_root']?.children).toEqual([copyRoot.id]);
    expect(resolveInstance(next, 'i_card').nodes[copyRoot.id]?.style.width).toBe(200);
    expect(applyOps(next, inverses).doc).toStrictEqual(doc);
  });
});

/**
 * withButton + component `card` (Card, axis size like Button's): c_root
 * holds c_btn, an instance of Button with variant styles on Card's size
 * (lg: width 200); instance i_card (size lg) in `free`.
 */
function withCard(): CanvasDocument {
  const card: ComponentDef = {
    id: 'card',
    name: 'Card',
    root: 'c_root',
    props: [],
    variants: [SIZE],
  };
  return applyOps(withButton(), [
    {
      t: 'addComponent',
      component: card,
      nodes: [
        node('c_root', { children: ['c_btn'] }),
        { ...instance('c_btn'), variantStyles: { size: { lg: { width: 200 } } } },
      ],
    },
    {
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [
        node('i_card', {
          kind: 'instance',
          component: { source: 'local', id: 'card' },
          layout: { mode: 'none' },
          props: { size: 'lg' },
        }),
      ],
    },
  ]).doc;
}

/** resolveInstance's nodes without variantStyles, which a rename changes by design. */
const resolvedWithoutVariantStyles = (doc: CanvasDocument, id: string): CanvasNode[] =>
  Object.values(resolveInstance(doc, id).nodes).map((resolved) => {
    const copy = { ...resolved };
    delete copy.variantStyles;
    return copy;
  });

describe('planRenameVariant', () => {
  it('renames an axis with its node styles and instance values; undo restores it', () => {
    const doc = deepFreeze(withButton());
    const ops = planRenameVariant(doc, 'btn', { axis: 'size', to: 'scale' });
    expect(ops).toHaveLength(1);
    expect(ops[0]?.t).toBe('setComponent');
    const next = roundTrip(doc, ops[0] as Op);
    expect(next.components['btn']?.variants).toEqual([{ ...SIZE, name: 'scale' }, TONE]);
    expect(next.nodes['b_root']?.variantStyles).toEqual({
      scale: { sm: { paddingTop: 4 }, lg: { paddingTop: 16 } },
      tone: { dark: { background: '#000' } },
    });
    expect(next.nodes['i_sm']?.props).toEqual({ scale: 'sm', tone: 'dark' });
    expect(next.nodes['i_plain']?.props).toEqual({});
    for (const id of ['i_sm', 'i_plain']) {
      expect(resolvedWithoutVariantStyles(next, id)).toEqual(resolvedWithoutVariantStyles(doc, id));
    }
  });

  it('renames an option and its layers and instance values; undo restores it', () => {
    const doc = deepFreeze(withButton());
    const ops = planRenameVariant(doc, 'btn', { axis: 'size', option: 'sm', to: 'small' });
    expect(ops).toHaveLength(1);
    const next = roundTrip(doc, ops[0] as Op);
    expect(next.components['btn']?.variants?.[0]).toEqual({
      name: 'size',
      options: ['small', 'md', 'lg'],
      default: 'md',
    });
    expect(next.nodes['b_root']?.variantStyles?.['size']).toEqual({
      small: { paddingTop: 4 },
      lg: { paddingTop: 16 },
    });
    expect(next.nodes['i_sm']?.props).toEqual({ size: 'small', tone: 'dark' });
    expect(resolvedWithoutVariantStyles(next, 'i_sm')).toEqual(
      resolvedWithoutVariantStyles(doc, 'i_sm'),
    );
  });

  it('renames the default option and the default with it', () => {
    const doc = applyOp(withButton(), {
      t: 'setProps',
      id: 'i_plain',
      patch: { tone: 'light' },
    }).doc;
    const ops = planRenameVariant(doc, 'btn', { axis: 'tone', option: 'light', to: 'bright' });
    const next = roundTrip(doc, ops[0] as Op);
    expect(next.components['btn']?.variants?.[1]).toEqual({
      name: 'tone',
      options: ['bright', 'dark'],
      default: 'bright',
    });
    expect(next.nodes['i_plain']?.props).toEqual({ tone: 'bright' });
    expect(next.nodes['i_sm']?.props).toEqual({ size: 'sm', tone: 'dark' });
    for (const id of ['i_sm', 'i_plain']) {
      expect(resolvedWithoutVariantStyles(next, id)).toEqual(resolvedWithoutVariantStyles(doc, id));
    }
  });

  it("renames an axis in an inner instance's variant styles too", () => {
    const doc = withCard();
    const next = roundTrip(
      doc,
      planRenameVariant(doc, 'card', { axis: 'size', to: 'scale' })[0] as Op,
    );
    expect(next.nodes['c_btn']?.variantStyles).toEqual({ scale: { lg: { width: 200 } } });
    expect(next.nodes['i_card']?.props).toEqual({ scale: 'lg' });
    expect(resolvedWithoutVariantStyles(next, 'i_card')).toEqual(
      resolvedWithoutVariantStyles(doc, 'i_card'),
    );
  });

  it('allows the same name, and the same name in another case', () => {
    const doc = withButton();
    const same = planRenameVariant(doc, 'btn', { axis: 'size', to: 'size' });
    expect(applyOps(doc, same).doc).toEqual(doc);
    const axis = roundTrip(
      doc,
      planRenameVariant(doc, 'btn', { axis: 'size', to: 'Size' })[0] as Op,
    );
    expect(axis.nodes['i_sm']?.props).toEqual({ Size: 'sm', tone: 'dark' });
    const option = roundTrip(
      doc,
      planRenameVariant(doc, 'btn', { axis: 'size', option: 'sm', to: 'SM' })[0] as Op,
    );
    expect(option.nodes['i_sm']?.props).toEqual({ size: 'SM', tone: 'dark' });
    expect(resolvedWithoutVariantStyles(option, 'i_sm')).toEqual(
      resolvedWithoutVariantStyles(doc, 'i_sm'),
    );
  });

  it.each<[string, Parameters<typeof planRenameVariant>[2], string]>([
    ['an axis to another axis name, case ignored', { axis: 'size', to: 'Tone' }, 'DUPLICATE_NAME'],
    ['an axis to an exposed prop name', { axis: 'size', to: 'label' }, 'DUPLICATE_NAME'],
    ['an axis to a reserved name', { axis: 'size', to: 'children' }, 'INVALID_OP'],
    ['an axis to an empty name', { axis: 'size', to: '' }, 'INVALID_OP'],
    [
      'an option to another option, case ignored',
      { axis: 'size', option: 'sm', to: 'LG' },
      'INVALID_OP',
    ],
    ['an option to a bad option name', { axis: 'size', option: 'sm', to: 'x-l' }, 'INVALID_OP'],
    ['an axis the component lacks', { axis: 'shape', to: 'form' }, 'UNKNOWN_VARIANT'],
    ['an option the axis lacks', { axis: 'size', option: 'xl', to: 'huge' }, 'UNKNOWN_VARIANT'],
  ])('refuses renaming %s', (_, rename, code) => {
    const doc = deepFreeze(withButton());
    expect(codeOf(() => planRenameVariant(doc, 'btn', rename))).toBe(code);
  });

  it('refuses a component that does not exist, or has no axes', () => {
    const doc = withButton();
    expect(codeOf(() => planRenameVariant(doc, 'nope', { axis: 'size', to: 'scale' }))).toBe(
      'INVALID_OP',
    );
    const plain = applyOp(sampleDocument(), addButton({ variants: [] }, plainNodes())).doc;
    expect(codeOf(() => planRenameVariant(plain, 'btn', { axis: 'size', to: 'scale' }))).toBe(
      'UNKNOWN_VARIANT',
    );
  });
});

describe('planExtractComponent and variant styles', () => {
  it('refuses a selection holding variant styles with HAS_VARIANT_STYLES', () => {
    const extract = () =>
      planExtractComponent(withButton(), {
        ids: ['b_label'],
        name: 'Label',
        expose: [],
        newId: freshIds(),
      });
    expect(codeOf(extract)).toBe('HAS_VARIANT_STYLES');
  });

  it('extracts a node of the same tree that has none', () => {
    const ops = planExtractComponent(withButton(), {
      ids: ['b_icon'],
      name: 'Icon',
      expose: [],
      newId: freshIds(),
    });
    expect(validateDocument(applyOps(withButton(), ops).doc)).toEqual([]);
  });
});

describe('validateDocument and parseDocument with variants', () => {
  const json = (doc: CanvasDocument): unknown => JSON.parse(JSON.stringify(doc));
  const codes = (doc: CanvasDocument): string[] => validateDocument(doc).map((i) => i.code);
  const withNode = (doc: CanvasDocument, n: CanvasNode): CanvasDocument => ({
    ...doc,
    nodes: { ...doc.nodes, [n.id]: n },
  });

  it('parses a document with variants back to the same document', () => {
    const doc = withButton();
    expect(parseDocument(json(doc))).toEqual({ ok: true, doc });
  });

  it('reports variant styles on a page node as UNKNOWN_VARIANT', () => {
    const doc = withButton();
    const hero = {
      ...(doc.nodes['hero'] as CanvasNode),
      variantStyles: { size: { sm: { width: 1 } } },
    };
    expect(validateDocument(withNode(doc, hero))).toContainEqual(
      expect.objectContaining({
        code: 'UNKNOWN_VARIANT',
        path: ['nodes', 'hero', 'variantStyles'],
      }),
    );
  });

  it('reports an unknown axis or option with its path', () => {
    const doc = withButton();
    const icon = {
      ...(doc.nodes['b_icon'] as CanvasNode),
      variantStyles: { shape: { a: { width: 1 } }, size: { xl: { width: 2 } } },
    };
    const paths = validateDocument(withNode(doc, icon)).map((i) => [i.code, i.path.join('.')]);
    expect(paths).toEqual([
      ['UNKNOWN_VARIANT', 'nodes.b_icon.variantStyles.shape'],
      ['UNKNOWN_VARIANT', 'nodes.b_icon.variantStyles.size.xl'],
    ]);
  });

  it('reports more than 64 combinations', () => {
    const variants = ['p', 'q', 'r'].map((name) => ({
      name,
      options: 'abcde'.split(''),
      default: 'a',
    }));
    const doc = applyOp(sampleDocument(), addButton({ variants }, plainNodes())).doc;
    const icon = {
      ...(doc.nodes['b_icon'] as CanvasNode),
      variantStyles: { p: { a: { width: 1 } }, q: { a: { width: 1 } }, r: { a: { width: 1 } } },
    };
    expect(codes(withNode(doc, icon))).toEqual(['TOO_MANY_VARIANT_COMBINATIONS']);
  });

  it('reports an instance value outside the options as UNKNOWN_VARIANT_VALUE', () => {
    const doc = withNode(withButton(), instance('i_plain', { size: 'xl' }));
    expect(validateDocument(doc)).toEqual([
      expect.objectContaining({
        code: 'UNKNOWN_VARIANT_VALUE',
        path: ['nodes', 'i_plain', 'props', 'size'],
      }),
    ]);
    expect(parseDocument(json(doc)).ok).toBe(false);
  });

  it('reports a bad axis definition as INVALID_COMPONENT_VARIANT', () => {
    const doc = withButton();
    const bad: CanvasDocument = {
      ...doc,
      components: {
        btn: { ...BUTTON, variants: [SIZE, { ...TONE, default: 'grey' }] },
      },
    };
    expect(validateDocument(bad)).toEqual([
      expect.objectContaining({
        code: 'INVALID_COMPONENT_VARIANT',
        path: ['components', 'btn', 'variants', 1],
      }),
    ]);
  });

  it('reads an old document without variants, and drops empty layers and axis lists', () => {
    const doc = withButton();
    const raw = json(doc) as CanvasDocument;
    (raw.components['btn'] as ComponentDef).variants = [];
    for (const n of Object.values(raw.nodes)) delete n.variantStyles;
    (raw.nodes['b_icon'] as CanvasNode).variantStyles = { size: { sm: {} }, tone: {} };
    for (const n of Object.values(raw.nodes)) {
      if (n.kind === 'instance' && n.component?.source === 'local') n.props = {};
    }
    const parsed = parseDocument(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.doc.components['btn']).not.toHaveProperty('variants');
    expect(parsed.doc.nodes['b_icon']).not.toHaveProperty('variantStyles');
  });
});
