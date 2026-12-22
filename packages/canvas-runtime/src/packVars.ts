// The loaded packs' CSS variables with the document's token values
// (`packCssVars`): one `<style data-lc-pack-vars="<id>">` per pack in the head.
import type { TokenValue } from '@linkly/ir';
import { packCssVars } from '@linkly/registry';
import type { LoadedPack } from './packLoader';

const ATTRIBUTE = 'data-lc-pack-vars';

/**
 * Makes the head hold exactly one style per pack that gets a value from
 * `tokens`, and none for a pack no longer loaded. Where a style stands does
 * not matter: its `:root:root` beats the `:root` in pack.css.
 */
export function syncPackVars(
  document: Document,
  packs: readonly LoadedPack[],
  tokens: Readonly<Record<string, TokenValue>>,
): void {
  const styles = new Map(
    [...document.head.querySelectorAll(`style[${ATTRIBUTE}]`)].map((style) => [
      style.getAttribute(ATTRIBUTE),
      style,
    ]),
  );
  for (const pack of packs) {
    const css = packCssVars(pack, tokens);
    if (css === '') continue;
    let style = styles.get(pack.id);
    styles.delete(pack.id);
    if (style === undefined) {
      style = document.createElement('style');
      style.setAttribute(ATTRIBUTE, pack.id);
      document.head.append(style);
    }
    if (style.textContent !== css) style.textContent = css;
  }
  for (const style of styles.values()) style.remove();
}
