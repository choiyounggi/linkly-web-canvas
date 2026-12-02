# Linkly Web Canvas 구현 계획

- 기준 설계: `docs/architecture.html` (v2, 2026-12-02)
- 작성일: 2026-12-02
- 현재 상태: 레포에 코드 없음 (`69814e7 Initial commit`만 있음)

## 0. 전제

| 항목 | 가정 | 바뀌면 영향받는 작업 |
|------|------|----------------------|
| 배치 방식 | 혼합형. 자동 레이아웃(Flex/Grid) 기본, 좌표 배치는 자유 프레임 안에서만 | T1.1 `Layout` 타입, T1.9 드롭·스냅, T2.2 CSS 출력 |
| 스타일 출력 | CSS Modules + CSS 변수 토큰 | T2.2 (Tailwind면 `StyleEmitter` 구현체를 하나 더 만듦) |
| 목적 | 빌더 자체 개발. 1인 개발 기준 일정 | M7 협업, T1.12 사용자 모델 |
| 외부 라이브러리 팩 | MUI + shadcn/ui (2026-12-02 확정) | T4.5, T4.9 |

일정은 1인 기준 대략치다. 합계 약 26주.

### 모든 작업 공통 완료 조건

1. `pnpm typecheck && pnpm lint && pnpm depcheck && pnpm test`가 통과한다.
2. 새 기능과 버그 수정에는 테스트가 함께 들어간다. 테스트 파일마다 정상·에러·경계값 케이스가 각각 1개 이상 있고, 모든 테스트에 assertion이 있다.
3. 화면 작업은 렌더링 검사를 통과하고, 빈 상태·오류 상태를 한 번씩 직접 띄워 확인한다.
4. 5개 이상 파일을 바꾼 작업은 커밋 전에 독립 리뷰(`/code-review`)를 받는다.

## 1. 디렉터리 구조 (M0 종료 시점)

```
linkly-web-canvas/
├─ apps/
│  ├─ editor/            에디터 UI (Vite + React + TS)
│  └─ server/            API · 작업 큐 · 샌드박스 · GitHub App (Fastify)
├─ packages/
│  ├─ ir/                IR 타입, op 적용·역연산, 검증         (의존: zod)
│  ├─ style/             Style → CSS 문자열                    (ir)
│  ├─ registry/          매니페스트, defineComponent, 레지스트리 (ir)
│  ├─ renderer/          IR → React 트리                       (ir, style, registry)
│  ├─ canvas-runtime/    iframe 안 런타임, postMessage 프로토콜 (renderer)
│  ├─ codegen/           IR → 파일 목록                        (ir, style, registry)
│  ├─ importer/          레포 → IR, 컴포넌트 탐지, AST 패치     (ir, registry)
│  ├─ pack-builder/      팩 설치·번들·해시 (서버 전용)          (registry)
│  └─ ui-kit/            기본 컴포넌트 12종 + 매니페스트         (registry 타입만)
├─ fixtures/             테스트용 IR 문서 · 샘플 레포 (직접 만든 가짜 데이터)
├─ docs/
├─ .dependency-cruiser.cjs
├─ docker-compose.yml    Postgres · Redis
└─ pnpm-workspace.yaml
```

## 2. 마일스톤 요약

| 단계 | 기간 | 선행 | 끝나면 할 수 있는 것 |
|------|------|------|----------------------|
| M0 기반 | 0.5주 | 없음 | CI가 품질과 모듈 경계를 검사 |
| M1 캔버스 코어 | 4주 | M0 | 접이식 도구 모음에서 끌어다 놓고, 이동·크기 조절·텍스트 편집, 저장 |
| M2 코드 생성 | 2.5주 | M1 | 그린 화면을 빌드되는 React + TS 프로젝트로 내보내기 |
| M3 공통화 | 3주 | M2 | 공통 컴포넌트, 토큰, 반응형, 상태, 이벤트·데이터 연결 |
| M4 컴포넌트 팩 | 5주 | M3 | 기존 레포 컴포넌트·npm 라이브러리·업로드 소스를 팔레트에서 사용 |
| M5 기록 · Git | 3주 | M3 (M4와 병렬 가능) | 변경 묶음 타임라인, 묶음 되돌리기, PR 내보내기 |
| M6 레포 가져오기 | 5주 | M4, M5 | GitHub 레포 화면을 캔버스에서 고치고 최소 diff PR |
| M7 협업 | 3주 | M5 | 여러 사람이 동시에 편집 (팀 사용일 때만) |

