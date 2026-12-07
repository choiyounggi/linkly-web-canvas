import type { ComponentPack } from '@linkly/registry';
import type { ComponentType } from 'react';
import { Button } from './components/Button';
import { Card } from './components/Card';
import { Checkbox } from './components/Checkbox';
import { Heading } from './components/Heading';
import { Image } from './components/Image';
import { Input } from './components/Input';
import { Link } from './components/Link';
import { List } from './components/List';
import { Select } from './components/Select';
import { Table } from './components/Table';
import { Text } from './components/Text';
import { Textarea } from './components/Textarea';
import { UI_KIT_COMPONENT_NAMES, uiKitPackData } from './data';

const COMPONENTS = {
  Button,
  Card,
  Checkbox,
  Heading,
  Image,
  Input,
  Link,
  List,
  Select,
  Table,
  Text,
  Textarea,
} satisfies Record<(typeof UI_KIT_COMPONENT_NAMES)[number], unknown>;

/** The first pack: the 12 basic components, in palette order (uiKitPackData with the components). */
// Each component has its own props type; the registry holds them side by side.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const uiKitPack: ComponentPack<ComponentType<any>> = {
  ...uiKitPackData,
  components: uiKitPackData.components.map(({ manifest }) => ({
    component: COMPONENTS[manifest.name as keyof typeof COMPONENTS],
    manifest,
  })),
};
