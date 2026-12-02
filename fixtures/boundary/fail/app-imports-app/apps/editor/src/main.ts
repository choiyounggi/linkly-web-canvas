// Violation: an app may not import another app.
import { SERVER } from '../../server/src/main';

export const EDITOR = `editor+${SERVER}`;