## 3. 작업 목록

각 작업은 `할 일 / 테스트 / 완료 확인` 세 칸으로 적는다. 테스트 칸은 정상(정), 에러(에), 경계값(경)을 표시한다.

### M0 기반 (0.5주)

**T0.1 모노레포 골격** — 1일
- 할 일: `pnpm-workspace.yaml`, `tsconfig.base.json`(`strict`, `noUncheckedIndexedAccess`), 위 구조의 패키지 9개와 앱 2개 빈 골격. 패키지 이름은 `@linkly/<이름>`. `.nvmrc`로 Node 버전 고정.
- 테스트: (정) 각 패키지 `index.ts`가 import 된다. (경) 빈 패키지도 `pnpm -r build`에서 빠지지 않는다.
- 완료 확인: `pnpm -r build` 출력에 패키지 11개가 모두 나온다.

**T0.2 품질 도구** — 1일
- 할 일: Vitest 워크스페이스, Playwright(editor e2e), ESLint flat config + Prettier, dependency-cruiser 규칙(아키텍처 문서 '모듈 구조' 표 그대로).
- 테스트: (정) 깨끗한 트리에서 `pnpm depcheck` 통과. (에) `packages/ir`에서 `@linkly/renderer`를 import하는 픽스처를 넣으면 실패. (경) 앱이 다른 앱을 import하면 실패.
- 완료 확인: 금지 import 픽스처로 실패를 한 번 보고 나서 픽스처를 지운다.

**T0.3 CI** — 0.5일
- 할 일: GitHub Actions에서 install → typecheck → lint → depcheck → test → build.
- 완료 확인: 첫 PR에서 check-run이 모두 초록.

**T0.4 로컬 인프라** — 0.5일
- 할 일: `docker-compose.yml`(Postgres, Redis), `pnpm dev`로 editor·server·canvas-runtime(별도 포트) 동시 실행.
- 완료 확인: `pnpm dev` 후 editor 5173, runtime 5174, server 3000이 응답한다.

### M1 캔버스 코어 (4주)

**T1.1 IR 타입과 op 엔진** (`packages/ir`) — 4일. 다른 작업 대부분이 이 타입에 의존하므로 가장 먼저 확정한다.
- 할 일: `CanvasDocument`, `CanvasNode`, `Layout`, `Style`, `Value<T>`, `ComponentRef`, `Op` 타입과 zod 스키마. 편집기 전용 정보 `meta?: { name?: string; locked?: boolean; hidden?: boolean }`. `applyOp(doc, op) → { doc, inverse }`(순수 함수), `validateDocument(doc)`(고아 노드, 순환, 끊어진 참조 검사).
- 테스트: (정) op 종류마다 적용 후 역연산 적용 시 원래 문서와 같다. (에) 없는 부모에 insert하면 `OpError`, 노드를 자기 자손 아래로 move하면 순환 에러. (경) 빈 문서, 범위를 벗어난 index. fast-check로 무작위 op 200개를 적용한 뒤 전부 되돌리면 처음 문서와 같다.
- 완료 확인: `pnpm --filter @linkly/ir test`.

**T1.2 스타일 컴파일러** (`packages/style`) — 2일. 선행 T1.1.
- 할 일: `Style` → CSS 문자열. 기본값, 브레이크포인트(`max-width: 1023px`, `767px`), 상태(`:hover` 등), 토큰 참조 → `var(--color-primary)`. 캔버스와 코드 생성이 이 함수 하나를 같이 쓴다.
- 테스트: (정) 숫자는 `px`, `lineHeight`·`opacity`·`zIndex`·`flexGrow`는 단위 없음. (에) 없는 토큰 참조는 에러. (경) 빈 Style은 빈 문자열.

