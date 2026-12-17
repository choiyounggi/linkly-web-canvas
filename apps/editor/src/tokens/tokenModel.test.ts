import { OpError, type CanvasDocument } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import {
  DUPLICATE_TOKEN_ERROR,
  errorText,
  TOKEN_NAME_ERROR,
  tokenErrorText,
} from '../components/componentModel';
import { variantDocument } from '../canvas/componentTestDocument';
import { CSS_TEXT_ERROR, NUMBER_ERROR, REQUIRED_ERROR } from '../inspector/parse';
import { frame } from '../store/testDocument';
import {
  convertToken,
  groupTokens,
  kindOf,
  parseTokenValue,
  tokenGroupOf,
  tokenNameError,
  tokenUsageLines,
  tokenValueText,
  usageFieldLabel,
} from './tokenModel';

const TOKENS: CanvasDocument['tokens'] = {
  'space.8': { type: 'number', value: 8, unit: 'px' },
  'color.text': { type: 'color', value: '#111111' },
  'brand.primary': { type: 'color', value: '#2357d9' },
  'spacing.lg': { type: 'number', value: 24, unit: 'px' },
  'space.label': { type: 'string', value: 'gap' },
  'radius.md': { type: 'number', value: 6, unit: 'px' },
  'font.body': { type: 'string', value: 'Inter' },
  'shadow.sm': { type: 'string', value: '0 1px 2px #0003' },
  'line.tight': { type: 'number', value: 1.2, unit: 'none' },
  'space.12': { type: 'number', value: 12, unit: 'px' },
};

describe('groupTokens', () => {
  it('puts every token in one group, in group order, names in code-unit order', () => {
    expect(groupTokens(TOKENS).map(({ group, names }) => [group.label, names])).toEqual([
      ['색', ['brand.primary', 'color.text']],
      ['간격', ['space.12', 'space.8', 'spacing.lg']],
      ['반경', ['radius.md']],
      ['글꼴', ['font.body']],
      ['그림자', ['shadow.sm']],
      ['기타', ['line.tight', 'space.label']],
    ]);
  });

  it('leaves out groups without tokens, and returns [] for no tokens', () => {
    expect(
      groupTokens({ 'font.x': { type: 'string', value: 'a' } }).map((g) => g.group.id),
    ).toEqual(['font']);
    expect(groupTokens({})).toEqual([]);
  });

  it('groups a color token by its type, whatever its name', () => {
    expect(tokenGroupOf('radius.brand', { type: 'color', value: 'red' })).toBe('color');
    expect(tokenGroupOf('space.x', { type: 'string', value: '1' })).toBe('other');
  });
});

describe('token values', () => {
  it('shows px numbers with px and other values as they are', () => {
    expect(tokenValueText({ type: 'number', value: 16, unit: 'px' })).toBe('16px');
    expect(tokenValueText({ type: 'number', value: 1.5, unit: 'none' })).toBe('1.5');
    expect(tokenValueText({ type: 'color', value: '#fff' })).toBe('#fff');
    expect(kindOf({ type: 'number', value: 1, unit: 'none' })).toBe('number-none');
  });

  it('parses each kind and refuses what does not fit', () => {
    expect(parseTokenValue('color', ' #2357d9 ')).toEqual({
      ok: true,
      value: { type: 'color', value: '#2357d9' },
    });
    expect(parseTokenValue('number-px', '12px')).toEqual({
      ok: true,
      value: { type: 'number', value: 12, unit: 'px' },
    });
    expect(parseTokenValue('number-none', '1.25')).toEqual({
      ok: true,
      value: { type: 'number', value: 1.25, unit: 'none' },
    });
    expect(parseTokenValue('string', 'Inter, sans-serif')).toEqual({
      ok: true,
      value: { type: 'string', value: 'Inter, sans-serif' },
    });
    expect(parseTokenValue('color', 'blue')).toMatchObject({ ok: false });
    expect(parseTokenValue('number-none', '2px')).toEqual({ ok: false, error: NUMBER_ERROR });
    expect(parseTokenValue('string', 'a;b')).toEqual({ ok: false, error: CSS_TEXT_ERROR });
  });

  it('needs a value for every kind', () => {
    for (const kind of ['color', 'number-px', 'number-none', 'string'] as const) {
      expect(parseTokenValue(kind, '  ')).toEqual({ ok: false, error: REQUIRED_ERROR });
    }
  });

  it('keeps the value across a kind change when it still parses, else starts over', () => {
    expect(convertToken({ type: 'number', value: 4, unit: 'px' }, 'number-none')).toEqual({
      type: 'number',
      value: 4,
      unit: 'none',
    });
    expect(convertToken({ type: 'color', value: '#123456' }, 'string')).toEqual({
      type: 'string',
      value: '#123456',
    });
    expect(convertToken({ type: 'string', value: 'Inter' }, 'color')).toEqual({
      type: 'color',
      value: '#000000',
    });
    expect(convertToken({ type: 'string', value: '' }, 'number-px')).toEqual({
      type: 'number',
      value: 0,
      unit: 'px',
    });
  });
});

