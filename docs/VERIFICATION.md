# 저장 확인 · 클라우드 전환 · RLS 확인 기록

작성일: 2026-12-15 (KST) · 대상: `C:\dev\todo-app`

> 이 문서는 **프로젝트 폴더에서 실제로 확인되는 것**만 적었습니다. 폴더에 기록이 없는 항목은
> "기록 없음"으로 표시하고, 직접 확인할 절차를 같이 적었습니다. 확인하지 않은 결과를 통과로 쓰지 않았습니다.

## 1. 요약

| 구분 | 상태 | 근거 |
|---|---|---|
| 로컬 DB(SQLite)로 만들기 | 코드 보관됨 · **재시작 뒤 유지 확인 (재시험 통과)** | `legacy-sqlite/`, 2절 |
| Supabase로 저장 위치 전환 | **완료** (코드·SQL·문서) | `server/`, `supabase/migrations/001_init.sql`, `README.md`, `PRD.md` 4.7 |
| RLS 설정 | **완료** (3개 표 모두 enable + force, 정책 설정) | `001_init.sql` |
| RLS 자동 시험(로컬 Postgres) | **통과 14/14** (오늘 실행) | 3절 |
| 실제 Supabase 프로젝트 점검(비로그인) | **통과** (오늘 실행) | 4절 |
| 실제 Supabase에서 사용자 2명 격리 점검 | **통과** (재시험, 2026-12-15) | 5절 |
| Supabase에 데이터가 남는지(서버 재시작 후 API 조회) | **통과** (재시험, 2026-12-15) | 5절 |
| Supabase 대시보드에서 Table Editor·RLS 정책 화면 확인 | **확인** (2026-12-15) | 5절 |

## 2. 로컬 DB(SQLite) 단계

**남아 있는 것**
- 예전 로컬 버전 코드: `legacy-sqlite/server/` (`db.js`, `auth.js`, `routes/`). 지금은 사용하지 않습니다.
- DB 파일 `todo.db` (69,632바이트, 마지막 수정 2026-12-15 17:25). `.gitignore` 대상입니다.

**`todo.db`를 읽기 전용으로 열어 센 행 수(오늘)**

| 표 | 행 수 |
|---|---|
| users | 1 |
| todos | 2 |
| tags | 3 |
| todo_tags | 3 |
| sessions | 0 |

- 위 숫자는 로컬 SQLite에 데이터가 **실제로 저장된 흔적**입니다. 파일에 행이 있다는 것은 확인했습니다.
- 전환 당시에 "앱을 껐다 켜도 남는다"를 확인한 기록은 폴더에 없었습니다. 그래서 **5절 4번**에서 로컬 SQLite 버전을 임시 DB 파일로 다시 실행해 재시작 뒤 유지를 확인했습니다(통과).
- 시연 영상 `docs/demo/demo.mp4`는 회원가입, 로그인 후 할 일 작성, 다른 계정으로 로그인했을 때 본인 할 일만 보이는지를 확인하는 영상이라고 합니다. 영상 내용은 제가 직접 보지 못했습니다.
- README는 `todo.db`에 현재 행이 있다고 고쳐 두었습니다(위 표와 같음).

## 3. 자동 시험 — `npm test` (로컬 Postgres PGlite, 실제 마이그레이션 SQL 사용)

실행: 2026-12-15, Node v26.14.0 → **14개 중 14개 통과, 실패 0** (약 2.6초)

