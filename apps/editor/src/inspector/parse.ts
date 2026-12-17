// Turning what the user typed into a property panel field into an IR value.
// Every parser takes the raw text and either gives the value or the message
// shown under the field. An empty field means "no value" (null) unless the
// caller wraps the parser with `required`.
import { isValidPropName, type Size } from '@linkly/ir';

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export const NUMBER_ERROR = '숫자를 입력하세요';
export const REQUIRED_ERROR = '값을 입력하세요';
export const SIZE_ERROR = '숫자, fill, hug, 50% 중 하나를 입력하세요';
export const COLOR_ERROR = '#rgb, #rrggbb, #rrggbbaa 형식의 색을 입력하세요';
export const HANDLER_ERROR = '영문자로 시작하는 이름을 입력하세요 (영문자·숫자·_·$)';
export const RESERVED_ERROR = '예약어는 이름으로 쓸 수 없습니다';
export const DATA_PATH_ERROR = 'user.name 같은 데이터 경로를 입력하세요';

/** `12`, `12.5`, `-4`, `12px`. */
const NUMBER = /^-?\d+(\.\d+)?(px)?$/;
const PERCENT = /^\d+(\.\d+)?%$/;
const COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const DATA_PATH = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = <T>(error: string): Parsed<T> => ({ ok: false, error });

export interface NumberRules {
  min?: number | undefined;
  max?: number | undefined;
  /** Values must be min (or 0) plus a whole number of steps. */
  step?: number | undefined;
}

export function rangeError(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) return `${min}~${max} 사이 값`;
  if (min !== undefined) return `${min} 이상 값`;
  return `${max} 이하 값`;
}

export function parseNumber(text: string, rules: NumberRules = {}): Parsed<number | null> {
  const trimmed = text.trim();
  if (trimmed === '') return ok(null);
  if (!NUMBER.test(trimmed)) return fail(NUMBER_ERROR);
  const value = Number.parseFloat(trimmed);
  const { min, max, step } = rules;
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    return fail(rangeError(min, max));
  }
  if (step !== undefined && step > 0) {
    const steps = (value - (min ?? 0)) / step;
    if (Math.abs(steps - Math.round(steps)) > 1e-9) return fail(`${step} 단위 값`);
  }
  return ok(value);
}

/** A width or height: px number, `fill`, `hug` or a percentage. */
export function parseSize(text: string): Parsed<Size | null> {
  const trimmed = text.trim();
  if (trimmed === '') return ok(null);
  if (trimmed === 'fill' || trimmed === 'hug') return ok(trimmed);
  if (PERCENT.test(trimmed)) return ok(trimmed as `${number}%`);
  if (!NUMBER.test(trimmed)) return fail(SIZE_ERROR);
  return parseNumber(trimmed, { min: 0 });
}

export function parseColor(text: string): Parsed<string | null> {
  const trimmed = text.trim();
  if (trimmed === '') return ok(null);
  return COLOR.test(trimmed) ? ok(trimmed) : fail(COLOR_ERROR);
}

/** An event handler prop name such as `onCreate`. */
export function parseHandler(text: string): Parsed<string | null> {
  const trimmed = text.trim();
  if (trimmed === '') return ok(null);
  if (!IDENTIFIER.test(trimmed)) return fail(HANDLER_ERROR);
  // The IR's own check: the handler becomes a prop of the generated view, so on top of the
  // reserved words it refuses the names a prop may not have (key, children, className, …).
  return isValidPropName(trimmed) ? ok(trimmed) : fail(RESERVED_ERROR);
}

/** A dotted path into the page data, e.g. `user.name`. */
export function parseDataPath(text: string): Parsed<string | null> {
  const trimmed = text.trim();
  if (trimmed === '') return ok(null);
  return DATA_PATH.test(trimmed) ? ok(trimmed) : fail(DATA_PATH_ERROR);
}

export const CSS_TEXT_ERROR = '; { } < > \\ /* 와 줄바꿈은 쓸 수 없습니다';
// What @linkly/style's safeText refuses (it would end the declaration or leave the <style>).
const CSS_FORBIDDEN = /[;{}<>\\\n\r\f]|\/\*/;

/** A CSS value written as text, e.g. a font stack or a box-shadow. */
export function parseCssText(text: string): Parsed<string | null> {
  const trimmed = text.trim();
  if (trimmed === '') return ok(null);
  return CSS_FORBIDDEN.test(trimmed) ? fail(CSS_TEXT_ERROR) : ok(trimmed);
}

export const parseText = (text: string): Parsed<string> => ok(text);

/** `parse`, but an empty field is an error instead of null. */
export const required =
  <T>(parse: (text: string) => Parsed<T | null>) =>
  (text: string): Parsed<T> => {
    const parsed = parse(text);
    if (!parsed.ok) return parsed;
    return parsed.value === null ? fail(REQUIRED_ERROR) : ok(parsed.value);
  };

/** Same value for the purposes of "nothing changed": undefined and null are both "unset". */
export const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
