// Base look of the 12 components. Every selector is wrapped in :where() so it
// has specificity 0 and a node's own class (lc-<id>) always wins. Values read
// design tokens (--color-primary, --space-2 …) with a fallback for projects
// that have none. box-sizing comes from the renderer's base CSS.
// Browsers give form controls their own font instead of the page's; the first
// rule makes them inherit it, and component rules below still override it.

export const UI_KIT_CSS = `
:where(input, textarea, select, button) {
  font: inherit;
}

:where(.lk-card) {
  padding: var(--space-4, 16px);
  border-radius: var(--radius-lg, 12px);
  background: var(--color-surface, #ffffff);
  color: var(--color-text, #111827);
}
:where(.lk-card--outlined) {
  border: 1px solid var(--color-border, #e5e7eb);
}
:where(.lk-card--elevated) {
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.12), 0 4px 12px rgb(0 0 0 / 0.08);
}

:where(.lk-text) {
  margin: 0;
  font-family: var(--font-family, system-ui, sans-serif);
  font-size: var(--font-size-md, 16px);
  line-height: 1.5;
  color: var(--color-text, #111827);
  white-space: pre-wrap;
}

:where(.lk-heading) {
  margin: 0;
  font-family: var(--font-family, system-ui, sans-serif);
  font-weight: 700;
  line-height: 1.25;
  color: var(--color-text, #111827);
}

:where(.lk-image) {
  display: block;
  max-width: 100%;
}
:where(.lk-image--cover) {
  object-fit: cover;
}
:where(.lk-image--contain) {
  object-fit: contain;
}
:where(.lk-image--fill) {
  object-fit: fill;
}
:where(.lk-image--placeholder) {
  min-height: 48px;
  background: var(--color-placeholder, #e5e7eb);
}

:where(.lk-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2, 8px);
  border: 1px solid transparent;
  border-radius: var(--radius-md, 8px);
  font-family: var(--font-family, system-ui, sans-serif);
  font-weight: 600;
  line-height: 1.25;
  cursor: pointer;
}
:where(.lk-button--sm) {
  padding: var(--space-1, 4px) var(--space-2, 8px);
  font-size: var(--font-size-sm, 14px);
}
:where(.lk-button--md) {
  padding: var(--space-2, 8px) var(--space-4, 16px);
  font-size: var(--font-size-md, 16px);
}
:where(.lk-button--lg) {
  padding: var(--space-3, 12px) var(--space-5, 20px);
  font-size: var(--font-size-lg, 18px);
}
:where(.lk-button--primary) {
  background: var(--color-primary, #2563eb);
  color: var(--color-on-primary, #ffffff);
}
:where(.lk-button--primary:hover) {
  background: var(--color-primary-hover, #1d4ed8);
}
:where(.lk-button--secondary) {
  background: var(--color-surface, #ffffff);
  border-color: var(--color-border, #d1d5db);
  color: var(--color-text, #111827);
}
:where(.lk-button--secondary:hover) {
  background: var(--color-surface-hover, #f3f4f6);
}
:where(.lk-button--ghost) {
  background: transparent;
  color: var(--color-primary, #2563eb);
}
:where(.lk-button--ghost:hover) {
  background: var(--color-surface-hover, #f3f4f6);
}
:where(.lk-button:focus-visible) {
  outline: 2px solid var(--color-focus, #2563eb);
  outline-offset: 2px;
}
:where(.lk-button:disabled) {
  opacity: 0.5;
  cursor: not-allowed;
}

:where(.lk-link) {
  font-family: var(--font-family, system-ui, sans-serif);
  color: var(--color-primary, #2563eb);
  text-decoration: underline;
}
:where(.lk-link:hover) {
  color: var(--color-primary-hover, #1d4ed8);
}
:where(.lk-link:focus-visible) {
  outline: 2px solid var(--color-focus, #2563eb);
  outline-offset: 2px;
}

:where(.lk-input, .lk-textarea, .lk-select) {
  display: flex;
  flex-direction: column;
  gap: var(--space-1, 4px);
}
:where(.lk-input__label, .lk-textarea__label, .lk-select__label) {
  font-family: var(--font-family, system-ui, sans-serif);
  font-size: var(--font-size-sm, 14px);
  color: var(--color-text, #111827);
}
:where(.lk-input__control, .lk-textarea__control, .lk-select__control) {
  padding: var(--space-2, 8px) var(--space-3, 12px);
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: var(--radius-md, 8px);
  background: var(--color-surface, #ffffff);
  color: var(--color-text, #111827);
  font: inherit;
  font-size: var(--font-size-md, 16px);
}
:where(.lk-textarea__control) {
  resize: vertical;
}
:where(.lk-input__control:hover, .lk-textarea__control:hover, .lk-select__control:hover) {
  border-color: var(--color-border-strong, #9ca3af);
}
:where(.lk-input__control:focus-visible, .lk-textarea__control:focus-visible, .lk-select__control:focus-visible) {
  outline: 2px solid var(--color-focus, #2563eb);
  outline-offset: 1px;
}
:where(.lk-input__control:disabled, .lk-textarea__control:disabled, .lk-select__control:disabled) {
  opacity: 0.5;
  cursor: not-allowed;
}

:where(.lk-checkbox) {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2, 8px);
  font-family: var(--font-family, system-ui, sans-serif);
  font-size: var(--font-size-md, 16px);
  color: var(--color-text, #111827);
  cursor: pointer;
}
:where(.lk-checkbox__control) {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--color-primary, #2563eb);
}
:where(.lk-checkbox__control:hover) {
  accent-color: var(--color-primary-hover, #1d4ed8);
}
:where(.lk-checkbox__control:focus-visible) {
  outline: 2px solid var(--color-focus, #2563eb);
  outline-offset: 2px;
}
:where(.lk-checkbox__control:disabled) {
  opacity: 0.5;
  cursor: not-allowed;
}

:where(.lk-table) {
  width: 100%;
  margin: 0;
  border-collapse: collapse;
  font-family: var(--font-family, system-ui, sans-serif);
  font-size: var(--font-size-sm, 14px);
  color: var(--color-text, #111827);
}
:where(.lk-table th) {
  padding: var(--space-2, 8px) var(--space-3, 12px);
  border-bottom: 1px solid var(--color-border, #d1d5db);
  text-align: left;
  font-weight: 600;
}
:where(.lk-table td) {
  padding: var(--space-2, 8px) var(--space-3, 12px);
  border-bottom: 1px solid var(--color-border, #e5e7eb);
}
:where(.lk-table__empty) {
  text-align: center;
  color: var(--color-text-muted, #6b7280);
}
:where(.lk-table--empty) {
  padding: var(--space-4, 16px);
  text-align: center;
  color: var(--color-text-muted, #6b7280);
}

:where(.lk-list) {
  margin: 0;
  padding-left: var(--space-5, 20px);
  font-family: var(--font-family, system-ui, sans-serif);
  font-size: var(--font-size-md, 16px);
  line-height: 1.5;
  color: var(--color-text, #111827);
}
:where(.lk-list--empty) {
  padding-left: 0;
  color: var(--color-text-muted, #6b7280);
}
`;
