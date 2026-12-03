// @vitest-environment jsdom
import type { ComponentManifest } from '@linkly/registry';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement, type ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Button,
  Card,
  Checkbox,
  Heading,
  Image,
  Input,
  Link,
  List,
  Select,
  Table,
  Text,
  Textarea,
  type SelectOption,
  type TableColumn,
  type TableRow,
} from './index';
import { uiKitPack } from './pack';

// Vitest globals are off, so Testing Library cannot register its own cleanup.
afterEach(cleanup);

/** Props built from the manifest's `default` values only. */
const defaultProps = (manifest: ComponentManifest): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(manifest.props).flatMap(([key, spec]) =>
      'default' in spec && spec.default !== undefined ? [[key, spec.default]] : [],
    ),
  );

const kebab = (name: string): string =>
  name.replace(/[A-Z]/g, (c, i: number) => (i === 0 ? '' : '-') + c.toLowerCase());

/** Data the canvas may hand over while the user is still editing it. */
const BAD_DATA: unknown[] = ['abc', 42, null, {}, { length: 2 }];
const bad = <T,>(value: unknown): T => value as T;

const root = (container: HTMLElement): Element => {
  const el = container.firstElementChild;
  if (el === null) throw new Error('nothing rendered');
  return el;
};

describe('default render', () => {
  it.each(uiKitPack.components.map((c) => [c.manifest.name, c] as const))(
    '%s renders from manifest defaults with lk- class, className and data-lc-id on its root',
    (name, { component, manifest }) => {
      const C = component as ComponentType<Record<string, unknown>>;
      const { container } = render(
        createElement(C, { ...defaultProps(manifest), className: 'extra', 'data-lc-id': 'n1' }),
      );
      const el = root(container);
      expect(container.children).toHaveLength(1);
      expect(el.classList).toContain(`lk-${kebab(name)}`);
      expect(el.classList).toContain('extra');
      expect(el.getAttribute('data-lc-id')).toBe('n1');
      expect(el.hasAttribute('style')).toBe(false);
    },
  );

  it('spreads aria-* onto the root and leaves no empty class', () => {
    const { container } = render(<Text aria-label="소개" className="" />);
    expect(root(container).getAttribute('aria-label')).toBe('소개');
    expect(root(container).getAttribute('class')).toBe('lk-text');
  });

  it('Card renders its children, Heading its level, List ordered as <ol>', () => {
    render(
      <Card variant="elevated">
        <Heading text="안녕" level="4" />
        <List ordered items={[{ text: '하나' }, { text: '둘' }]} />
      </Card>,
    );
    expect(screen.getByRole('heading', { level: 4, name: '안녕' }).tagName).toBe('H4');
    expect(screen.getByRole('list').tagName).toBe('OL');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['하나', '둘']);
  });

  it('Table shows strings, numbers and booleans; other values and inherited keys are blank', () => {
    const columns: TableColumn[] = [
      { key: 'name', header: '이름' },
      { key: 'age', header: '나이' },
      { key: 'ok', header: '확인' },
      { key: 'meta', header: '기타' },
      { key: 'constructor', header: '상속' },
    ];
    render(<Table columns={columns} rows={[{ name: '김', age: 30, ok: false, meta: { a: 1 } }]} />);
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      '이름',
      '나이',
      '확인',
      '기타',
      '상속',
    ]);
    expect(screen.getAllByRole('cell').map((td) => td.textContent)).toEqual([
      '김',
      '30',
      'false',
      '',
      '',
    ]);
  });
});

