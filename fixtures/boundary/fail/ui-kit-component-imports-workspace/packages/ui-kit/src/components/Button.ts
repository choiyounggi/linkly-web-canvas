// Fails ui-kit-components-standalone: even a type-only workspace import breaks
// copying this file alone into an exported project.
import type { ComponentManifest } from '../../../registry/src/index';

export const BUTTON: ComponentManifest = { name: 'Button' };
