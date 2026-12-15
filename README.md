# Todo app

Node.js + Express 백엔드, 데이터는 Supabase(무료 클라우드 Postgres + Auth)에 저장. 요구사항은 [PRD.md](PRD.md) 참고.

- 화면(`public/`)은 백엔드 API(`/api/...`)에만 요청한다. Supabase 주소·키·라이브러리가 화면 코드에 없다.
- 백엔드는 로그인한 사용자의 토큰(JWT)으로 Supabase를 호출해서 RLS(행 수준 보안)가 실제로 적용된다.
- RLS를 우회하는 secret / service_role 키는 쓰지 않는다. (그 키가 `.env`에 들어 있으면 서버가 시작을 거부한다.)

## 작동 화면

### 시연 영상 (약 2분 50초)

[![시연 영상 보기](docs/demo/thumbnail.jpg)](docs/demo/demo.mp4)

▶ [docs/demo/demo.mp4](docs/demo/demo.mp4) (964×642, 약 14MB). 저장소에서 파일을 열거나 내려받아 재생한다.

영상에서 확인하는 항목:
1. 회원가입이 잘 되는지
2. 로그인한 뒤 할 일이 잘 작성되는지
3. 다른 계정으로 로그인했을 때 그 계정에서 작성한 할 일만 보이는지

## 클라우드 전환과 RLS 확인 기록

로컬 SQLite에서 Supabase(Postgres + Auth)로 저장 위치를 바꿨다. 자세한 기록은 [docs/VERIFICATION.md](docs/VERIFICATION.md).

| 확인 | 결과 | 일자 |
|---|---|---|
| 전환 내용: SQLite → Supabase, 직접 만든 계정 → Supabase Auth, DB 접근은 백엔드에서만 | 코드·SQL 반영됨 | — |
| RLS 설정: `todos`·`tags`·`todo_tags` 3개 표 모두 enable + force, `anon` 권한 회수, 본인 행(`user_id = auth.uid()`)만 허용 | `001_init.sql`에 반영됨 | — |
| `npm test` (로컬 Postgres에서 API와 RLS 시험: 다른 사용자 접근, 소유자 위조, anon 차단) | **14/14 통과** | 2026-12-15 |
| `npm run check:supabase` (실제 프로젝트: 표·함수 생성, 비로그인 접근 거부) | **통과** | 2026-12-15 |
| `npm run check:supabase -- --with-users` (실제 프로젝트에서 사용자 2명 격리: 조회·수정·삭제·소유자 위조 모두 차단) | **통과** | 2026-12-15 |
| 실제 Supabase에서 서버를 껐다 켠 뒤에도 할 일 유지 (가입 → 추가 → 재시작 → 재로그인 후 조회) | **통과** | 2026-12-15 |
| 로컬 SQLite 버전에서 서버를 껐다 켠 뒤에도 할 일 유지 (임시 DB 파일로 시험) | **통과** | 2026-12-15 |
| Supabase 대시보드 확인: Table Editor에 표 3개와 `todos` 행, Policies에 3개 표 모두 RLS 켜짐과 정책(`todos` 4, `tags` 4, `todo_tags` 3, 모두 `authenticated`) | **확인** | 2026-12-15 |


## Supabase 설정 (처음 한 번)
1. https://supabase.com 에서 무료 프로젝트를 만든다.
2. **이메일 인증 끄기** (지금은 이메일 검증을 하지 않는다):
   Dashboard > Authentication > Sign In / Providers > Email > **Confirm email** 을 끈다.
   (원하면 같은 화면에서 Minimum password length 를 8 로 맞춘다. 앱은 8~20자 영문+숫자 규칙을 자체 검사한다.)
3. **DB 만들기**: Dashboard > SQL Editor > New query 에 [supabase/migrations/001_init.sql](supabase/migrations/001_init.sql) 내용을 붙여넣고 Run.
   표 3개, RLS 정책, 함수가 만들어진다. 여러 번 실행해도 안전하다.
4. **키 복사**: Dashboard > Project Settings > API (또는 상단 Connect 버튼)에서
   - Project URL → `.env`의 `SUPABASE_URL`
   - **publishable key**(구 anon key) → `.env`의 `SUPABASE_ANON_KEY`
   - `secret` / `service_role` 키는 **복사하지 않는다**.