describe('errors', () => {
  it('disabled Button: a click never calls onClick', async () => {
    const onClick = vi.fn();
    render(<Button label="저장" disabled onClick={onClick} />);
    const button = screen.getByRole('button', { name: '저장' });
    await userEvent.setup().click(button);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(0);
    expect(button).toHaveProperty('disabled', true);
  });

  it('enabled Button: a click calls onClick once with no arguments', async () => {
    const onClick = vi.fn();
    render(<Button label="저장" onClick={onClick} />);
    await userEvent.setup().click(screen.getByRole('button', { name: '저장' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith();
  });

  it.each([
    '  JavaScript:alert(1)',
    'java\tscript:alert(1)',
    '\u0000javascript:alert(1)',
    'DATA:text/html,<script>alert(1)</script>',
    ' vbscript:msgbox(1)',
  ])('Link drops the unsafe href %j', (href) => {
    render(<Link label="위험" href={href} />);
    expect(screen.getByText('위험').hasAttribute('href')).toBe(false);
  });

  it('Link keeps a safe href; newTab adds target and rel', () => {
    render(<Link label="밖" href="https://example.com/javascript:x" newTab />);
    const a = screen.getByRole('link', { name: '밖' });
    expect(a.getAttribute('href')).toBe('https://example.com/javascript:x');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it.each(BAD_DATA)('Select with options %j shows only the placeholder, disabled', (value) => {
    render(<Select placeholder="고르세요" options={bad<SelectOption[]>(value)} />);
    const select = screen.getByRole('combobox');
    expect(select).toHaveProperty('disabled', true);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['고르세요']);
  });

  it.each(BAD_DATA)('Table with columns and rows %j shows the empty text', (value) => {
    const { container } = render(
      <Table columns={bad<TableColumn[]>(value)} rows={bad<TableRow[]>(value)} emptyText="없음" />,
    );
    expect(root(container).textContent).toBe('없음');
    expect(container.querySelector('table')).toBeNull();
  });

  it.each(BAD_DATA)('Table rows %j with valid columns shows the empty row', (value) => {
    render(<Table columns={[{ key: 'a', header: 'A' }]} rows={bad<TableRow[]>(value)} />);
    expect(screen.getByRole('cell').textContent).toBe('데이터가 없습니다');
  });

  it.each(BAD_DATA)('List with items %j shows the empty text', (value) => {
    const { container } = render(<List items={bad<{ text: string }[]>(value)} />);
    expect(root(container).tagName).toBe('P');
    expect(root(container).textContent).toBe('항목이 없습니다');
  });

  it('drops malformed items and keeps the well-formed ones', () => {
    render(
      <>
        <Select options={bad([{ label: 'A', value: 'a' }, { label: 1, value: 'b' }, null])} />
        <List items={bad([{ text: '좋음' }, { text: 3 }, 'x'])} />
      </>,
    );
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['선택', 'A']);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['좋음']);
  });

  it('Heading with a level outside 1–6 falls back to h2', () => {
    render(<Heading text="제목" level={bad('9')} />);
    expect(screen.getByRole('heading', { name: '제목' }).tagName).toBe('H2');
  });
});

describe('boundaries', () => {
  const columns: TableColumn[] = [
    { key: 'a', header: 'A' },
    { key: 'b', header: 'B' },
    { key: 'c', header: 'C' },
  ];

  it('Table with an empty rows array shows the empty text across every column', () => {
    render(<Table columns={columns} rows={[]} />);
    const cell = screen.getByRole('cell');
    expect(cell.textContent).toBe('데이터가 없습니다');
    expect(cell.getAttribute('colspan')).toBe('3');
    expect(screen.getAllByRole('columnheader')).toHaveLength(3);
  });

  it('Table with an empty columns array shows only the empty text', () => {
    const { container } = render(<Table columns={[]} rows={[{ a: 1 }]} emptyText="열 없음" />);
    expect(root(container).tagName).toBe('P');
    expect(root(container).textContent).toBe('열 없음');
  });

  it('List with an empty array shows the empty text in a <p>', () => {
    const { container } = render(<List items={[]} emptyText="비었음" />);
    expect(root(container).tagName).toBe('P');
    expect(root(container).textContent).toBe('비었음');
  });

  it('Image with an empty src is a gray placeholder named by alt', () => {
    const { container } = render(<Image src="" alt="로고" />);
    expect(container.querySelector('img')).toBeNull();
    const placeholder = screen.getByRole('img', { name: '로고' });
    expect(placeholder.tagName).toBe('DIV');
    expect(placeholder.classList).toContain('lk-image--placeholder');
  });

  it('Image with a src is an <img> with its fit class', () => {
    render(<Image src="a.png" alt="그림" fit="contain" />);
    const img = screen.getByRole('img', { name: '그림' });
    expect(img.tagName).toBe('IMG');
    expect(img.classList).toContain('lk-image--contain');
  });

  it.each([
    [1, '1'],
    [0, '1'],
    [-5, '1'],
    [50, '50'],
    [51, '50'],
    [2.6, '3'],
    [Number.NaN, '3'],
  ])('Textarea rows %d renders rows="%s"', (rows, expected) => {
    render(<Textarea rows={rows} />);
    expect(screen.getByRole('textbox').getAttribute('rows')).toBe(expected);
  });

  it('Input without a label renders no <label>', () => {
    const { container } = render(<Input />);
    expect(container.querySelector('label')).toBeNull();
    expect(screen.getByRole('textbox')).toBeDefined();
  });
});

describe('forms', () => {
  it('Input calls onChange with the typed string', async () => {
    const onChange = vi.fn();
    render(<Input label="이름" onChange={onChange} />);
    await userEvent.setup().type(screen.getByLabelText('이름'), 'ab');
    expect(onChange.mock.calls).toEqual([['a'], ['ab']]);
  });

  it('Textarea calls onChange with the typed string', async () => {
    const onChange = vi.fn();
    render(<Textarea label="메모" onChange={onChange} />);
    await userEvent.setup().type(screen.getByLabelText('메모'), 'x');
    expect(onChange).toHaveBeenLastCalledWith('x');
  });

  it('Checkbox calls onChange(true), then onChange(false)', async () => {
    const onChange = vi.fn();
    render(<Checkbox label="동의" onChange={onChange} />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText('동의'));
    await user.click(screen.getByText('동의'));
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it('Select calls onChange with the chosen value', async () => {
    const onChange = vi.fn();
    const options = [
      { label: '사과', value: 'apple' },
      { label: '배', value: 'pear' },
    ];
    render(<Select label="과일" options={options} onChange={onChange} />);
    await userEvent.setup().selectOptions(screen.getByLabelText('과일'), '배');
    expect(onChange).toHaveBeenCalledWith('pear');
  });

  it.each([
    ['Input', <Input key="i" label="필드" />],
    ['Textarea', <Textarea key="t" label="필드" />],
    ['Select', <Select key="s" label="필드" options={[{ label: 'A', value: 'a' }]} />],
  ])('%s: clicking the label focuses its control (useId link)', async (_name, element) => {
    render(element);
    await userEvent.setup().click(screen.getByText('필드'));
    expect(document.activeElement).toBe(screen.getByLabelText('필드'));
  });

  it('two Inputs with the same label get different ids', () => {
    render(
      <>
        <Input label="같음" />
        <Input label="같음" />
      </>,
    );
    const [a, b] = screen.getAllByLabelText('같음');
    expect(a?.id).not.toBe('');
    expect(a?.id).not.toBe(b?.id);
  });
});
