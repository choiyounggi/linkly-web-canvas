import { describe, expect, it } from 'vitest';
import { CONTEXT_LINES, diffFiles } from './fileDiff';
import type { CodeFile } from './protocol';

const file = (path: string, content: string): CodeFile => ({ path, content, kind: 'generated' });
const numbered = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}\n`);

describe('diffFiles', () => {
  it('sorts added, removed and changed files by path and leaves equal ones out', () => {
    const before = [file('src/z.ts', 'old\n'), file('src/b.ts', 'gone\n'), file('same.ts', 'x\n')];
    const after = [file('same.ts', 'x\n'), file('src/z.ts', 'new\n'), file('src/a.ts', 'added\n')];
    expect(diffFiles(before, after)).toEqual([
      { path: 'src/a.ts', status: 'added', lines: [] },
      { path: 'src/b.ts', status: 'removed', lines: [] },
      {
        path: 'src/z.ts',
        status: 'changed',
        lines: [
          { kind: 'hunk', text: '@@ -1,1 +1,1 @@' },
          { kind: 'remove', text: '-old' },
          { kind: 'add', text: '+new' },
        ],
      },
    ]);
  });

  it(`shows ${CONTEXT_LINES} unchanged lines on each side, in separate hunks`, () => {
    const lines = numbered(30);
    const changed = lines.map((line, i) => (i === 9 || i === 24 ? line.toUpperCase() : line));
    const [diff] = diffFiles([file('a.css', lines.join(''))], [file('a.css', changed.join(''))]);
    expect(diff?.lines.filter((line) => line.kind === 'hunk').map((line) => line.text)).toEqual([
      '@@ -7,7 +7,7 @@',
      '@@ -22,7 +22,7 @@',
    ]);
    expect(diff?.lines.slice(1, 9).map((line) => line.text)).toEqual([
      ' line 7',
      ' line 8',
      ' line 9',
      '-line 10',
      '+LINE 10',
      ' line 11',
      ' line 12',
      ' line 13',
    ]);
  });

  it('gives nothing for equal or empty projects, and marks a missing last newline', () => {
    expect(diffFiles([], [])).toEqual([]);
    expect(diffFiles([file('a', 'x')], [file('a', 'x')])).toEqual([]);
    const [diff] = diffFiles([file('a', '')], [file('a', 'x')]);
    expect(diff?.status).toBe('changed');
    expect(diff?.lines.map((line) => line.kind)).toEqual(['hunk', 'add', 'note']);
  });
});
