// @vitest-environment jsdom
// Renders the generated sources themselves (vitest.config.ts serves `@/…` from
// SHADCN_SOURCES), as the canvas would: manifest defaults plus data-lc-id.
import { join } from 'node:path';
import type { ComponentManifest } from '@linkly/registry';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { manifests, SHADCN_COMPONENT_NAMES } from './index';

/** The folder vitest.config.ts serves the sources from. */
const ROOT = join(import.meta.dirname, '../generated-project/');

type Name = keyof typeof manifests;
type AnyComponent = ComponentType<Record<string, unknown>>;

const components = {} as Record<Name, AnyComponent>;

beforeAll(async () => {
  for (const name of SHADCN_COMPONENT_NAMES) {
    const manifest: ComponentManifest = manifests[name];
    // vite-node resolves a computed `@/…` as an npm package, so give the served path.
    const path = manifest.importPath.replace('@/', `${ROOT}src/`);
    const module = (await import(/* @vite-ignore */ `${path}.tsx`)) as Record<string, AnyComponent>;
    components[name] = module[manifest.exportName ?? name]!;
  }
  // jsdom has neither; Radix's Select and Switch call them.
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.hasPointerCapture = () => false;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const show = (name: Name, props: Record<string, unknown> = {}, ...children: ReactNode[]) =>
  render(createElement(components[name], props, ...children));

const defaultProps = (manifest: ComponentManifest): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(manifest.props).flatMap(([key, spec]) =>
      'default' in spec && spec.default !== undefined ? [[key, spec.default]] : [],
    ),
  );

/** Data the canvas may hand over while the user is still editing it. */
const BAD_DATA: unknown[] = ['abc', 42, null, {}, { length: 2 }, [null, 'x', { label: 1 }]];
const LABEL_VALUES = [
  { label: '관리자', value: 'admin' },
  { label: '멤버', value: 'member' },
];

describe('all ten components', () => {
  it.each(SHADCN_COMPONENT_NAMES)(
    '%s puts data-lc-id and className on its root element',
    (name) => {
      const { container } = render(
        createElement(components[name], {
          ...defaultProps(manifests[name]),
          className: 'node-class',
          'data-lc-id': 'n1',
        }),
      );
      const root = container.firstElementChild;
      expect(root?.getAttribute('data-lc-id')).toBe('n1');
      expect(root?.classList).toContain('node-class');
      expect(root?.hasAttribute('data-slot')).toBe(true);
      expect(document.querySelectorAll('[data-lc-id]')).toHaveLength(1);
    },
  );

  it.each(['Select', 'Card', 'Table', 'Dialog', 'Tabs'] as const)(
    '%s looks the same with the manifest defaults as with no props',
    (name) => {
      const html = (props: Record<string, unknown>) => {
        const { container } = show(name, props);
        const text = container.innerHTML.replace(
          /\b(id|for|aria-labelledby|aria-controls)="[^"]*"/g,
          '',
        );
        cleanup();
        return text;
      };
      expect(html(defaultProps(manifests[name]))).toBe(html({}));
    },
  );
});

describe('Dialog', () => {
  it('shows its title and children inside the container, not in a portal', () => {
    const { container } = show('Dialog', { title: '확인' }, <p>정말 지울까요?</p>);
    const dialog = within(container).getByRole('dialog', { name: '확인' });
    expect(within(dialog).getByText('정말 지울까요?')).toBeTruthy();
    // Radix adds two empty focus guards to body; nothing that shows is out there.
    expect(document.body.textContent).toBe(container.textContent);
    expect(dialog.className).not.toMatch(/\bfixed\b/);
  });

  it('shows nothing when open is false', () => {
    const { baseElement } = show('Dialog', { open: false, title: '확인' }, <p>안쪽</p>);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(baseElement.textContent).toBe('');
  });

  it('takes no focus when it opens and keeps a name without a title (boundary)', () => {
    const error = vi.spyOn(console, 'error');
    show('Dialog', { title: '' });
    expect(document.activeElement).toBe(document.body);
    const title = within(screen.getByRole('dialog', { name: '대화 상자' })).getByRole('heading');
    expect(title.className).toContain('sr-only');
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('Select', () => {
  it('shows its label and the chosen option, and reports another choice', () => {
    const onChange = vi.fn();
    show('Select', { label: '역할', options: LABEL_VALUES, value: 'admin', onChange });
    const combo = screen.getByRole('combobox', { name: '역할' });
    expect(combo.textContent).toBe('관리자');
    fireEvent.keyDown(combo, { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('option', { name: '멤버' }), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('member');
  });

  it.each(BAD_DATA)('shows nothing chosen for bad options %j (error)', (options) => {
    show('Select', { options, value: 'ghost' });
    expect(screen.getByRole('combobox').textContent).toBe('');
  });

  it('leaves out an option whose value is empty: Radix would throw (boundary)', () => {
    show('Select', { options: [{ label: '없음', value: '' }, ...LABEL_VALUES] });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['관리자', '멤버']);
  });
});

describe('Table', () => {
  const columns = [
    { key: 'name', header: '이름' },
    { key: 'email', header: '이메일' },
  ];

  it('shows a header per column and a cell per row and column', () => {
    show('Table', { columns, rows: [{ name: 'Jane', email: { nested: true } }] });
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      '이름',
      '이메일',
    ]);
    expect(screen.getAllByRole('cell').map((td) => td.textContent)).toEqual(['Jane', '']);
  });

  it('shows emptyText in one cell across the columns when there are no rows (boundary)', () => {
    show('Table', { columns, rows: [], emptyText: '없음' });
    const cell = screen.getByRole('cell');
    expect(cell.textContent).toBe('없음');
    expect(cell.getAttribute('colspan')).toBe('2');
  });

  it.each(BAD_DATA)('does not throw on bad columns and rows %j (error)', (value) => {
    show('Table', { columns: value, rows: value });
    expect(screen.getByRole('cell').textContent).toBe('데이터가 없습니다');
  });
});

describe('Tabs', () => {
  it('shows a tab per item, selects the value and reports a click', () => {
    const onChange = vi.fn();
    show('Tabs', { items: LABEL_VALUES, value: 'member', onChange });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    fireEvent.mouseDown(tabs[0]!, { button: 0 });
    expect(onChange).toHaveBeenCalledWith('admin');
  });

  it.each(BAD_DATA)('shows no tabs for bad items %j (error)', (items) => {
    show('Tabs', { items, value: 'x' });
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.getByRole('tablist')).toBeTruthy();
  });
});

describe('the components used as shadcn exports them', () => {
  it('Button and Badge show their children prop', () => {
    const onClick = vi.fn();
    show('Button', { children: '저장', variant: 'outline', onClick });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    show('Badge', { children: '새 글' });
    expect(screen.getByText('새 글').getAttribute('data-slot')).toBe('badge');
  });

  it('Checkbox and Switch report the new state', () => {
    const onCheckedChange = vi.fn();
    show('Checkbox', { checked: true, onCheckedChange });
    fireEvent.click(screen.getByRole('checkbox', { checked: true }));
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    show('Switch', { onCheckedChange });
    fireEvent.click(screen.getByRole('switch', { checked: false }));
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
  });

  it('a disabled Button does not call onClick (error)', () => {
    const onClick = vi.fn();
    show('Button', { children: '저장', disabled: true, onClick });
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('Card puts its children inside the card content', () => {
    const { container } = show('Card', {}, <span>안쪽</span>);
    expect(container.querySelector('[data-slot="card-content"]')?.textContent).toBe('안쪽');
  });
});
