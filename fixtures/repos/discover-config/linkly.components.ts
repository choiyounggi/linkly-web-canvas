// Read without running it: the DataGrid entry is the architecture document's
// example (plus canHaveChildren, which the manifest schema requires). The
// second entry uses an identifier as a value, so it is reported and skipped.
import { defineComponent } from '@linkly/registry';
import { DataGrid } from '@/components/DataGrid';

const SIZES = ['sm', 'md', 'lg'];

export default [
  defineComponent(DataGrid, {
    name: 'DataGrid',
    category: '데이터',
    importPath: '@/components/DataGrid',
    props: {
      rows: { type: 'data', shape: 'array' },
      dense: { type: 'boolean', default: false },
      size: { type: 'enum', options: ['sm', 'md', 'lg'], default: 'md' },
      onRowClick: { type: 'event', signature: '(row: Row) => void' },
    },
    slots: { toolbar: { allow: ['Button', 'Input'] } },
    style: { target: 'className' },
    defaultSize: { width: 'fill', height: 320 },
    canHaveChildren: false,
  }),
  {
    name: 'SizePicker',
    category: '데이터',
    importPath: '@/components/SizePicker',
    props: { size: { type: 'enum', options: SIZES } },
    style: { target: 'wrapper' },
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
];
