// One manifest per shadcn/ui component the pack offers, in palette order.
// Button, Input, Checkbox, Switch and Badge are shadcn's own exports, so their
// props carry shadcn's names (`children`, `onCheckedChange`); the other five
// go through a wrapper (../wrappers) with the same props as the MUI pack's.

import type { ComponentManifest, PropSpec } from '@linkly/registry';

/** Every root element takes className. */
const STYLE = { target: 'className' } as const;
const file = (name: string) => ({ importPath: `@/components/ui/${name}` });
/** The wrapper `Linkly<Name>` at the end of `src/components/ui/<name>.tsx`. */
const wrapper = (name: string) => ({
  ...file(name.toLowerCase()),
  exportName: `Linkly${name}`,
});

// Labels reuse the MUI pack's words for the same meaning.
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
const CONTENT: PropSpec = { type: 'slot', label: '내용' };
const CHECKED_CHANGE = event(ON_CHANGE, '(checked: boolean) => void');

export const manifests = {
  Button: {
    name: 'Button',
    label: '버튼',
    description: 'shadcn/ui 버튼. 누르면 동작을 실행한다.',
    category: '기본',
    ...file('button'),
    props: {
      children: text('라벨', '버튼'),
      variant: choice(
        '모양',
        ['default', 'outline', 'secondary', 'ghost', 'destructive', 'link'],
        'default',
      ),
      size: choice('크기', ['xs', 'sm', 'default', 'lg'], 'default'),
      disabled: DISABLED,
      onClick: event('클릭할 때', '() => void'),
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Input: {
    name: 'Input',
    label: '입력칸',
    description: 'shadcn/ui 한 줄 글자 입력칸.',
    category: '폼',
    ...file('input'),
    props: {
      placeholder: text('안내 문구'),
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
    description: 'shadcn/ui 선택 상자. 목록에서 하나를 고른다.',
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
    description: 'shadcn/ui 체크박스.',
    category: '폼',
    ...file('checkbox'),
    props: {
      // No default: Radix's is undefined (uncontrolled); `false` would make the canvas controlled.
      checked: toggle('체크됨'),
      disabled: DISABLED,
      onCheckedChange: CHECKED_CHANGE,
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Switch: {
    name: 'Switch',
    label: '스위치',
    description: 'shadcn/ui 켜기/끄기 스위치.',
    category: '폼',
    ...file('switch'),
    props: {
      // No default, as Checkbox.
      checked: toggle('켜짐'),
      disabled: DISABLED,
      onCheckedChange: CHECKED_CHANGE,
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  Card: {
    name: 'Card',
    label: '카드',
    description: 'shadcn/ui 카드. 다른 컴포넌트를 안에 넣는다.',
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
    description: 'shadcn/ui 표. 열과 행으로 데이터를 보여 준다.',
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
    description: 'shadcn/ui 대화 상자. 열려 있으면 놓인 자리에 보인다.',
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
    description: 'shadcn/ui 탭 목록. 하나를 고르면 바뀐다.',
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
  Badge: {
    name: 'Badge',
    label: '배지',
    description: 'shadcn/ui 배지. 짧은 꼬리표를 보여 준다.',
    category: '기본',
    ...file('badge'),
    props: {
      children: text('라벨', '배지'),
      variant: choice(
        '모양',
        ['default', 'secondary', 'destructive', 'outline', 'ghost', 'link'],
        'default',
      ),
    },
    style: STYLE,
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
} satisfies Record<string, ComponentManifest>;