| 영역 | 확인한 내용 |
|---|---|
| 가입·로그인 | 가입 규칙(이메일 형식, 비밀번호 8~20자 영문+숫자) · 같은 이메일 중복 가입 거절 · 없는 이메일과 틀린 비밀번호 구분 |
| 세션 | 쿠키는 HttpOnly + SameSite=Lax, 응답 본문에 토큰이 없음 · 만료 토큰 자동 갱신, 로그아웃 시 세션 폐기 · 위조 쿠키 거부 · 로그인 없이는 401 |
| CRUD | 추가·목록·완료·수정·삭제, KST 입력이 UTC로 저장됨, 정렬·필터 |
| 입력 검증 | 빈 제목, 잘못된 날짜, 태그 10자 초과, 잘못된 id |
| 사용자 격리 | B 사용자는 A의 할 일을 읽기·수정·삭제·가로채기 모두 불가 |
| RLS | anon은 접근 불가 · 사용자는 본인 행만 보임 · 소유자 위조 INSERT/변경 거부 |
| 설정 점검 | 모든 공개 표에 RLS enable + force · `email_exists` 외에 SECURITY DEFINER 함수 없음 |
| 키 | secret / service_role 키는 클라이언트 키로 거부 · 화면 코드가 Supabase를 호출하지 않고 백엔드도 service_role을 쓰지 않음 |

**한계**: 이 시험은 Supabase Auth를 흉내 낸 로컬 Postgres 위에서 돕니다. RLS 정책 SQL은 같은 파일이지만,
실제 Supabase 프로젝트의 상태를 증명하지는 않습니다. 실제 프로젝트는 4·5절로 확인합니다.

## 4. 실제 Supabase 프로젝트 점검 — `npm run check:supabase` (읽기 전용 모드)

실행: 2026-12-15, `.env`의 프로젝트 대상. 계정을 만들지 않고 데이터도 바꾸지 않았습니다. **전부 통과.**

| 결과 | 항목 |
|---|---|
| PASS | `.env` 키가 publishable(anon) 키로 인정됨 (secret/service_role 아님) |
| PASS | 비로그인으로 `todos` 읽기 거부 (오류 코드 42501) |
| PASS | 비로그인으로 `tags` 읽기 거부 (42501) |
| PASS | 비로그인으로 `todo_tags` 읽기 거부 (42501) |
| PASS | 비로그인으로 `list_todos()` 호출 거부 (42501) |
| PASS | `email_exists()`는 비로그인도 호출되고 없는 이메일에 `false` 반환 |

이 결과로 확인된 것: 실제 프로젝트에 **마이그레이션이 적용돼 표와 함수가 존재**하고, **anon이 데이터에 접근하지 못합니다.**

## 5. 재시험 결과 (2026-12-15) — 미실행·기록 없음이던 항목

| # | 확인 | 방법 | 결과 |
|---|---|---|---|
| 1 | 앱에서 추가한 할 일이 서버를 껐다 켠 뒤에도 남는다 (**실제 Supabase**) | `server/index.js`를 띄워 가입 → 로그인 → 할 일 추가 → 서버 종료 → 재시작 → 다시 로그인해 목록 조회 (API 호출) | **통과.** 추가한 할 일(`persist-check`, id 10)이 재시작 뒤 같은 내용으로 조회됨. 시험 후 그 할 일은 삭제(204) |
| 2 | 서로 다른 계정이 서로의 할 일을 보지 못한다 (**실제 Supabase**) | `npm run check:supabase -- --with-users` | **통과 (전부 PASS).** 아래 상세 |
| 3 | A의 할 일을 B가 수정·삭제하려 하면 데이터가 반환되지 않고 원본이 그대로다 | 위 2번과 같은 스크립트 | **통과** (수정 → `null`, 삭제 → `false`, 원본 제목 유지) |
| 4 | 로컬 SQLite 버전에서 서버를 껐다 켠 뒤에도 할 일이 남는다 | `legacy-sqlite/server` 복사본을 임시 DB 파일로 실행 (실제 `todo.db`는 건드리지 않음). 가입 → 로그인 → 추가 → 서버 재시작 → 재로그인 후 조회 | **통과.** 재시작 뒤에도 같은 할 일이 조회되고, DB 파일에 todos 1행·users 1행이 있음 |
| 5 | Supabase **Table Editor**에서 `todos` 행을 눈으로 확인 | Dashboard > Table Editor | **확인.** 표 3개(`tags`, `todo_tags`, `todos`)가 있고, `todos`에 5행(id 3~7)이 있음. `user_id`가 서로 다른 3명으로 나뉨(a@test.com 2행, b@test.com 2행, 본인 계정 1행). 화면에 "4 RLS policies" 표시 |
| 6 | 대시보드에서 `todos`·`tags`·`todo_tags`의 RLS 켜짐과 정책 확인 | Dashboard > Database > Policies | **확인.** 3개 표 모두 RLS가 켜져 있음("Disable RLS" 버튼이 보임). 정책은 모두 `authenticated` 대상: `todos` 4개(select/insert/update/delete), `tags` 4개, `todo_tags` 3개(select/insert/delete, update 없음). `001_init.sql`과 일치 |