**T1.3 레지스트리** (`packages/registry`) — 2일. 선행 T1.1. T1.2와 병렬 가능.
- 할 일: `ComponentManifest`와 `PropSpec`(text, enum, boolean, number, slot, event, data) 타입과 스키마, `defineComponent`, `createRegistry()`(`registerPack`, `get(ref)`, `list(category)`).
- 테스트: (정) 팩 등록 후 카테고리별 조회. (에) 같은 팩 id 중복 등록, 스키마 위반 매니페스트는 위반 경로를 담은 에러. (경) 컴포넌트 0개짜리 팩.

**T1.4 기본 UI 킷 팩** (`packages/ui-kit`) — 4일. 선행 T1.3.
- 할 일: Text, Heading, Image, Button, Link, Input, Textarea, Select, Checkbox, Table, Card, List 12종과 매니페스트. 모두 `className`을 받는다. Frame·Stack·Grid는 컴포넌트가 아니라 IR 레이아웃이다.
- 테스트: (정) 모든 매니페스트가 스키마를 통과하고, 기본 props로 렌더된다. (에) disabled Button은 클릭 이벤트를 보내지 않는다. (경) Table에 빈 배열을 주면 빈 상태 문구가 나온다.

**T1.5 렌더러** (`packages/renderer`) — 3일. 선행 T1.2, T1.3.
- 할 일: 레지스트리로 컴포넌트를 찾아 IR을 React 트리로 렌더. 노드별 `useSyncExternalStore` 구독, `data-lc-id` 부착, 노드별 Error Boundary, 스타일은 `lc-<id>` 클래스로 한 `<style>`에 주입.
- 테스트: (정) 노드 하나를 바꾸면 그 노드만 다시 렌더된다(렌더 횟수 측정). (에) 렌더 중 예외를 던지는 컴포넌트는 오류 상자로 바뀌고 형제 노드는 그대로다. (경) 레지스트리에 없는 `ComponentRef`는 빈 자리 표시 상자가 된다.

**T1.6 캔버스 런타임과 iframe 연결** (`packages/canvas-runtime`) — 4일. 선행 T1.5.
- 할 일: 메시지 프로토콜(zod 검증). 에디터 → 런타임: `load`, `applyOps`, `setBreakpoint`, `forceState`. 런타임 → 에디터: `ready`, `rects`, `hit`, `error`. 런타임은 다른 출처(개발 중엔 다른 포트)에서 `sandbox="allow-scripts"` iframe으로 띄운다. import map으로 React 한 벌 공유. 위치 보고는 ResizeObserver와 MutationObserver를 animation frame 단위로 묶어서 보낸다.
- 테스트: (정) e2e에서 iframe이 3초 안에 `ready`를 보내고, 레이아웃을 바꾸면 바뀐 노드의 rect가 온다. (에) 스키마에 없는 메시지는 무시하고 경고를 남긴다. (경) 노드 0개 문서도 `ready`를 보낸다.

**T1.7 에디터 셸** (`apps/editor`) — 3일. 선행 T0.4. 팔레트 연결은 T1.3 이후.
- 할 일: 3단 레이아웃, 위쪽 막대(Desktop·Tablet·Mobile), 왼쪽 패널 탭(도구·레이어·기록), 48px 아이콘 줄로 접기(접힘 상태는 localStorage에 try/catch로 저장), 팔레트 카테고리 목록과 검색.
- 테스트: (정) 접기·펼치기와 새로고침 후 유지. (에) localStorage 접근이 막혀도 펼친 상태로 정상 표시. (경) 검색 결과 0건이면 빈 상태 문구가 나온다.

**T1.8 커맨드 버스와 undo** (`apps/editor/src/commands`) — 3일. 선행 T1.1.
- 할 일: Zustand 스토어. `dispatch(command)` → 검증 → `applyOp` → undo 스택(역연산) → 런타임에 전달 → op 로그에 추가. 트랜잭션(`begin`/`commit`)으로 드래그 중 op를 하나로 합침. undo 스택 최대 500.
- 테스트: (정) undo·redo 왕복. 드래그 중 move op 60개가 undo 한 번으로 되돌아간다. (에) 잘못된 명령은 거부되고 상태가 바뀌지 않는다. (경) 새 op가 들어오면 redo 스택이 비고, 501번째 op는 가장 오래된 것을 밀어낸다.

