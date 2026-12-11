import { applyOp, OpError, type CanvasDocument, type ComponentDef } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { variantDocument } from '../canvas/componentTestDocument';
import {
  addAxisOp,
  addOptionOp,
  MAX_AXES,
  MAX_OPTIONS,
  MIN_OPTIONS,
  removeAxisOp,
  removeOptionOp,
  renameVariantOp,
  setDefaultOp,
  variantErrorText,
  variantRemoval,
} from './variantManage';

const row = (doc: CanvasDocument): ComponentDef => doc.components['cmp_row']!;

describe('variant ops', () => {
  it('adds an axis after the others with its first option as default', () => {
    const doc = variantDocument();
    const next = applyOp(doc, addAxisOp(row(doc), 'shape', ['round', 'square'])).doc;
    expect(row(next).variants!.at(-1)).toEqual({
      name: 'shape',
      options: ['round', 'square'],
      default: 'round',
    });
  });

  it('adds an option, changes the default, and moves the default off a removed option', () => {
    let doc = variantDocument();
    doc = applyOp(doc, addOptionOp(row(doc), 'tone', 'muted')).doc;
    expect(row(doc).variants![1]!.options).toEqual(['light', 'dark', 'muted']);
    doc = applyOp(doc, setDefaultOp(row(doc), 'tone', 'dark')).doc;
    expect(row(doc).variants![1]!.default).toBe('dark');
    doc = applyOp(doc, removeOptionOp(row(doc), 'tone', 'dark')).doc;
    expect(row(doc).variants![1]).toEqual({
      name: 'tone',
      options: ['light', 'muted'],
      default: 'light',
    });
  });

  it('removes an axis with its styles and instance values, the inverse bringing them back', () => {
    const doc = variantDocument();
    const result = applyOp(doc, removeAxisOp(row(doc), 'size'));
    expect(row(result.doc).variants!.map((axis) => axis.name)).toEqual(['tone']);
    expect(result.doc.nodes['row']!.variantStyles).toEqual({
      tone: doc.nodes['row']!.variantStyles!['tone'],
    });
    expect(result.doc.nodes['inst2']!.props).toEqual({ title: 'Bob' });
    expect(applyOp(result.doc, result.inverse).doc).toEqual(doc);
  });

  it('renames an option in one op that keeps the instance value and the node style', () => {
    const doc = variantDocument();
    const op = renameVariantOp(doc, 'cmp_row', { axis: 'size', option: 'lg', to: 'large' });
    const result = applyOp(doc, op);
    expect(result.doc.nodes['inst2']!.props['size']).toBe('large');
    expect(result.doc.nodes['row']!.variantStyles!['size']).toEqual({
      large: { background: '#00ff00' },
    });
    expect(applyOp(result.doc, result.inverse).doc).toEqual(doc);
  });

  it('throws the IR refusal for a rename to a taken axis name', () => {
    const doc = variantDocument();
    expect(() => renameVariantOp(doc, 'cmp_row', { axis: 'size', to: 'tone' })).toThrow(OpError);
    expect(() => renameVariantOp(doc, 'cmp_row', { axis: 'size', to: 'title' })).toThrow(
      /DUPLICATE_NAME/,
    );
  });

  it('pins the button limits to what the IR refuses', () => {
    let doc = variantDocument();
    doc = applyOp(doc, addAxisOp(row(doc), 'shape', ['a', 'b'])).doc;
    expect(row(doc).variants).toHaveLength(MAX_AXES);
    expect(() => applyOp(doc, addAxisOp(row(doc), 'extra', ['a', 'b']))).toThrow(OpError);
    const two = row(doc).variants![1]!;
    expect(two.options).toHaveLength(MIN_OPTIONS);
    expect(() => applyOp(doc, removeOptionOp(row(doc), 'tone', 'dark'))).toThrow(OpError);
    for (let i = two.options.length; i < MAX_OPTIONS; i++) {
      doc = applyOp(doc, addOptionOp(row(doc), 'tone', `o${i}`)).doc;
    }
    expect(() => applyOp(doc, addOptionOp(row(doc), 'tone', 'more'))).toThrow(OpError);
  });
});

describe('variantRemoval', () => {
  it('counts the style layers and lists the instances an axis takes with it', () => {
    const doc = variantDocument();
    const size = variantRemoval(doc, row(doc), 'size');
    expect(size.styles).toBe(1);
    expect(size.instances.map((each) => [each.id, each.place, each.value])).toEqual([
      ['inst2', 'Home', 'lg'],
    ]);
  });

  it('counts only one option, and nothing for an option nobody uses', () => {
    const doc = variantDocument();
    expect(variantRemoval(doc, row(doc), 'size', 'lg')).toMatchObject({ styles: 1 });
    expect(variantRemoval(doc, row(doc), 'size', 'lg').instances).toHaveLength(1);
    expect(variantRemoval(doc, row(doc), 'size', 'sm')).toEqual({ styles: 0, instances: [] });
  });

  it('names the next default and counts the instances choosing nothing when the default option goes', () => {
    const doc = variantDocument();
    // inst1 chooses no size; inst2 chooses lg; a value outside the axis counts as none.
    doc.nodes['inst1'] = { ...doc.nodes['inst1']!, props: { size: 'xl' } };
    expect(variantRemoval(doc, row(doc), 'size', 'md')).toEqual({
      styles: 0,
      instances: [],
      defaultChange: { to: 'sm', instances: 1 },
    });
    expect(variantRemoval(doc, row(doc), 'tone', 'light').defaultChange).toEqual({
      to: 'dark',
      instances: 2,
    });
    expect(variantRemoval(doc, row(doc), 'size').defaultChange).toBeUndefined();
  });

  it('erases nothing for an axis the component lacks, or one without styles or values', () => {
    const doc = variantDocument();
    expect(variantRemoval(doc, row(doc), 'shape')).toEqual({ styles: 0, instances: [] });
    const bare = applyOp(doc, addAxisOp(row(doc), 'shape', ['a', 'b'])).doc;
    expect(variantRemoval(bare, row(bare), 'shape')).toEqual({ styles: 0, instances: [] });
  });
});

describe('variantErrorText', () => {
  it('names the duplicate and the name rule in Korean', () => {
    expect(variantErrorText(new OpError('DUPLICATE_NAME', 'x'), '실패').message).toBe(
      '다른 축이나 밖에서 바꿀 수 있는 값과 이름이 겹칩니다',
    );
    expect(variantErrorText(new OpError('INVALID_OP', 'x'), '실패').message).toMatch(
      /^이름은 영문자로 시작하고/,
    );
  });

  it('falls back with the raw message for anything else', () => {
    expect(variantErrorText(new Error('boom'), '실패')).toEqual({
      message: '실패',
      detail: 'boom',
    });
  });
});
