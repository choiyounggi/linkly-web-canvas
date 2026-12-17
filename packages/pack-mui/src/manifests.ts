// One manifest per MUI component the pack offers, in palette order. Checkbox,
// Switch and TextField import @mui/material directly, so their defaults are
// MUI's own; the other seven go through a wrapper in ./mui whose parameter
// defaults match the manifest's.

import type { ComponentManifest, PropSpec } from '@linkly/registry';

/** MUI components pass className to their root element. `sx` is not supported yet. */
const STYLE = { target: 'className' } as const;
const MUI = '@mui/material';
/** The wrapper `Mui<Name>` at `src/design/mui/Mui<Name>.tsx` of the exported project. */
const wrapper = (name: string) => ({
  importPath: `@/design/mui/Mui${name}`,
  exportName: `Mui${name}`,
});

// Labels reuse ui-kit's words for the same meaning (label → 라벨, disabled → 사용 안 함).
const text = (label: string, fallback?: string): PropSpec => ({
  type: 'text',
  label,
  ...(fallback !== undefined && { default: fallback }),
});
const choice = (label: string, options: string[], fallback: string): PropSpec => ({
  type: 'enum',
  label,
  options,
  default: fallback,
});
const toggle = (label: string, fallback?: boolean): PropSpec => ({
  type: 'boolean',
  label,
  ...(fallback !== undefined && { default: fallback }),
});
const event = (label: string, signature: string): PropSpec => ({ type: 'event', label, signature });
const labelValueList = (label: string): PropSpec => ({
  type: 'data',
  label,
  shape: 'array',
  fields: { label: 'string', value: 'string' },
});

const DISABLED = toggle('사용 안 함', false);
const ON_CHANGE = '값이 바뀔 때';
const ON_CLICK = event('클릭할 때', '() => void');
const SIZE = choice('크기', ['small', 'medium', 'large'], 'medium');
const CONTENT: PropSpec = { type: 'slot', label: '내용' };
/**
 * Signatures may only name types a generated file has without an import
 * (codegen signature.ts), so the MUI ChangeEvent is an object type literal.
 */
const CHECKED_CHANGE = event(
  ON_CHANGE,
  '(event: { target: { checked: boolean } }, checked: boolean) => void',
);

export const manifests = {
  Button: {
    name: 'Button',
    label: '버튼',
    description: 'MUI 버튼. 누르면 동작을 실행한다.',
    category: '기본',
    ...wrapper('Button'),
    props: {
      label: text('라벨', '버튼'),
      variant: choice('모양', ['text', 'outlined', 'contained'], 'contained'),
      color: choice('색', ['primary', 'secondary', 'error'], 'primary'),
      size: SIZE,
      disabled: DISABLED,
      onClick: ON_CLICK,
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  TextField: {
    name: 'TextField',
    label: '입력칸',
    description: 'MUI 한 줄 글자 입력칸.',
    category: '폼',
    importPath: MUI,
    exportName: 'TextField',
    props: {
      label: text('라벨'),
      placeholder: text('안내 문구'),
      variant: choice('모양', ['outlined', 'filled', 'standard'], 'outlined'),
      size: choice('크기', ['small', 'medium'], 'medium'),
      disabled: DISABLED,
      onChange: event(ON_CHANGE, '(event: { target: { value: string } }) => void'),
    },
    style: STYLE,
    defaultSize: { width: 240, height: 'hug' },
    canHaveChildren: false,
  },
  Select: {
    name: 'Select',
    label: '선택 상자',
    description: 'MUI 선택 상자. 목록에서 하나를 고른다.',
    category: '폼',
    ...wrapper('Select'),
    props: {
      label: text('라벨', ''),
      options: labelValueList('선택지'),
      value: text('선택된 값', ''),
      onChange: event(ON_CHANGE, '(value: string) => void'),
    },
    style: STYLE,
    defaultSize: { width: 240, height: 'hug' },
    canHaveChildren: false,
  },
  Checkbox: {
    name: 'Checkbox',
    label: '체크박스',
    description: 'MUI 체크박스.',
    category: '폼',
    importPath: MUI,
    exportName: 'Checkbox',
    props: {
      // No default: MUI's is undefined (uncontrolled); `false` would make the canvas controlled.
      checked: toggle('체크됨'),
      disabled: DISABLED,
      onChange: CHECKED_CHANGE,
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Switch: {
    name: 'Switch',
    label: '스위치',
    description: 'MUI 켜기/끄기 스위치.',
    category: '폼',
    importPath: MUI,
    exportName: 'Switch',
    props: {
      // No default, as Checkbox.
      checked: toggle('켜짐'),
      disabled: DISABLED,
      onChange: CHECKED_CHANGE,
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Card: {
    name: 'Card',
    label: '카드',
    description: 'MUI 카드. 다른 컴포넌트를 안에 넣는다.',
    category: '레이아웃',
    ...wrapper('Card'),
    props: { children: CONTENT },
    style: STYLE,
    defaultSize: { width: 320, height: 'hug' },
    canHaveChildren: true,
  },
  Table: {
    name: 'Table',
    label: '표',
    description: 'MUI 표. 열과 행으로 데이터를 보여 준다.',
    category: '데이터',
    ...wrapper('Table'),
    props: {
      columns: {
        type: 'data',
        label: '열',
        shape: 'array',
        fields: { key: 'string', header: 'string' },
      },
      rows: { type: 'data', label: '행', shape: 'array', fieldsFrom: 'columns' },
      emptyText: text('비었을 때 문구', '데이터가 없습니다'),
    },
    style: STYLE,
    defaultSize: { width: 'fill', height: 'hug' },
    canHaveChildren: false,
  },
  Dialog: {
    name: 'Dialog',
    label: '대화 상자',
    description: 'MUI 대화 상자. 열려 있으면 화면 위에 뜬다.',
    category: '레이아웃',
    ...wrapper('Dialog'),
    props: {
      open: toggle('열림', true),
      title: text('제목', '대화 상자'),
      children: CONTENT,
    },
    style: STYLE,
    defaultSize: { width: 400, height: 'hug' },
    canHaveChildren: true,
  },
  Tabs: {
    name: 'Tabs',
    label: '탭',
    description: 'MUI 탭 목록. 하나를 고르면 바뀐다.',
    category: '레이아웃',
    ...wrapper('Tabs'),
    props: {
      items: labelValueList('항목'),
      value: text('선택된 값', ''),
      onChange: event(ON_CHANGE, '(value: string) => void'),
    },
    style: STYLE,
    defaultSize: { width: 'fill', height: 'hug' },
    canHaveChildren: false,
  },
  Chip: {
    name: 'Chip',
    label: '칩',
    description: 'MUI 칩. 짧은 꼬리표를 보여 준다.',
    category: '기본',
    ...wrapper('Chip'),
    props: {
      label: text('라벨', '칩'),
      color: choice('색', ['default', 'primary', 'secondary', 'error'], 'default'),
      variant: choice('모양', ['filled', 'outlined'], 'filled'),
      onClick: ON_CLICK,
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
} satisfies Record<string, ComponentManifest>;
