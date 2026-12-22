// Made-up sources and packs for the 컴포넌트 등록 tests (not used by the app).
import type { PackRef } from '@linkly/ir';
import type { PinnedPack, SourceResult } from './componentRegister';

export const TEST_REF: PackRef = {
  version: '1.0.0-r0123456789ab',
  adapter: '0.1.0',
  sha256: 'b'.repeat(64),
};

/** Source "acme": StatusBadge (three props, one hidden) and Card (no props). */
export const acmeSource = (): SourceResult => ({
  name: 'acme',
  files: 4,
  components: [
    {
      file: 'src/vendor/acme/src/components/StatusBadge.tsx',
      manifest: {
        name: 'StatusBadge',
        label: '상태 배지',
        category: 'acme',
        importPath: '@/vendor/acme/src/components/StatusBadge',
        props: {
          text: { type: 'text', default: '진행 중' },
          tone: { type: 'enum', options: ['ok', 'bad'], default: 'ok' },
          onClick: { type: 'event', signature: '() => void' },
        },
        defaultSize: { width: 'hug', height: 'hug' },
        canHaveChildren: false,
      },
      hidden: [{ prop: 'style', reason: '지원하지 않는 타입' }],
    },
    {
      file: 'src/vendor/acme/src/components/Card.tsx',
      manifest: {
        name: 'Card',
        category: 'acme',
        importPath: '@/vendor/acme/src/components/Card',
        props: {},
        defaultSize: { width: 240, height: 'hug' },
        canHaveChildren: true,
      },
      hidden: [],
    },
  ],
  problems: [{ file: 'src/vendor/acme/src/x.tsx', message: 'export가 없습니다' }],
  dependencies: { clsx: '^2.1.0' },
  warnings: [],
});

/** The pinned project pack: StatusBadge only, relabelled, resized, without `tone`. */
export const pinnedPack = (): PinnedPack => ({
  components: [
    {
      manifest: {
        name: 'StatusBadge',
        label: '배지',
        category: '상태',
        importPath: '@/vendor/acme/src/components/StatusBadge',
        props: { text: { type: 'text' }, onClick: { type: 'event', signature: '() => void' } },
        defaultSize: { width: 120, height: '50%' },
      },
    },
  ],
});
