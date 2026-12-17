import type { CanvasDocument } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import {
  generatePage,
  planPageWrite,
  planProjectWrite,
  type GeneratedFile,
  type GeneratedPage,
  type WritePlan,
} from './index';
import { pack, pageDoc, testRegistry } from './test-helpers';

const DIR = 'src/pages/Home';
const VIEW = `${DIR}/Home.view.tsx`;
const CSS = `${DIR}/Home.module.css`;
const DTS = `${DIR}/Home.module.css.d.ts`;
const DEVELOPER = `${DIR}/Home.tsx`;

const doc = (label: string): CanvasDocument =>
  pageDoc(
    ['b'],
    [
      pack('b', 'Button', {
        props: { label, disabled: { bind: 'busy' } },
        events: { onClick: 'onGo' },
      }),
    ],
  );
const generate = (d: CanvasDocument) => generatePage(d, 'p1', { registry: testRegistry() });

/** A disk holding what `plan` writes, then `edits` applied. */
function disk(
  plan: WritePlan,
  edits: Record<string, string | undefined> = {},
): Map<string, string> {
  const files = new Map(plan.writes.map((file) => [file.path, file.content]));
  for (const [path, content] of Object.entries(edits)) {
    if (content === undefined) files.delete(path);
    else files.set(path, content);
  }
  return files;
}

const plan = (page: GeneratedPage, files = new Map<string, string>()) =>
  planPageWrite(page, (path) => files.get(path));
const written = (p: WritePlan): string[] => p.writes.map((file) => file.path);

/** Lines of `b` not in `a` and of `a` not in `b`, as a rough line diff. */
const changedLines = (a: string, b: string): number => {
  const left = a.split('\n');
  const right = b.split('\n');
  return (
    left.filter((l) => !right.includes(l)).length + right.filter((l) => !left.includes(l)).length
  );
};

