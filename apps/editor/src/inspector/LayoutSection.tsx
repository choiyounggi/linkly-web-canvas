import type {
  Breakpoint,
  CanvasDocument,
  CanvasNode,
  Layout,
  Op,
  ResponsiveBreakpoint,
  Value,
} from '@linkly/ir';
import { useId } from 'react';
import { effectiveLayout, layoutOpAt, lowerLayout } from '../model/nodeModel';
import { useEditingAllowed } from '../shell/editingAllowed';
import { BREAKPOINTS } from '../shell/breakpoints';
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

/** "Mobile에서 바꿈": marks a field whose value comes from this breakpoint's own layer. */
export const breakpointNote = (breakpoint: ResponsiveBreakpoint): string =>
  `${BREAKPOINT_NAME[breakpoint]}에서 바꿈`;

const BREAKPOINT_NAME = Object.fromEntries(BREAKPOINTS.map((bp) => [bp.id, bp.name])) as Record<
  Breakpoint,
  string
>;

type Stack = Extract<Layout, { mode: 'stack' }>;
type Grid = Extract<Layout, { mode: 'grid' }>;
type FieldKey = keyof Omit<Stack, 'mode'> | keyof Omit<Grid, 'mode'>;

/**
 * The layout section. On desktop it edits the base layout; on Tablet and
 * Mobile it shows the layout that breakpoint uses and edits its own layer
 * (layoutOpAt), marking each field that layer changes, with a reset per field
 * and a button that removes the whole layer.
 */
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
  const layout = effectiveLayout(node, breakpoint);
  const lower = lowerLayout(node, breakpoint);
  const bp = breakpoint === 'desktop' ? undefined : breakpoint;
  const layer = bp === undefined ? undefined : node.responsiveLayout?.[bp];
  const setLayout = (next: Layout) => {
    if (!sameValue(next, layout)) dispatch(layoutOpAt(node.id, breakpoint, next, node));
  };
  const clearLayer = () => {
    if (bp !== undefined) dispatch({ t: 'setLayout', id: node.id, bp, layout: null });
  };
  /** Marks a field this breakpoint's layer changes from the layout below it, with its reset. */
  const override = (key: FieldKey | 'mode') => {
    if (bp === undefined || layer === undefined) return {};
    const differs =
      key === 'mode'
        ? layout.mode !== lower.mode
        : layout.mode === lower.mode &&
          !sameValue(
            (layout as Record<string, unknown>)[key],
            (lower as Record<string, unknown>)[key],
          );
    if (!differs) return {};
    return {
      overridden: true,
      overrideNote: breakpointNote(bp),
      onReset:
        key === 'mode'
          ? clearLayer
          : () =>
              setLayout({ ...layout, [key]: (lower as Record<string, unknown>)[key] } as Layout),
    };
  };
  const modes: Mode[] = ['stack', 'grid', 'free'];
  // A breakpoint layout is never none, and a node with breakpoint layouts cannot become none.
  const canBeNone =
    bp === undefined &&
    node.responsiveLayout === undefined &&
    (node.children.length === 0 || layout.mode === 'none');
  // A node without a layout on desktop cannot get one only on a breakpoint (the IR refuses it).
  const noneBelow = bp !== undefined && node.layout.mode === 'none';
  if (canBeNone || noneBelow) modes.push('none');
  // Switching back to the mode below takes the layout below, so the layer goes away.
  const layoutFor = (mode: Mode): Layout =>
    bp !== undefined && mode === lower.mode ? lower : defaultLayout(mode);

  return (
    <section className={styles.section} aria-labelledby="inspector-layout-title">
      <div className={styles.sectionHead}>
        <h3 id="inspector-layout-title" className={styles.sectionTitle}>
          레이아웃
        </h3>
        {bp !== undefined && layer !== undefined && (
          <ClearLayerButton name={BREAKPOINT_NAME[bp]} onClick={clearLayer} />
        )}
      </div>
      <SelectField
        field="layout.mode"
        label="배치"
        value={layout.mode}
        options={modes.map((mode) => ({ value: mode, label: MODE_LABEL[mode] }))}
        onChange={(mode) => setLayout(layoutFor(mode as Mode))}
        {...override('mode')}
        {...(noneBelow && { locked: true, note: '배치 없음은 Desktop에서 바꿉니다' })}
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
            {...override('direction')}
          />
          <ValueField
            field="layout.gap"
            label={LAYOUT_TOKEN_LABELS.gap}
            value={layout.gap}
            parse={parseGap}
            tokenKind="length"
            tokens={tokens}
            target={breakpoint}
            onChange={(gap) => setLayout({ ...layout, gap: orZero(gap) })}
            {...override('gap')}
          />
          <SelectField
            field="layout.align"
            label="교차축 정렬"
            value={layout.align}
            options={ALIGNS}
            onChange={(align) => setLayout({ ...layout, align: align as typeof layout.align })}
            {...override('align')}
          />
          <SelectField
            field="layout.justify"
            label="주축 정렬"
            value={layout.justify}
            options={JUSTIFIES}
            onChange={(justify) =>
              setLayout({ ...layout, justify: justify as typeof layout.justify })
            }
            {...override('justify')}
          />
          <CheckboxField
            field="layout.wrap"
            label="줄바꿈"
            checked={layout.wrap}
            onChange={(wrap) => setLayout({ ...layout, wrap })}
            {...override('wrap')}
          />
        </>
      )}
      {layout.mode === 'grid' && (
        <>
          <Field field="layout.columns" label="열" htmlFor={columnsId} {...override('columns')}>
            <CommitInput
              id={columnsId}
              value={layout.columns}
              parse={parseColumns}
              target={breakpoint}
              onCommit={(columns) => setLayout({ ...layout, columns })}
            />
          </Field>
          <ValueField
            field="layout.rowGap"
            label={LAYOUT_TOKEN_LABELS.rowGap}
            value={layout.rowGap}
            parse={parseGap}
            tokenKind="length"
            tokens={tokens}
            target={breakpoint}
            onChange={(rowGap) => setLayout({ ...layout, rowGap: orZero(rowGap) })}
            {...override('rowGap')}
          />
          <ValueField
            field="layout.columnGap"
            label={LAYOUT_TOKEN_LABELS.columnGap}
            value={layout.columnGap}
            parse={parseGap}
            tokenKind="length"
            tokens={tokens}
            target={breakpoint}
            onChange={(columnGap) => setLayout({ ...layout, columnGap: orZero(columnGap) })}
            {...override('columnGap')}
          />
        </>
      )}
    </section>
  );
}

/** "Mobile 레이아웃 해제": removes the breakpoint's layout layer. */
function ClearLayerButton({ name, onClick }: { name: string; onClick: () => void }) {
  const disabled = !useEditingAllowed();
  return (
    <button
      type="button"
      className={styles.smallButton}
      disabled={disabled}
      data-testid="layout-clear-breakpoint"
      onClick={onClick}
    >
      {name} 레이아웃 해제
    </button>
  );
}
