// The 버전 section on the real store and persistence with a server in memory.
import type { Op } from '@linkly/ir';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { staticPaletteSource } from '../palette/paletteSource';
import type { Persistence } from '../persistence';
import { EditorStoreProvider } from '../store';
import { dayText, timeText } from './changeSetTime';
import { VIEWING_BLOCKED } from './editingAllowed';
import { LeftPanel } from './LeftPanel';
import { historyProject } from './testHistoryServer';
import { VersionBanner } from './VersionBanner';
import { VERSION_NAME_LENGTH, VERSION_NOT_MADE_UNSAVED, Versions } from './Versions';
import { VERSION_NOT_OPENED_UNSAVED } from './versionView';

const width = (value: number): Op => ({ t: 'setStyle', id: 'label', patch: { width: value } });

async function setup(names: string[] = []) {
  const project = await historyProject();
  for (const name of names) await project.persistence.createVersion(name);
  project.server.requests.length = 0;
  const user = userEvent.setup();
  const { unmount } = render(
    <EditorStoreProvider store={project.store}>
      <VersionBanner />
      <Versions persistence={project.persistence} visible />
    </EditorStoreProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('versions-loading')).toBeNull());
  /** Opens the form, types `name` and presses 저장. */
  const make = async (name: string) => {
    await user.click(makeButton());
    if (name !== '') await user.type(input(), name);
    await user.click(screen.getByRole('button', { name: '저장' }));
  };
  return { ...project, user, make, unmount };
}

/** Keeps the next getVersionDoc waiting until the returned function is called. */
function holdVersionDoc(persistence: Persistence): () => void {
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  const { getVersionDoc } = persistence;
  vi.spyOn(persistence, 'getVersionDoc').mockImplementationOnce(async (id) => {
    await held;
    return getVersionDoc(id);
  });
  return release;
}

