// ui-gate.mjs <url> — exit 0 clean, 1 findings. Edit EXCLUSIVE for your screen.
// Copied from the dev-loop wiki page frontend/design/rendered-ui-gate-for-agent-built-screens
// (last_verified 2026-11-12). Local changes: imports `chromium` from @playwright/test (the
// editor's declared dependency), closes each page, lists this screen's state pairs,
// requires the small-screen notice at 320px, and clicks the UI_GATE_CLICK selectors
// (comma-separated, in order) before checking at 1280px, e.g. to open the code tab. An entry
// `press:<keys>` presses keys instead (press:ControlOrMeta+Alt+KeyK) and `meta-click:<selector>`
// clicks with ⌘/Ctrl held (adds a layer row to the selection).
// Run with the dev server up: node apps/editor/e2e/ui-gate.mjs http://localhost:5173/
/* global document, getComputedStyle */
import { chromium } from '@playwright/test';
const testId = (id) => `[data-testid="${id}"]`;
// [state element, must be hidden while this exists]. The row ids for layers, history, canvas
// and inspector are the names T1.9–T1.11 must use for the rows that replace those empty states.
const EXCLUSIVE = [
  [testId('palette-empty'), testId('palette-item')],
  [testId('layers-empty'), testId('layer-row')],
  [testId('history-empty'), testId('history-row')],
  [testId('canvas-empty'), testId('canvas-node')],
  [testId('canvas-loading'), testId('canvas-empty')],
  [testId('canvas-load-failed'), testId('canvas-empty')],
  [testId('canvas-runtime-failed'), testId('canvas-empty')],
  [testId('canvas-runtime-failed'), testId('canvas-runtime-loading')],
  [testId('canvas-runtime-loading'), testId('canvas-runtime-failed')],
  [testId('inspector-empty'), testId('inspector-field')],
  [testId('codeview-blocked'), testId('codeview-file')],
  [testId('small-screen-notice'), testId('editor-shell')],
  [testId('editor-shell'), testId('small-screen-notice')],
  // 컴포넌트 등록 (T4.4b)
  [testId('register-empty'), testId('register-source')],
  [testId('register-building'), testId('register-preview')],
  [testId('register-building'), testId('register-build-failed')],
  [testId('register-build-failed'), testId('register-preview')],
  // 변경 묶음 (T5.1): the 기록 tab shows the section or the old notice, never both.
  [testId('changesets-empty'), testId('changeset-row')],
  [testId('changesets-loading'), testId('changeset-row')],
  [testId('changesets-loading'), testId('changesets-empty')],
  [testId('changesets-error'), testId('changeset-row')],
  [testId('changesets-error'), testId('changesets-empty')],
  [testId('history-empty'), testId('changesets')],
  // 묶음 상세 (T5.2): in place of the list, and one of its states at a time.
  [testId('changeset-detail'), testId('changeset-row')],
  [testId('changeset-detail-loading'), testId('changeset-detail-error')],
  [testId('changeset-detail-error'), testId('project-diff-file')],
  [testId('project-diff-loading'), testId('project-diff-file')],
  [testId('project-diff-empty'), testId('project-diff-file')],
  [testId('project-diff-error'), testId('project-diff-file')],
  // 버전 (T5.3): one state of the list at a time.
  [testId('versions-empty'), testId('version-row')],
  [testId('versions-loading'), testId('version-row')],
  [testId('versions-loading'), testId('versions-empty')],
  [testId('versions-error'), testId('version-row')],
  [testId('versions-error'), testId('versions-empty')],
  [testId('history-empty'), testId('versions')],
  // 팩 업그레이드 (T4.8): the empty notice or the rows, never both; blocked only with a row.
  [testId('pack-upgrade-empty'), testId('pack-upgrade-row')],
  [testId('pack-upgrade-empty'), testId('pack-upgrade-blocked')],
];
const LIVE = process.env.UI_GATE_LIVE || '[data-live]'; // numbers that change in place
const url = process.argv[2];
const out = [];
const browser = await chromium.launch();
async function at(width, fn) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(800); // never networkidle: a polling screen never idles
  await fn(page);
  await page.close();
}
await at(1280, async (page) => {
  for (const step of (process.env.UI_GATE_CLICK || '').split(',').filter(Boolean)) {
    if (step.startsWith('press:')) await page.keyboard.press(step.slice(6));
    else if (step.startsWith('meta-click:'))
      await page.click(step.slice(11), { modifiers: ['ControlOrMeta'] });
    else await page.click(step);
    await page.waitForTimeout(1500);
  }
  out.push(
    ...(await page.evaluate(
      ([ex, live]) => {
        const f = [],
          cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgba = (c) => {
          cv.clearRect(0, 0, 1, 1);
          cv.fillStyle = '#000';
          cv.fillStyle = c;
          cv.fillRect(0, 0, 1, 1);
          const d = cv.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2], d[3] / 255];
        };
        const lum = (c) =>
          c
            .slice(0, 3)
            .map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        const shown = (e) => {
          const r = e.getBoundingClientRect(),
            s = getComputedStyle(e);
          return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && +s.opacity > 0;
        };
        const label = (e) => e.outerHTML.slice(0, 50);
        for (const [state, others] of ex)
          for (const e of document.querySelectorAll(state))
            if (shown(e) && document.querySelector(others))
              f.push(`state: ${state} visible while ${others} exists`);
        for (const e of document.querySelectorAll('body *')) {
          if (!shown(e) || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
            continue;
          let bg = null;
          for (let a = e; a && !bg; a = a.parentElement) {
            const s = getComputedStyle(a);
            if (s.backgroundImage !== 'none') bg = 'img';
            else if (rgba(s.backgroundColor)[3] >= 1) bg = rgba(s.backgroundColor);
          }
          if (bg === 'img') {
            f.push(`note: contrast unmeasured over a gradient/image: ${label(e)}`);
            continue;
          }
          bg ||= [255, 255, 255, 1];
          const s = getComputedStyle(e),
            fg = rgba(s.color);
          for (let a = e; a; a = a.parentElement) fg[3] *= +getComputedStyle(a).opacity; // faded ancestors fade the text
          const mix = fg.map((v, i) => (i < 3 ? v * fg[3] + bg[i] * (1 - fg[3]) : 1));
          const [hi, lo] = [lum(mix), lum(bg)].sort((a, b) => b - a),
            ratio = (hi + 0.05) / (lo + 0.05),
            px = parseFloat(s.fontSize);
          const need = px >= 24 || (+s.fontWeight >= 700 && px >= 18.66) ? 3 : 4.5;
          if (ratio < need) f.push(`contrast ${ratio.toFixed(2)}<${need}: ${label(e)}`);
        }
        for (const e of document.querySelectorAll('button, input, select, textarea, a[href]')) {
          if (!shown(e)) continue;
          const r = e.getBoundingClientRect();
          const ids = (e.getAttribute('aria-labelledby') || '')
            .split(/\s+/)
            .map((i) => document.getElementById(i)?.textContent || '');
          const name = [
            e.getAttribute('aria-label'),
            ...ids,
            ...[...(e.labels || [])].map((l) => l.textContent),
            /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) ? '' : e.textContent,
            e.title,
          ].join(' ');
          if (!/\p{L}/u.test(name)) f.push(`no name with letters: ${label(e)}`);
          if (
            (r.width < 24 || r.height < 24) &&
            !(e.tagName === 'A' && getComputedStyle(e).display === 'inline')
          )
            f.push(`target ${Math.round(r.width)}x${Math.round(r.height)}: ${label(e)}`);
        }
        for (const e of document.querySelectorAll(live))
          if (!/tabular-nums/.test(getComputedStyle(e).fontVariantNumeric))
            f.push(`live number without tabular-nums: ${label(e)}`);
        return f;
      },
      [EXCLUSIVE, LIVE],
    )),
  );
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab');
    const miss = await page.evaluate(() => {
      const e = document.activeElement,
        s = getComputedStyle(e);
      return e === document.body ||
        (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) ||
        s.boxShadow !== 'none'
        ? null
        : e.outerHTML.slice(0, 50);
    });
    if (miss) out.push(`no visible focus: ${miss}`);
  }
});
await at(320, async (page) => {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (over > 0) out.push(`horizontal scroll at 320px: ${over}px`);
  // Local addition: below 768px the editor must give way to its notice.
  if (!(await page.getByTestId('small-screen-notice').isVisible()))
    out.push('small-screen notice not visible at 320px');
  for (const px of await page.$$eval('input, select, textarea', (es) =>
    es
      .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')
      .map((e) => parseFloat(getComputedStyle(e).fontSize)),
  ))
    if (px < 16) out.push(`form control text ${px}px < 16px`);
});
await browser.close();
const all = [...new Set(out)],
  findings = all.filter((x) => !x.startsWith('note:'));
all.forEach((x) => console.log(x));
console.log(`findings: ${findings.length}`);
process.exit(findings.length ? 1 : 0);
