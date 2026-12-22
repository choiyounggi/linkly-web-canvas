// The 컴포넌트 등록 dialog: upload a zip of component sources, pick and adjust
// the discovered components, preview the built pack, and pin it as the
// `project` pack. Opened from the palette; requests live in registerController.
import { useEffect, useId, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { useModal } from '../components/useModal';
import { useEditorStore, useEditorStoreApi } from '../store';
import type { PackFetch } from '../canvas/packFiles';
import type { PackAddFetch, PackAdderTimers } from './buildRequests';
import {
  dependencyLines,
  isValidSourceName,
  NO_DEPENDENCIES,
  projectUsageCounts,
  rowErrors,
  rowUsage,
  SOURCE_NAME_ERROR,
  sourceNameFromFile,
  submitBlock,
  type RowInput,
} from './componentRegister';
import styles from './ComponentRegisterDialog.module.css';
import { PackUpgradeDialog } from './PackUpgradeDialog';
import {
  createRegisterController,
  type RegisterController,
  type SourceEntry,
} from './registerController';
import { RegisterPreview } from './RegisterPreview';

export const REGISTER_TITLE = '컴포넌트 등록';
export const EMPTY_TITLE = '올린 소스가 없습니다';
export const EMPTY_HINT_PARTS = [
  '컴포넌트 소스를 zip으로 올리세요. zip 안의 ',
  '.tsx',
  ' 파일에서 export한 React 컴포넌트를 찾습니다. ',
  '@/',
  ' 경로를 쓰면 tsconfig.json을, 외부 패키지를 쓰면 package.json도 함께 넣으세요.',
] as const;
export const NO_COMPONENTS_TITLE = '찾은 컴포넌트가 없습니다';
export const BUILDING_TEXT = '빌드 중…';

const defaultFetch: PackAddFetch = (url, init) => globalThis.fetch(url, init);

/** The guide under an empty list: plain text with the two file names as code. */
function EmptyHint() {
  return (
    <p className={styles.hint}>
      {EMPTY_HINT_PARTS.map((part, index) =>
        index % 2 === 1 ? <code key={index}>{part}</code> : part,
      )}
    </p>
  );
}

export function ComponentRegisterDialog({
  projectId,
  onClose,
  fetch = defaultFetch,
  packFetch,
  timers,
}: {
  projectId: string;
  /** Called once the dialog closes (Esc, 닫기, or after 등록); the caller moves focus back. */
  onClose: () => void;
  fetch?: PackAddFetch;
  /** Fetches a new version's pack.json when 등록 upgrades a pinned project pack. */
  packFetch?: PackFetch;
  timers?: PackAdderTimers;
}) {
  const editor = useEditorStoreApi();
  // One controller per opening (the palette keys the dialog by project), started while
  // mounted: StrictMode's second mount starts it again after the first dispose.
  const [controller] = useState(() =>
    createRegisterController({
      editor,
      projectId,
      fetch,
      ...(packFetch !== undefined && { packFetch }),
      ...(timers !== undefined && { timers }),
    }),
  );
  useEffect(() => {
    controller.start();
    return () => controller.dispose();
  }, [controller]);

  const titleId = useId();
  const { markClosing, backdropProps, dialogProps } = useModal();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  const close = () => {
    // Before focus moves out on purpose, so the dialog does not pull it back.
    markClosing();
    onClose();
  };

  return (
    <div className={styles.backdrop} data-testid="register-dialog-backdrop" {...backdropProps}>
      <div
        {...dialogProps(close)}
        className={styles.dialog}
        aria-labelledby={titleId}
        data-testid="register-dialog"
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {REGISTER_TITLE}
          </h2>
          <button ref={closeRef} type="button" className={styles.button} onClick={close}>
            닫기
          </button>
        </div>
        <DialogBody controller={controller} onDone={close} />
      </div>
    </div>
  );
}

function DialogBody({
  controller,
  onDone,
}: {
  controller: RegisterController;
  onDone: () => void;
}) {
  const sources = useStore(controller.store, (state) => state.sources);
  const rows = useStore(controller.store, (state) => state.rows);
  const pinned = useStore(controller.store, (state) => state.pinned);
  const pinnedBlock = useStore(controller.store, (state) => state.pinnedBlock);
  const build = useStore(controller.store, (state) => state.build);
  const notice = useStore(controller.store, (state) => state.notice);
  const upgrade = useStore(controller.store, (state) => state.upgrade);
  const doc = useEditorStore((state) => state.doc);
  const usages = projectUsageCounts(doc);
  const block = submitBlock(rows, pinned, usages);
  const building = build.status === 'building';
  const blockId = useId();
  const reason = building ? BUILDING_TEXT : (pinnedBlock ?? block);

  return (
    <div className={styles.body}>
      <UploadForm controller={controller} entries={sources.entries} />
      {sources.status === 'failed' && (
        <div className={styles.listError}>
          <p role="alert" className={styles.alert}>
            {sources.message}
          </p>
          <button
            type="button"
            className={styles.button}
            onClick={() => void controller.loadSources()}
          >
            다시 시도
          </button>
        </div>
      )}
      {sources.status === 'loading' && sources.entries.length === 0 ? (
        <p className={styles.hint} role="status">
          소스를 불러오는 중…
        </p>
      ) : sources.status !== 'failed' && sources.entries.length === 0 ? (
        <div className={styles.empty} data-testid="register-empty">
          <p className={styles.emptyTitle}>{EMPTY_TITLE}</p>
          <EmptyHint />
        </div>
      ) : (
        <div className={styles.sources}>
          {sources.entries.map((entry) => (
            <SourceGroup
              key={entry.name}
              entry={entry}
              rows={rows.filter((row) => row.source === entry.name)}
              controller={controller}
              usageOf={(row) => rowUsage(row, pinned, usages)}
            />
          ))}
        </div>
      )}
      <BuildResult controller={controller} />
      {notice !== null && (
        <p role="status" className={styles.notice} data-testid="register-notice">
          {notice}
        </p>
      )}
      <div className={styles.actions}>
        {reason !== null && (
          <p
            id={blockId}
            className={styles.reason}
            data-testid={building ? 'register-building' : 'register-block'}
            role={building ? 'status' : undefined}
          >
            {reason}
          </p>
        )}
        <div className={styles.actionButtons}>
          {/* aria-disabled, not disabled: a disabled button drops focus out of the dialog. */}
          <button
            type="button"
            className={styles.button}
            aria-disabled={reason !== null || undefined}
            aria-describedby={reason !== null ? blockId : undefined}
            onClick={() => {
              if (reason === null) void controller.preview();
            }}
          >
            미리보기
          </button>
          <button
            type="button"
            className={styles.primary}
            aria-disabled={reason !== null || undefined}
            aria-describedby={reason !== null ? blockId : undefined}
            onClick={() => {
              if (reason !== null) return;
              void controller.register().then((outcome) => {
                if (outcome === 'pinned') onDone();
              });
            }}
          >
            등록
          </button>
        </div>
      </div>
      {upgrade !== null && (
        // Inline: inside this dialog, so its focus trap counts the stacked one as its own.
        <PackUpgradeDialog
          inline
          plan={upgrade.plan}
          busy={upgrade.busy}
          failure={upgrade.failure}
          onConfirm={() => {
            void controller.confirmUpgrade().then((outcome) => {
              if (outcome === 'pinned') onDone();
            });
          }}
          onCancel={() => controller.cancelUpgrade()}
        />
      )}
    </div>
  );
}

function UploadForm({
  controller,
  entries,
}: {
  controller: RegisterController;
  entries: readonly SourceEntry[];
}) {
  const upload = useStore(controller.store, (state) => state.upload);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  // A new file input after each upload, so the same file can be picked again.
  const [inputKey, setInputKey] = useState(0);
  const fileId = useId();
  const nameId = useId();
  const nameErrorId = useId();
  const replaceId = useId();
  const nameValid = isValidSourceName(name);
  const showNameError = (file !== null || name !== '') && !nameValid;
  const replacing = nameValid && entries.some((entry) => entry.name === name);
  const canUpload = file !== null && nameValid && !upload.busy;

  return (
    <form
      className={styles.upload}
      aria-label="소스 올리기"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canUpload) return;
        void controller.upload(name, file).then((stored) => {
          if (!stored) return;
          setFile(null);
          setName('');
          setInputKey((key) => key + 1);
        });
      }}
    >
      <div className={styles.field}>
        <label className={styles.label} htmlFor={fileId}>
          zip 파일
        </label>
        <input
          key={inputKey}
          id={fileId}
          className={styles.fileInput}
          type="file"
          accept=".zip,application/zip"
          onChange={(event) => {
            const picked = event.target.files?.[0] ?? null;
            setFile(picked);
            if (picked !== null) setName(sourceNameFromFile(picked.name));
          }}
        />
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={nameId}>
          소스 이름
        </label>
        <input
          id={nameId}
          className={styles.input}
          value={name}
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={showNameError || undefined}
          aria-describedby={showNameError ? nameErrorId : replacing ? replaceId : undefined}
          onChange={(event) => setName(event.target.value)}
        />
        {showNameError && (
          <p id={nameErrorId} className={styles.error}>
            {SOURCE_NAME_ERROR}
          </p>
        )}
      </div>
      <div className={styles.uploadAction}>
        <button
          type="submit"
          className={styles.button}
          aria-disabled={!canUpload || undefined}
          aria-busy={upload.busy || undefined}
        >
          {upload.busy ? '올리는 중…' : replacing ? '바꾸기' : '올리기'}
        </button>
        {replacing && (
          <p id={replaceId} className={styles.hint}>
            기존 {name} 소스를 바꿉니다
          </p>
        )}
      </div>
      {upload.error !== null && (
        <p role="alert" className={`${styles.alert} ${styles.uploadError}`}>
          {upload.error}
        </p>
      )}
    </form>
  );
}