const makeButton = () => screen.getByRole('button', { name: '버전 만들기' });
const input = () => screen.getByLabelText<HTMLInputElement>('버전 이름');
const rows = () => screen.queryAllByTestId('version-row');
const disabled = (element: HTMLElement) => element.getAttribute('aria-disabled') === 'true';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('버전 만들기', () => {
  it('saves unsaved edits, names the document with the trimmed name, and lists it', async () => {
    const { store, server, make } = await setup();
    expect(screen.getByTestId('versions-empty').textContent).toBe('아직 버전이 없습니다');
    store.getState().dispatch(width(100));
    await make('  출시 전  ');

    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(server.requests).toEqual([
      'GET /versions',
      'POST /ops',
      'POST /versions',
      'GET /versions',
    ]);
    const { now } = server.clock;
    expect(rows()[0]?.textContent).toBe(`출시 전${dayText(now)} ${timeText(now)} · #1보기`);
    expect(screen.queryByLabelText('버전 이름')).toBeNull();
    expect(screen.queryByTestId('versions-empty')).toBeNull();
    expect(document.activeElement).toBe(makeButton());
  });

  it('opens with focus in the input; 취소 and Escape close it without a request', async () => {
    const { user, server } = await setup();
    await user.click(makeButton());
    expect(document.activeElement).toBe(input());
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByLabelText('버전 이름')).toBeNull();
    expect(document.activeElement).toBe(makeButton());
    await user.click(makeButton());
    await user.type(input(), 'x{Escape}');
    expect(screen.queryByLabelText('버전 이름')).toBeNull();
    expect(server.requests).toEqual(['GET /versions']);
  });

  it('is busy while the request is out: 저장 중…, and a second press sends nothing', async () => {
    const { user, persistence, server, make } = await setup();
    let answer = () => {};
    const { createVersion } = persistence;
    const create = vi.spyOn(persistence, 'createVersion').mockImplementation(async (name) => {
      await new Promise<void>((done) => {
        answer = done;
      });
      return createVersion(name);
    });
    await make('v1');
    const busy = await screen.findByRole('button', { name: '저장 중…' });
    expect(disabled(busy)).toBe(true);
    await user.click(busy);
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(input().value).toBe('v1');
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => answer());
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(server.versions).toHaveLength(1);
  });

  it('says next to the input that the name is in use, and takes another one', async () => {
    const { user, make } = await setup(['v1']);
    await make('v1');
    const error = await screen.findByTestId('version-name-error');
    expect(error.textContent).toBe('같은 이름의 버전이 있습니다');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(input().getAttribute('aria-describedby')).toBe(error.id);
    expect(rows()).toHaveLength(1);

    await user.type(input(), 'b{Enter}');
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((row) => row.querySelector('[title]')?.textContent)).toEqual(['v1b', 'v1']);
  });

  it('makes no version when the save fails, and says so', async () => {
    const { store, persistence, server, make } = await setup();
    server.failNext.set('POST /ops', 500);
    store.getState().dispatch(width(100));
    await make('v1');
    expect((await screen.findByRole('alert')).textContent).toBe(VERSION_NOT_MADE_UNSAVED);
    expect(VERSION_NOT_MADE_UNSAVED).toBe('저장이 끝나지 않아 버전을 만들지 못했습니다');
    expect(server.requests).not.toContain('POST /versions');
    expect(input().value).toBe('v1');
    expect(disabled(screen.getByRole('button', { name: '저장' }))).toBe(false);
    persistence.dispose();
  });

  it('says why when the server refuses', async () => {
    const { server, make } = await setup();
    server.failNext.set('POST /versions', 500);
    await make('v1');
    expect((await screen.findByRole('alert')).textContent).toBe('버전을 만들지 못했습니다(500)');
  });

  it.each([
    ['nothing', ''],
    ['only spaces', '   '],
    ['61 characters', 'x'.repeat(61)],
  ])('sends nothing for %s', async (_label, name) => {
    const { server, make } = await setup();
    await make(name);
    expect(screen.getByTestId('version-name-error').textContent).toBe(VERSION_NAME_LENGTH);
    expect(server.requests).toEqual(['GET /versions']);
  });

  it('sends nothing for a name with a NUL character, and says so next to the input', async () => {
    const { user, server } = await setup();
    await user.click(makeButton());
    fireEvent.change(input(), { target: { value: 'a\u0000b' } });
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByTestId('version-name-error').textContent).toBe('쓸 수 없는 문자가 있습니다');
    expect(server.requests).toEqual(['GET /versions']);
  });

  it('takes 60 characters', async () => {
    const { make } = await setup();
    await make('x'.repeat(60));
    await waitFor(() => expect(rows()).toHaveLength(1));
  });
});