**T1.9 오버레이와 상호작용** (`apps/editor/src/canvas`) — 6일. 선행 T1.6, T1.8.
- 할 일: 클릭·Shift 다중 선택·드래그 영역 선택, 마우스 올림 윤곽선, 8방향 리사이즈 핸들과 크기 표시, 이동 드래그, 스냅(형제 노드 가장자리·중앙 4px 이내), dnd-kit 팔레트 드롭(Stack·Grid는 삽입 위치 계산, 자유 프레임은 x·y), 키보드(삭제, 방향키 1px·Shift 10px, ⌘D 복제), 더블클릭 텍스트 편집(런타임 안 contentEditable → blur·Enter 시 `setText`).
- 테스트: `computeInsertionIndex`, `computeSnap`, `computeResize`는 순수 함수로 단위 테스트. (정) 가장 가까운 자리 계산. (에) 잠긴 노드는 이동 거부. (경) 자식 0개 컨테이너에 드롭하면 index 0. e2e: Button을 Stack 세 번째 자리에 드롭, 120×32로 리사이즈, 텍스트 수정.

**T1.10 속성 패널** — 3일. 선행 T1.9.
- 할 일: 매니페스트 `PropSpec`으로 입력칸을 자동 생성. 공통 레이아웃·스타일 섹션. 값 자리에 토큰 선택기.
- 테스트: (정) PropSpec 종류마다 맞는 입력칸. (에) 숫자칸에 문자 입력은 거부. (경) props가 없는 노드는 레이아웃·스타일 섹션만 나온다.

**T1.11 레이어 패널** — 2일. 선행 T1.9.
- 할 일: 트리 보기, 이름 바꾸기, 끌어서 순서 바꾸기(`move` op), 숨김·잠금.
- 테스트: (정) 순서 바꾸기가 `move` op 하나를 만든다. (에) 노드를 자기 자손 안으로 끌면 거부. (경) 노드 1000개 트리도 가상 스크롤로 열린다.

**T1.12 저장 API** (`apps/server`) — 4일. 선행 T1.1. 에디터 작업과 병렬 가능.
- 할 일: `POST /projects`, `GET /projects/:id`, `POST /projects/:id/ops`(기준 버전 포함 일괄 추가, 버전이 다르면 409). 테이블은 `projects`, `documents`(스냅샷, 버전), `ops`(seq, op, inverse, user, created_at). op 200개마다 스냅샷. 에디터는 1초 디바운스로 자동 저장하고 실패하면 재시도 큐에 쌓는다.
- 테스트: (정) 스냅샷 + op 재생 결과가 메모리 문서와 같다. (에) 오래된 기준 버전은 409, 스키마 위반 op는 400. (경) 빈 배치는 400.

**M1 완료 확인**: Playwright 시나리오 `login-screen.spec.ts`가 로그인 화면을 그리고, 새로고침 후 같은 IR을 확인하고, undo 50회와 redo 50회 후 IR이 같다.

### M2 코드 생성 (2.5주)

**T2.1 페이지 트리 → TSX** (`packages/codegen`) — 4일
- 할 일: TypeScript factory로 JSX AST를 만들고 printer + Prettier로 출력. import 경로는 매니페스트 `importPath`에서 가져온다. UI 킷 팩은 소스를 `src/design/components`로 복사한다.
- 테스트: (정) 픽스처 5종(login, dashboard, table, responsive, states) 골든 스냅샷. (에) 레지스트리에 없는 컴포넌트를 쓰면 노드 id를 담은 에러. (경) 빈 페이지는 빈 `<main>` 하나.

**T2.2 CSS Modules StyleEmitter** — 2일
- 할 일: 클래스 이름은 `meta.name` 또는 `종류+순번`으로 결정적·충돌 없이 만든다. CSS는 `packages/style`로 만든다.
- 테스트: (정) 같은 문서는 항상 같은 클래스 이름. (에) 이름이 겹치면 접미사로 구분. (경) 스타일 없는 노드는 클래스를 붙이지 않는다.

