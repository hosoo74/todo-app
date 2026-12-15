// Frontend: talks to the backend REST API only (no DB access here).
const $ = (s, r = document) => r.querySelector(s);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // session expired / not logged in: back to the login screen
    if (res.status === 401 && !url.startsWith('/api/auth/')) showAuth();
    const err = new Error(data.error || `요청 실패 (${res.status})`);
    err.code = data.code;
    throw err;
  }
  return data;
}

// ---- login / signup / logout ----
function showAuth(notice = '') {
  $('#app-view').hidden = true;
  $('#auth-view').hidden = false;
  showAuthForm('login');
  $('#login-notice').textContent = notice;
}
function showAuthForm(which) {
  $('#login-form').hidden = which !== 'login';
  $('#signup-form').hidden = which !== 'signup';
  $('#to-signup-wrap').hidden = which !== 'login';
  $('#to-login-wrap').hidden = which !== 'signup';
  $('#login-error').textContent = '';
  $('#signup-error').textContent = '';
  if (which === 'signup') paintPasswordRules();
  if (which !== 'login') $('#login-notice').textContent = '';
  $(which === 'login' ? '#login-email' : '#signup-email').focus();
}
async function showApp(user) {
  $('#auth-view').hidden = true;
  $('#app-view').hidden = false;
  $('#user-email').textContent = user.email;
  await load();
}
function resetAppState() {
  Object.assign(state, { view: 'list', q: '', tag: '', todos: [], tags: [], untaggedCount: 0, editingId: null });
  $('#search').value = '';
  $('#list').replaceChildren();
}

// ---- time helpers: server sends UTC, we show KST ----
const KST = 'Asia/Seoul';
const kstParts = (iso) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: KST, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(iso));
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
};
const formatKst = (iso) => {
  const p = kstParts(iso);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
const toInputValue = (iso) => {
  const p = kstParts(iso);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};

function remaining(iso) {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const d = Math.floor(abs / 86400000);
  const h = Math.floor((abs % 86400000) / 3600000);
  const m = Math.floor((abs % 3600000) / 60000);
  const s = Math.floor((abs % 60000) / 1000);
  let text;
  if (d > 0) text = `${d}일 ${h}시간 ${m}분`;
  else if (h > 0) text = `${h}시간 ${m}분 ${s}초`;
  else if (m > 0) text = `${m}분 ${s}초`;
  else text = `${s}초`;
  if (diff < 0) return { text: `기한 초과 ${text}`, cls: 'over' };
  return { text: `${text} 남음`, cls: diff < 86400000 ? 'soon' : 'ok' };
}

// due within the next hour (and not yet overdue)
const isUrgent = (iso) => {
  const diff = new Date(iso).getTime() - Date.now();
  return diff > 0 && diff <= 3600000;
};

// ---- state ----
const state = { view: 'list', q: '', tag: '', todos: [], tags: [], untaggedCount: 0, editingId: null };

async function load() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.tag === '__none__') params.set('untagged', 'true');
  else if (state.tag) params.set('tag', state.tag);
  const [todos, tagInfo] = await Promise.all([api('GET', `/api/todos?${params}`), api('GET', '/api/tags')]);
  state.todos = todos;
  state.tags = tagInfo.tags;
  state.untaggedCount = tagInfo.untaggedCount;
  renderTagControls();
  render();
}

function renderTagControls() {
  const sel = $('#tag-filter');
  sel.replaceChildren(
    el('option', { value: '' }, '모든 태그'),
    el('option', { value: '__none__' }, `태그 없음 (${state.untaggedCount})`),
    ...state.tags.map((t) => el('option', { value: t.name }, `${t.name} (${t.todoCount})`))
  );
  sel.value = state.tag;
  if (sel.value !== state.tag) { state.tag = ''; sel.value = ''; }
  $('#tag-options').replaceChildren(...state.tags.map((t) => el('option', { value: t.name })));
}

