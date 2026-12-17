// @vitest-environment jsdom
import type { ComponentManifest } from '@linkly/registry';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, type ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { manifests } from './manifests';
import { MuiButton } from './mui/MuiButton';
import { MuiCard } from './mui/MuiCard';
import { MuiChip } from './mui/MuiChip';
import { MuiDialog } from './mui/MuiDialog';
import { MuiSelect } from './mui/MuiSelect';
import { MuiTable } from './mui/MuiTable';
import { MuiTabs } from './mui/MuiTabs';

// Vitest globals are off, so Testing Library cannot register its own cleanup.
afterEach(cleanup);

/** Data the canvas may hand over while the user is still editing it. */
const BAD_DATA: unknown[] = ['abc', 42, null, {}, { length: 2 }];
const bad = <T,>(value: unknown): T => value as T;

const LABEL_VALUES = [
  { label: '관리자', value: 'admin' },
  { label: '멤버', value: 'member' },
];

const WRAPPERS: Record<string, ComponentType<Record<string, unknown>>> = {
  Button: MuiButton as ComponentType<Record<string, unknown>>,
  Card: MuiCard as ComponentType<Record<string, unknown>>,
  Chip: MuiChip as ComponentType<Record<string, unknown>>,
  Dialog: MuiDialog as ComponentType<Record<string, unknown>>,
  Select: MuiSelect as ComponentType<Record<string, unknown>>,
  Table: MuiTable as ComponentType<Record<string, unknown>>,
  Tabs: MuiTabs as ComponentType<Record<string, unknown>>,
};

/** Props built from the manifest's `default` values only. */
const defaultProps = (manifest: ComponentManifest): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(manifest.props).flatMap(([key, spec]) =>
      'default' in spec && spec.default !== undefined ? [[key, spec.default]] : [],
    ),
  );

/** The HTML with React's per-render ids (useId) blanked, so two renders compare. */
const withoutIds = (html: string): string =>
  html.replace(/\b(id|for|aria-labelledby|aria-describedby|aria-controls)="[^"]*"/g, '$1=""');

describe('every wrapper', () => {
  it('withoutIds blanks ids and nothing else', () => {
    expect(withoutIds('<label id="«r1»" for="«r2»" class="a">x</label>')).toBe(
      '<label id="" for="" class="a">x</label>',
    );
  });

  it.each(Object.entries(WRAPPERS))(
    '%s renders the same with manifest defaults as with no props, and puts className and data-lc-id on one element',
    (name, Wrapper) => {
      const manifest = manifests[name as keyof typeof manifests] as ComponentManifest;
      const bare = withoutIds(render(createElement(Wrapper)).baseElement.innerHTML);
      cleanup();
      const withDefaults = withoutIds(
        render(createElement(Wrapper, defaultProps(manifest))).baseElement.innerHTML,
      );
      expect(withDefaults).toBe(bare);
      cleanup();
      const { baseElement } = render(
        createElement(Wrapper, {
          ...defaultProps(manifest),
          className: 'extra',
          'data-lc-id': 'n1',
        }),
      );
      const marked = baseElement.querySelector('[data-lc-id="n1"]');
      expect(marked).not.toBeNull();
      expect(marked?.classList).toContain('extra');
    },
  );
});

describe('MuiTable', () => {
  const columns = [
    { key: 'name', header: '이름' },
    { key: 'email', header: '이메일' },
  ];

  it('shows a header per column and a cell per row and column', () => {
    render(
      <MuiTable
        columns={columns}
        rows={[
          { name: 'Jane', email: 'jane@example.com' },
          { name: 'John', email: { nested: true } },
        ]}
      />,
    );
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      '이름',
      '이메일',
    ]);
    const rows = screen.getAllByRole('row').slice(1);
    expect(
      rows.map((tr) =>
        within(tr)
          .getAllByRole('cell')
          .map((td) => td.textContent),
      ),
    ).toEqual([
      ['Jane', 'jane@example.com'],
      ['John', ''],
    ]);
  });

  it('shows emptyText in one cell spanning the columns when there are no rows (boundary)', () => {
    render(<MuiTable columns={columns} rows={[]} emptyText="없음" />);
    const cell = screen.getByRole('cell');
    expect(cell.textContent).toBe('없음');
    expect(cell.getAttribute('colspan')).toBe('2');
  });

  it.each(BAD_DATA)(
    'does not throw on bad columns/rows %j and shows the default empty text',
    (value) => {
      render(<MuiTable columns={bad(value)} rows={bad(value)} />);
      expect(screen.queryAllByRole('columnheader')).toHaveLength(0);
      expect(screen.getByRole('cell').textContent).toBe('데이터가 없습니다');
    },
  );
});

