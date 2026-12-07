// @vitest-environment node
import { CODEGEN_ERROR_CODES } from '@linkly/codegen';
import { describe, expect, it } from 'vitest';
import { ERROR_TEXT, errorText, UNKNOWN_ERROR_TEXT } from './errorText';

describe('errorText', () => {
  it.each([...CODEGEN_ERROR_CODES, 'INTERNAL'])('has a Korean sentence for %s', (code) => {
    const text = errorText(code);
    expect(text).not.toBe(UNKNOWN_ERROR_TEXT);
    expect(text).toMatch(/[가-힣]/);
    expect(text).toMatch(/\.$/);
  });

  it('lists exactly the codegen codes and INTERNAL, each sentence once', () => {
    expect(Object.keys(ERROR_TEXT).sort()).toEqual([...CODEGEN_ERROR_CODES, 'INTERNAL'].sort());
    expect(new Set(Object.values(ERROR_TEXT)).size).toBe(Object.keys(ERROR_TEXT).length);
  });

  it.each(['NOT_A_CODE', '', 'constructor', '__proto__'])(
    'falls back to 코드를 만들지 못했습니다 for %j',
    (code) => {
      expect(errorText(code)).toBe('코드를 만들지 못했습니다.');
    },
  );
});