**T2.3 화면·개발자 파일 분리와 덮어쓰기 보호** — 2일
- 할 일: `*.view.tsx`와 props 인터페이스(이벤트·데이터 바인딩에서 생성). 개발자 파일은 없을 때만 생성. view 파일 머리에 `lc-hash`. 디스크의 view 내용이 해시와 다르면 덮어쓰지 않고 충돌로 보고.
- 테스트: (정) 두 번 생성해도 개발자 파일 diff 0줄. (에) 손으로 고친 view 파일은 충돌로 보고. (경) 이벤트가 없는 페이지는 빈 props 인터페이스.

**T2.4 프로젝트 파일** — 2일
- 할 일: `tokens.css`, `routes.tsx`(`FrameworkAdapter` vite-react의 `emitRoutes`), `App.tsx`(팩 Provider 감싸기), `package.json` 의존성 병합.
- 테스트: (정) 페이지 3개 → 라우트 3개. (에) 라우트 경로 중복은 에러. (경) 페이지 0개면 빈 라우터와 안내 페이지.

**T2.5 코드 보기와 zip 내보내기** — 2일
- 할 일: 코드 생성을 Web Worker에서 돌려 '코드 보기' 패널에 표시. zip 내보내기.
- 테스트: (정) 노드를 고치면 1초 안에 코드 보기가 갱신. (에) 생성 실패 시 패널에 원인 노드와 메시지. (경) 큰 문서(노드 2000개)도 메인 스레드를 막지 않는다.

**T2.6 생성 결과 검증 파이프라인** — 3일
- 할 일: CI에서 픽스처 5종을 `fixtures/out/`(gitignore 대상)에 생성하고 `pnpm install && tsc --noEmit && vite build`. 화면 일치 검사: 같은 픽스처를 캔버스 런타임과 빌드된 앱에서 Playwright로 찍어 pixelmatch 차이 0.5% 이하.
- 완료 확인: CI 로그에 픽스처 5개 각각의 build 성공과 픽셀 차이 수치가 남는다.

### M3 공통화 (3주)

**T3.1 컴포넌트로 만들기** — 4일
- 할 일: `extractComponent` op. 선택한 형제 노드 → 로컬 컴포넌트 정의 + 인스턴스. 어떤 값을 컴포넌트 prop으로 노출할지 선택. 인스턴스는 바꾼 값만 덮어쓰기로 저장. 인스턴스 분리(detach).
- 테스트: (정) 추출 후 undo하면 문서가 원래와 같다. (에) 형제가 아닌 노드 묶음은 거부, 자기 자신을 포함하는 순환은 거부. (경) 노드 1개 추출.

**T3.2 컴포넌트 편집과 전파** — 3일
- 할 일: 원본 편집 모드. 덮어쓰지 않은 인스턴스에 반영. 영향 인스턴스 수 표시.
- 테스트: (정) 원본 색을 바꾸면 덮어쓰지 않은 인스턴스만 바뀐다. (에) 원본에서 노출 prop을 지우면 그 값을 덮어쓴 인스턴스 목록을 먼저 보여준다. (경) 인스턴스 0개인 컴포넌트.

**T3.3 변형(variant)과 상태** — 3일
- 할 일: enum 변형별 스타일, hover·active·focus·disabled 탭, 런타임 `forceState`로 상태 미리보기.
- 테스트: (정) hover 스타일이 `:hover` 규칙으로 생성. (에) 없는 변형 값 지정은 거부. (경) 상태 스타일이 기본과 같으면 규칙을 만들지 않는다.

**T3.4 디자인 토큰** — 3일
- 할 일: 토큰 패널(색, 간격, 반경, 글꼴, 그림자), `setToken`, 이름 바꾸면 참조도 갱신, 사용 중인 토큰 삭제는 사용처 목록과 함께 막는다.
- 테스트: (정) 토큰 값 변경 시 생성 코드에서 `tokens.css` 한 줄만 바뀐다. (에) 사용 중 토큰 삭제 거부. (경) 토큰 0개 프로젝트.

**T3.5 반응형 편집** — 3일
- 할 일: Tablet·Mobile 모드에서 바꾼 값은 해당 브레이크포인트 덮어쓰기로 저장, 덮어쓴 칸 표시, 덮어쓰기 해제.
- 테스트: (정) Mobile에서 방향 변경 → 미디어쿼리 생성. (에) 자유 프레임 노드를 Mobile에서 벗어나게 두면 경고. (경) 덮어쓰기 해제 후 기본값으로 돌아간다.

