// One manifest per component in ./components, in palette order. Defaults here
// match each component's own parameter defaults.

import type { ComponentManifest, PropSpec } from '@linkly/registry';

const STYLE = { target: 'className' } as const;
const importPath = (name: string): string => `@/design/components/${name}`;

// `label` is the Korean name the property panel shows. A prop with the same
// meaning has the same label in every component (label → 라벨, disabled → 사용 안 함).
const text = (label: string, fallback: string, extra: { multiline?: boolean } = {}): PropSpec => ({
  type: 'text',
  label,
  default: fallback,
  ...extra,
});
const choice = (label: string, options: string[], fallback: string): PropSpec => ({
  type: 'enum',
  label,
  options,
  default: fallback,
});
const toggle = (label: string, fallback: boolean): PropSpec => ({
  type: 'boolean',
  label,
  default: fallback,
});
const event = (label: string, signature: string): PropSpec => ({ type: 'event', label, signature });

const FIELD_PROPS = {
  label: text('라벨', ''),
  placeholder: text('안내 문구', ''),
  name: text('이름', ''),
  defaultValue: text('기본값', ''),
  required: toggle('필수', false),
  disabled: toggle('사용 안 함', false),
  onChange: event('값이 바뀔 때', '(value: string) => void'),
} satisfies Record<string, PropSpec>;
const VARIANT = '모양';
const EMPTY_TEXT = '비었을 때 문구';

export const manifests = {
  Card: {
    name: 'Card',
    label: '카드',
    description: '테두리나 그림자가 있는 상자. 다른 컴포넌트를 안에 넣는다.',
    category: '레이아웃',
    importPath: importPath('Card'),
    props: { variant: choice(VARIANT, ['outlined', 'elevated'], 'outlined') },
    style: STYLE,
    defaultSize: { width: 320, height: 'hug' },
    canHaveChildren: true,
  },
  Text: {
    name: 'Text',
    label: '텍스트',
    description: '여러 줄을 쓸 수 있는 본문 글.',
    category: '기본',
    importPath: importPath('Text'),
    props: { text: text('글자', '텍스트', { multiline: true }) },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Heading: {
    name: 'Heading',
    label: '제목',
    description: 'h1부터 h6까지의 제목.',
    category: '기본',
    importPath: importPath('Heading'),
    props: {
      text: text('글자', '제목'),
      level: choice('제목 단계', ['1', '2', '3', '4', '5', '6'], '2'),
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Image: {
    name: 'Image',
    label: '이미지',
    description: '이미지. 주소가 비어 있으면 회색 자리 표시가 보인다.',
    category: '기본',
    importPath: importPath('Image'),
    props: {
      src: text('이미지 주소', ''),
      alt: text('대체 글', ''),
      fit: choice('채우는 방식', ['cover', 'contain', 'fill'], 'cover'),
    },
    style: STYLE,
    defaultSize: { width: 240, height: 160 },
    canHaveChildren: false,
  },
  Button: {
    name: 'Button',
    label: '버튼',
    description: '누르면 동작을 실행하는 버튼.',
    category: '기본',
    importPath: importPath('Button'),
    props: {
      label: text('라벨', '버튼'),
      variant: choice(VARIANT, ['primary', 'secondary', 'ghost'], 'primary'),
      size: choice('크기', ['sm', 'md', 'lg'], 'md'),
      disabled: FIELD_PROPS.disabled,
      type: choice('버튼 종류', ['button', 'submit', 'reset'], 'button'),
      onClick: event('클릭할 때', '() => void'),
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Link: {
    name: 'Link',
    label: '링크',
    description: '다른 페이지로 이동하는 글자 링크.',
    category: '기본',
    importPath: importPath('Link'),
    props: {
      label: text('라벨', '링크'),
      href: text('링크 주소', '#'),
      newTab: toggle('새 탭에서 열기', false),
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Input: {
    name: 'Input',
    label: '입력칸',
    description: '한 줄 글자 입력칸.',
    category: '폼',
    importPath: importPath('Input'),
    props: {
      label: FIELD_PROPS.label,
      placeholder: FIELD_PROPS.placeholder,
      type: choice('입력 종류', ['text', 'email', 'password', 'number', 'tel', 'url'], 'text'),
      name: FIELD_PROPS.name,
      defaultValue: FIELD_PROPS.defaultValue,
      required: FIELD_PROPS.required,
      disabled: FIELD_PROPS.disabled,
      onChange: FIELD_PROPS.onChange,
    },
    style: STYLE,
    defaultSize: { width: 240, height: 'hug' },
    canHaveChildren: false,
  },
  Textarea: {
    name: 'Textarea',
    label: '여러 줄 입력칸',
    description: '여러 줄 글자 입력칸.',
    category: '폼',
    importPath: importPath('Textarea'),
    props: {
      ...FIELD_PROPS,
      rows: { type: 'number', label: '줄 수', default: 3, min: 1, max: 50, step: 1 },
    },
    style: STYLE,
    defaultSize: { width: 240, height: 'hug' },
    canHaveChildren: false,
  },
  Select: {
    name: 'Select',
    label: '선택 상자',
    description: '목록에서 하나를 고르는 상자.',
    category: '폼',
    importPath: importPath('Select'),
    props: {
      label: FIELD_PROPS.label,
      options: {
        type: 'data',
        label: '선택지',
        shape: 'array',
        fields: { label: 'string', value: 'string' },
      },
      placeholder: text('안내 문구', '선택'),
      name: FIELD_PROPS.name,
      disabled: FIELD_PROPS.disabled,
      onChange: FIELD_PROPS.onChange,
    },
    style: STYLE,
    defaultSize: { width: 240, height: 'hug' },
    canHaveChildren: false,
  },
  Checkbox: {
    name: 'Checkbox',
    label: '체크박스',
    description: '켜고 끄는 체크박스와 이름표.',
    category: '폼',
    importPath: importPath('Checkbox'),
    props: {
      label: text('라벨', '체크박스'),
      defaultChecked: toggle('처음에 체크됨', false),
      name: FIELD_PROPS.name,
      disabled: FIELD_PROPS.disabled,
      onChange: event('값이 바뀔 때', '(checked: boolean) => void'),
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Table: {
    name: 'Table',
    label: '표',
    description: '열과 행으로 데이터를 보여 주는 표.',
    category: '데이터',
    importPath: importPath('Table'),
    props: {
      columns: {
        type: 'data',
        label: '열',
        shape: 'array',
        fields: { key: 'string', header: 'string' },
      },
      rows: { type: 'data', label: '행', shape: 'array', fieldsFrom: 'columns' },
      emptyText: text(EMPTY_TEXT, '데이터가 없습니다'),
    },
    style: STYLE,
    defaultSize: { width: 'fill', height: 'hug' },
    canHaveChildren: false,
  },
  List: {
    name: 'List',
    label: '목록',
    description: '글머리 기호나 번호가 붙은 목록.',
    category: '데이터',
    importPath: importPath('List'),
    props: {
      items: { type: 'data', label: '항목', shape: 'array', fields: { text: 'string' } },
      ordered: toggle('번호 매기기', false),
      emptyText: text(EMPTY_TEXT, '항목이 없습니다'),
    },
    style: STYLE,
    defaultSize: { width: 'fill', height: 'hug' },
    canHaveChildren: false,
  },
} satisfies Record<string, ComponentManifest>;