// ---- rendering ----
function render() {
  const root = $('#list');
  if (state.todos.length === 0) {
    root.replaceChildren(el('div', { class: 'empty' }, state.q || state.tag ? '조건에 맞는 할 일이 없습니다.' : '할 일이 없습니다. 위에서 추가해 보세요.'));
    return;
  }
  if (state.view === 'list') {
    root.replaceChildren(...state.todos.map(todoNode));
    return;
  }
  const groups = new Map();
  for (const t of state.todos) {
    const names = t.tags.length ? t.tags.map((x) => x.name) : ['태그 없음'];
    for (const n of names) {
      if (!groups.has(n)) groups.set(n, []);
      groups.get(n).push(t);
    }
  }
  const keys = [...groups.keys()].sort((a, b) => (a === '태그 없음') - (b === '태그 없음') || a.localeCompare(b, 'ko'));
  root.replaceChildren(...keys.flatMap((k) => [el('h2', {}, `${k} (${groups.get(k).length})`), ...groups.get(k).map(todoNode)]));
}

function todoNode(t) {
  if (state.editingId === t.id) return editNode(t);
  const meta = el('div', { class: 'meta' });
  if (t.dueAt) {
    meta.append(el('span', {}, `마감 ${formatKst(t.dueAt)}`));
    if (!t.isDone) {
      const r = remaining(t.dueAt);
      meta.append(el('span', { class: `remain ${r.cls}`, 'data-due': t.dueAt }, r.text));
    }
  }
  for (const tag of t.tags) {
    meta.append(el('span', { class: 'tag', title: '이 태그만 보기', onclick: () => setTagFilter(tag.name) }, `#${tag.name}`));
  }
  const urgent = !t.isDone && t.dueAt && isUrgent(t.dueAt);
  return el('div', { class: `todo${t.isDone ? ' done' : ''}${urgent ? ' urgent' : ''}` },
    el('input', { type: 'checkbox', checked: t.isDone, 'aria-label': '완료', onchange: (e) => patch(t.id, { isDone: e.target.checked }) }),
    el('div', { class: 'body' }, el('div', { class: 'title' }, t.title), meta),
    el('div', { class: 'actions' },
      el('button', { type: 'button', onclick: () => { state.editingId = t.id; render(); } }, '수정'),
      el('button', { type: 'button', class: 'del', onclick: () => remove(t) }, '삭제'))
  );
}

function editNode(t) {
  const title = el('input', { type: 'text', value: t.title, maxlength: 500, required: true });
  const due = el('input', { type: 'datetime-local', value: t.dueAt ? toInputValue(t.dueAt) : '' });
  const tagBox = tagInput(t.tags.map((x) => x.name));
  const err = el('div', { class: 'error' });
  const form = el('form', { class: 'edit-form' },
    title,
    el('div', { class: 'row' }, el('label', {}, '마감 (KST)', due), tagBox.node),
    el('div', { class: 'row' },
      el('button', { type: 'submit' }, '저장'),
      el('button', { type: 'button', onclick: () => { state.editingId = null; render(); } }, '취소')),
    err
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const tags = tagBox.get();
    if (!tags) return;
    try {
      await api('PATCH', `/api/todos/${t.id}`, { title: title.value, dueAt: due.value || null, tags });
      state.editingId = null;
      await load();
    } catch (ex) { err.textContent = ex.message; }
  });
  return el('div', { class: 'todo' }, form);
}

