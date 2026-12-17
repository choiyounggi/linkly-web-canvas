import { describe, expect, expectTypeOf, it } from 'vitest';
import { nodeSchema, sizeSchema } from './schema';
import type { CanvasNode, Op, Patch, Size, Style, Value } from './types';

describe('IR types', () => {
  it('Value<T> is the raw value, a token reference or a binding', () => {
    expectTypeOf<Value<number>>().toEqualTypeOf<number | { token: string } | { bind: string }>();
    const values: Value<number>[] = [4, { token: 'space.4' }, { bind: 'row.size' }];
    expect(values).toHaveLength(3);
  });

  it('Size accepts px numbers, fill, hug and percentages only', () => {
    expectTypeOf<'50%'>().toExtend<Size>();
    expectTypeOf<'50px'>().not.toExtend<Size>();
    expect(sizeSchema.safeParse('50%').success).toBe(true);
    expect(sizeSchema.safeParse('50px').success).toBe(false);
  });

  it('Patch<Style> allows null to delete a key but not undefined', () => {
    expectTypeOf<{ width: null }>().toExtend<Patch<Style>>();
    expectTypeOf<{ width: undefined }>().not.toExtend<Patch<Style>>();
    expect(Object.keys({ width: null } satisfies Patch<Style>)).toEqual(['width']);
  });

  it('a node with only the required fields satisfies both the type and the schema', () => {
    const minimal = {
      id: 'n',
      kind: 'frame',
      props: {},
      layout: { mode: 'none' },
      style: {},
      children: [],
    } satisfies CanvasNode;
    expect(nodeSchema.safeParse(minimal).success).toBe(true);
  });

  it('Op is discriminated by t; extraction is a plan of small ops, not an op', () => {
    expectTypeOf<Op['t']>().toEqualTypeOf<
      | 'insert'
      | 'remove'
      | 'move'
      | 'setStyle'
      | 'setLayout'
      | 'setText'
      | 'setProps'
      | 'setEvent'
      | 'setMeta'
      | 'setToken'
      | 'renameToken'
      | 'setPack'
      | 'addPage'
      | 'removePage'
      | 'addComponent'
      | 'removeComponent'
      | 'setComponent'
    >();
    expect(nodeSchema.safeParse({}).success).toBe(false);
  });
});