**T3.6 이벤트와 데이터 연결** — 3일
- 할 일: `setEvent` → View prop, data prop에 예시 데이터 입력 → TS 타입 생성, Table 컬럼 정의.
- 테스트: (정) `onCreate` 입력 → `onCreate?: () => void`. (에) JS 식별자가 아닌 핸들러 이름 거부. (경) 예시 데이터가 빈 배열이면 컬럼 정의로 타입을 만든다.

### M4 컴포넌트 팩 (4주)

**T4.1 팩 형식과 로더** — 3일
- 할 일: 팩 설명 스키마, `linkly.packs.json`(팩 id, 버전, 어댑터 버전, 번들 sha256). 캔버스 런타임에서 팩 번들을 동적 import하고 해시를 검사.
- 테스트: (정) 팩 2개를 로드해 팔레트에 모두 표시. (에) 해시가 다르면 로드 거부와 오류 표시. (경) 팩 0개(UI 킷 제외) 프로젝트.

**T4.2 팩 빌더 서비스** (`packages/pack-builder`, `apps/server`) — 5일
- 할 일: BullMQ 작업. 컨테이너에서 `패키지@버전`을 `--ignore-scripts`로 설치, 매니페스트 목록으로 엔트리 생성, esbuild ESM 번들(react 계열은 external), 라이브러리 CSS는 `pack.css`로 분리, 오브젝트 스토리지 업로드. `(패키지, 버전, 어댑터)` 키로 캐시.
- 테스트: (정) esbuild metafile 입력에 `react`가 없다. (에) 설치 실패 시 작업 상태가 실패이고 로그가 남는다. (경) 같은 키 두 번째 요청은 캐시 사용.

**T4.3 기존 레포 컴포넌트 자동 탐지** (`packages/importer/discover`) — 5일
- 할 일: ts-morph로 지정 경로(기본 `src/components/**/*.tsx`)의 export된 컴포넌트를 찾고 props 타입을 아키텍처 문서의 '타입 → 매니페스트' 표대로 바꾼다. 해석 못 한 prop은 숨기고 이유를 기록. `linkly.components.ts`가 있으면 그것이 우선.
- 테스트: 직접 만든 픽스처 레포에 컴포넌트 8가지 모양(string, enum, boolean, number, children, 이벤트, 배열 데이터, 제네릭). (정) 기대 매니페스트와 일치. (에) 문법 오류 파일은 보고하고 나머지는 계속 탐지. (경) 빈 폴더는 빈 목록.

**T4.4 컴포넌트 등록 화면** — 3일
- 할 일: 탐지 결과 목록, 미리보기 렌더, 분류·기본 크기·노출 prop 수정, 확인 시 프로젝트 팩으로 등록.
- 테스트: (정) 확인한 컴포넌트가 팔레트에 나온다. (에) 번들 실패 시 오류 상태와 원인. (경) 찾은 컴포넌트 0개면 빈 상태와 경로 설정 안내.

**T4.5 MUI 어댑터 팩** — 4일
- 할 일: Button, TextField, Select, Checkbox, Switch, Card, Table, Dialog, Tabs, Chip 매니페스트. `ThemeProvider` ProviderSpec, `themeBridge`(토큰 → `palette`, `shape`, `typography`), 스타일 대상 `sx`·`className`.
- 테스트: (정) `color.primary` → `palette.primary.main`. (에) 토큰 값이 색 형식이 아니면 에러. (경) 토큰 0개면 MUI 기본 테마.

**T4.6 소스 업로드** — 2일
- 할 일: zip을 받아 프로젝트의 `src/vendor/<이름>`에 풀고 T4.3 탐지를 돌린다.
- 테스트: (정) 올바른 zip → 컴포넌트 탐지. (에) `../`가 들어간 경로(zip slip)는 거부, 크기 제한 초과는 거부. (경) 빈 zip은 빈 결과.