describe('MuiSelect', () => {
  it('lists its options when opened and reports the chosen value', () => {
    const onChange = vi.fn();
    render(<MuiSelect label="역할" options={LABEL_VALUES} value="admin" onChange={onChange} />);
    const combo = screen.getByRole('combobox');
    expect(combo.textContent).toBe('관리자');
    fireEvent.mouseDown(combo);
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['관리자', '멤버']);
    fireEvent.click(options[1] as HTMLElement);
    expect(onChange).toHaveBeenCalledWith('member');
  });

  it('shows nothing chosen for a value no option has, and no options for bad data (boundary)', () => {
    render(<MuiSelect options={bad('abc')} value="ghost" />);
    const combo = screen.getByRole('combobox');
    expect(combo.textContent?.trim().replace(/\u200b/g, '')).toBe('');
    fireEvent.mouseDown(combo);
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });
});

// With disablePortal MUI's modal manager sets aria-hidden on the body child that
// holds the dialog (here the test container), so role queries pass hidden: true.
describe('MuiDialog', () => {
  it('shows its title and children when open', () => {
    render(
      <MuiDialog title="확인">
        <p>정말 지울까요?</p>
      </MuiDialog>,
    );
    expect(screen.getByRole('dialog', { hidden: true })).toBeTruthy();
    expect(screen.getByText('확인')).toBeTruthy();
    expect(screen.getByText('정말 지울까요?')).toBeTruthy();
  });

  it('renders nothing when open is false', () => {
    const { baseElement } = render(
      <MuiDialog open={false} title="확인">
        <p>정말 지울까요?</p>
      </MuiDialog>,
    );
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(baseElement.textContent).toBe('');
  });

  it('stays inside its container (disablePortal), so the canvas iframe shows it', () => {
    const { container } = render(<MuiDialog title="확인" />);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });
});

describe('MuiTabs', () => {
  it('shows a tab per item, selects the value and reports a click', () => {
    const onChange = vi.fn();
    render(<MuiTabs items={LABEL_VALUES} value="member" onChange={onChange} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['관리자', '멤버']);
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    fireEvent.click(tabs[0] as HTMLElement);
    expect(onChange).toHaveBeenCalledWith('admin');
  });

  it.each(BAD_DATA)('shows no tabs for bad items %j (boundary)', (value) => {
    render(<MuiTabs items={bad(value)} value="x" />);
    expect(screen.getByRole('tablist')).toBeTruthy();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
  });
});

describe('MuiButton and MuiChip', () => {
  it('MuiButton shows its label and calls onClick with no arguments', () => {
    const onClick = vi.fn();
    render(<MuiButton label="저장" onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onClick).toHaveBeenCalledWith();
  });

  it('a disabled MuiButton does not call onClick (error path)', () => {
    const onClick = vi.fn();
    render(<MuiButton label="저장" disabled onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('MuiChip shows its label and calls onClick with no arguments', () => {
    const onClick = vi.fn();
    render(<MuiChip label="새 글" onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: '새 글' }));
    expect(onClick).toHaveBeenCalledWith();
  });
});

describe('MuiCard', () => {
  it('puts its children inside the card content', () => {
    const { container } = render(
      <MuiCard className="box">
        <span>안쪽</span>
      </MuiCard>,
    );
    const content = container.querySelector('.box .MuiCardContent-root');
    expect(content?.textContent).toBe('안쪽');
  });
});