5. 확인:
   ```powershell
   npm run check:supabase               # 키, 표/함수 생성 여부, 비로그인 접근 차단 확인
   npm run check:supabase -- --with-users   # 임시 사용자 2명으로 서로의 데이터가 안 보이는지까지 확인
   ```
   `--with-users`는 `rlscheck-...@example.com` 계정 2개를 만든다. Dashboard > Authentication > Users 에서 지우면 된다.

## 실행
```powershell
npm install
npm start
```
- 앱: http://localhost:3000
- API 문서(Swagger): http://localhost:3000/api

Node 22 이상 필요.

## 설정 (.env)
| 키 | 설명 |
|---|---|
| `PORT` | 서버 포트 (기본 3000) |
| `SUPABASE_URL` | 프로젝트 URL |
| `SUPABASE_ANON_KEY` | publishable(anon) 키. RLS와 함께 쓰도록 만들어진 공개용 키 |
| `SESSION_DAYS` | 로그인 유지 기간(일, 기본 7) |
| `COOKIE_SECURE` | HTTPS로 서비스할 때 `true` |

`.env`, `todo.db`(와 `-wal`/`-shm`/`-journal`), `node_modules`는 git에 올리지 않는다.

## 구조
```
server/     index.js · app.js · supabase.js(키 검사, 클라이언트) · session.js(쿠키, 인증) · validate.js · routes/ · openapi.yaml
public/     index.html · app.js · style.css   (화면: /api/... 만 호출)
supabase/migrations/001_init.sql   표 · RLS 정책 · 함수
scripts/check-supabase.js          실제 Supabase 프로젝트 점검
test/       npm test (로컬 Postgres로 백엔드와 RLS 시험), serve-fake.js (Supabase 없이 화면 체험용 데모)
legacy-sqlite/                     예전 로컬 SQLite 버전 코드 (사용 안 함, 필요 없으면 지워도 된다)
```

## 계정과 보안
- 가입·로그인은 Supabase Auth가 처리한다. 비밀번호는 Supabase가 솔트 + 해시(bcrypt)로 보관하므로 이 앱에는 남지 않는다.
- 비밀번호 규칙: 8~20자, 영문과 숫자를 모두 포함, 영문·숫자만 사용 (가입 화면에 표시, 서버도 검사).
- 토큰은 HttpOnly 쿠키(`sb-access`, `sb-refresh`)에만 있다. 화면의 JavaScript는 읽을 수 없다.
- 모든 표에 RLS가 켜져 있고 강제(FORCE)된다. 로그인한 사용자는 `user_id = auth.uid()`인 본인 행만 다룰 수 있고, 비로그인(anon)은 아무것도 못 한다.
- 할 일·태그 목록/추가/수정/삭제는 RLS가 적용되는 Postgres 함수(`SECURITY INVOKER`)를 `rpc`로 호출한다. 태그 연결까지 한 번에(트랜잭션) 처리된다.
- 알아둘 점: 가입 안 된 이메일과 비밀번호 오류를 화면에서 구분하려고 `email_exists()` 함수 하나를 비로그인 상태에서도 호출할 수 있게 했다. 이메일 가입 여부가 노출되므로, 외부에 공개할 때는 다시 검토한다.

## 시험
```powershell
npm test
```
로컬 Postgres(PGlite) 위에서 실제 마이그레이션 SQL을 돌리고 Supabase Auth만 흉내 내서, API 동작과 RLS(다른 사용자 접근, 소유자 위조, anon 차단 등)를 확인한다. 실제 Supabase 프로젝트에 대한 확인은 `npm run check:supabase`로 한다.

## 날짜 규칙
DB에는 UTC(`timestamptz`)로 저장하고 화면에서만 KST로 보여 준다. `dueAt`을 오프셋 없이 보내면(`2026-12-20T18:00`) KST로 해석한다.

## 예전 로컬 DB (`todo.db`)
SQLite 버전에서 쓰던 `todo.db`는 그대로 남아 있지만 더 이상 사용하지 않는다. (2026-12-15에 열어 보니 users 1, todos 2, tags 3, todo_tags 3행이 들어 있었다.)