describe('planPageWrite', () => {
  it('writes every file to an empty disk', async () => {
    const page = await generate(doc('Go'));
    const result = await plan(page);
    expect(result.writes).toEqual(page.files);
    expect(result).toMatchObject({ unchanged: [], skipped: [], conflicts: [] });
  });

  it('on a second run of the same document skips the developer file and leaves the rest unchanged', async () => {
    const first = await generate(doc('Go'));
    const files = disk(await plan(first));
    const second = await generate(doc('Go'));
    const result = await plan(second, files);
    expect(result.writes).toEqual([]);
    expect(result.unchanged).toEqual([VIEW, CSS, DTS]);
    expect(result.skipped).toEqual([DEVELOPER]);
    expect(result.conflicts).toEqual([]);
    // The developer file on disk is the first one, and generating again changes no line of it.
    const developer = second.files.find((file) => file.kind === 'developer')?.content ?? '';
    expect(changedLines(files.get(DEVELOPER) ?? '', developer)).toBe(0);
    expect(files.get(DEVELOPER)).toBe(developer);
  });

  it('after a canvas edit writes only the view and still skips the developer file', async () => {
    const files = disk(await plan(await generate(doc('Go'))));
    const result = await plan(await generate(doc('Start')), files);
    expect(written(result)).toEqual([VIEW]);
    expect(result.unchanged).toEqual([CSS, DTS]);
    expect(result.skipped).toEqual([DEVELOPER]);
  });

  it('never compares the developer file: an edited one is skipped all the same', async () => {
    const files = disk(await plan(await generate(doc('Go'))), {
      [DEVELOPER]: 'export function Home() { return null; }\n',
    });
    const result = await plan(await generate(doc('Start')), files);
    expect(result.skipped).toEqual([DEVELOPER]);
    expect(written(result)).not.toContain(DEVELOPER);
  });

  it('reports a hand-edited view as MODIFIED and does not write it', async () => {
    const first = disk(await plan(await generate(doc('Go'))));
    const files = new Map(first);
    files.set(VIEW, (first.get(VIEW) ?? '').replace('label="Go"', 'label="Mine"'));
    const result = await plan(await generate(doc('Start')), files);
    expect(result.conflicts).toEqual([{ path: VIEW, reason: 'MODIFIED' }]);
    expect(written(result)).not.toContain(VIEW);
    expect(result.unchanged).toEqual([CSS, DTS]);
  });

  it('reports a generated file whose header was removed as NO_HEADER', async () => {
    const first = disk(await plan(await generate(doc('Go'))));
    const files = new Map(first);
    files.set(DTS, (first.get(DTS) ?? '').split('\n').slice(2).join('\n'));
    files.set(CSS, 'h1 { color: red; }\n');
    const result = await plan(await generate(doc('Go')), files);
    expect(result.conflicts).toEqual([
      { path: CSS, reason: 'NO_HEADER' },
      { path: DTS, reason: 'NO_HEADER' },
    ]);
    expect(result.writes).toEqual([]);
  });

  it('treats a file a checkout saved with CRLF as untouched and unchanged', async () => {
    const page = await generate(doc('Go'));
    const files = disk(await plan(page));
    files.set(VIEW, (files.get(VIEW) ?? '').replace(/\n/g, '\r\n'));
    const result = await plan(page, files);
    expect(result.unchanged).toContain(VIEW);
    expect(result.conflicts).toEqual([]);
  });

  it('treats a file an editor saved with a byte order mark as untouched and unchanged', async () => {
    const page = await generate(doc('Go'));
    const files = disk(await plan(page));
    files.set(VIEW, `\uFEFF${files.get(VIEW) ?? ''}`);
    files.set(CSS, `\uFEFF${(files.get(CSS) ?? '').replace(/\n/g, '\r\n')}`);
    const result = await plan(page, files);
    expect(result.unchanged).toEqual([VIEW, CSS, DTS]);
    expect(result.conflicts).toEqual([]);
  });

  it('still reports a hand-edited file saved with a byte order mark as MODIFIED', async () => {
    const page = await generate(doc('Go'));
    const files = disk(await plan(page));
    files.set(VIEW, `\uFEFF${(files.get(VIEW) ?? '').replace('busy', 'idle')}`);
    const result = await plan(page, files);
    expect(result.conflicts).toEqual([{ path: VIEW, reason: 'MODIFIED' }]);
  });

  it('writes a generated file that went missing, and a missing developer file', async () => {
    const page = await generate(doc('Go'));
    const files = disk(await plan(page), { [CSS]: undefined, [DEVELOPER]: undefined });
    const result = await plan(page, files);
    expect(written(result)).toEqual([CSS, DEVELOPER]);
  });

  it('rejects when readExisting throws', async () => {
    const page = await generate(doc('Go'));
    await expect(
      planPageWrite(page, () => {
        throw new Error('EACCES');
      }),
    ).rejects.toThrow('EACCES');
  });

  it('gives an empty plan for a page with no files', async () => {
    expect(await planPageWrite({ name: 'Empty', files: [] }, () => 'x')).toEqual({
      writes: [],
      unchanged: [],
      skipped: [],
      conflicts: [],
    });
  });
});

describe('planProjectWrite: kind replaced (linkly.packs.json)', () => {
  const PACKS = 'linkly.packs.json';
  const CONTENT = '{\n  "packs": {}\n}\n';
  const replaced: GeneratedFile = { path: PACKS, content: CONTENT, kind: 'replaced' };
  const planOn = (existing: string | undefined) =>
    planProjectWrite({ files: [replaced] }, (path) => (path === PACKS ? existing : undefined));

  it('writes the file when the disk has none', async () => {
    expect(await planOn(undefined)).toEqual({
      writes: [replaced],
      unchanged: [],
      skipped: [],
      conflicts: [],
      notes: [],
    });
  });

  it('overwrites a hand-edited file without a conflict (it has no header to check)', async () => {
    const plan = await planOn('{ "packs": { "mine": {} } }\n');
    expect(plan.writes).toEqual([replaced]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.unchanged).toEqual([]);
  });

  it('overwrites an empty file', async () => {
    expect((await planOn('')).writes).toEqual([replaced]);
  });

  it.each([
    ['the same bytes', CONTENT],
    ['CRLF line breaks', CONTENT.replace(/\n/g, '\r\n')],
    ['a byte order mark', `\uFEFF${CONTENT}`],
  ])('leaves a file with %s unchanged', async (_case, existing) => {
    const plan = await planOn(existing);
    expect(plan.unchanged).toEqual([PACKS]);
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });
});