**T4.7 코드 생성 연동** — 2일
- 할 일: 팩 import 문, App 루트 Provider, `package.json` 의존성, `src/design/theme.ts`, `style.target`이 `wrapper`면 감싸는 div.
- 테스트: (정) UI 킷 + 프로젝트 팩 + MUI를 섞은 픽스처가 빌드된다. (에) 버전이 고정되지 않은 팩은 생성 거부. (경) 팩 컴포넌트를 하나도 안 쓰면 해당 의존성을 넣지 않는다.

**T4.8 버전 업그레이드 비교** — 2일
- 할 일: 이전·새 매니페스트 비교 → 영향 노드 목록 → 업그레이드를 변경 묶음 하나로 기록.
- 테스트: (정) 사라진 prop을 쓰는 노드 목록. (에) enum 선택지가 사라진 경우도 목록에 포함. (경) 변경 없으면 빈 목록.

**T4.9 shadcn/ui 팩** — 4일. 선행 T4.3, T4.6.
- 할 일: shadcn/ui는 npm 패키지가 아니라 소스를 복사하는 방식이다. shadcn CLI(`shadcn add <이름>`)로 프로젝트의 `src/components/ui`에 소스를 받고, T4.3 탐지로 프로젝트 팩에 등록한다. shadcn 컴포넌트는 Tailwind 클래스로 스타일을 입히므로 팩 빌더가 그 소스의 Tailwind 클래스를 컴파일해 `pack.css`를 만들고, 코드 생성기는 shadcn 팩을 쓰는 프로젝트에 Tailwind 설정, `components.json`, `lib/utils.ts`(`cn`)를 추가한다. 토큰은 shadcn CSS 변수(`--primary`, `--radius` 등)로 연결한다. 우리 생성 코드의 CSS Modules와 Tailwind는 한 프로젝트에 같이 있을 수 있다.
- 테스트: (정) Button, Input, Select, Checkbox, Switch, Card, Table, Dialog, Tabs, Badge 10종을 탐지해 캔버스에 렌더하고, 생성 프로젝트가 빌드된다. (에) 가져온 레포의 Tailwind 메이저 버전이 다르면 경고하고 팩 CSS를 따로 컴파일한다. (경) 토큰 0개면 shadcn 기본 변수.

**M4 완료 확인**: 픽스처 레포의 `DataGrid`, MUI `Button`, shadcn `Dialog`를 한 페이지에 놓고 생성한 프로젝트가 빌드되고, import 문이 `@/components/DataGrid`, `@mui/material`, `@/components/ui/dialog`를 가리킨다.

### M5 기록 · Git (3주, M4와 병렬 가능)

**T5.1 변경 묶음** — 4일
- 할 일: 구조 op(`extractComponent`, `setToken`, 팩 업그레이드)는 자동으로 별도 묶음. 그 외에는 5분 쉬거나 '묶음 닫기'를 누르면 닫힘. 영향 범위(노드·컴포넌트·토큰)와 생성 코드 diff 계산.
- 테스트: (정) 토큰 변경이 별도 묶음이 된다. (에) 빈 묶음은 만들지 않는다. (경) op 1개 묶음.

**T5.2 기록 패널** — 4일
- 할 일: 타임라인, 묶음 상세(diff), 묶음 하나 되돌리기. 이후 묶음이 같은 노드를 고쳤으면 충돌 노드를 보여주고 확인을 받는다.
- 테스트: (정) 중간 묶음 되돌리기가 그 묶음의 역연산만 적용. (에) 충돌 시 확인 없이 적용하지 않는다. (경) 첫 묶음 되돌리기.

**T5.3 버전** — 2일
- 할 일: 스냅샷 + 태그, 과거 버전 읽기 전용 보기.

**T5.4 GitHub App 연동** — 5일
- 할 일: 설치 흐름, 레포 선택, 토큰 암호화 저장, 브랜치 생성, 변경 묶음마다 커밋, PR 생성.
- 테스트(msw로 GitHub API 대역): (정) 커밋 메시지가 묶음 이름. (에) 설치 토큰 만료 시 다시 연결 안내. (경) 변경 없으면 PR을 만들지 않는다.

### M6 레포 가져오기 (5주)

**T6.1 샌드박스 관리** — 4일: 가져오기마다 새 컨테이너, clone, `--ignore-scripts` 설치, 패키지 레지스트리만 허용하는 네트워크, 유휴 30분 뒤 삭제.

