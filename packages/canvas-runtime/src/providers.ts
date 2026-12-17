// The Providers of the loaded packs, with their theme props built from the
// document's design tokens, as the renderer draws them around the canvas.
import type { TokenValue } from '@linkly/ir';
import { buildTheme } from '@linkly/registry';
import type { CanvasProvider } from '@linkly/renderer';
import type { ElementType } from 'react';
import type { LoadedPack } from './packLoader';

export interface PackProviders {
  /** Every provider of every pack, in pack order, the first outermost. */
  providers: CanvasProvider[];
  /** Pack id → why its theme could not be built (its providers get no theme). */
  themeErrors: Map<string, string>;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Each provider's props: its `props`, plus `[themeProp]` = the pack's theme
 * (`factory(buildTheme(theme, tokens))`, or the built object without a
 * factory). When building or the factory throws, that pack's providers get
 * `props` only and the reason goes to `themeErrors`.
 */
export function packProviders(
  packs: readonly LoadedPack[],
  tokens: Readonly<Record<string, TokenValue>>,
): PackProviders {
  const providers: CanvasProvider[] = [];
  const themeErrors = new Map<string, string>();
  for (const pack of packs) {
    let theme: { value: unknown } | null = null;
    const themed = pack.providers.some(({ spec }) => spec.themeProp !== undefined);
    if (themed && pack.theme !== undefined) {
      try {
        const built = buildTheme(pack.theme, tokens);
        theme = { value: pack.factory === undefined ? built : pack.factory(built) };
      } catch (error) {
        themeErrors.set(pack.id, errorText(error));
      }
    }
    for (const { component, spec } of pack.providers) {
      const props: Record<string, unknown> = { ...spec.props };
      if (spec.themeProp !== undefined && theme !== null) props[spec.themeProp] = theme.value;
      providers.push({ component: component as ElementType, props });
    }
  }
  return { providers, themeErrors };
}

/** True when some loaded provider takes a theme, so a token change must draw again. */
export const hasThemedProvider = (packs: readonly LoadedPack[]): boolean =>
  packs.some(
    (pack) =>
      pack.theme !== undefined && pack.providers.some(({ spec }) => spec.themeProp !== undefined),
  );
