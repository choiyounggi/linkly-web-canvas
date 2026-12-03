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
import { manifests } from './manifests';

/** The first pack: the 12 basic components, in palette order. */
// Each component has its own props type; the registry holds them side by side.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const uiKitPack: ComponentPack<ComponentType<any>> = {
  id: '@linkly/ui-kit',
  version: '0.1.0',
  dependencies: { react: '^19.0.0' },
  components: [
    { component: Card, manifest: manifests.Card },
    { component: Text, manifest: manifests.Text },
    { component: Heading, manifest: manifests.Heading },
    { component: Image, manifest: manifests.Image },
    { component: Button, manifest: manifests.Button },
    { component: Link, manifest: manifests.Link },
    { component: Input, manifest: manifests.Input },
    { component: Textarea, manifest: manifests.Textarea },
    { component: Select, manifest: manifests.Select },
    { component: Checkbox, manifest: manifests.Checkbox },
    { component: Table, manifest: manifests.Table },
    { component: List, manifest: manifests.List },
  ],
};
