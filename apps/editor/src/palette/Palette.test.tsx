import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { getPackAdder } from '../packs/packAdder';
import { createEditorStore, EditorStoreProvider } from '../store';
import { Palette, PALETTE_QUERY_MAX_LENGTH } from './Palette';
import { staticPaletteSource, type PaletteSource } from './paletteSource';

const ALL = staticPaletteSource.list().length;
const itemNames = () => screen.queryAllByTestId('palette-item').map((item) => item.textContent);
const search = () => screen.getByLabelText('컴포넌트 검색');
/** The palette reads the document's components, so it needs a store (an empty document here). */
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: EditorStoreProvider });

/** Palette keeps no query of its own; this plays the parent that owns it. */
function renderPalette(source: PaletteSource) {
  function Owner() {
    const [query, setQuery] = useState('');
    return <Palette source={source} query={query} onQueryChange={setQuery} />;
  }
  return render(<Owner />);
}

describe('Palette', () => {
  it('shows every component grouped under its category heading', () => {
    renderPalette(staticPaletteSource);
    expect(itemNames()).toHaveLength(ALL);
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      '레이아웃',
      '기본',
      '폼',
      '데이터',
    ]);
    expect(screen.getByRole('region', { name: '폼' }).textContent).toContain('Checkbox');
    expect(screen.queryByTestId('palette-empty')).toBeNull();
  });

  it('filters by part of a name, ignoring case', async () => {
    const user = userEvent.setup();
    renderPalette(staticPaletteSource);

    await user.type(search(), 'TEXT');
    expect(itemNames()).toEqual(['Text', 'Textarea']);

    await user.clear(search());
    await user.type(search(), 'ut');
    expect(itemNames()).toEqual(['Button', 'Input']);
    expect(screen.queryByRole('region', { name: '레이아웃' })).toBeNull();
  });

  it('shows the empty state when no component matches, and recovers when cleared', async () => {
    const user = userEvent.setup();
    renderPalette(staticPaletteSource);

    await user.type(search(), 'Carousel');
    expect(itemNames()).toEqual([]);
    expect(screen.getByTestId('palette-empty').textContent).toContain('검색 결과가 없습니다');

    await user.clear(search());
    expect(itemNames()).toHaveLength(ALL);
    expect(screen.queryByTestId('palette-empty')).toBeNull();
  });

  it('shows everything for a whitespace-only query', async () => {
    const user = userEvent.setup();
    renderPalette(staticPaletteSource);
    await user.type(search(), '   ');
    expect(itemNames()).toHaveLength(ALL);
  });

  it('caps the query length', async () => {
    const user = userEvent.setup();
    renderPalette(staticPaletteSource);
    await user.type(search(), 'x'.repeat(PALETTE_QUERY_MAX_LENGTH + 10));
    expect((search() as HTMLInputElement).value).toHaveLength(PALETTE_QUERY_MAX_LENGTH);
  });

  it('says there are no components when the source is empty', () => {
    const empty: PaletteSource = { list: () => [] };
    renderPalette(empty);
    expect(screen.getByTestId('palette-empty').textContent).toContain(
      '사용할 수 있는 컴포넌트가 없습니다',
    );
  });

  it('tags each item button with its entry id and category', () => {
    renderPalette(staticPaletteSource);
    const tags = screen
      .getAllByTestId('palette-item')
      .map((item) => [item.dataset.entryId, item.dataset.entryCategory]);
    expect(tags).toEqual(staticPaletteSource.list().map((entry) => [entry.id, entry.category]));
    expect(screen.getByRole('button', { name: 'Checkbox' }).dataset).toMatchObject({
      entryId: 'checkbox',
      entryCategory: '폼',
    });
  });

  it('shows the query it is given and reports edits without keeping them', async () => {
    const user = userEvent.setup();
    const edits: string[] = [];
    render(
      <Palette
        source={staticPaletteSource}
        query="tex"
        onQueryChange={(query) => edits.push(query)}
      />,
    );
    expect((search() as HTMLInputElement).value).toBe('tex');
    expect(itemNames()).toEqual(['Text', 'Textarea']);

    await user.type(search(), 't');
    expect(edits).toEqual(['text']);
    expect((search() as HTMLInputElement).value).toBe('tex');
  });

  it('inserts an item on Enter, not on a click, and never a disabled one', async () => {
    const user = userEvent.setup();
    const inserted: string[] = [];
    const actions = {
      canCreate: (id: string) => id !== 'button',
      insert: (id: string) => inserted.push(id),
    };
    render(
      <Palette source={staticPaletteSource} query="" onQueryChange={() => {}} actions={actions} />,
    );

    await user.click(screen.getByRole('button', { name: 'Stack' }));
    expect(inserted).toEqual([]);

    screen.getByRole('button', { name: 'Stack' }).focus();
    await user.keyboard('{Enter}');
    expect(inserted).toEqual(['stack']);

    const disabled = screen.getByRole('button', { name: 'Button' });
    expect(disabled.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Stack' }).getAttribute('aria-disabled')).toBeNull();
    disabled.focus();
    await user.keyboard('{Enter}');
    expect(inserted).toEqual(['stack']);
  });

  describe('pack names', () => {
    const packSource: PaletteSource = {
      list: () => [
        { id: '@linkly/ui-kit/Button', name: 'Button', category: '기본' },
        { id: 'project/StatusBadge', name: 'StatusBadge', category: 'acme', pack: 'project' },
        { id: 'mui/Button', name: 'Button', category: 'MUI', pack: 'mui' },
        { id: 'beta/BetaNote', name: 'BetaNote', category: '베타', pack: 'beta' },
      ],
    };
    /** A store whose pack adder answers the adapter list with `answer` (or fails it). */
    const storeAnswering = (answer: { status: number; body: unknown }) => {
      const store = createEditorStore();
      const requests: string[] = [];
      getPackAdder(store, {
        fetch: async (url) => {
          requests.push(url);
          return {
            ok: answer.status === 200,
            status: answer.status,
            json: async () => answer.body,
          };
        },
      });
      rtlRender(
        <EditorStoreProvider store={store}>
          <Palette source={packSource} query="" onQueryChange={() => {}} />
        </EditorStoreProvider>,
      );
      return requests;
    };
    const item = (entryId: string) =>
      document.querySelector<HTMLElement>(
        `[data-testid="palette-item"][data-entry-id="${entryId}"]`,
      );

    it('shows each pack under its items and in their names; ui-kit items stay as they were', async () => {
      const requests = storeAnswering({
        status: 200,
        body: {
          adapters: [
            { id: 'mui', adapterVersion: '0.1.0', version: '7.3.4', components: 2, label: 'MUI' },
          ],
        },
      });
      expect(await screen.findByRole('button', { name: 'Button (MUI)' })).toHaveProperty(
        'dataset.entryId',
        'mui/Button',
      );
      expect(screen.getByRole('button', { name: 'StatusBadge (프로젝트)' }).textContent).toBe(
        'StatusBadge프로젝트',
      );
      // No adapter called beta: its id.
      expect(screen.getByRole('button', { name: 'BetaNote (beta)' })).toBeTruthy();
      expect(item('@linkly/ui-kit/Button')?.getAttribute('aria-label')).toBeNull();
      expect(item('@linkly/ui-kit/Button')?.textContent).toBe('Button');
      expect(requests).toEqual(['/api/packs/adapters']);
    });

    it('falls back to the pack ids when the adapter list cannot be read', async () => {
      const requests = storeAnswering({ status: 500, body: {} });
      await waitFor(() => expect(requests).toEqual(['/api/packs/adapters']));
      expect(screen.getByRole('button', { name: 'Button (mui)' }).dataset.entryId).toBe(
        'mui/Button',
      );
      expect(screen.getByRole('button', { name: 'StatusBadge (프로젝트)' })).toBeTruthy();
    });
  });

  it('asks for no adapter list when only the project pack and ui-kit are in the palette', () => {
    const store = createEditorStore();
    const requests: string[] = [];
    getPackAdder(store, {
      fetch: async (url) => {
        requests.push(url);
        return { ok: false, status: 500, json: async () => ({}) };
      },
    });
    const source: PaletteSource = {
      list: () => [{ id: 'project/A', name: 'A', category: 'x', pack: 'project' }],
    };
    rtlRender(
      <EditorStoreProvider store={store}>
        <Palette source={source} query="" onQueryChange={() => {}} />
      </EditorStoreProvider>,
    );
    expect(screen.getByRole('button', { name: 'A (프로젝트)' })).toBeTruthy();
    expect(requests).toEqual([]);
  });

  it('leaves every item enabled and inert without actions', async () => {
    const user = userEvent.setup();
    renderPalette(staticPaletteSource);
    const item = screen.getByRole('button', { name: 'Grid' });
    expect(item.getAttribute('aria-disabled')).toBeNull();
    item.focus();
    await user.keyboard('{Enter}');
    expect(itemNames()).toHaveLength(ALL);
  });
});
