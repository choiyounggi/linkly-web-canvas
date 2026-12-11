// Data props in the property panel (T3.6): the rows editor of an unbound prop
// with fields, and the example data box of a bound one.
import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { applyOp, type CanvasDocument, type CanvasNode, type Op } from '@linkly/ir';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { hasKeyProblem, KEY_ERROR, toRows } from './DataRowsEditor';
import { PropsSection } from './PropsSection';
import { checkSample, JSON_ERROR } from './sampleCheck';

const TABLE: PaletteEntry = {
  pack: '@test/pack',
  name: 'Table',
  category: 'test',
  defaultSize: { width: 'fill', height: 'hug' },
  canHaveChildren: false,
  props: {
    columns: {
      type: 'data',
      label: '열',
      shape: 'array',
      fields: { key: 'string', header: 'string' },
    },
    rows: { type: 'data', label: '행', shape: 'array', fieldsFrom: 'columns' },
    stats: {
      type: 'data',
      label: '통계',
      shape: 'array',
      fields: { name: 'string', count: 'number', open: 'boolean' },
    },
  },
};

const tableNode = (props: CanvasNode['props'] = {}): CanvasNode => ({
  id: 't',
  kind: 'instance',
  component: { source: 'pack', pack: '@test/pack', name: 'Table' },
  props,
  layout: { mode: 'none' },
  style: {},
  children: [],
});

const docWith = (node: CanvasNode): CanvasDocument => ({
  schemaVersion: 1,
  pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
  nodes: {
    root: {
      id: 'root',
      kind: 'frame',
      props: {},
      layout: { mode: 'free' },
      style: {},
      children: ['t'],
    },
    t: node,
  },
  components: {},
  tokens: {},
});

/** PropsSection over a live document: each op is applied, so the panel shows its result. */
function setup(props: CanvasNode['props'] = {}, allowed = true) {
  const dispatched = vi.fn<(op: Op) => void>();
  let current = docWith(tableNode(props));
  function Harness() {
    const [doc, setDoc] = useState(current);
    const dispatch = (op: Op) => {
      dispatched(op);
      current = applyOp(current, op).doc;
      setDoc(current);
    };
    return (
      <EditingAllowedContext value={allowed}>
        <PropsSection
          node={doc.nodes['t'] as CanvasNode}
          manifest={{ state: 'found', entry: TABLE }}
          dispatch={dispatch}
        />
      </EditingAllowedContext>
    );
  }
  render(<Harness />);
  return {
    user: userEvent.setup(),
    ops: () => dispatched.mock.calls.map((call) => call[0]),
    props: () => (current.nodes['t'] as CanvasNode).props,
  };
}

const field = (key: string): HTMLElement => {
  const found = screen
    .getAllByTestId('inspector-field')
    .find((element) => element.dataset['field'] === key);
  if (found === undefined) throw new Error(`no field ${key}`);
  return found;
};

