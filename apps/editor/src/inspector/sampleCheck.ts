// What the 예시 데이터 box of a bound data prop accepts: JSON within the IR's
// sample limits that fits the prop (see @linkly/codegen/samples). Messages are
// one Korean line each.
import {
  sampleProblem,
  SAMPLE_MAX_JSON_LENGTH,
  SAMPLE_MAX_KEY_LENGTH,
  SAMPLE_MAX_KEYS,
  SAMPLE_MAX_ROWS,
  SAMPLE_MAX_STRING_LENGTH,
  type SampleProblem,
} from '@linkly/ir';
import { sampleTypeText, type DataSpec, type SampleTypeProblem } from '@linkly/codegen/samples';
import type { DataFieldType } from '@linkly/registry';

export const JSON_ERROR = 'JSON 형식이 아닙니다';

const TYPE_TEXT: Record<DataFieldType, string> = {
  string: '글자',
  number: '숫자',
  boolean: '참/거짓',
};

/** `2번째 행의 "name"`, `"name"`, or the row alone. */
const where = (row: number | undefined, key?: string): string => {
  const keyText = key === undefined ? '' : `"${key}"`;
  if (row === undefined) return keyText;
  return key === undefined ? `${row + 1}번째 행` : `${row + 1}번째 행의 ${keyText}`;
};

function limitText(problem: SampleProblem): string {
  switch (problem.kind) {
    case 'shape':
      return '행 객체 하나 또는 행 객체의 배열이어야 합니다 (값은 글자·숫자·참/거짓·null)';
    case 'rows':
      return `행은 최대 ${SAMPLE_MAX_ROWS}개입니다 (지금 ${problem.count}개)`;
    case 'value':
      return `${where(problem.row, problem.key)} 값은 글자·숫자·참/거짓·null만 쓸 수 있습니다`;
    case 'keys':
      return `${where(problem.row)}의 키는 최대 ${SAMPLE_MAX_KEYS}개입니다 (지금 ${problem.count}개)`;
    case 'keyLength':
      return `키 "${problem.key}"는 1~${SAMPLE_MAX_KEY_LENGTH}자여야 합니다`;
    case 'reservedKey':
      return `키 "${problem.key}"는 쓸 수 없는 이름입니다`;
    case 'stringLength':
      return `${where(problem.row, problem.key)} 글자는 최대 ${SAMPLE_MAX_STRING_LENGTH}자입니다`;
    case 'size':
      return `예시 데이터는 JSON으로 최대 ${SAMPLE_MAX_JSON_LENGTH}자입니다 (지금 ${problem.length}자)`;
  }
}

function typeProblemText(problem: SampleTypeProblem): string {
  switch (problem.kind) {
    case 'limit':
      return '예시 데이터가 크기 제한을 넘습니다';
    case 'shape':
      return problem.expected === 'array'
        ? '이 속성의 예시 데이터는 배열([…])이어야 합니다'
        : '이 속성의 예시 데이터는 객체({…}) 하나여야 합니다';
    case 'unknownKey':
      return `${where(problem.row, problem.key)}는 이 속성에 없는 필드입니다`;
    case 'missingKey':
      return `${where(problem.row)}에 "${problem.key}"가 없습니다`;
    case 'nullValue':
      return `${where(problem.row, problem.key)}에 null을 쓸 수 없습니다`;
    case 'wrongType':
      return `${where(problem.row, problem.key)}는 ${TYPE_TEXT[problem.expected]} 값이어야 합니다`;
    case 'mixedTypes':
      return `"${problem.key}"에 ${problem.types.map((type) => TYPE_TEXT[type]).join('와 ')} 값이 섞여 있습니다`;
    case 'allNull':
      return `"${problem.key}"가 모든 행에서 null이라 타입을 정할 수 없습니다`;
    case 'emptyRows':
      return '모든 항목이 비어 있습니다';
  }
}

export type SampleCheck =
  | { ok: true; value: { bind: string; sample?: unknown }; typeText: string }
  | { ok: false; error: string };

/**
 * The prop value the 적용 button writes for `text` typed under binding
 * `bind`: an empty box drops the sample (`{ bind }`), else JSON that passes
 * the IR limits and fits `spec` with `siblingProps` (the node's other props).
 */
export function checkSample(
  text: string,
  bind: string,
  spec: DataSpec,
  siblingProps: Readonly<Record<string, unknown>>,
): SampleCheck {
  let value: { bind: string; sample?: unknown } = { bind };
  if (text.trim() !== '') {
    let sample: unknown;
    try {
      sample = JSON.parse(text) as unknown;
    } catch {
      return { ok: false, error: JSON_ERROR };
    }
    const limit = sampleProblem(sample);
    if (limit !== undefined) return { ok: false, error: limitText(limit) };
    value = { bind, sample };
  }
  const typed = sampleTypeText(spec, value, siblingProps);
  return typed.ok
    ? { ok: true, value, typeText: typed.text }
    : { ok: false, error: typeProblemText(typed.problem) };
}

/** The type line under a bound data prop, or null when its current value does not fit. */
export function currentTypeText(
  value: unknown,
  spec: DataSpec,
  siblingProps: Readonly<Record<string, unknown>>,
): string | null {
  const typed = sampleTypeText(spec, value, siblingProps);
  return typed.ok ? typed.text : null;
}
