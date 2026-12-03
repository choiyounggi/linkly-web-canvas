// Passes: test files may import registry at runtime.
import { createRegistry } from '../../registry/src/index';
import { BUTTON } from './manifests';

export const CHECK = [createRegistry(), BUTTON];