describe('rows editor (값 직접 입력)', () => {
  it('adds rows, types cells, moves and deletes them, one setProps each', async () => {
    const { user, ops, props } = setup();
    const columns = within(field('props.columns'));
    await user.click(columns.getByRole('button', { name: '열 추가' }));
    // A blank key is not sent: the alert shows and the typed row stays.
    expect(ops()).toEqual([]);
    expect(columns.getByRole('alert').textContent).toBe(KEY_ERROR);
    await user.type(columns.getByLabelText('열 1행 key'), 'name{Enter}');
    await user.type(columns.getByLabelText('열 1행 header'), '이름{Enter}');
    await user.click(columns.getByRole('button', { name: '열 추가' }));
    await user.type(columns.getByLabelText('열 2행 key'), 'email');
    await user.tab();
    expect(columns.queryByRole('alert')).toBeNull();
    expect(props()['columns']).toEqual([
      { key: 'name', header: '이름' },
      { key: 'email', header: '' },
    ]);
    await user.click(columns.getByRole('button', { name: '열 2행 위로' }));
    expect(props()['columns']).toEqual([
      { key: 'email', header: '' },
      { key: 'name', header: '이름' },
    ]);
    await user.click(columns.getByRole('button', { name: '열 1행 아래로' }));
    await user.click(columns.getByRole('button', { name: '열 1행 삭제' }));
    expect(props()['columns']).toEqual([{ key: 'email', header: '' }]);
    expect(ops().every((op) => op.t === 'setProps')).toBe(true);
    expect(ops()).toHaveLength(6);
  });

  it('refuses a repeated key with the alert, keeps what was typed and sends nothing', async () => {
    const { user, ops } = setup({
      columns: [
        { key: 'name', header: '이름' },
        { key: 'email', header: '메일' },
      ],
    });
    const columns = within(field('props.columns'));
    const second = columns.getByLabelText('열 2행 key') as HTMLInputElement;
    await user.clear(second);
    await user.type(second, 'name{Enter}');
    expect(columns.getByRole('alert').textContent).toBe('열 키가 비었거나 겹칩니다');
    expect(second.value).toBe('name');
    expect(ops()).toEqual([]);
  });

  it('writes numbers from a number cell, ignores one that is not a number, and toggles a checkbox', async () => {
    const { user, ops, props } = setup({ stats: [{ name: 'a', count: 1, open: false }] });
    const stats = within(field('props.stats'));
    const count = stats.getByLabelText('통계 1행 count') as HTMLInputElement;
    await user.clear(count);
    await user.type(count, '12.5{Enter}');
    expect(props()['stats']).toEqual([{ name: 'a', count: 12.5, open: false }]);
    await user.clear(count);
    await user.type(count, 'abc{Enter}');
    expect(count.value).toBe('12.5');
    await user.click(stats.getByLabelText('통계 1행 open'));
    expect(props()['stats']).toEqual([{ name: 'a', count: 12.5, open: true }]);
    // stats is no prop's fieldsFrom: blank names are fine there.
    expect(stats.queryByRole('alert')).toBeNull();
    expect(ops()).toHaveLength(2);
  });

  it('names the add button 열 추가 for columns, 항목 추가 otherwise, and labels the path input', async () => {
    const { user, props } = setup();
    const columns = within(field('props.columns'));
    const stats = within(field('props.stats'));
    expect(columns.getByRole('button', { name: '열 추가' }).textContent).toBe('열 추가');
    expect(columns.queryByRole('button', { name: '항목 추가' })).toBeNull();
    expect(stats.getByRole('button', { name: '항목 추가' }).textContent).toBe('항목 추가');
    expect(stats.queryByRole('button', { name: '열 추가' })).toBeNull();
    // The path input under the rows editor has its own visible label; rows (no fields) keeps its own.
    const path = columns.getByLabelText('데이터 연결 경로');
    expect(path.tagName).toBe('INPUT');
    expect(within(field('props.rows')).getByLabelText('행').tagName).toBe('INPUT');
    expect(within(field('props.rows')).queryByText('데이터 연결 경로')).toBeNull();
    await user.type(path, 'cols{Enter}');
    expect(props()['columns']).toEqual({ bind: 'cols' });
  });

  it('stops at 50 rows: 열 추가 is disabled with a note', async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => ({ key: `k${i}`, header: '' }));
    const { user, ops } = setup({ columns: fifty });
    const columns = within(field('props.columns'));
    const add = columns.getByRole('button', { name: '열 추가' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(columns.getByText('최대 50행입니다')).toBeTruthy();
    await user.click(add);
    expect(ops()).toEqual([]);
    await user.click(columns.getByRole('button', { name: '열 50행 삭제' }));
    expect((columns.getByRole('button', { name: '열 추가' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('shows no rows editor for a data prop without fields, and disables it while editing is blocked', () => {
    setup({}, false);
    expect(within(field('props.rows')).queryByTestId('rows-editor')).toBeNull();
    const add = within(field('props.columns')).getByRole('button', { name: '열 추가' });
    expect((add as HTMLButtonElement).disabled).toBe(true);
  });

  it('toRows and hasKeyProblem read odd values safely', () => {
    expect(toRows(null, { key: 'string' })).toEqual([]);
    expect(toRows([1, { key: 2 }, { key: 'a', x: 1 }], { key: 'string' })).toEqual([
      { key: '' },
      { key: 'a' },
    ]);
    expect(hasKeyProblem([])).toBe(false);
    expect(hasKeyProblem([{ key: ' ' }])).toBe(true);
    expect(hasKeyProblem([{ key: 'a' }, { key: 'a' }])).toBe(true);
  });
});

/** Replaces the box's text (user.type reads `[` and `{` as key descriptors). */
async function paste(user: ReturnType<typeof userEvent.setup>, box: HTMLElement, text: string) {
  await user.clear(box);
  await user.click(box);
  await user.paste(text);
}

describe('example data (예시 데이터)', () => {
  const COLUMNS = [
    { key: 'name', header: '이름' },
    { key: 'email', header: '메일' },
    { key: 'role', header: '역할' },
  ];

  it('applies [] and shows the type made from the columns', async () => {
    const { user, ops } = setup({ columns: COLUMNS, rows: { bind: 'users' } });
    const rows = within(field('props.rows'));
    expect(rows.getByTestId('sample-type').textContent).toBe(
      '생성 타입: Array<{ name: string; email: string; role: string }>',
    );
    await paste(user, rows.getByLabelText('예시 데이터'), '[]');
    await user.click(rows.getByRole('button', { name: '행 예시 데이터 적용' }));
    expect(ops()).toEqual([
      { t: 'setProps', id: 't', patch: { rows: { bind: 'users', sample: [] } } },
    ]);
    expect(rows.getByTestId('sample-type').textContent).toBe(
      '생성 타입: Array<{ name: string; email: string; role: string }>',
    );
  });

  it('applies a row, shows the inferred type, and an emptied box removes the sample', async () => {
    const { user, ops, props } = setup({ rows: { bind: 'users', sample: [] } });
    const rows = within(field('props.rows'));
    const box = rows.getByLabelText('예시 데이터') as HTMLTextAreaElement;
    await paste(user, box, '[{"name": "Kim", "age": 3}]');
    await user.click(rows.getByRole('button', { name: '행 예시 데이터 적용' }));
    expect(props()['rows']).toEqual({ bind: 'users', sample: [{ name: 'Kim', age: 3 }] });
    expect(rows.getByTestId('sample-type').textContent).toBe(
      '생성 타입: Array<{ name: string; age: number }>',
    );
    await user.clear(box);
    await user.click(rows.getByRole('button', { name: '행 예시 데이터 적용' }));
    expect(ops()[1]).toEqual({ t: 'setProps', id: 't', patch: { rows: { bind: 'users' } } });
    expect(props()['rows']).toEqual({ bind: 'users' });
  });

  it('refuses text that is not JSON, keeps it, and sends nothing', async () => {
    const { user, ops } = setup({ rows: { bind: 'users' } });
    const rows = within(field('props.rows'));
    const box = rows.getByLabelText('예시 데이터') as HTMLTextAreaElement;
    await paste(user, box, '[{name: Kim}]');
    await user.click(rows.getByRole('button', { name: '행 예시 데이터 적용' }));
    expect(rows.getByRole('alert').textContent).toBe(JSON_ERROR);
    expect(rows.queryByTestId('sample-type')).toBeNull();
    expect(box.value).toBe('[{name: Kim}]');
    expect(ops()).toEqual([]);
  });

  it('refuses a field holding two types with a sentence naming it', async () => {
    const { user, ops } = setup({ rows: { bind: 'users' } });
    const rows = within(field('props.rows'));
    await paste(user, rows.getByLabelText('예시 데이터'), '[{"id": 1}, {"id": "2"}]');
    await user.click(rows.getByRole('button', { name: '행 예시 데이터 적용' }));
    expect(rows.getByRole('alert').textContent).toBe('"id"에 숫자와 글자 값이 섞여 있습니다');
    expect(ops()).toEqual([]);
  });
});

describe('checkSample', () => {
  const spec = { shape: 'array', fields: { name: 'string' } } as const;

  it('gives the value to write and its type text', () => {
    expect(checkSample('[{"name": "Kim"}]', 'u', spec, {})).toEqual({
      ok: true,
      value: { bind: 'u', sample: [{ name: 'Kim' }] },
      typeText: 'Array<{ name: string }>',
    });
    expect(checkSample('  ', 'u', spec, {})).toEqual({
      ok: true,
      value: { bind: 'u' },
      typeText: 'Array<{ name: string }>',
    });
  });

  it.each<[string, string]>([
    ['{', JSON_ERROR],
    ['"x"', '행 객체 하나 또는 행 객체의 배열이어야 합니다 (값은 글자·숫자·참/거짓·null)'],
    [
      JSON.stringify(Array.from({ length: 51 }, () => ({ name: 'a' }))),
      '행은 최대 50개입니다 (지금 51개)',
    ],
    ['[{"name": {"a": 1}}]', '1번째 행의 "name" 값은 글자·숫자·참/거짓·null만 쓸 수 있습니다'],
    ['[{"__proto__": "x"}]', '키 "__proto__"는 쓸 수 없는 이름입니다'],
    ['[{"name": 1}]', '1번째 행의 "name"는 글자 값이어야 합니다'],
    ['[{"name": "a", "x": 1}]', '1번째 행의 "x"는 이 속성에 없는 필드입니다'],
    ['[{"name": "a"}, {}]', '2번째 행에 "name"가 없습니다'],
    ['{"name": "a"}', '이 속성의 예시 데이터는 배열([…])이어야 합니다'],
  ])('refuses %s', (text, error) => {
    expect(checkSample(text, 'u', spec, {})).toEqual({ ok: false, error });
  });

  it('refuses an array of empty rows, with or without columns; [] still takes the columns', () => {
    const rows = { shape: 'array', fieldsFrom: 'columns' } as const;
    const columns = [{ key: 'name', header: '이름' }];
    for (const text of ['[{}]', '[{}, {}]']) {
      for (const siblings of [{ columns }, {}]) {
        expect(checkSample(text, 'u', rows, siblings)).toEqual({
          ok: false,
          error: '모든 항목이 비어 있습니다',
        });
      }
      expect(checkSample(text, 'u', spec, {})).toEqual({
        ok: false,
        error: '모든 항목이 비어 있습니다',
      });
    }
    expect(checkSample('[]', 'u', rows, { columns })).toEqual({
      ok: true,
      value: { bind: 'u', sample: [] },
      typeText: 'Array<{ name: string }>',
    });
  });
});