describe('보기', () => {
  it('shows the version, turns 버전 만들기 off, and gives focus back on return', async () => {
    const { store, user, edit } = await setup(['v1']);
    await act(() => edit('너비', width(200)));
    await user.click(screen.getByRole('button', { name: 'v1 보기' }));
    expect((await screen.findByTestId('version-banner')).textContent).toContain("버전 'v1' (#0)");
    expect(store.getState().doc.nodes['label']?.style.width).toBeUndefined();
    expect(disabled(screen.getByRole('button', { name: 'v1 보는 중' }))).toBe(true);
    expect(disabled(makeButton())).toBe(true);
    expect(makeButton().title).toBe(VIEWING_BLOCKED);
    await user.click(makeButton());
    expect(screen.queryByLabelText('버전 이름')).toBeNull();

    await user.click(screen.getByRole('button', { name: '편집으로 돌아가기' }));
    expect(store.getState().doc.nodes['label']?.style.width).toBe(200);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'v1 보기' }));
  });

  it('closes the name form, which 버전 만들기 opens empty again after the return', async () => {
    const { user, server } = await setup(['v1']);
    await user.click(makeButton());
    await user.type(input(), '쓰던 이름');
    await user.click(screen.getByRole('button', { name: 'v1 보기' }));
    await screen.findByTestId('version-banner');
    expect(screen.queryByLabelText('버전 이름')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'v1 보는 중' }));

    await user.click(screen.getByRole('button', { name: '편집으로 돌아가기' }));
    expect(disabled(makeButton())).toBe(false);
    await user.click(makeButton());
    expect(input().value).toBe('');
    expect(server.requests).not.toContain('POST /versions');
  });

  it('stays in editing when 편집으로 돌아가기 is pressed while another version is read', async () => {
    const { store, persistence, user } = await setup(['v1', 'v2']);
    await user.click(screen.getByRole('button', { name: 'v1 보기' }));
    await screen.findByTestId('version-banner');
    const release = holdVersionDoc(persistence);
    await user.click(screen.getByRole('button', { name: 'v2 보기' }));
    expect(screen.getByRole('button', { name: 'v2 여는 중…' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '편집으로 돌아가기' }));
    // The row is free at once, not only when the answer comes.
    expect(disabled(screen.getByRole('button', { name: 'v2 보기' }))).toBe(false);
    await act(async () => release());
    expect(store.getState().viewing).toBeNull();
    expect(screen.queryByTestId('version-banner')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stays in editing when the section is unmounted while a version is read', async () => {
    const { store, persistence, user, unmount } = await setup(['v1']);
    const release = holdVersionDoc(persistence);
    await user.click(screen.getByRole('button', { name: 'v1 보기' }));
    await waitFor(() => expect(persistence.getVersionDoc).toHaveBeenCalled());
    unmount();
    await act(async () => release());
    expect(store.getState().viewing).toBeNull();
  });

  it('saves no version while another one is read', async () => {
    const { persistence, server, user } = await setup(['v1']);
    const release = holdVersionDoc(persistence);
    await user.click(screen.getByRole('button', { name: 'v1 보기' }));
    await user.click(makeButton());
    await user.type(input(), 'v2');
    const button = screen.getByRole('button', { name: '저장' });
    expect(disabled(button)).toBe(true);
    await user.click(button);
    expect(server.requests).not.toContain('POST /versions');
    await act(async () => release());
    expect(await screen.findByTestId('version-banner')).toBeTruthy();
  });

  it('does not enter when the save fails, with its own words', async () => {
    const { store, persistence, server, user } = await setup(['v1']);
    server.failNext.set('POST /ops', 500);
    store.getState().dispatch(width(100));
    await user.click(screen.getByRole('button', { name: 'v1 보기' }));
    expect((await screen.findByRole('alert')).textContent).toBe(VERSION_NOT_OPENED_UNSAVED);
    expect(VERSION_NOT_OPENED_UNSAVED).toBe('저장이 끝나지 않아 버전을 열지 못했습니다');
    expect(store.getState().viewing).toBeNull();
    expect(disabled(screen.getByRole('button', { name: 'v1 보기' }))).toBe(false);
    persistence.dispose();
  });
});

describe('the list', () => {
  it('says why it could not be read, and 다시 시도 reads it again', async () => {
    const project = await historyProject();
    await project.persistence.createVersion('v1');
    project.server.failNext.set('GET /versions', 500);
    const user = userEvent.setup();
    render(
      <EditorStoreProvider store={project.store}>
        <Versions persistence={project.persistence} visible />
      </EditorStoreProvider>,
    );
    const alert = await screen.findByTestId('versions-error');
    expect(alert.textContent).toContain('버전을 불러오지 못했습니다(500)');
    expect(rows()).toHaveLength(0);
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
  });

  it('sits above the change sets in the 기록 tab, and not at all without a project', async () => {
    const project = await historyProject();
    const user = userEvent.setup();
    const { rerender } = render(
      <EditorStoreProvider store={project.store}>
        <LeftPanel paletteSource={staticPaletteSource} persistence={project.persistence} />
      </EditorStoreProvider>,
    );
    expect(project.server.requests).toEqual([]);
    await user.click(screen.getByRole('tab', { name: '기록' }));
    await screen.findByTestId('versions-empty');
    const after = screen
      .getByTestId('versions')
      .compareDocumentPosition(screen.getByTestId('changesets'));
    expect(after & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    rerender(
      <EditorStoreProvider store={project.store}>
        <LeftPanel paletteSource={staticPaletteSource} />
      </EditorStoreProvider>,
    );
    expect(screen.queryByTestId('versions')).toBeNull();
    expect(screen.getByTestId('history-empty')).toBeTruthy();
  });
});