// ---- tag chip input (used by add + edit forms) ----
const MAX_TAG_LEN = 10; // must match the server rule
function tagInput(initial = []) {
  const tags = [...initial];
  const node = el('div', { class: 'tag-input' });
  const chips = el('span', { class: 'chips' });
  const input = el('input', { type: 'text', list: 'tag-options', placeholder: '태그 입력 후 Enter', maxlength: 255 });
  node.append(chips, input);
  const paint = () => chips.replaceChildren(...tags.map((n) =>
    el('span', { class: 'chip' }, n, el('button', { type: 'button', 'aria-label': `${n} 제거`, onclick: () => { tags.splice(tags.indexOf(n), 1); paint(); } }, '×'))));
  // Adds the typed tags. Tags longer than MAX_TAG_LEN are not added: they stay in the input
  // and, when warn is true, a warning is shown. Returns true when nothing was rejected.
  const commit = (warn) => {
    const rejected = [];
    for (const raw of input.value.split(',')) {
      const n = raw.trim();
      if (!n) continue;
      if ([...n].length > MAX_TAG_LEN) rejected.push(n);
      else if (!tags.includes(n)) tags.push(n);
    }
    input.value = rejected.join(', ');
    paint();
    if (rejected.length && warn) {
      alert(`태그는 ${MAX_TAG_LEN}자 이내로 입력해 주세요.\n\n` + rejected.map((n) => `"${n}" (${[...n].length}자)`).join('\n'));
    }
    return rejected.length === 0;
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commit(true); }
    else if (e.key === 'Backspace' && !input.value && tags.length) { tags.pop(); paint(); }
  });
  input.addEventListener('change', () => commit(false));
  paint();
  return {
    node,
    // null when a too-long tag is still typed in (the caller must not submit)
    get: () => (commit(true) ? [...tags] : null),
    reset: () => { tags.length = 0; input.value = ''; paint(); },
  };
}

// ---- actions ----
async function patch(id, body) {
  try { await api('PATCH', `/api/todos/${id}`, body); await load(); } catch (e) { alert(e.message); await load(); }
}
async function remove(t) {
  if (!confirm(`"${t.title}" 을(를) 삭제할까요?`)) return;
  try { await api('DELETE', `/api/todos/${t.id}`); await load(); } catch (e) { alert(e.message); }
}
function setTagFilter(name) {
  state.tag = name;
  $('#tag-filter').value = name;
  load();
}

// ---- wiring ----
const addTags = tagInput();
$('#add-tags').replaceWith(addTags.node);
addTags.node.id = 'add-tags';

$('#add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const tags = addTags.get();
  if (!tags) return;
  try {
    await api('POST', '/api/todos', { title: $('#add-title').value, dueAt: $('#add-due').value || null, tags });
    $('#add-title').value = '';
    $('#add-due').value = '';
    addTags.reset();
    await load();
    $('#add-title').focus();
  } catch (ex) { alert(ex.message); }
});

let timer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(timer);
  timer = setTimeout(() => { state.q = e.target.value.trim(); load(); }, 250);
});
$('#tag-filter').addEventListener('change', (e) => { state.tag = e.target.value; load(); });
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
  state.view = b.dataset.view;
  document.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
  render();
}));

// refresh the "time left" text and the 1-hour highlight without reloading data
const clockFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: KST, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function updateClock() {
  const p = Object.fromEntries(clockFmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
  $('#clock').textContent = `${p.year}-${p.month}-${p.day} (${p.weekday}) ${p.hour}:${p.minute}:${p.second} KST`;
}
updateClock();

function tick() {
  updateClock();
  document.querySelectorAll('.remain[data-due]').forEach((n) => {
    const r = remaining(n.dataset.due);
    n.textContent = r.text;
    n.className = `remain ${r.cls}`;
    n.closest('.todo')?.classList.toggle('urgent', isUrgent(n.dataset.due));
  });
}
setInterval(tick, 1000);
// background tabs throttle timers; catch up immediately when the tab becomes visible again
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

// ---- English-only typing for email / password fields ----
// A web page cannot switch the OS input method itself, so Hangul typed by mistake is converted
// back to the English keys that produced it (두벌식): "ㅁ" -> "a", "하" -> "gk".
const JAMO = {
  cho: 'r R s e E f a q Q t T d w W c z x v g'.split(' '),
  jung: 'k o i O j p u P h hk ho hl y n nj np nl b m ml l'.split(' '),
  jong: ['', ...'r R rt s sw sg e f fr fa fq ft fx fv fg a q qt t T d w c z x v g'.split(' ')],
  // compatibility jamo U+3131..U+3163 in order
  compat: 'r R rt s sw sg e E f fr fa fq ft fx fv fg a q Q qt t T d w W c z x v g k o i O j p u P h hk ho hl y n nj np nl b m ml l'.split(' '),
};
function toLatin(text) {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xac00 && cp <= 0xd7a3) {
      const i = cp - 0xac00;
      out += JAMO.cho[Math.floor(i / 588)] + JAMO.jung[Math.floor((i % 588) / 28)] + JAMO.jong[i % 28];
    } else if (cp >= 0x3131 && cp <= 0x3163) {
      out += JAMO.compat[cp - 0x3131];
    } else {
      out += ch;
    }
  }
  return out;
}
document.querySelectorAll('input.en-only').forEach((input) => {
  const isEmail = input.type === 'email';
  input.addEventListener('input', () => {
    let v = toLatin(input.value);
    if (isEmail) v = v.replace(/[^\x21-\x7e]/g, ''); // email: printable ASCII only, no spaces
    if (v !== input.value) input.value = v;
  });
});