**T6.2 vite-react FrameworkAdapter** — 5일: 감지, React Router 라우트 추출(`createBrowserRouter` 객체와 `<Route>` JSX), `data-lc-id`를 붙이는 Babel 플러그인, 개발 서버 미리보기를 캔버스 출처로 프록시. 이 모드에서는 캔버스 iframe이 레포의 개발 서버를 띄우고 런타임은 플러그인으로 주입한다.

**T6.3 StyleParser 3종** — 4일: css, css-modules, tailwind(자주 쓰는 유틸리티 → Style 표, 모르는 클래스는 원래 className으로 보존).

**T6.4 JSX → IR 매핑** — 5일: 정적 요소, 리터럴 props, 조건·반복 블록, 코드 섬, 원본 위치 기록.

**T6.5 화면 대조** — 2일: 원본 라우트와 캔버스 렌더를 Playwright로 찍어 차이 비율 보고.

**T6.6 AST 최소 패치** — 5일: IR 변경 → recast로 원본 수정, `tsc` 검사, T5.4로 PR.
- 테스트: (정) 문구 변경 → diff 정확히 1줄, CSS Module 규칙 변경 → 그 규칙만 바뀜. (에) 가져온 뒤 원본 파일이 바뀌었으면 충돌로 보고. (경) 코드 섬 안쪽은 절대 바뀌지 않는다.

**T6.7 Next.js 어댑터** (app·pages) — 4일.

**M6 완료 확인**: `fixtures/repos/`에 직접 만든 샘플 레포 3개(Vite+CSS Modules, Vite+Tailwind, Next app router)를 가져와 버튼 문구 하나를 고치면 PR diff가 그 한 줄뿐이다.

### M7 협업 (3주, 팀 사용일 때만)

Yjs 문서로 op 동기화, 동시 커서·선택 표시, 댓글, 프로젝트 권한(보기·편집·관리).
- 완료 확인: 두 브라우저가 같은 노드를 동시에 고쳐도 IR이 같은 상태로 수렴한다(e2e).

## 4. 순서와 병렬 작업

```
T0.1 → T0.2 → T0.3, T0.4
          │
          ├─ T1.1 ir (타입 확정이 먼저)
          │    ├─ T1.2 style ──┐
          │    ├─ T1.3 registry ┼─ T1.5 renderer ─ T1.6 runtime ─┐
          │    │    └─ T1.4 ui-kit                                 ├─ T1.9 overlay ─ T1.10, T1.11
          │    ├─ T1.8 command bus ────────────────────────────────┘
          │    └─ T1.12 server (독립)
          └─ T1.7 editor shell (팔레트는 T1.3 이후)
```

- 병렬로 나눌 때는 파일이 아니라 타입 기준으로 나눈다. T1.2·T1.3·T1.8·T1.12는 모두 `packages/ir` 타입을 쓰므로, T1.1 타입을 먼저 확정하고 병합한 뒤에 나눈다.
- M4와 M5는 서로 다른 패키지를 쓰므로 병렬 가능하다. 단, T4.8(업그레이드를 변경 묶음으로 기록)은 T5.1 이후에 한다.

## 5. 구현 전에 정할 것

1. **배치 방식**: 혼합형 가정이 맞는지. T1.1 `Layout` 타입이 이것으로 정해진다.
2. ~~첫 npm 어댑터~~: MUI + shadcn/ui로 확정 (2026-12-02). shadcn/ui는 소스 복사 방식이라 T4.9에서 T4.3 탐지 경로로 붙는다.
3. **혼자 쓰는지, 팀이 쓰는지**: 팀이면 T1.12에 처음부터 사용자·권한 모델을 넣는다.
4. **배포 환경**: 캔버스 런타임을 에디터와 다른 도메인에 올려야 sandbox 격리가 된다(예: `canvas.<도메인>`).

## 6. 첫 주에 할 일

1. T0.1 ~ T0.4로 모노레포와 CI를 세운다.
2. T1.1의 IR 타입 초안을 만들고, 다른 작업을 시작하기 전에 타입만 따로 리뷰한다.
