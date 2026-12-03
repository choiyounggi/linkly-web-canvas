// Fails ui-kit-components-standalone: a component file importing another file.
import { BUTTON } from './Button';

export const CARD = `card+${BUTTON}`;