function SourceGroup({
  entry,
  rows,
  controller,
  usageOf,
}: {
  entry: SourceEntry;
  rows: readonly RowInput[];
  controller: RegisterController;
  usageOf: (row: RowInput) => number;
}) {
  const result = entry.result;
  return (
    <details className={styles.source} open data-testid="register-source" data-source={entry.name}>
      <summary className={styles.summary}>
        {result === null
          ? entry.name
          : `${entry.name} · 파일 ${result.files}개 · 컴포넌트 ${result.components.length}개`}
      </summary>
      <div className={styles.sourceBody}>
        {entry.error !== null && (
          <p role="alert" className={styles.alert}>
            {entry.error}
          </p>
        )}
        {result !== null && result.warnings.length > 0 && (
          <div role="status" className={styles.warning} data-testid="register-source-warnings">
            {result.warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        )}
        {result !== null && result.components.length === 0 && (
          <div className={styles.empty} data-testid="register-source-empty">
            <p className={styles.emptyTitle}>{NO_COMPONENTS_TITLE}</p>
            <EmptyHint />
          </div>
        )}
        {rows.length > 0 && (
          <ul className={styles.rows}>
            {rows.map((row) => (
              <ComponentRow
                key={row.key}
                row={row}
                usage={usageOf(row)}
                onChange={(patch) => controller.setRow(row.key, patch)}
              />
            ))}
          </ul>
        )}
        {result !== null && result.problems.length > 0 && (
          <ul className={styles.problems} aria-label={`${entry.name} 탐지 문제`}>
            {result.problems.map((problem, index) => (
              <li key={index}>
                {problem.file}: {problem.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

function ComponentRow({
  row,
  usage,
  onChange,
}: {
  row: RowInput;
  usage: number;
  onChange: (patch: Parameters<RegisterController['setRow']>[1]) => void;
}) {
  const ids = {
    check: useId(),
    usage: useId(),
    label: useId(),
    category: useId(),
    width: useId(),
    height: useId(),
  };
  const errors = rowErrors(row);
  const locked = usage > 0;
  const props = Object.keys(row.manifest.props);
  const field = (
    key: 'label' | 'category' | 'width' | 'height',
    title: string,
    error: string | undefined,
  ) => (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={ids[key]}>
        {title}
      </label>
      <input
        id={ids[key]}
        className={styles.input}
        value={row[key]}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={(row.checked && error !== undefined) || undefined}
        aria-describedby={row.checked && error !== undefined ? `${ids[key]}-error` : undefined}
        onChange={(event) => onChange({ [key]: event.target.value })}
      />
      {row.checked && error !== undefined && (
        <p id={`${ids[key]}-error`} className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
  return (
    <li className={styles.row} data-testid="register-row" data-name={row.name}>
      <div className={styles.rowHead}>
        <input
          id={ids.check}
          type="checkbox"
          className={styles.checkbox}
          checked={row.checked}
          aria-label={`${row.name} 등록`}
          aria-disabled={locked || undefined}
          aria-describedby={locked ? ids.usage : undefined}
          onChange={(event) => onChange({ checked: event.target.checked })}
        />
        <div className={styles.rowTitle}>
          <label className={styles.rowName} htmlFor={ids.check}>
            {row.name}
          </label>
          <span className={styles.rowFile}>{row.file}</span>
        </div>
        {locked && (
          <span id={ids.usage} className={styles.usage}>
            사용 중 {usage}개
          </span>
        )}
      </div>
      <div className={styles.fields}>
        {field('label', '표시 이름', undefined)}
        {field('category', '분류', errors.category)}
        {field('width', '기본 너비', errors.width)}
        {field('height', '기본 높이', errors.height)}
      </div>
      {(props.length > 0 || row.hidden.length > 0) && (
        <ul className={styles.props} aria-label={`${row.name} prop`}>
          {props.map((prop) => (
            <li key={prop}>
              <label className={styles.prop}>
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  checked={row.exposed[prop] !== false}
                  onChange={(event) =>
                    onChange({ exposed: { ...row.exposed, [prop]: event.target.checked } })
                  }
                />
                {prop} 노출
              </label>
            </li>
          ))}
          {row.hidden.map(({ prop, reason }) => (
            <li key={`hidden:${prop}`} className={styles.hiddenProp}>
              {prop} — 숨김: {reason}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function BuildResult({ controller }: { controller: RegisterController }) {
  const build = useStore(controller.store, (state) => state.build);
  if (build.status === 'failed') {
    return (
      <div className={styles.buildResult} data-testid="register-build-failed">
        <p role="alert" className={styles.alert}>
          {build.text}
        </p>
        {build.log !== null && (
          <details className={styles.log}>
            <summary className={styles.summary}>빌드 로그</summary>
            <pre>{build.log}</pre>
          </details>
        )}
      </div>
    );
  }
  if (build.status !== 'succeeded') return null;
  const lines = dependencyLines(build.dependencies);
  return (
    <div className={styles.buildResult} data-testid="register-preview">
      <h3 className={styles.subtitle}>미리보기</h3>
      {lines.length === 0 ? (
        <p className={styles.hint}>{NO_DEPENDENCIES}</p>
      ) : (
        <ul className={styles.dependencies} aria-label="고정된 외부 패키지">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <RegisterPreview key={build.key + build.ref.sha256} doc={build.preview} />
    </div>
  );
}