// ---- password rules (shown on the signup form, checked live) ----
const PW_MIN = 8, PW_MAX = 20; // must match the server rule
function passwordChecks(pw) {
  return {
    length: pw.length >= PW_MIN && pw.length <= PW_MAX,
    letter: /[A-Za-z]/.test(pw),
    digit: /[0-9]/.test(pw),
    chars: pw.length > 0 && /^[A-Za-z0-9]+$/.test(pw),
  };
}
function paintPasswordRules() {
  const pw = $('#signup-password').value;
  const checks = passwordChecks(pw);
  document.querySelectorAll('#pw-rules [data-rule]').forEach((li) => {
    li.classList.toggle('ok', pw !== '' && checks[li.dataset.rule]);
    li.classList.toggle('bad', pw !== '' && !checks[li.dataset.rule]);
  });
  return Object.values(checks).every(Boolean);
}
$('#signup-password').addEventListener('input', paintPasswordRules);

$('#to-signup').addEventListener('click', () => showAuthForm('signup'));
$('#to-login').addEventListener('click', () => showAuthForm('login'));

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  const email = $('#login-email').value;
  try {
    const user = await api('POST', '/api/auth/login', { email, password: $('#login-password').value });
    $('#login-password').value = '';
    await showApp(user);
  } catch (ex) {
    if (ex.code === 'EMAIL_NOT_FOUND') {
      // unknown email: offer to sign up, carrying the typed email over
      if (confirm('존재하지 않는 이메일입니다.\n가입하시겠습니까?')) {
        $('#login-password').value = '';
        showAuthForm('signup');
        $('#signup-email').value = email;
        $('#signup-password').focus();
      } else {
        $('#login-error').textContent = ex.message;
      }
    } else {
      $('#login-error').textContent = ex.message; // wrong password: "잘못된 로그인 정보입니다."
    }
  }
});

$('#signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#signup-error').textContent = '';
  const email = $('#signup-email').value;
  if (!paintPasswordRules()) {
    $('#signup-error').textContent = `비밀번호 규칙을 확인해 주세요. (${PW_MIN}~${PW_MAX}자, 영문과 숫자 모두 포함, 영문·숫자만 사용)`;
    return;
  }
  try {
    const user = await api('POST', '/api/auth/signup', { email, password: $('#signup-password').value });
    $('#signup-password').value = '';
    showAuthForm('login');
    $('#login-email').value = user.email;
    $('#login-notice').textContent = '가입이 완료되었습니다. 로그인해 주세요.';
    $('#login-password').focus();
  } catch (ex) { $('#signup-error').textContent = ex.message; }
});

$('#logout').addEventListener('click', async () => {
  try { await api('POST', '/api/auth/logout'); } catch { /* ignore */ }
  resetAppState();
  showAuth();
});

// first screen: login (or straight to the app when a valid session cookie exists)
(async () => {
  try {
    await showApp(await api('GET', '/api/auth/me'));
  } catch {
    showAuth();
  }
})();