**2번 상세** (`--with-users`, 실제 프로젝트)
- PASS: 비로그인 3개 표 읽기 거부, 비로그인 `list_todos` 거부, `email_exists()` 동작
- PASS: 테스트 사용자 2명 생성·로그인, A가 할 일 생성
- PASS: B가 A의 할 일을 목록에서 못 봄 / id로 못 가져옴 / 수정 못 함 / 삭제 못 함 / 표 직접 조회에도 안 나옴
- PASS: B가 `user_id`를 A로 위조해 INSERT → 거부 (오류 42501)
- PASS: A의 할 일은 그대로

**5·6번 참고**
- Table Editor는 `postgres` 역할로 보기 때문에 RLS를 거치지 않고 모든 사용자의 행이 보입니다. 사용자별로 분리돼 보이는지는 2번 시험과 시연 영상으로 확인합니다.
- Policies 화면의 각 표에 "API DISABLED" 표시와 "custom Data API permissions" 안내가 있었습니다. `001_init.sql`이 권한을 직접 회수·부여(`revoke`/`grant`)해서 나오는 표시로 보이며, 앱과 점검 스크립트는 정상 동작했습니다.

## 6. 클라우드 전환 내용 (코드 기준)

| 항목 | 로컬 시절 | 지금 |
|---|---|---|
| 저장소 | SQLite 파일 `todo.db` | Supabase Postgres |
| 계정 | 직접 구현(SHA-256 + 사용자별 salt) | Supabase Auth (bcrypt, 앱에는 비밀번호가 남지 않음) |
| 접근 제어 | 앱 코드의 조건 | RLS 정책 (`user_id = auth.uid()`) |
| 접속 키 | 없음 | `.env`의 `SUPABASE_URL`, `SUPABASE_ANON_KEY` (publishable만) |
| 화면의 DB 접근 | 없음 | 없음. 화면은 `/api/...`만 호출 |

**RLS 설정 내용 (`supabase/migrations/001_init.sql`)**
- `todos`, `tags`, `todo_tags` 3개 표 모두 `ENABLE` + `FORCE ROW LEVEL SECURITY`.
- `anon` 권한 전부 회수. `authenticated`만 본인 행(`user_id = auth.uid()`)을 조회·추가·수정·삭제.
- `todo_tags`는 본인의 할 일과 본인의 태그끼리만 연결할 수 있고, UPDATE 정책은 없음.
- `user_id`는 요청에서 받지 않고 DB가 `auth.uid()`로 채움.
- 데이터 접근 함수는 모두 `SECURITY INVOKER`라서 함수 안에서도 RLS가 적용됨. 예외는 `email_exists()` 하나.
- 백엔드는 로그인한 사용자의 JWT로 호출하고, secret/service_role 키가 `.env`에 있으면 서버가 시작을 거부함.

## 7. 알려진 사항

- `email_exists()`는 비로그인 상태에서 이메일 가입 여부를 알려 줍니다(로그인 화면 안내용 의도된 동작).
  외부에 공개하기 전에 다시 검토합니다.
- 화면과 백엔드는 아직 내 컴퓨터에서만 실행됩니다. 배포는 범위 밖입니다.
- `package.json`의 `description`이 아직 "Local Todo app (Express + SQLite)"입니다. 현재 구조와 맞지 않으니 고쳐도 됩니다.
- `PRD.md` 1절 개요도 "로컬 DB에 저장"으로 남아 있어 4.7절·8절과 어긋납니다.
