// Violation: the editor may not import @linkly/importer (server-only).
// The specifier is left unresolved on purpose: the rule must still match it.
import { IMPORTER } from '@linkly/importer';

export const EDITOR = `editor+${String(IMPORTER)}`;
