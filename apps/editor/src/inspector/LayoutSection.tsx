import type { Breakpoint, CanvasDocument, CanvasNode, Layout, Op, Value } from '@linkly/ir';
import { useId } from 'react';
import { CommitInput } from './CommitInput';
import { CheckboxField, Field, SelectField, ValueField } from './fields';
import { parseNumber, parseText, REQUIRED_ERROR, required, sameValue, type Parsed } from './parse';
import styles from './Inspector.module.css';

type Mode = Layout['mode'];

const MODE_LABEL: Record<Mode, string> = {
  stack: '스택',
  grid: '그리드',
  free: '자유 배치',
  none: '없음',
};

/** What a node gets when its layout is switched to `mode`. */
export function defaultLayout(mode: Mode): Layout {
  switch (mode) {
    case 'stack':
      return {
        mode: 'stack',
        direction: 'column',
        gap: 0,
        align: 'stretch',
        justify: 'start',
        wrap: false,
      };
    case 'grid':
      return { mode: 'grid', columns: 'repeat(2, 1fr)', rowGap: 0, columnGap: 0 };
    case 'free':
      return { mode: 'free' };
    case 'none':
      return { mode: 'none' };
  }
}

const DIRECTIONS = [
  { value: 'column', label: '세로' },
  { value: 'row', label: '가로' },
];
const ALIGNS = ['start', 'center', 'end', 'stretch'].map((value) => ({ value, label: value }));
const JUSTIFIES = ['start', 'center', 'end', 'space-between'].map((value) => ({
  value,
  label: value,
}));

/** Labels of the layout fields that take a token (also the token panel's usage list). */
export const LAYOUT_TOKEN_LABELS = { gap: '간격', rowGap: '행 간격', columnGap: '열 간격' };

const parseGap = required((text) => parseNumber(text, { min: 0 }));
const parseColumns = (text: string): Parsed<string> =>
  text.trim() === '' ? { ok: false, error: REQUIRED_ERROR } : parseText(text.trim());

/** Layout values cannot be removed: a removed binding or a missing token falls back to 0. */
const orZero = (value: Value<number> | null): Value<number> => value ?? 0;

export function LayoutSection({
  node,
  breakpoint,
  tokens,
  dispatch,
}: {
  node: CanvasNode;
  breakpoint: Breakpoint;
  tokens: CanvasDocument['tokens'];
  dispatch: (op: Op) => void;
}) {
  const columnsId = useId();
  const layout = node.layout;
  const setLayout = (next: Layout) => {
    if (!sameValue(next, layout)) dispatch({ t: 'setLayout', id: node.id, layout: next });
  };
  const modes: Mode[] = ['stack', 'grid', 'free'];
  if (node.children.length === 0 || layout.mode === 'none') modes.push('none');

  return (
    <section className={styles.section} aria-labelledby="inspector-layout-title">
      <h3 id="inspector-layout-title" className={styles.sectionTitle}>
        레이아웃
      </h3>
      {breakpoint !== 'desktop' && (
        <p className={styles.note} data-testid="inspector-layout-note">
          레이아웃은 모든 화면 크기에 함께 적용됩니다
        </p>
      )}
      <SelectField
        field="layout.mode"
        label="배치"
        value={layout.mode}
        options={modes.map((mode) => ({ value: mode, label: MODE_LABEL[mode] }))}
        onChange={(mode) => setLayout(defaultLayout(mode as Mode))}
      />
      {layout.mode === 'stack' && (
        <>
          <SelectField
            field="layout.direction"
            label="방향"
            value={layout.direction}
            options={DIRECTIONS}
            onChange={(direction) =>
              setLayout({ ...layout, direction: direction as 'row' | 'column' })
            }
          />
          <ValueField
            field="layout.gap"
            label={LAYOUT_TOKEN_LABELS.gap}
            value={layout.gap}
            parse={parseGap}
            tokenKind="number"
            tokens={tokens}
            onChange={(gap) => setLayout({ ...layout, gap: orZero(gap) })}
          />
          <SelectField
            field="layout.align"
            label="교차축 정렬"
            value={layout.align}
            options={ALIGNS}
            onChange={(align) => setLayout({ ...layout, align: align as typeof layout.align })}
          />
          <SelectField
            field="layout.justify"
            label="주축 정렬"
            value={layout.justify}
            options={JUSTIFIES}
            onChange={(justify) =>
              setLayout({ ...layout, justify: justify as typeof layout.justify })
            }
          />
          <CheckboxField
            field="layout.wrap"
            label="줄바꿈"
            checked={layout.wrap}
            onChange={(wrap) => setLayout({ ...layout, wrap })}
          />
        </>
      )}
      {layout.mode === 'grid' && (
        <>
          <Field field="layout.columns" label="열" htmlFor={columnsId}>
            <CommitInput
              id={columnsId}
              value={layout.columns}
              parse={parseColumns}
              onCommit={(columns) => setLayout({ ...layout, columns })}
            />
          </Field>
          <ValueField
            field="layout.rowGap"
            label={LAYOUT_TOKEN_LABELS.rowGap}
            value={layout.rowGap}
            parse={parseGap}
            tokenKind="number"
            tokens={tokens}
            onChange={(rowGap) => setLayout({ ...layout, rowGap: orZero(rowGap) })}
          />
          <ValueField
            field="layout.columnGap"
            label={LAYOUT_TOKEN_LABELS.columnGap}
            value={layout.columnGap}
            parse={parseGap}
            tokenKind="number"
            tokens={tokens}
            onChange={(columnGap) => setLayout({ ...layout, columnGap: orZero(columnGap) })}
          />
        </>
      )}
    </section>
  );
}
