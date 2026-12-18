// One Korean sentence per code generator error code. The type-only import keeps
// @linkly/codegen (TypeScript, Prettier) out of the editor's main bundle.
import type { CodegenErrorCode } from '@linkly/codegen';

export const UNKNOWN_ERROR_TEXT = '코드를 만들지 못했습니다.';

/** Every CodegenError code, plus INTERNAL for what the generator did not expect. */
export const ERROR_TEXT: Record<CodegenErrorCode | 'INTERNAL', string> = {
  PAGE_NOT_FOUND: '없는 페이지를 가리키고 있습니다.',
  COMPONENT_NOT_FOUND: '등록되지 않은 컴포넌트를 쓰는 노드가 있습니다.',
  COMPONENT_CYCLE: '컴포넌트가 자기 자신을 안에 품고 있습니다.',
  INVALID_BINDING: '데이터 연결 이름을 코드에 쓸 수 없습니다.',
  BIND_TYPE_CONFLICT: '같은 데이터 연결이 서로 맞지 않는 종류의 값으로 쓰였습니다.',
  INVALID_EVENT_SIGNATURE: '이벤트의 함수 형식이 올바르지 않습니다.',
  HANDLER_SIGNATURE_CONFLICT: '같은 이름의 이벤트 핸들러가 서로 다른 형식으로 쓰였습니다.',
  INVALID_PAGE_NAME: '페이지 이름이 이 페이지가 쓰는 컴포넌트 이름과 겹칩니다.',
  STYLE_ERROR: '스타일 값을 CSS로 바꿀 수 없습니다.',
  PAGE_NAME_COLLISION: '두 페이지가 같은 컴포넌트 이름이 됩니다. 페이지 이름을 바꾸세요.',
  INVALID_ROUTE: '페이지 주소 형식이 올바르지 않습니다.',
  DUPLICATE_ROUTE: '두 페이지가 같은 주소를 씁니다.',
  PACK_SOURCE_MISSING: '컴포넌트 팩에 필요한 소스 파일이 없습니다.',
  PACK_SOURCE_CONFLICT: '생성할 파일의 경로가 서로 겹칩니다.',
  DEPENDENCY_CONFLICT: '두 컴포넌트 팩이 같은 패키지의 서로 다른 버전을 요구합니다.',
  INVALID_PROVIDER_PROPS: '컴포넌트 팩의 Provider 설정이 올바르지 않습니다.',
  COMPONENT_NAME_COLLISION:
    '컴포넌트 이름이 페이지나 같은 파일의 팩 컴포넌트 이름과 겹칩니다. 컴포넌트 이름을 바꾸세요.',
  UNSUPPORTED_IN_COMPONENT: '컴포넌트 안에서는 아직 코드로 만들 수 없는 값이 있습니다.',
  INVALID_SAMPLE: '예시 데이터가 데이터 속성의 형식과 맞지 않습니다.',
  INVALID_THEME_TOKEN: '디자인 토큰의 종류가 컴포넌트 팩 테마가 받는 종류와 맞지 않습니다.',
  PACK_NOT_PINNED:
    '문서에 버전이 고정되지 않았거나 등록된 버전과 다른 컴포넌트 팩을 쓰는 노드가 있습니다.',
  INTERNAL: '코드 생성기가 멈췄습니다. 탭을 다시 열면 다시 시도합니다.',
};

/** The sentence for `code`, or UNKNOWN_ERROR_TEXT for a code this list does not have. */
export const errorText = (code: string): string =>
  Object.hasOwn(ERROR_TEXT, code)
    ? ERROR_TEXT[code as keyof typeof ERROR_TEXT]
    : UNKNOWN_ERROR_TEXT;
