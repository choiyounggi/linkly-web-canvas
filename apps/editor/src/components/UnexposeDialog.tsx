// 노출 해제 confirmation: shown before a value stops being exposed while some
// instances override it, listing those instances (their values go back to
// the component's).
import type { Override } from './componentManage';
import { ConfirmListDialog } from './ConfirmListDialog';

export function UnexposeDialog({
  propName,
  overrides,
  onConfirm,
  onCancel,
}: {
  propName: string;
  overrides: readonly Override[];
  /** 해제: the caller sends the op and closes the dialog. */
  onConfirm: () => void;
  /** 취소 or Escape: the caller closes the dialog. */
  onCancel: () => void;
}) {
  return (
    <ConfirmListDialog
      testId="unexpose"
      title={`${propName} 노출 해제`}
      message={`이 값을 덮어쓴 인스턴스 ${overrides.length}곳의 값이 원본 값으로 돌아갑니다`}
      items={overrides}
      confirmLabel="해제"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