describe('tokenNameError', () => {
  it('accepts a new valid name and the token’s own name', () => {
    expect(tokenNameError(TOKENS, 'color.accent')).toBeNull();
    expect(tokenNameError(TOKENS, 'color.text', 'color.text')).toBeNull();
  });

  it.each([
    ['', REQUIRED_ERROR],
    ['Color.x', TOKEN_NAME_ERROR],
    ['color..x', TOKEN_NAME_ERROR],
    ['a'.repeat(65), TOKEN_NAME_ERROR],
    ['font.body', DUPLICATE_TOKEN_ERROR],
  ])('refuses %j', (name, error) => {
    expect(tokenNameError(TOKENS, name)).toBe(error);
  });

  it('names the token whose CSS variable it would share', () => {
    expect(tokenNameError(TOKENS, 'color-text')).toBe(
      'color.text와 CSS 변수 이름(--color-text)이 겹칩니다',
    );
    expect(tokenNameError(TOKENS, 'color-text', 'color.text')).toBeNull();
  });
});

describe('tokenUsageLines', () => {
  it('reads "<page> · <layer> · <field>" with the layer after the field', () => {
    const doc = variantDocument();
    doc.tokens = { 'color.brand': { type: 'color', value: '#2357d9' } };
    const brand = { token: 'color.brand' };
    const page = Object.values(doc.pages)[0]!;
    const component = Object.values(doc.components)[0]!;
    doc.nodes['tk'] = frame('tk', {
      meta: { name: 'Hero' },
      style: { background: brand },
      responsive: { tablet: { color: brand } },
      states: { hover: { borderColor: brand } },
      layout: {
        mode: 'stack',
        direction: 'row',
        gap: { token: 'space.missing' },
        align: 'start',
        justify: 'start',
        wrap: false,
      },
    });
    doc.nodes[page.root]!.children.push('tk');
    const root = doc.nodes[component.root]!;
    const axis = component.variants![0]!;
    root.variantStyles = { [axis.name]: { [axis.options[1]!]: { background: brand } } };
    const lines = tokenUsageLines(doc, 'color.brand');
    expect(lines.map((line) => [line.place, line.layer, line.field])).toEqual([
      [page.name, 'Hero', '배경색'],
      [page.name, 'Hero', '글자색 (태블릿)'],
      [page.name, 'Hero', '테두리 색 (마우스 올림)'],
      [`${component.name} 원본`, expect.any(String), `배경색 (${axis.name}=${axis.options[1]})`],
    ]);
    expect(lines[0]?.surface).toEqual({ kind: 'page' });
    expect(lines[3]?.surface).toEqual({ kind: 'component', id: component.id });
    expect(new Set(lines.map((line) => line.id)).size).toBe(4);
  });

  it('is empty for a token nobody uses', () => {
    const doc = variantDocument();
    expect(tokenUsageLines(doc, 'nope')).toEqual([]);
  });

  it('labels layout gaps and props, and falls back to the path', () => {
    expect(usageFieldLabel(['layout', 'rowGap'])).toBe('행 간격');
    expect(usageFieldLabel(['responsiveLayout', 'mobile', 'gap'])).toBe('간격 (모바일)');
    expect(usageFieldLabel(['responsiveLayout', 'tablet', 'columnGap'])).toBe('열 간격 (태블릿)');
    expect(usageFieldLabel(['responsiveLayout', 'mobile', 'columns'])).toBe(
      'responsiveLayout.mobile.columns',
    );
    expect(usageFieldLabel(['props', 'tone'])).toBe('tone');
    expect(usageFieldLabel(['style', 'zIndex'])).toBe('style.zIndex');
    expect(usageFieldLabel(['states', 'hover', 'shadow'])).toBe('그림자 (마우스 올림)');
    expect(usageFieldLabel([])).toBe('');
  });
});

describe('token error sentences', () => {
  it.each([
    ['TOKEN_NOT_FOUND', '없는 토큰입니다'],
    ['TOKEN_IN_USE', '쓰는 곳이 있는 토큰은 지울 수 없습니다'],
    ['TOKEN_TYPE_IN_USE', '쓰는 곳이 있는 토큰은 종류를 바꿀 수 없습니다'],
    ['INVALID_TOKEN_NAME', TOKEN_NAME_ERROR],
    ['TOKEN_NAME_COLLISION', '다른 토큰과 CSS 변수 이름이 겹칩니다 (. 과 - 는 같게 취급됩니다)'],
    ['DUPLICATE_NAME', DUPLICATE_TOKEN_ERROR],
  ] as const)('%s reads in Korean in the token panel', (code, message) => {
    expect(tokenErrorText(new OpError(code, 'x'), '실패')).toEqual({ message });
  });

  it('keeps DUPLICATE_NAME about components outside the token panel', () => {
    expect(errorText(new OpError('DUPLICATE_NAME', 'x'), '실패').message).not.toBe(
      DUPLICATE_TOKEN_ERROR,
    );
  });

  it('falls back with the raw message for anything else', () => {
    expect(tokenErrorText(new Error('boom'), '실패')).toEqual({ message: '실패', detail: 'boom' });
    expect(tokenErrorText('IN_TRANSACTION', '실패')).toEqual({
      message: '실패',
      detail: 'IN_TRANSACTION',
    });
  });
});
