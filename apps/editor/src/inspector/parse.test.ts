import { describe, expect, it } from 'vitest';
import {
  COLOR_ERROR,
  DATA_PATH_ERROR,
  HANDLER_ERROR,
  NUMBER_ERROR,
  parseColor,
  parseDataPath,
  parseHandler,
  parseNumber,
  parseSize,
  REQUIRED_ERROR,
  required,
  RESERVED_ERROR,
  sameValue,
  SIZE_ERROR,
} from './parse';

const RESERVED =
  'break case catch class const continue debugger default delete do else enum export extends ' +
  'false finally for function if import in instanceof new null return super switch this throw ' +
  'true try typeof var void while with yield let static implements package protected interface ' +
  'private public await';

describe('parseNumber', () => {
  it.each([
    ['12', 12],
    ['12.5', 12.5],
    ['-4', -4],
    ['12px', 12],
    [' 7 ', 7],
  ])('reads %j as %d', (text, value) => {
    expect(parseNumber(text)).toEqual({ ok: true, value });
  });

  it.each(['abc', '12a', '1e3', '.5', '12 px', '--1', 'px'])('refuses %j', (text) => {
    expect(parseNumber(text)).toEqual({ ok: false, error: NUMBER_ERROR });
  });

  it('checks min, max and step, with a message naming the range', () => {
    expect(parseNumber('1.5', { min: 0, max: 1 })).toEqual({ ok: false, error: '0~1 사이 값' });
    expect(parseNumber('-1', { min: 0 })).toEqual({ ok: false, error: '0 이상 값' });
    expect(parseNumber('11', { max: 10 })).toEqual({ ok: false, error: '10 이하 값' });
    expect(parseNumber('1.5', { step: 1 })).toEqual({ ok: false, error: '1 단위 값' });
    expect(parseNumber('0.3', { min: 0, step: 0.1 })).toEqual({ ok: true, value: 0.3 });
    expect(parseNumber('1', { min: 0, max: 1 })).toEqual({ ok: true, value: 1 });
  });

  it('reads an empty field as null, and required() refuses it', () => {
    expect(parseNumber('')).toEqual({ ok: true, value: null });
    expect(parseNumber('   ')).toEqual({ ok: true, value: null });
    expect(required(parseNumber)('')).toEqual({ ok: false, error: REQUIRED_ERROR });
    expect(required(parseNumber)('0')).toEqual({ ok: true, value: 0 });
    expect(required(parseNumber)('x')).toEqual({ ok: false, error: NUMBER_ERROR });
  });
});

describe('parseSize', () => {
  it.each([
    ['120', 120],
    ['12px', 12],
    ['fill', 'fill'],
    ['hug', 'hug'],
    ['50%', '50%'],
    ['12.5%', '12.5%'],
    ['', null],
  ])('reads %j', (text, value) => {
    expect(parseSize(text)).toEqual({ ok: true, value });
  });

  it.each(['abc', 'auto', '50 %', '-5%', 'Fill', '%'])('refuses %j', (text) => {
    expect(parseSize(text)).toEqual({ ok: false, error: SIZE_ERROR });
  });

  it('refuses a negative width', () => {
    expect(parseSize('-4')).toEqual({ ok: false, error: '0 이상 값' });
  });
});

describe('parseColor', () => {
  it.each(['#abc', '#AABBCC', '#aabbcc80', ' #fff '])('accepts %j', (text) => {
    expect(parseColor(text)).toEqual({ ok: true, value: text.trim() });
  });

  it.each(['red', '#12', '#abcd', '#1234567', 'abc', '#ggg', 'rgb(0,0,0)'])(
    'refuses %j',
    (text) => {
      expect(parseColor(text)).toEqual({ ok: false, error: COLOR_ERROR });
    },
  );

  it('reads an empty field as null', () => {
    expect(parseColor('')).toEqual({ ok: true, value: null });
  });
});

describe('parseHandler', () => {
  it.each(['onSave', '_handle', '$go', 'a1'])('accepts %j', (text) => {
    expect(parseHandler(text)).toEqual({ ok: true, value: text });
  });

  it.each(['1abc', 'on-save', 'on save', '한글'])('refuses %j as not an identifier', (text) => {
    expect(parseHandler(text)).toEqual({ ok: false, error: HANDLER_ERROR });
  });

  it('refuses every reserved word in the spec', () => {
    for (const word of RESERVED.split(' ')) {
      expect(parseHandler(word)).toEqual({ ok: false, error: RESERVED_ERROR });
    }
  });

  it.each(['key', 'children', 'className', 'style', 'ref', 'toString'])(
    'refuses %j, a name a view prop may not have, with the reserved-word sentence',
    (text) => {
      expect(parseHandler(text)).toEqual({ ok: false, error: RESERVED_ERROR });
    },
  );

  it('reads an empty field as null (removes the handler)', () => {
    expect(parseHandler(' ')).toEqual({ ok: true, value: null });
  });
});

describe('parseDataPath', () => {
  it.each(['user', 'user.name', '$data.items_1', '_a.$b'])('accepts %j', (text) => {
    expect(parseDataPath(text)).toEqual({ ok: true, value: text });
  });

  it.each(['user..name', '1x', 'user.', '.user', 'user.1x', 'user name', 'user[0]'])(
    'refuses %j',
    (text) => {
      expect(parseDataPath(text)).toEqual({ ok: false, error: DATA_PATH_ERROR });
    },
  );

  it('reads an empty field as null', () => {
    expect(parseDataPath('')).toEqual({ ok: true, value: null });
  });
});

describe('sameValue', () => {
  it('treats undefined and null as the same unset value and compares objects by content', () => {
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue({ token: 'a' }, { token: 'a' })).toBe(true);
    expect(sameValue(12, '12')).toBe(false);
    expect(sameValue(0, null)).toBe(false);
  });
});
