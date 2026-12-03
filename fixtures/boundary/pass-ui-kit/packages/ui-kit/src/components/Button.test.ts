// Passes: a component's test file may import siblings and the registry.
import { createRegistry } from '../../../registry/src/index';
import { BUTTON } from './Button';

export const CHECK = [createRegistry(), BUTTON];
