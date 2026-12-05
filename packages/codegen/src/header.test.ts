import { describe, expect, it } from 'vitest';
import { commentStyleFor, hashBody, readHeader, withHeader } from './header';

const BODY = "import styles from './Home.module.css';\n\nexport const a = 1;\n";

describe('hashBody', () => {
  it('is 16 lowercase hex digits and the same for the same body', async () => {
    const hash = await hashBody(BODY);
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(await hashBody(BODY)).toBe(hash);
  });

  it('changes when one character of the body changes', async () => {
    expect(await hashBody(BODY.replace('a = 1', 'a = 2'))).not.toBe(await hashBody(BODY));
  });

  it('gives a body saved with CRLF (or CR) line breaks the same hash', async () => {
    const hash = await hashBody(BODY);
    expect(await hashBody(BODY.replace(/\n/g, '\r\n'))).toBe(hash);
    expect(await hashBody(BODY.replace(/\n/g, '\r'))).toBe(hash);
  });

  it('hashes an empty body (the SHA-256 of nothing)', async () => {
    expect(await hashBody('')).toBe('e3b0c44298fc1c14');
  });
});

describe('withHeader and readHeader', () => {
  it('puts the notice and the hash in // lines for TS and /* */ lines for CSS', async () => {
    const hash = await hashBody(BODY);
    expect(await withHeader(BODY, 'line')).toBe(
      `// 자동 생성 파일. 캔버스에서 수정하세요.\n// lc-hash: ${hash}\n${BODY}`,
    );
    expect(await withHeader('.a {}\n', 'block')).toBe(
      `/* 자동 생성 파일. 캔버스에서 수정하세요. */\n/* lc-hash: ${await hashBody('.a {}\n')} */\n.a {}\n`,
    );
    expect(commentStyleFor('src/pages/A/A.module.css')).toBe('block');
    expect(commentStyleFor('src/pages/A/A.module.css.d.ts')).toBe('line');
  });

  it('reads back the hash and the body, with CRLF turned into LF', async () => {
    const file = await withHeader(BODY, 'line');
    expect(readHeader(file, 'line')).toEqual({ hash: await hashBody(BODY), body: BODY });
    expect(readHeader(file.replace(/\n/g, '\r\n'), 'line')).toEqual({
      hash: await hashBody(BODY),
      body: BODY,
    });
  });

  it('ignores one byte order mark before the header, but not a second one', async () => {
    const file = await withHeader(BODY, 'line');
    expect(readHeader(`\uFEFF${file}`, 'line')).toEqual({ hash: await hashBody(BODY), body: BODY });
    expect(readHeader(`\uFEFF\uFEFF${file}`, 'line')).toBeUndefined();
  });

  it('reads an empty body, with or without the line break after the hash', async () => {
    const file = await withHeader('', 'block');
    expect(readHeader(file, 'block')?.body).toBe('');
    expect(readHeader(file.slice(0, -1), 'block')?.body).toBe('');
  });

  it('finds no header in a file without one, with a broken one, or in the other style', async () => {
    const file = await withHeader(BODY, 'line');
    expect(readHeader('', 'line')).toBeUndefined();
    expect(readHeader(BODY, 'line')).toBeUndefined();
    expect(readHeader(file.split('\n').slice(1).join('\n'), 'line')).toBeUndefined();
    expect(readHeader(file.replace(/lc-hash: [0-9a-f]+/, 'lc-hash: xyz'), 'line')).toBeUndefined();
    expect(readHeader(`\n${file}`, 'line')).toBeUndefined();
    expect(readHeader(file, 'block')).toBeUndefined();
  });
});
