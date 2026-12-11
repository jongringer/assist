/* 피클 비서실 · Pickle Office
   - 모든 표시 데이터는 data.json (매일 06:00 my-day-preparation 루틴이 갱신)
   - 근무표는 4조 3교대 규칙으로 계산
   - 할 일·메모는 이 기기 localStorage에 노트 형식으로 자동 저장
*/
(function () {
  'use strict';

  var DATA_URL = 'data.json';
  var TASKS_KEY = 'pickleOffice.tasks.v1';
  var AUTODONE_KEY = 'pickleOffice.autoDone.v1';
  var AUTODEL_KEY = 'pickleOffice.autoHidden.v1';   // 지운 자동 일정(숨김) 키 → 지운 시각(ms)
  var NOTE_KEY = 'pickleOffice.note.v1';
  var PRESET_KEY = 'pickleOffice.presetHandled.v1';   // data.json presetTasks 중 사용자가 완료/삭제한 id → 처리 시각(ms)
  var PREFS_KEY = 'pickleOffice.prefs.v2';

  /* 사용자 설정 (글자 크기·글씨체·실시간 갱신·오늘 근무) — 이 기기에만 저장 */
  var PREFS = { size: 'md', font: 'gothic', live: '60s', shift: null };
  (function () {
    try {
      var raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      if (raw && typeof raw === 'object') {
        if (raw.size) PREFS.size = raw.size;
        if (raw.font) PREFS.font = raw.font;
        if (raw.live) PREFS.live = raw.live;
        if (raw.shift && raw.shift.date && raw.shift.value) PREFS.shift = raw.shift;
      }
    } catch (e) {}
  })();
  function savePrefs() { try { localStorage.setItem(PREFS_KEY, JSON.stringify(PREFS)); } catch (e) {} }
  function applyPrefs() {
    var de = document.documentElement;
    de.classList.toggle('fs-lg', PREFS.size === 'lg');
    de.classList.toggle('fs-xl', PREFS.size === 'xl');
    document.body.classList.remove('font-gothic', 'font-myeongjo', 'font-round');
    document.body.classList.add('font-' + (PREFS.font || 'gothic'));
  }
  function markPrefs() {
    function mark(id, attr, val) {
      var box = document.getElementById(id);
      if (!box) return;
      Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) {
        b.classList.toggle('on', b.getAttribute(attr) === val);
      });
    }
    mark('segShift', 'data-shiftpick', PREFS.shift ? PREFS.shift.value : 'auto');
    mark('segSize', 'data-size', PREFS.size);
    mark('segFont', 'data-font', PREFS.font);
    mark('segLive', 'data-live', PREFS.live);
    mark('segLive2', 'data-live', PREFS.live);
    var rs = document.getElementById('refreshSub');
    if (rs) rs.textContent = PREFS.live === 'manual' ? '수동' : '지금 ' + liveLabel();
    var note = document.getElementById('shiftNote');
    if (note) {
      note.textContent = PREFS.shift
        ? '오늘(' + PREFS.shift.date + ')만 ' + PREFS.shift.value + '으로 직접 지정했어요. 내일은 자동으로 돌아갑니다.'
        : '4조 3교대 규칙으로 계산한 오늘 근무예요.';
    }
  }

  var data = null;
  var bubbleIdx = 0;
  var saveTimer = null;
  var editingId = null;
  var memoEditing = false;
  var memoDirty = false;        // 메모 칸에 적은 뒤 저장(디바운스) 전인지 — 시트를 닫거나 나갈 때 flush
  var memoStateT = null;        // 메모 칸 옆 상태 글씨('자동 저장')를 되돌리는 타이머

  var VIEW_TITLE = { home: '피클 비서실', market: '시황', calendar: '캘린더', insights: '인사이트', apts: '관심 아파트', paper: '경제신문', gh: '깃허브 인기템', diet: '다이어트' };

  /* ── 작은 도우미 ───────────────────────────── */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseISO(s) { var p = String(s).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function dayDiff(a, b) { return Math.round((parseISO(a) - parseISO(b)) / 86400000); }
  var WD = ['일', '월', '화', '수', '목', '금', '토'];
  function dateLabel(d) { return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WD[d.getDay()] + ')'; }
  function shortDate(d) { return (d.getMonth() + 1) + '/' + d.getDate() + '(' + WD[d.getDay()] + ')'; }
  function pctClass(p) { return p == null ? 'flat' : (p > 0 ? 'up' : p < 0 ? 'down' : 'flat'); }
  function pctText(p) {
    if (p == null) return '—';
    return (p > 0 ? '▲' : p < 0 ? '▼' : '–') + Math.abs(p).toFixed(2) + '%';
  }

  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(t._tm);
    t._tm = setTimeout(function () { t.classList.remove('on'); }, ms || 2000);
  }

  /* ── 근무표 값 저장소 ─────────────────────────
     2026-12-01 사용자 지시: "캘린더에서 근무표는 근무표 열기하면 나오는 근무를 반영해야지.
     수정할 수 있게도 해줘. 일근+야근대근 이럴 수 있거든."
     · 순서: 이 기기에서 날짜별로 직접 고친 값 → 오늘 근무 직접 지정(환경설정) →
             근무표 열기(kbs-4shift-5855, shiftalarm)의 변경 내역 → 4조 3교대 계산
     · 고친 값과 받아 둔 근무표는 localStorage에 남아 새로고침·앱 재실행 뒤에도 그대로다. */
  var SHIFT_OVR_KEY = 'pickleOffice.shiftOverrides.v1';
  var SHIFT_MASTER_KEY = 'pickleOffice.shiftMaster.v1';
  var SHIFT_MASTER_URLS = [
    'https://kbs-4shift-5855.surge.sh/master-shifts.json',
    'https://raw.githubusercontent.com/jongringer/shiftalarm/main/master-shifts.json'
  ];
  var SHIFT_OVR = {};                                            // { 'YYYY-MM-DD': '일근+야근대근' }
  var SHIFT_MASTER = { version: '', updatedAt: '', overrides: {}, fetchedAt: 0 };
  (function loadShiftStores() {
    try {
      var a = JSON.parse(localStorage.getItem(SHIFT_OVR_KEY) || '{}');
      if (a && typeof a === 'object') SHIFT_OVR = a;
    } catch (e) {}
    try {
      var b = JSON.parse(localStorage.getItem(SHIFT_MASTER_KEY) || '{}');
      if (b && b.overrides && typeof b.overrides === 'object') {
        SHIFT_MASTER.version = b.version || '';
        SHIFT_MASTER.updatedAt = b.updatedAt || '';
        SHIFT_MASTER.overrides = b.overrides;
        SHIFT_MASTER.fetchedAt = b.fetchedAt || 0;
      }
    } catch (e) {}
  })();
  function saveShiftOvr() { try { localStorage.setItem(SHIFT_OVR_KEY, JSON.stringify(SHIFT_OVR)); } catch (e) {} }
  function saveShiftMaster() {
    try { localStorage.setItem(SHIFT_MASTER_KEY, JSON.stringify(SHIFT_MASTER)); } catch (e) {}
  }
  /* 날짜별 근무 직접 지정 — 빈 값이면 '자동'으로 되돌린다(= 근무표 값) */
  function shiftSetOvr(dateStr, val) {
    if (!dateStr) return;
    var v = String(val == null ? '' : val).replace(/\s*\+\s*/g, '+').replace(/\s+/g, ' ').trim();
    if (!v || v === '자동' || v === 'auto') delete SHIFT_OVR[dateStr];
    else SHIFT_OVR[dateStr] = v;
    saveShiftOvr();
  }

  /* ── 근무표 (4조 3교대) ──────────────────────── */
  function shiftOf(dateStr) {
    if (SHIFT_OVR[dateStr]) return SHIFT_OVR[dateStr];                                  // 날짜별 직접 고침
    if (PREFS.shift && PREFS.shift.date === dateStr) return PREFS.shift.value;           // 오늘 근무 직접 지정
    if (SHIFT_MASTER.overrides[dateStr]) return SHIFT_MASTER.overrides[dateStr];          // 근무표 열기 최신 값
    var s = data && data.shifts;
    if (!s) return '비번';
    if (s.overrides && s.overrides[dateStr]) return String(s.overrides[dateStr]);
    var diff = dayDiff(dateStr, s.baseDate);
    var idx = ((s.baseShiftIndex + diff) % 4 + 4) % 4;
    return s.pattern[idx];
  }
  /* 근무 이름의 '성격' — 임의 조합('일근+야근대근')에도 색을 주기 위해 글자를 클래스로 쓰지 않는다
     2026-12-02 사용자 지시(#26207): "캘린더에 대근 글자만 빨간색으로. 다른거와 똑같이 날짜 전체에 빨간음영 넣지말고"
     → '대근'이 섞인 날은 칸 바탕·테두리를 칠하지 않고 근무 이름의 '대근' 글자만 빨갛게 한다.
       그래서 성격은 '대근'을 뺀 나머지 근무로 정하고(일근대근 → 일근 색), 대근만 남는 날만 tone-ot. */
  function baseShift(s) {
    return String(s == null ? '' : s).replace(/대근/g, '').replace(/\+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function shiftTone(s) {
    s = String(s == null ? '' : s);
    var base = baseShift(s);
    var first = base.split(' ')[0] || '';               // 조합이면 앞 근무의 색을 따른다
    if (/휴가|휴무/.test(base)) return 'tone-vac';
    if (/^야근/.test(first)) return 'tone-night';
    if (/^조근/.test(first)) return 'tone-early';
    if (/^비번/.test(first)) return 'tone-off';
    if (/^일근/.test(first)) return 'tone-day';
    if (!base) return 'tone-ot';                       // '대근'만 있는 날
    return 'tone-etc';
  }
  /* 2026-12-02 #26287 사용자 지시: "일근인데 야근 추가면 추가되는건 빨간색이어야지."
     → '+' 뒤에 덧붙인 근무(+야근·+조근·+일근 …)만 빨간 글씨로. 앞의 원래 근무는 그 근무 색 그대로. */
  function shiftPlusHtml(s) {
    var t = String(s == null ? '' : s).trim();
    if (t.indexOf('+') < 0) return esc(t);
    var parts = t.split('+').map(function (p) { return p.trim(); }).filter(Boolean);
    if (parts.length < 2) return esc(parts[0] || t);
    return esc(parts[0]) + '<span class="dg">+' + esc(parts.slice(1).join('+')) + '</span>';
  }
  /* 2026-12-02 #26237 사용자 지시: "일+대 가 아니라 일근대근 빨간색"
     → 대근이 든 근무는 이름 전체(일근대근)를 빨간 글씨로 쓴다. 뱃지 바탕은 과한 빨강 대신 연한 톤. */
  function shiftNameHtml(s) {
    var t = String(s == null ? '' : s).trim() || '비번';
    return /대근/.test(t) ? '<span class="dgn">' + esc(t) + '</span>' : shiftPlusHtml(t);
  }
  function shiftBadge(shift) {
    var s = String(shift == null ? '' : shift).trim() || '비번';
    return '<span class="badge ' + shiftTone(s) + (/대근/.test(s) ? ' has-dg' : '') + '" title="' + esc(s) + '">' + shiftNameHtml(s) + '</span>';
  }
  /* 달력 칸에 들어갈 짧은 이름 — 일근대근 → 일+대, 일근+야근대근 → 일+야+대 */
  var SHIFT_SHORT = {
    '일근': '일', '야근': '야', '조근': '조', '비번': '비',
    '일근대근': '일+대', '야근대근': '야+대', '조근대근': '조+대',
    '일근휴가': '일휴', '야근휴가': '야휴', '조근휴가': '조휴', '휴가': '휴', '휴무': '휴'
  };
  /* 달력 칸 라벨 — 조합·대근은 줄이지 않고 근무 이름 그대로 (#26237 · #26249)
     사용자 지시: "일+대 가 아니라 일근대근 빨간색" / "일근에 야근을 추가로 할 땐 일근+야근"
     → '대근'이 든 날은 이름 전체를 빨간 글씨로, '+' 조합은 두 줄(일근 / +야근)로 쓴다.
       날짜 칸 바탕은 다른 근무일과 똑같이 둔다(빨간 음영 없음). */
  function shiftIsDaegun(s) { return /대근/.test(String(s == null ? '' : s)); }
  function calShiftName(s) {
    return String(s == null ? '' : s).trim().split('+').map(function (p) { return p.trim(); })
      .filter(Boolean).join('+') || '비번';
  }
  function shortShiftHtml(s) {
    var name = calShiftName(s);
    var dg = shiftIsDaegun(name);
    if (name.indexOf('+') >= 0) {                       // 일근+야근 → '일근' / '+야근' 두 줄
      var parts = name.split('+');
      var rest = '+' + parts.slice(1).join('+');
      var long = Math.max(parts[0].length, rest.length) >= 5;
      /* '+' 뒤에 덧붙인 근무만 빨강 (#26287). 대근이 낀 날은 이름 전체 빨강 그대로. */
      var restHtml = dg ? esc(rest) : '<span class="dg">' + esc(rest) + '</span>';
      return '<i class="cl-2' + (long ? ' cl-tiny' : '') + (dg ? ' dgall' : '') + '">' +
        esc(parts[0]) + '<br>' + restHtml + '</i>';
    }
    /* 기본 네 근무만 한 글자로 — 대근·휴가가 붙은 이름은 '일근휴가'처럼 그대로 */
    var BASIC = { '일근': '일', '야근': '야', '조근': '조', '비번': '비' };
    if (BASIC[name]) return '<i class="cl-1">' + BASIC[name] + '</i>';
    return '<i class="cl-4' + (dg ? ' dgall' : '') + '">' + esc(name) + '</i>';
  }
  function shortShift(s) {
    return String(s == null ? '' : s).split('+').map(function (p) {
      p = p.trim();
      if (!p) return '';
      if (SHIFT_SHORT[p]) return SHIFT_SHORT[p];
      var m = p.match(/^(일근|야근|조근)(대근|휴가)$/);
      if (m) return SHIFT_SHORT[m[1]] + (m[2] === '대근' ? '+대' : '휴');
      return p.slice(0, 3);
    }).filter(Boolean).join('+');
  }
  /* 근무 이름에 맞는 알람 — '일근+야근대근'은 두 근무 중 이른 쪽(일근 06:00)을 알람으로 본다.
     휴가만 있는 날은 알람 없음. */
  function alarmOf(shift) {
    var t = (data && data.shifts && data.shifts.alarmTimes) || {};
    var s = String(shift == null ? '' : shift).trim();
    if (!s) return '';
    if (t[s] != null) return t[s];
    var best = '';
    s.split('+').forEach(function (p) {
      p = p.trim();
      if (!p) return;
      var v = '';
      if (t[p] != null) v = t[p];
      else if (!/휴가/.test(p) && !/^비번/.test(p)) {
        var m = p.match(/^(일근|야근|조근)/);
        if (m && t[m[1]] != null) v = t[m[1]];
      }
      if (v && (!best || v < best)) best = v;
    });
    return best;
  }
  /* 근무표 열기(master-shifts.json) 값 반영 — 버전·갱신 시각까지 남겨 화면에 보여 준다 */
  function shiftMasterApply(j) {
    if (!j || !j.overrides || typeof j.overrides !== 'object') return false;
    var o = {};
    Object.keys(j.overrides).forEach(function (k) {
      var v = j.overrides[k];
      var t = (v && typeof v === 'object') ? v.shiftType : v;
      if (t) o[k] = String(t).trim();
    });
    SHIFT_MASTER.version = j.version || SHIFT_MASTER.version;
    SHIFT_MASTER.updatedAt = j.updatedAt || SHIFT_MASTER.updatedAt;
    SHIFT_MASTER.overrides = o;
    SHIFT_MASTER.fetchedAt = Date.now();
    saveShiftMaster();
    return true;
  }
  function shiftMasterSync() {
    /* 1순위: 근무표 열기 사이트(surge)의 master-shifts.json — 이 사이트에는 CORS 머리가 없어
       프록시를 경유해야 읽힌다. 2순위: 저장소의 같은 파일(CORS 허용, 직접). */
    proxyGet(SHIFT_MASTER_URLS[0], 7000).then(function (j) {
      if (!shiftMasterApply(j)) throw new Error('bad master');
      if (data) renderAll();
    }).catch(function () {
      return withTimeout(fetch(SHIFT_MASTER_URLS[1] + '?t=' + Date.now(), { cache: 'no-store' }), 6000)
        .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
        .then(function (j) { if (shiftMasterApply(j) && data) renderAll(); });
    }).catch(function () {});
  }

  // 오늘 이후 다음 알람 (지금 시각 이후 가장 가까운 알람)
  function nextAlarm() {
    var now = new Date();
    for (var i = 0; i < 8; i++) {
      var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      var ds = iso(d);
      var sh = shiftOf(ds);
      var t = alarmOf(sh);
      if (!t) continue;
      var hm = t.split(':');
      var at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +hm[0], +hm[1], 0, 0);
      if (at.getTime() > now.getTime() + 30000) {
        return { time: t, shift: sh, dateStr: ds, at: at, mins: Math.round((at - now) / 60000), today: i === 0 };
      }
    }
    return null;
  }
  function inText(mins) {
    if (mins < 60) return mins + '분 후';
    var h = Math.floor(mins / 60), m = mins % 60;
    if (h < 24) return h + '시간' + (m ? ' ' + m + '분' : '') + ' 후';
    return Math.floor(h / 24) + '일 후';
  }

  /* ── 내려간 안내 정리 ───────────────────────
     2026-12-07 사용자 요청: 예전에 넣어 둔 안내 두 건을 보안상 이유로 전부 내려 달라.
     data.json의 presetTasks에서 빠져도, 그때 이 기기(localStorage) '내 할 일'로 들어간 항목은
     남으므로, data.json에 더 이상 없는 presetId의 항목은 기기에서도 지운다(내용을 알 필요 없이 id만 대조). */
  function dropGonePresets(store, list) {
    if (!store || !Array.isArray(store.items) || !store.items.length) return false;
    var keep = {};
    (list || []).forEach(function (p) { if (p && p.id) keep[p.id] = 1; });
    var before = store.items.length;
    store.items = store.items.filter(function (t) {
      return !(t && t.presetId && !keep[t.presetId]);
    });
    return store.items.length !== before;
  }

  /* ── 할 일 저장소 (노트 형식) ────────────────── */
  function loadTasks() {
    var raw = null;
    try { raw = localStorage.getItem(TASKS_KEY); } catch (e) {}
    var obj = { v: 1, updatedAt: '', note: '', items: [], memo: '', memos: [] };
    if (raw) {
      try { var p = JSON.parse(raw); if (p && p.items) obj = Object.assign(obj, p); } catch (e) {}
    }
    normMemos(obj);
    return obj;
  }
  /* 2026-11-30 사용자 요청: "메모 저장되면 위에 메모 한줄 생기고 x 버튼 끝에 있어야하지않나?"
     → 예전 자유 메모 한 칸(store.memo 문자열)을 memos 배열로 옮긴다(처음 한 번만).
     빈 줄로 나눈 덩어리 하나가 메모 한 줄이 되고, 옮기고 난 뒤 그 칸은 비운다. */
  function normMemos(obj) {
    if (!Array.isArray(obj.memos)) obj.memos = [];
    if (obj.memosMigrated) return;
    obj.memosMigrated = true;
    var legacy = String(obj.memo || '').replace(/\r\n/g, '\n').trim();
    if (!legacy) return;
    legacy.split(/\n\s*\n+/).map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (t, i) {
      obj.memos.push({ id: 'm' + Date.now().toString(36) + i, text: t, createdAt: new Date().toISOString(), migrated: true });
    });
    obj.memo = '';
  }
  function loadAutoDone() {
    try { return JSON.parse(localStorage.getItem(AUTODONE_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveAutoDone(o) {
    try { localStorage.setItem(AUTODONE_KEY, JSON.stringify(o)); } catch (e) {}
  }

  /* ── 지운 자동 일정(오늘·다가오는 일정) ─────────────
     2026-12-01 사용자 요청: "저장된 일정도 선택해서 지울 수 있게 해줘"
     · 삭제한 일정의 키를 이 기기에 남겨, 새로고침하거나 다음 날 data.json이 갱신돼도 다시 뜨지 않게 한다.
     · 기록이 무한히 쌓이지 않도록 60일이 지난 키는 버린다(같은 날짜 키가 먼 훗날 다른 일정까지 가리는 일도 막는다). */
  function loadAutoHidden() {
    var o = {};
    try { o = JSON.parse(localStorage.getItem(AUTODEL_KEY) || '{}') || {}; } catch (e) { o = {}; }
    var cut = Date.now() - 60 * 24 * 3600 * 1000, changed = false;
    Object.keys(o).forEach(function (k) { if (!(Number(o[k]) > cut)) { delete o[k]; changed = true; } });
    if (changed) saveAutoHidden(o);
    return o;
  }
  function saveAutoHidden(o) {
    try { localStorage.setItem(AUTODEL_KEY, JSON.stringify(o)); } catch (e) {}
  }
  function hideAutoTask(key) {
    if (!key) return;
    var o = loadAutoHidden(); o[key] = Date.now(); saveAutoHidden(o);
  }
  /* '지운 일정 되살리기' — 지금 목록에 다시 나올 수 있는 일정의 숨김 기록만 지운다. */
  function restoreAutoTasks() {
    var o = loadAutoHidden();
    autoTasks(true).forEach(function (a) { delete o[a.key]; });
    saveAutoHidden(o);
  }
  /* ── data.json이 넣어 주는 할 일(presetTasks) ────────
     · 할 일은 이 기기(localStorage)에만 있으므로, data.json의 presetTasks를 읽어 아직 없는 항목만
       '내 할 일' 맨 위에 한 번 넣는다(id 기준).
     · 한 번 완료하거나 지운 presetId는 PRESET_KEY에 남겨, 앱을 다시 열거나 캐시가 비어도
       같은 항목이 되살아나지 않게 한다. data.json의 rev가 바뀌면 안내 문구·링크만 새 값으로 고친다
       (사용자가 고쳐 쓴 제목은 건드리지 않는다). */
  function loadPresetHandled() {
    try { return JSON.parse(localStorage.getItem(PRESET_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function savePresetHandled(o) {
    try { localStorage.setItem(PRESET_KEY, JSON.stringify(o)); } catch (e) {}
  }
  function markPresetHandled(pid) {
    if (!pid) return;
    var o = loadPresetHandled(); o[pid] = Date.now(); savePresetHandled(o);
  }
  function syncPresetTasks(j) {
    var list = (j && Array.isArray(j.presetTasks)) ? j.presetTasks : [];
    var store = loadTasks();
    var purged = dropGonePresets(store, list);             // data.json에서 내려간 안내는 이 기기에서도 지운다
    if (!list.length) {                                   // 넣을 안내가 없어도 지운 것은 기기에 반영
      if (purged) { saveTasks(store, true); return true; }
      return false;
    }
    var handled = loadPresetHandled();
    var byPid = {};
    store.items.forEach(function (t) { if (t.presetId) byPid[t.presetId] = t; });
    var fresh = [], changed = false;
    list.forEach(function (p) {
      if (!p || !p.id || !p.title) return;
      var cur = byPid[p.id];
      if (cur) {                                   // 이미 있는 항목 → 안내 문구·링크만 최신으로
        if (p.rev && cur.rev !== p.rev) {
          /* 제목: 우리가 마지막으로 쓴 제목 그대로일 때만 새 제목으로 바꾼다(사용자가 고쳐 쓴 제목은 보존).
             presetTasks 의 rename[{from,to}] 는 예전 이름이 남은 제목을 골라 고치는 안전장치다. */
          var newText = String(p.title);
          if (cur.presetText && cur.text === cur.presetText) cur.text = newText;
          if (Array.isArray(p.rename)) {
            p.rename.forEach(function (r) {
              if (r && r.from && r.to && cur.text.indexOf(r.from) >= 0) cur.text = cur.text.split(r.from).join(r.to);
            });
          }
          cur.presetText = newText;
          cur.detail = Array.isArray(p.detail) ? p.detail.slice() : [];
          cur.links = Array.isArray(p.links) ? p.links.slice() : [];
          cur.rev = p.rev;
          changed = true;
        }
        return;
      }
      if (handled[p.id]) return;                   // 완료·삭제한 항목은 다시 넣지 않는다
      fresh.push({
        id: 'p' + p.id,
        presetId: p.id,
        rev: p.rev || '',
        text: String(p.title),
        detail: Array.isArray(p.detail) ? p.detail.slice() : [],
        links: Array.isArray(p.links) ? p.links.slice() : [],
        tag: p.tag || '피클 안내',
        presetText: String(p.title),
        done: false,
        createdAt: new Date().toISOString()
      });
    });
    if (fresh.length) {                            // 새 안내는 '내 할 일' 맨 위에
      store.items = fresh.concat(store.items);
      changed = true;
    }
    if (!changed && !purged) return false;
    saveTasks(store, true);
    return true;
  }

  /* 일정 제목이 같으면 같은 키가 되도록 짧은 해시를 붙인다(data.json의 배열 순서가 바뀌어도 같은 일정은 같은 키). */
  function autoKey(s) {
    var h = 0, str = String(s || '');
    for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // 근무표 + 주요 일정 → 자동 할 일 (includeHidden=true면 지운 일정도 포함해서 돌려준다)
  function autoTasks(includeHidden) {
    var out = [];
    var today = new Date();
    var todayStr = iso(today);
    for (var i = 0; i < 4; i++) {
      var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      var ds = iso(d);
      var sh = shiftOf(ds);
      var al = alarmOf(sh);
      var who = i === 0 ? '오늘' : (i === 1 ? '내일' : shortDate(d));
      if (sh === '비번') {
        if (i === 0) out.push({ id: 'shift-' + ds, key: 'shift-' + ds, text: '오늘은 비번 — 푹 쉬기', tag: '근무', kind: 'shift' });
        continue;
      }
      out.push({
        id: 'shift-' + ds,
        key: 'shift-' + ds,
        text: who + ' ' + sh + (al ? ' · 알람 ' + al : ''),
        tag: '근무',
        kind: 'shift'
      });
    }
    // 주요 일정 중 오늘·내일 것
    (data.upcoming || []).forEach(function (u, idx) {
      var m = /^(\d+)\/(\d+)/.exec(u.date || '');
      if (!m) return;
      var mm = +m[1], dd = +m[2];
      var y = today.getFullYear();
      var ud = new Date(y, mm - 1, dd);
      var diff = Math.round((ud - new Date(y, today.getMonth(), today.getDate())) / 86400000);
      if (diff === 0) {
        out.push({
          id: 'cal-' + mm + '-' + dd + '-' + idx,
          key: 'cal-' + mm + '-' + dd + '-' + autoKey(u.title),
          text: '오늘 ' + u.title + (u.note ? ' · ' + u.note : ''),
          tag: '일정',
          kind: 'auto'
        });
      }
    });
    if (!includeHidden) {
      var hid = loadAutoHidden();
      out = out.filter(function (a) { return !hid[a.key]; });
    }
    return out;
  }

  function buildNote(store, autos, autoDone) {
    var lines = [];
    lines.push('# 피클 비서실 할 일');
    lines.push('');
    lines.push('> ' + dateLabel(new Date()) + ' · 자동 저장 노트');
    lines.push('');
    lines.push('## 오늘·다가오는 일정 (근무·일정)');
    if (autos.length) {
      autos.forEach(function (a) {
        var done = a.kind === 'shift' ? !!autoDone[a.id] : false;
        lines.push('- [' + (done ? 'x' : ' ') + '] ' + a.text);
      });
    } else lines.push('- (없음)');
    lines.push('');
    lines.push('## 내 할 일');
    var mine = store.items.filter(function (t) { return !t.done; });
    var done = store.items.filter(function (t) { return t.done; });
    var pushLinks = function (t) {
      (t.links || []).forEach(function (l) { lines.push('    - ' + (l.label || l.url) + ': ' + l.url); });
    };
    if (mine.length) mine.forEach(function (t) {
      lines.push('- [ ] ' + t.text);
      (t.detail || []).forEach(function (d) { lines.push('    ' + d); });
      pushLinks(t);
    });
    done.forEach(function (t) {
      lines.push('- [x] ' + t.text);
      pushLinks(t);
    });
    if (!mine.length && !done.length) lines.push('- (없음)');
    lines.push('');
    var memos = (store.memos || []).filter(function (m) { return (m.text || '').trim(); });
    if (memos.length) {
      lines.push('## 메모');
      lines.push('');
      memos.forEach(function (m) { lines.push('- ' + String(m.text).replace(/\n+/g, ' / ')); });
      lines.push('');
    }
    lines.push('---');
    lines.push('갱신 ' + new Date().toLocaleString('ko-KR', { hour12: false }));
    return lines.join('\n');
  }

  function saveTasks(store, silent) {
    var autos = autoTasks();
    var autoDone = loadAutoDone();
    store.updatedAt = new Date().toISOString();
    store.note = buildNote(store, autos, autoDone);
    try {
      localStorage.setItem(TASKS_KEY, JSON.stringify(store));
      localStorage.setItem(NOTE_KEY, store.note);
    } catch (e) {
      toast('저장 공간이 부족해 저장하지 못했어요');
      return;
    }
    if (!silent) {
      var el = $('#saveLine');
      if (el) {
        el.textContent = '방금 저장됨 · 노트 형식으로 이 기기에 보관';
        clearTimeout(saveTasks._t);
        saveTasks._t = setTimeout(function () {
          el.textContent = '모든 내용이 이 기기에 자동 저장됩니다';
        }, 2600);
      }
    }
  }
  function queueSave(store) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveTasks(store); }, 450);
  }
  /* ── 메모 목록(내 메모) ───────────────────
     2026-11-30 사용자 요청: "메모 저장되면 위에 메모 한줄 생기고 x 버튼 끝에 있어야하지않나?"
     · 저장된 메모는 시트 맨 아래 '메모 적기' 칸 바로 위 '내 메모'에 한 줄씩 쌓이고, 각 줄 끝 ✕로 하나씩 지운다.
     · 메모 칸에 쓰고 있는 글은 '입력 중' 줄로 바로 위에 미리 비친다. */
  function memoWhen(m) {
    if (!m.createdAt) return '';
    var d = new Date(m.createdAt);
    if (isNaN(d.getTime())) return '';
    var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    var now = new Date();
    if (d.toDateString() === now.toDateString()) return hh;
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh;
  }

  function memoRowHtml(m, isDraft) {
    var when = isDraft ? '' : memoWhen(m);
    return '<div class="memo-item' + (isDraft ? ' draft' : '') + '" data-act="memo-open" data-mid="' + esc(m.id) + '">' +
      '<div class="body"><div class="tx">' + esc(m.text) + '</div>' +
        '<div class="meta">' +
          (isDraft ? '<span class="tagx auto">입력 중</span>'
                   : '<span class="tagx">' + (m.migrated ? '이전 메모' : '메모') + '</span>') +
          (when ? '<span class="memo-when">' + esc(when) + '</span>' : '') +
          '<span class="sp"></span>' +
          /* 2026-12-02: 일반 메모도 나중에 한 번 눌러 유튜브 검색·제미나이 실행 (32px 이상 터치 영역) */
          '<button class="memo-run yt" type="button" data-act="memo-yt" data-id="' + esc(m.id) + '" aria-label="이 메모로 유튜브 검색" title="유튜브로 바로 보기">▶ 유튜브</button>' +
          '<button class="memo-run ai" type="button" data-act="memo-ai" data-id="' + esc(m.id) + '" aria-label="이 메모를 제미나이로 실행" title="제미나이로 보내기">✦ 제미나이</button>' +
        '</div></div>' +
      '<button class="memo-tr" data-act="memo-tr" data-id="' + esc(m.id) + '" aria-label="이 메모 통역해 듣기" title="선택한 언어로 통역해 들려주기">🗣️</button>' +
      '<button class="memo-x" data-act="memo-del" data-id="' + esc(m.id) + '" aria-label="이 메모 지우기">✕</button>' +
    '</div>';
  }

  function renderMemos() {
    var box = $('#memoList');
    if (!box) return;
    var store = loadTasks();
    var memos = (store.memos || []).filter(function (m) { return (m.text || '').trim(); });
    var field = $('#memo');
    var draft = field ? String(field.value || '').trim() : '';
    var openId = (box.querySelector('.memo-item.open') || {}).dataset;
    var h = [];
    h.push('<div class="tg"><h4>내 메모</h4><span class="cnt">' + (memos.length ? memos.length + '줄' : '없음') + '</span><span class="sp"></span></div>');
    /* 2026-12-01: 메모 한 줄마다 🗣️ 통역(선택 언어로 번역 + 스피커) 버튼 */
    if (draft) h.push(memoRowHtml({ id: 'draft', text: draft }, true));
    memos.forEach(function (m) { h.push(memoRowHtml(m, false)); });
    if (!draft && !memos.length) h.push('<div class="empty memo-empty">아직 저장된 메모가 없어요.<br>아래 <b>메모 적기</b> 칸에 적으면 여기에 한 줄씩 쌓여요.</div>');
    box.innerHTML = h.join('');
    if (openId && openId.mid) {                       // 펼쳐 둔 줄은 그대로 펼쳐 둔다
      var again = box.querySelector('.memo-item[data-mid="' + openId.mid + '"]');
      if (again) again.classList.add('open');
    }
  }

  /* 메모 칸의 글을 '내 메모' 한 줄로 확정 저장하고 칸을 비운다. 빈 칸이면 아무것도 하지 않는다. */
  function commitMemo(quiet) {
    var el = $('#memo');
    if (!el) return false;
    var v = String(el.value || '').replace(/\r\n/g, '\n').trim();
    var store = loadTasks();
    if (!v) {
      if (store.memo) { store.memo = ''; clearTimeout(saveTimer); saveTasks(store, true); memoDirty = false; renderMemos(); }
      else memoDirty = false;                        // 빈 칸이면 화면을 다시 그리지 않는다(누르려던 줄이 사라지지 않게)
      return false;
    }
    var top = store.memos[0];
    if (!top || top.text !== v) {                     // 바로 앞 메모와 같은 글을 두 번 쌓지 않는다
      store.memos.unshift({ id: 'm' + Date.now().toString(36), text: v, createdAt: new Date().toISOString() });
    }
    el.value = '';
    store.memo = '';
    clearTimeout(saveTimer);
    clearTimeout(vSaveTimer);
    memoDirty = false;
    saveTasks(store, quiet === false ? false : true);
    var st = $('#memoState');
    clearTimeout(memoStateT);
    if (st) st.textContent = '방금 저장';
    if (!memoSkipRender) renderMemos();
    if (quiet === false) toast('메모를 위에 한 줄로 저장했어요', 1800);
    /* 2026-12-02: 저장이 끝난 뒤에 명령을 실행한다 — 메모는 언제나 그대로 남는다 */
    var cmd = memoCmdOf(v);
    if (cmd && !memoSkipRun) memoRun(cmd.kind, cmd.text, cmd.kind === 'youtube' ? cmd.query : null);
    return true;
  }

  /* 메모 즉시 저장(flush) — 디바운스(450ms)를 기다리지 않고 지금 칸에 있는 글을 저장합니다.
     2026-11-30: 칸의 글이 있으면 '내 메모' 한 줄로 확정하고 칸을 비웁니다.
     받아쓰기 중에는 확정하지 않고 임시 글만 저장해 두었다가, 말이 끝나면 vStop에서 확정합니다. */
  function flushMemo() {
    var el = $('#memo');
    if (!el) return null;
    var open = !!$('#tasks.open') || memoDirty || (VOICE.on && VOICE.target === 'memo');
    if (!open) return null;                   // 메모 시트를 열지 않았으면 저장된 내용을 건드리지 않음
    var v = String(el.value || '');
    clearTimeout(saveTimer);
    clearTimeout(vSaveTimer);
    if (VOICE.on && VOICE.target === 'memo') {
      var live = loadTasks();
      if (live.memo !== v) { live.memo = v; saveTasks(live, true); }
      memoDirty = false;
      return v;
    }
    if (v.trim()) commitMemo(true);
    else {
      var store = loadTasks();
      if (store.memo) { store.memo = ''; saveTasks(store, true); }
      memoDirty = false;
    }
    return v;
  }
  /* 메모 칸 비우기 — 지금 쓰던 칸만 비웁니다. 이미 저장된 '내 메모' 줄은 ✕로 하나씩 지웁니다. */
  function clearMemo() {
    if (VOICE.on && VOICE.target === 'memo') vStop(false, true);   // 듣던 중이면 안내 없이 먼저 멈추고 비움
    VOICE.base = ''; VOICE.fixed = ''; VOICE.sess = ''; VOICE.live = ''; VOICE.added = false;
    var el = $('#memo');
    if (el) { try { el.value = ''; } catch (e) {} }
    var store = loadTasks();
    store.memo = '';
    clearTimeout(saveTimer);
    clearTimeout(vSaveTimer);
    saveTasks(store, true);                    // note는 저장된 메모 목록으로 다시 씁니다
    memoDirty = false;
    var st = $('#memoState');
    if (st) st.textContent = '자동 저장';
    renderMemos();
    if (el) { try { el.focus({ preventScroll: true }); } catch (e) {} }
    if (data) renderHome();
  }

  /* ══ 메모 = AI 명령어 (2026-12-02 사용자 요청) ══════════════════════════════════
     "[#26485] 메모적기에 바로 마이크로 입력 가능하잖아. 메모도 저장되면서 그게 제미나이 음성명령으로
      실행되거나 내가 유튜브 뭐 나오게 해줘 이런 명령 실행되게 해줘. 메모장 겸 ai명령어로"
     "[#26491] 피클 네 토큰이 한정되어 메모장은 제미나이 쓰고싶은 점 이해해"
     · 저장이 먼저다 — 어떤 경우에도 적은 메모는 그대로 '내 메모'에 남는다.
     · "유튜브 … 틀어줘·나오게·보여줘·재생·검색" → 검색어만 뽑아 유튜브 검색을 새 창으로 연다.
     · "제미나이 …" 또는 "…알려줘·찾아줘·요약해줘·뭐야·어때·계산해줘" → 제미나이에 붙여넣을 수 있게
       클립보드에 복사하고 gemini.google.com/app 을 연다.
     · save-line 의 '✦ AI 자동실행' 을 켜면 모든 메모를 제미나이 명령으로 보낸다(피클 토큰을 아낀다).
     · 포커스아웃·무음 자동 종료처럼 사용자 손짓이 아닌 자리에서는 새 창이 막히므로,
       그때는 메모 칸 위에 큰 실행 버튼 배너를 띄워 한 번 누르게 한다. */
  var MEMO_AI_KEY = 'pickleOffice.memoAI.v1';
  var MEMO_AI = { auto: false, bar: null };
  try { MEMO_AI.auto = localStorage.getItem(MEMO_AI_KEY) === '1'; } catch (e) {}

  var YT_WORD = /(유튜브|유투브|유튜부|youtube)/i;
  var YT_ASK = /(틀어|틀래|재생|보여\s*줘|보여|나오게|나와|검색|찾아|열어|켜\s*줘|켜|보고\s*싶|듣고\s*싶|play)/i;
  var YT_TAIL = /(틀어\s*줘|틀어\s*봐|틀어|틀래|재생\s*해\s*줘|재생\s*해|재생|보여\s*줘|보여\s*봐|보여|나오게\s*해\s*줘|나오게\s*해|나오게|나와\s*라|나와|검색\s*해\s*줘|검색\s*해|검색|찾아\s*줘|찾아\s*봐|찾아|열어\s*줘|열어|켜\s*줘|켜|플레이|play|해\s*줘|줘|좀)\s*[.!?~]*$/i;
  var AI_HEAD = /^\s*(?:제미나이|지미나이|gemini)\s*(?:에게|한테|에서는|에서|으로|로|은|는|아|야|,)?\s*/i;
  /* "번역해줘 hello world" 처럼 시킴말이 앞에 오는 말투도 명령으로 본다 */
  var AI_LEAD = /^\s*(번역|요약|설명|정리|비교|분석|계산|검색|찾아|알려)\s*(해\s*줘|해\s*봐|해|줘|봐)\s+/i;
  var AI_ASK = /(알려\s*줘|알려\s*봐|알려\s*주세요|찾아\s*줘|찾아\s*봐|요약\s*해\s*줘|요약\s*해\s*봐|요약해|설명\s*해\s*줘|설명\s*해\s*봐|설명해|뭐야|뭐지|뭐임|무엇인지|무엇이야|어때|어떤지|어떻게\s*돼|계산\s*해\s*줘|계산해|추천\s*해\s*줘|추천해|번역\s*해\s*줘|번역해|정리\s*해\s*줘|정리해|비교\s*해\s*줘|비교해|분석\s*해\s*줘|분석해|가르쳐\s*줘|가르쳐\s*봐|말해\s*줘|물어\s*봐|확인\s*해\s*줘|확인해|검색\s*해\s*줘|써\s*줘|작성\s*해\s*줘|해\s*줘)\s*[?.!~]*$/i;

  /* "유튜브에서 임영웅 노래 나오게 해줘" → "임영웅 노래" */
  function memoYtQuery(s) {
    var q = String(s || '').replace(/\s+/g, ' ').trim();
    q = q.replace(/(유튜브|유투브|유튜부|youtube)\s*(에서|에|로|으로|은|는|을|를|한테|좀|검색|쯤)?/gi, ' ').replace(/\s+/g, ' ').trim();
    for (var i = 0; i < 4 && q; i++) {
      var n = q.replace(YT_TAIL, '').replace(/\s+/g, ' ').trim();
      if (n === q) break;
      q = n;
    }
    return q;
  }
  /* 적은 메모가 무슨 명령인지 — 유튜브 → 제미나이 → (자동실행이면 전부 제미나이) 순으로 본다 */
  function memoCmdOf(text) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    if (YT_WORD.test(s) && YT_ASK.test(s)) return { kind: 'youtube', query: memoYtQuery(s), text: s };
    if (AI_HEAD.test(s)) {
      var body = s.replace(AI_HEAD, '').trim();
      return { kind: 'gemini', query: body || s, text: body || s };
    }
    if (AI_ASK.test(s)) return { kind: 'gemini', query: s, text: s };
    if (AI_LEAD.test(s)) return { kind: 'gemini', query: s, text: s };
    if (MEMO_AI.auto) return { kind: 'gemini', query: s, text: s };
    return null;
  }
  function clip(s, n) { s = String(s == null ? '' : s); return s.length > (n || 18) ? s.slice(0, n || 18) + '…' : s; }

  /* 새 창 열기 — 막혔으면 false. (팝업 차단을 피하려고, 손짓이 있는 자리에서는 그 자리에서 바로 연다) */
  function memoOpenUrl(url) {
    try {
      var w = window.open(url, '_blank');
      if (w && w.closed !== true) { try { w.opener = null; } catch (e) {} return true; }
    } catch (e) {}
    return false;
  }
  /* 클립보드 복사 — 최신 API가 막히면 옛 방식으로 한 번 더 */
  function memoCopy(text, cb) {
    var t = String(text == null ? '' : text);
    function fallback() {
      var ok = false;
      try {
        var ta = document.createElement('textarea');
        ta.value = t; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { ta.setSelectionRange(0, t.length); } catch (e) {}
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) { ok = false; }
      if (cb) cb(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { navigator.clipboard.writeText(t).then(function () { if (cb) cb(true); }, fallback); return; } catch (e) {}
    }
    fallback();
  }
  /* 창이 막힌 자리에서 누르는 큰 실행 배너 */
  function memoBarShow(kind, text, q, copied) {
    var bar = $('#memoCmdBar');
    if (!bar || !$('#tasks.open')) {
      toast(kind === 'youtube'
        ? '🎬 유튜브 명령이에요 · 메모의 ▶ 를 누르면 바로 열려요'
        : '✦ 제미나이 명령이에요 · 메모의 ✦ 를 누르면 복사해서 열려요', 3600);
      return;
    }
    MEMO_AI.bar = { kind: kind, text: text, q: q || '' };
    var ti = $('#memoCmdTitle'), su = $('#memoCmdSub');
    if (ti) ti.textContent = kind === 'youtube'
      ? '🎬 유튜브에서 「' + clip(q || '유튜브') + '」 열기'
      : '✦ 제미나이에서 「' + clip(text, 16) + '」 실행하기';
    if (su) su.textContent = kind === 'youtube'
      ? '창이 막혀 있어요 · 한 번 누르면 바로 열려요'
      : (copied === false ? '누르면 제미나이를 엽니다 · 복사는 안 됐어요'
                          : '내용은 클립보드에 복사해 뒀어요 · 누르면 열려요');
    bar.hidden = false;
  }
  function memoBarHide() {
    var bar = $('#memoCmdBar');
    if (bar) bar.hidden = true;
    MEMO_AI.bar = null;
  }
  /* 명령 실행 — 손짓이 있는 자리(배너·메모 줄 버튼)에서 부르면 새 창이 바로 열린다 */
  function memoRun(kind, text, q) {
    kind = kind === 'youtube' ? 'youtube' : 'gemini';
    var body = String(text == null ? '' : text).trim();
    if (!body) { toast('실행할 메모가 비어 있어요', 1800); return false; }
    var query = '';
    if (kind === 'youtube') {
      if (q != null) query = String(q).trim();
      else {
        /* 유튜브 명령 문장이면 검색어만 뽑고, 보통 메모를 그냥 ▶ 로 찾을 때는 적힌 그대로 검색한다 */
        var cc = memoCmdOf(body);
        query = (cc && cc.kind === 'youtube') ? cc.query : body.replace(/\s+/g, ' ').trim();
      }
    }
    var url = kind === 'youtube'
      ? (query ? 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query) : 'https://www.youtube.com/')
      : 'https://gemini.google.com/app';
    var opened = memoOpenUrl(url);
    if (kind === 'youtube') {
      if (opened) toast('🎬 유튜브에서 「' + clip(query || '유튜브') + '」를 열었어요', 2600);
      else memoBarShow('youtube', body, query);
    } else {
      memoCopy(body, function (ok) {
        if (opened) toast(ok ? '제미나이에 붙여넣기 하실 수 있게 복사했어요' : '제미나이를 열었어요 · 복사는 안 됐어요', 3200);
        else memoBarShow('gemini', body, '', ok);
      });
    }
    return opened;
  }
  function memoAiToggle() {
    MEMO_AI.auto = !MEMO_AI.auto;
    try { localStorage.setItem(MEMO_AI_KEY, MEMO_AI.auto ? '1' : '0'); } catch (e) {}
    memoAiPaint();
    toast(MEMO_AI.auto
      ? 'AI 자동실행 켬 · 저장하는 메모를 모두 제미나이로 보내요'
      : 'AI 자동실행 끔 · 제미나이·유튜브라고 적은 메모만 실행해요', 2800);
  }
  function memoAiPaint() {
    var b = $('#aiAuto');
    if (!b) return;
    b.setAttribute('aria-pressed', MEMO_AI.auto ? 'true' : 'false');
    b.classList.toggle('on', MEMO_AI.auto);
  }

  /* ── 렌더: 상태 뱃지 / 티커 ─────────────────── */
  var ICON = {
    sigma: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.05" stroke-linecap="round" stroke-linejoin="round"><path d="M19.2 4.6H5.2L12.5 12l-7.3 7.4h14"/></svg>',
    brief: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15.6 4.6H18a2.2 2.2 0 0 1 2.2 2.2v12.6A2.2 2.2 0 0 1 18 21.6H6a2.2 2.2 0 0 1-2.2-2.2V6.8A2.2 2.2 0 0 1 6 4.6h2.4"/><rect x="7.6" y="2.4" width="8.8" height="4.4" rx="1.5"/><path d="M12 12.2h4.3M12 16.3h4.3"/><path d="M8.3 12.2h.01M8.3 16.3h.01"/></svg>',
    cal: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3.4" y="5.4" width="17.2" height="15.2" rx="4"/><path d="M3.4 10.2h17.2M8.2 3.4v3.8M15.8 3.4v3.8"/><path d="M8 14h2M8 17h5" stroke-width="1.8"/></svg>',
    heart: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7.5-4.6-7.5-9.4A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 7.5 3C19.5 15.4 12 20 12 20z"/></svg>'
  };

  /* 공개 페이지에 남기지 않을 항목 (2026-11-30 사용자 지시: 노출 위험) */
  var BLOCKED = ['autostock', 'toss자동매매', 'toss 자동매매'];
  function isBlocked(o) {
    if (!o) return false;
    var s = [o.name, o.url, o.desc, o.title, o.detail, o.summary, o.text, o.note].join(' ').toLowerCase();
    for (var i = 0; i < BLOCKED.length; i++) { if (s.indexOf(BLOCKED[i]) >= 0) return true; }
    return false;
  }
  /* 추적 목록에서 숨길 항목 (2026-11-30 사용자 지시: '일근 출근 버스 알림' 항목 삭제.
     매일 06:00 갱신본(data.json)에 다시 들어와도 표시되지 않게 제목으로 걸러냅니다) */
  var HIDDEN = ['출근 버스', '버스 알림'];
  function isHidden(t) {
    if (!t) return false;
    var s = [t.title, t.detail, t.when].join(' ').toLowerCase();
    for (var i = 0; i < HIDDEN.length; i++) { if (s.indexOf(HIDDEN[i]) >= 0) return true; }
    return false;
  }
  function trackedItems() {
    return (((data && data.insights) || {}).tracked || []).filter(function (t) { return !isBlocked(t) && !isHidden(t); });
  }
  function waitingItems() {
    return (((data && data.insights) || {}).waiting || []).filter(function (t) { return !isBlocked(t); });
  }

  function liveLabel() {
    return PREFS.live === '10s' ? '10초' : PREFS.live === '30s' ? '30초'
      : PREFS.live === '60s' ? '1분' : '수동';
  }

  /* ── 날씨 뱃지 (홈 4번째 칸) ─────────────────────
     2026-11-30 사용자 요청: "홈에 갱신주기의 하트 모양은 굳이 필요하지 않은거 같아. 다음 날씨로
     이동해서 날씨와 현재 시각을 알려주는게 어떨까? 아이콘도 날씨 모양으로, 이름도 날씨로"
     같은 날 추가 요청: "위치로 못알아내나?" →
       · 1순위 GPS(navigator.geolocation) 실제 좌표의 날씨. 여의도동·목동 반경 2km 안이면 그 동네,
         그 밖이면 BigDataCloud 역지오코딩으로 동네 이름(당산동 등)을 받아 '○○ 날씨'로 연결합니다.
       · 2순위(GPS 캐시 없음·실패) 근무 중이면 여의도동, 근무 외/비번이면 목동.
       · 위치 권한이 미결정이면 홈 자동 로드 때 묻지 않고, 날씨 뱃지를 눌렀을 때만 뒤에서 한 번 요청합니다.
     기온·날씨 상태는 Open-Meteo 실시간, 안 되면 data.json 06:00 갱신값.
     같은 날 "날씨 반응이 늦다" 지적 → 뱃지를 <a href>로 그리고, 누르는 순간 기다리지 않고
       최신 GPS 캐시(30분, localStorage pickleOffice.geoCache.v1) → 없으면 근무별 여의도동/목동으로
       바로(0ms) 엽니다. 위치는 앱 시작·화면 복귀·5분마다 권한이 허용된 기기에서만 조용히 갱신되고,
       권한이 아직 미결정이면 첫 탭에서 바로 폴백으로 보낸 뒤 뒤에서 한 번 묻습니다. */
  var WX_PLACE = {
    yeouido: { key: 'yeouido', name: '여의도', q: '여의도동 날씨', lat: 37.5219, lon: 126.9245 },
    mokdong: { key: 'mokdong', name: '목동', q: '목동 날씨', lat: 37.5265, lon: 126.8645 }
  };
  var WX_RADIUS_M = 2000;               // 여의도동·목동 동네로 볼 반경
  var WX_GPS_KEEP_MS = 30 * 60000;      // 화면 표시에 GPS를 쓰는 최대 나이
  var WX_GPS_CACHE_KEY = 'pickleOffice.geoCache.v1';   // 자동 위치 캐시(좌표·동네명·시각) — 앱을 다시 열어도 즉시 사용
  var WX_GPS_MAX_AGE_MS = 300000;       // geolocation maximumAge: 5분 캐시 허용(빠르고 배터리 부담 없음)
  var KST_OFFSET = 9 * 3600000;         // 기기 시간대와 무관하게 근무 시간은 KST 기준
  var WX = {
    lat: WX_PLACE.mokdong.lat, lon: WX_PLACE.mokdong.lon,
    temp: null, code: null, night: false, at: 0,
    name: WX_PLACE.mokdong.name, q: WX_PLACE.mokdong.q, key: '',
    src: 'shift', gps: wxCacheRead(), gpsLiveAt: 0, geoDenied: false, loadKey: ''
  };

  /* 자동 위치 캐시 — 백그라운드로 잡은 위치를 localStorage에 남겨, 다음에 앱을 열 때
     GPS를 기다리지 않고 바로 그 동네 날씨로 보냅니다. */
  function wxCacheRead() {
    try {
      var j = JSON.parse(localStorage.getItem(WX_GPS_CACHE_KEY) || 'null');
      if (j && j.lat != null && j.lon != null && j.at) {
        return { key: j.key || ('gps:' + j.lat.toFixed(3) + ',' + j.lon.toFixed(3)),
          name: j.name || '현위치', q: j.q || '', lat: j.lat, lon: j.lon, src: 'gps', at: j.at, cache: true };
      }
    } catch (e) {}
    return null;
  }
  function wxCacheWrite(p) {
    try {
      localStorage.setItem(WX_GPS_CACHE_KEY, JSON.stringify({
        key: p.key, name: p.name, q: p.q, lat: p.lat, lon: p.lon, at: p.at || Date.now()
      }));
    } catch (e) {}
  }

  function kstStamp(t) { return t == null ? Date.now() : (t instanceof Date ? t.getTime() : t); }
  function kstIso(t) {
    var d = new Date(kstStamp(t) + KST_OFFSET);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function kstMinutes(t) {
    var d = new Date(kstStamp(t) + KST_OFFSET);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }
  function kstClock() {
    var d = new Date(Date.now() + KST_OFFSET);
    return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  }

  /* 근무 시간 창 (KST) — 일근 07:30~18:30 · 조근 06:00~15:30 · 야근 15:30~익일 01:00,
     비번·휴가·근무 시간 외는 여의도가 아닙니다. */
  var DUTY_WINDOW = {
    '일근': [450, 1110], '일근대근': [450, 1110],
    '조근': [360, 930], '조근대근': [360, 930],
    '야근': [930, 1440], '야근대근': [930, 1440]
  };
  function isOnDutyNow(at) {
    if (!data || !data.shifts) return false;
    var t = kstStamp(at);
    // 자정~01:00은 전날 야근이 이어지는 시간 (전날이 야근일 때만 여의도)
    if (kstMinutes(t) < 60 && /^야근/.test(shiftOf(kstIso(t - 86400000)))) return true;
    var w = DUTY_WINDOW[shiftOf(kstIso(t))];
    if (!w) return false;
    var m = kstMinutes(t);
    return m >= w[0] && m <= w[1];
  }

  function wxGeoReady() { return !!(navigator.geolocation && navigator.geolocation.getCurrentPosition); }
  function metersBetween(lat1, lon1, lat2, lon2) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function wxShortName(s) {         // '서울특별시'→'서울', '연산5동'은 그대로
    var v = String(s || '').trim();
    if (!v) return '';
    v = v.split(/\s+/).pop();
    v = v.replace(/(특별자치시|특별자치도|특별시|광역시|자치구)$/, '');
    return v;
  }
  function wxShiftPlace() { return isOnDutyNow() ? WX_PLACE.yeouido : WX_PLACE.mokdong; }
  function wxPlaceNow() {
    if (WX.gps && Date.now() - WX.gps.at < WX_GPS_KEEP_MS) return WX.gps;
    var p = wxShiftPlace();
    return { key: p.key, name: p.name, q: p.q, lat: p.lat, lon: p.lon, src: 'shift' };
  }
  function wxSync(load) {           // 동네가 바뀌면(근무 경계·GPS) 그 좌표로 기온을 다시 받습니다
    var p = wxPlaceNow();
    if (p.key !== WX.key) {
      WX.key = p.key; WX.name = p.name; WX.q = p.q;
      WX.lat = p.lat; WX.lon = p.lon; WX.src = p.src;
      WX.temp = null; WX.code = null; WX.at = 0;
      if (load !== false) fetchWeather().catch(function () { paintWeatherBadge(); });
    }
    return WX;
  }
  function wxUrl(p) {
    return 'https://m.search.daum.net/search?w=tot&q=' + encodeURIComponent((p && p.q) || WX.q || '날씨');
  }
  function geoToPlace(lat, lon) {   // GPS 좌표 → 동네 이름 + 다음 날씨 검색어
    var key = 'gps:' + lat.toFixed(3) + ',' + lon.toFixed(3);
    var at = Date.now();
    var y = WX_PLACE.yeouido, m = WX_PLACE.mokdong;
    if (metersBetween(lat, lon, y.lat, y.lon) <= WX_RADIUS_M) {
      return Promise.resolve({ key: key, name: y.name, q: y.q, lat: lat, lon: lon, src: 'gps', at: at });
    }
    if (metersBetween(lat, lon, m.lat, m.lon) <= WX_RADIUS_M) {
      return Promise.resolve({ key: key, name: m.name, q: m.q, lat: lat, lon: lon, src: 'gps', at: at });
    }
    var url = 'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' + lat.toFixed(6) +
      '&longitude=' + lon.toFixed(6) + '&localityLanguage=ko';
    return withTimeout(fetch(url, { cache: 'no-store' }), 3000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        var dong = wxShortName((j && (j.locality || j.city || j.principalSubdivision)) || '');
        return {
          key: key, name: dong || '현위치', lat: lat, lon: lon, src: 'gps', at: at,
          q: dong ? dong + ' 날씨' : wxShiftPlace().q
        };
      })
      .catch(function () {
        return { key: key, name: '현위치', q: wxShiftPlace().q, lat: lat, lon: lon, src: 'gps', at: at };
      });
  }
  function geoLocate(ms) {          // 한 번만 위치를 받아옵니다 (ms 제한, 실패해도 null)
    return new Promise(function (resolve) {
      var done = false, timer = null;
      function finish(v) { if (done) return; done = true; clearTimeout(timer); resolve(v); }
      timer = setTimeout(function () { finish({ place: null, denied: false }); }, ms + 300);
      if (!wxGeoReady()) { finish({ place: null, denied: false }); return; }
      try {
        navigator.geolocation.getCurrentPosition(function (pos) {
          var c = pos && pos.coords;
          if (!c || c.latitude == null) { finish({ place: null, denied: false }); return; }
          geoToPlace(c.latitude, c.longitude).then(function (pl) { finish({ place: pl, denied: false }); },
            function () { finish({ place: null, denied: false }); });
        }, function (err) {
          finish({ place: null, denied: !!(err && err.code === 1) });
        }, { enableHighAccuracy: false, timeout: ms, maximumAge: WX_GPS_MAX_AGE_MS });
      } catch (e) { finish({ place: null, denied: false }); }
    });
  }
  function geoPermissionState() {
    return new Promise(function (resolve) {
      try {
        if (!navigator.permissions || !navigator.permissions.query) { resolve('unknown'); return; }
        navigator.permissions.query({ name: 'geolocation' })
          .then(function (st) { resolve((st && st.state) || 'unknown'); }, function () { resolve('unknown'); });
      } catch (e) { resolve('unknown'); }
    });
  }
  function gpsUpdate(ms) {          // 실제 위치 → 캐시·뱃지 글자·링크 주소까지 한 번에 갱신
    return geoLocate(ms || 4000).then(function (r) {
      if (r.denied) { WX.geoDenied = true; return null; }
      if (!r.place) return null;
      WX.gps = r.place;
      WX.gpsLiveAt = Date.now();          // 이번에 실제로 잡은 시각 (캐시로 불러온 위치는 이 값이 0이라 바로 다시 잡습니다)
      wxCacheWrite(r.place);
      wxSync(true);
      paintWeatherBadge();
      return r.place;
    });
  }
  function gpsRefreshQuiet(opts) {  // 이미 허용된 기기에서만 조용히 갱신 (권한 창을 띄우지 않음)
    var ask = !!(opts && opts.ask); // true면 권한이 아직 미결정일 때 한 번만 물어봅니다(뱃지를 누른 직후)
    if (!wxGeoReady() || WX.geoDenied) return Promise.resolve(null);
    if (!ask && WX.gpsLiveAt && Date.now() - WX.gpsLiveAt < 4 * 60000) return Promise.resolve(WX.gps);
    return geoPermissionState().then(function (st) {
      if (st === 'denied') { WX.geoDenied = true; return null; }
      if (st === 'granted' || ask) return gpsUpdate(4000);
      return null;
    });
  }

  function wxShort(code) {
    if (code == null) return '';
    if (code === 0) return '맑음';
    if (code === 1) return '맑음';
    if (code === 2) return '구름';
    if (code === 3) return '흐림';
    if (code === 45 || code === 48) return '안개';
    if (code >= 51 && code <= 57) return '이슬비';
    if (code >= 61 && code <= 67) return '비';
    if (code >= 71 && code <= 77) return '눈';
    if (code >= 80 && code <= 82) return '소나기';
    if (code >= 85 && code <= 86) return '눈';
    if (code >= 95) return '뇌우';
    return '흐림';
  }
  function wxKind() {                 // 아이콘 종류: clear·partly·cloud·rain·snow·storm·fog
    var c = WX.code;
    if (c == null) {
      var sky = String(((data && data.weather) || {}).sky || '');
      if (/눈/.test(sky)) return 'snow';
      if (/비|소나기/.test(sky)) return 'rain';
      if (/맑/.test(sky)) return 'clear';
      if (/구름/.test(sky)) return 'partly';
      return 'cloud';
    }
    if (c === 0 || c === 1) return 'clear';
    if (c === 2) return 'partly';
    if (c === 45 || c === 48) return 'fog';
    if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return 'rain';
    if (c >= 71 && c <= 86) return 'snow';
    if (c >= 95) return 'storm';
    return 'cloud';
  }
  function wxIconHtml() {
    var s = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">';
    var k = wxKind();
    if (k === 'clear') {
      if (WX.night) return s + '<path d="M20.4 14.6A8.6 8.6 0 0 1 9.4 3.6a8.8 8.8 0 1 0 11 11z"/></svg>';
      return s + '<circle cx="12" cy="12" r="4.1"/><path d="M12 2.8v2.3M12 18.9v2.3M2.8 12h2.3M18.9 12h2.3M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6"/></svg>';
    }
    if (k === 'partly') {
      return s + '<circle cx="8.4" cy="8.8" r="2.9"/><path d="M8.4 3.6v1.5M3.2 8.8h1.5M4.7 5.1l1.1 1.1M12.1 5.1l-1.1 1.1"/><path d="M9.4 19.4h8.1a3.1 3.1 0 0 0 .3-6.2 4.3 4.3 0 0 0-8.2-.9 3.5 3.5 0 0 0-.2 7.1z"/></svg>';
    }
    if (k === 'rain') {
      return s + '<path d="M7.3 14.6h9.4a3.2 3.2 0 0 0 .3-6.4 4.5 4.5 0 0 0-8.5-.9 3.6 3.6 0 0 0-1.2 7.3z"/><path d="M8.6 17.6l-.7 2.2M12 17.6l-.7 2.2M15.4 17.6l-.7 2.2"/></svg>';
    }
    if (k === 'snow') {
      return s + '<path d="M7.3 14.2h9.4a3.2 3.2 0 0 0 .3-6.4 4.5 4.5 0 0 0-8.5-.9 3.6 3.6 0 0 0-1.2 7.3z"/><path d="M8.8 17.1v2.4M7.8 17.7l2 1.2M9.8 17.7l-2 1.2M15.2 17.1v2.4M14.2 17.7l2 1.2M16.2 17.7l-2 1.2"/></svg>';
    }
    if (k === 'storm') {
      return s + '<path d="M7.3 14.2h9.4a3.2 3.2 0 0 0 .3-6.4 4.5 4.5 0 0 0-8.5-.9 3.6 3.6 0 0 0-1.2 7.3z"/><path d="M12.6 16.4l-2.1 3h2.6l-1 2.6"/></svg>';
    }
    if (k === 'fog') {
      return s + '<path d="M7.6 12.6h8.8a3.1 3.1 0 0 0 .3-6.2 4.4 4.4 0 0 0-8.3-.9 3.5 3.5 0 0 0-.8 7.1z"/><path d="M5 16h14M7 19.4h10"/></svg>';
    }
    return s + '<path d="M7.3 17h9.4a3.5 3.5 0 0 0 .3-6.9 4.8 4.8 0 0 0-9.1-1A3.9 3.9 0 0 0 7.3 17z"/></svg>';
  }
  function wxTemp() {
    if (WX.temp != null) return WX.temp;
    var m = /(-?\d+(?:\.\d+)?)/.exec(String(((data && data.weather) || {}).now || ''));
    return m ? Math.round(parseFloat(m[1])) : null;
  }
  function wxBadgeText() {
    var t = wxTemp();
    return esc(WX.name + ' ' + (t != null ? t + '°' : '—') + ' · ' + kstClock());
  }
  function wxTip() {
    var t = wxTemp(), s = WX.code != null ? wxShort(WX.code) : String(((data && data.weather) || {}).sky || '');
    return WX.name + ' 날씨' + (s ? ' · ' + s : '') + (t != null ? ' ' + t + '°' : '') +
      (WX.src === 'gps' ? ' (현재 위치)' : '');
  }
  function paintWeatherBadge() {
    var el = null;
    try { wxSync(); } catch (e) {}
    el = $('#status .st-wx');
    if (!el) return;
    var ic = el.querySelector('.ic'), sb = el.querySelector('small');
    if (ic) ic.innerHTML = wxIconHtml();
    if (sb) sb.innerHTML = wxBadgeText();
    try { el.setAttribute('title', wxTip()); } catch (e) {}
    if (el.tagName === 'A') { try { el.setAttribute('href', wxUrl(wxInstantPlace())); } catch (e) {} }
  }
  function wxOpen(url) {
    try { window.open(url, '_blank', 'noopener'); }
    catch (e) { location.href = url; }
  }
  /* 뱃지를 누를 때 쓸 동네 — 최신 GPS 캐시(30분 이내) → 없으면 근무별 여의도동/목동.
     위치를 기다리지 않으므로 탭한 순간 바로 다음 날씨 주소가 정해집니다. */
  function wxInstantPlace() {
    var g = WX.gps || wxCacheRead();
    if (g && Date.now() - (g.at || 0) < WX_GPS_KEEP_MS) return g;
    var p = wxShiftPlace();
    return { key: p.key, name: p.name, q: p.q, lat: p.lat, lon: p.lon, src: 'shift' };
  }
  function openWeather() {
    wxSync(false);
    wxOpen(wxUrl(wxInstantPlace()));    // 기다리지 않고 즉시(0ms) 이동
    gpsRefreshQuiet({ ask: true });     // 열린 뒤 뒤에서 위치를 새로 잡아 캐시·다음 링크에 반영
  }
  function fetchWeather() {
    var key = WX.key, lat = WX.lat, lon = WX.lon;
    if (WX.loadKey === key) return Promise.resolve(WX.temp);
    WX.loadKey = key;
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
      '&current=temperature_2m,weather_code,is_day&timezone=Asia%2FSeoul&_=' + Date.now();
    return withTimeout(fetch(url, { cache: 'no-store' }), 7000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        var c = j && j.current;
        if (!c || c.temperature_2m == null) throw new Error('no current');
        if (WX.key === key) {
          WX.temp = Math.round(c.temperature_2m);
          WX.code = (c.weather_code == null ? null : c.weather_code);
          WX.night = c.is_day === 0;
          WX.at = Date.now();
          paintWeatherBadge();
        }
        return WX.temp;
      })
      .then(function (v) { if (WX.loadKey === key) WX.loadKey = ''; return v; },
        function (e) { if (WX.loadKey === key) WX.loadKey = ''; throw e; });
  }

  /* ── 홈 '종합' 뱃지: 낮에는 코스피, 미장 개장 뒤에는 나스닥 ───────────
     2026-11-30 사용자 요청: "종합에서 낮시간대는 코스피, 밤시간대 미장 개장하면 나스닥으로
     자동으로 바꿔줘" — 뉴욕 정규장(09:30~16:00 ET)이 열린 때부터 다음날 한국 아침 08:00까지
     나스닥 종합, 그 밖에는 코스피. 서머타임은 Intl(뉴욕 시간대)로 자동 반영합니다. */
  function etParts(t) {
    var d = new Date(kstStamp(t));
    try {
      var o = {};
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
      var wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday);
      if (wd >= 0) return { wd: wd, min: ((+o.hour) % 24) * 60 + (+o.minute) };
    } catch (e) {}
    var s = new Date(d.getTime() - 5 * 3600000);   // 시간대를 못 쓰는 기기: 표준시(UTC-5) 가정
    return { wd: s.getUTCDay(), min: s.getUTCHours() * 60 + s.getUTCMinutes() };
  }
  function marketModeNow(at) {
    var t = kstStamp(at);
    var et = etParts(t);
    var weekday = et.wd >= 1 && et.wd <= 5;
    if (weekday && et.min >= 570 && et.min < 960) return 'nasdaq';   // 09:30~16:00 ET 개장 중
    if (weekday && kstMinutes(t) < 480) return 'nasdaq';             // 마감 후 ~ 한국 아침 08:00
    return 'kospi';
  }

  function renderStatus() {
    var st = data.status;
    wxSync();                            // 날씨 뱃지 동네(근무 중 여의도/그 외 목동, GPS) 먼저 반영
    var todayShift = shiftOf(iso(new Date()));
    var groups = (data.market && data.market.groups) || [];
    /* 2026-12-08: data.json 그룹 제목에 날짜가 붙어('국내 증시 12/7(월) 장 마감…') 정확 일치가
       빗나가 종합 뱃지가 '시황'으로만 뜨던 것을 앞부분 일치로 고침 */
    function rowOf(title, name) {
      var g = groups.filter(function (x) { return String(x.title || '').indexOf(title) === 0; })[0];
      return g ? (g.rows || []).filter(function (r) { return String(r.name || '').indexOf(name) === 0; })[0] : null;
    }
    var kospi = rowOf('국내 증시', '코스피');
    var nasdaq = rowOf('미국 증시', '나스닥 종합');
    var useNq = marketModeNow() === 'nasdaq' && nasdaq && (nasdaq.value || nasdaq.v);
    var mrow = useNq ? nasdaq : kospi;
    var mname = useNq ? '나스닥' : '코스피';
    var mval = mrow ? (mrow.value || mrow.v || '') : '';
    /* 2026-12-03: 4칸이 되면서 지수 이름 없이 등락률만 보여 줍니다(값은 바로 아래 티커에 있음).
       칸이 넓은 폰에서는 '나스닥 ▲1.31%'처럼 이름을 넣어도 좋지만, 좁은 화면에서 잘리지 않게 등락률 중심으로. */
    var mkSub = mrow
      ? (window.innerWidth >= 400 ? esc(mname) + ' ' : '') + '<span class="' + pctClass(mrow.pct) + '">' + pctText(mrow.pct) + '</span>'
      : '시황';
    var cells = [
      { ic: ICON.sigma, tone: 'ic-green', main: '종합', sub: mkSub, act: 'market', cls: 'st-kospi' },
      { ic: ICON.cal, tone: 'ic-blue', main: '근무', sub: shiftPlusHtml(todayShift), act: 'shift', cls: 'st-shift' },
      { ic: wxIconHtml(), tone: 'ic-purple', main: '날씨', sub: wxBadgeText(), act: 'weather', cls: 'st-wx', tip: wxTip(),
        href: wxUrl(wxInstantPlace()) },   // <a href>로 미리 세팅 → 누르는 순간 기다릴 것 없이 바로 열림
      /* 2026-12-03 사용자 요청(#26967): 브리핑 뱃지 복원 — 종합·근무·날씨·브리핑 4열 */
      { ic: ICON.brief, tone: 'ic-sand', main: '브리핑', sub: '6시 정리', act: 'brief', cls: 'st-brief',
        tip: '아침 6시 브리핑 전체 정리 + 실시간 주요뉴스' }
    ];
    $('#status').innerHTML = cells.map(function (c) {
      var tag = c.href ? 'a' : 'div';
      var attrs = ' class="st' + (c.cls ? ' ' + c.cls : '') + (c.act ? '' : ' static') + '"' +
        (c.href ? ' href="' + esc(c.href) + '" target="_blank" rel="noopener"' : '') +
        (c.act ? (c.href ? ' data-st="' + c.act + '" aria-label="' + esc(c.main) + '"'
          : ' role="button" tabindex="0" data-st="' + c.act + '" aria-label="' + esc(c.main) + '"') : '') +
        (c.tip ? ' title="' + esc(c.tip) + '"' : '');
      return '<' + tag + attrs + '>' +
        '<span class="ic ' + c.tone + '">' + c.ic + '</span><b>' + esc(c.main) + '</b><small>' + c.sub + '</small></' + tag + '>';
    }).join('');
    nwMount($('#newsBar .nb-body'));      // 속보·주요뉴스 미터기는 같은 노드를 옮겨 애니메이션이 끊기지 않게
  }

  /* ── 홈 지수 티커: 코스피 · S&P 500 · 나스닥 · 비트코인 4종 상시 노출 ──────
     2026-12-08 사용자 지시: "나스닥 비트코인만 보이네. 코스피 S&P500 넣어줘"
     → 낮/밤에 따라 칸을 갈아 끼우거나 숨기지 않고 네 지수를 2×2로 늘 함께 보여 준다.
        (이전에는 '국내 증시'·'나스닥' 같은 그룹 제목을 정확히 찾다가, data.json 쪽 제목에
         날짜가 붙으면서 코스피가 조용히 빠져 2칸만 그려졌다. 이제 이름은 느슨하게 찾는다.)
     각 칸: 이름 · 등락률(▲/▼) · 지수 값 · 장 상태 배지 — 배지는 tickerState 그대로
        (코스피 KST 09:00~15:30, S&P 500·나스닥 ET 09:30~16:00, 비트코인 상시 실시간).
     칸을 누르면 kr.investing.com 두 직통 페이지가 새 탭으로 열린다(invUrl). */
  var TICKER_SPEC = [
    { label: '코스피',   kind: 'kr',  live: 'KOSPI', t: 'idx',  inv: '코스피',   names: ['코스피', 'KOSPI'] },
    { label: 'S&P 500', kind: 'us',  live: '^GSPC', t: 'idx',  inv: 'S&P 500', names: ['S&P 500', 'S&P500', 'US 500'] },
    { label: '나스닥',   kind: 'us',  live: '^IXIC', t: 'idx',  inv: '나스닥',   names: ['나스닥 종합', '나스닥', 'NASDAQ'] },
    { label: '비트코인', kind: 'btc', live: 'BTC',   t: 'usd0', inv: '비트코인', names: ['비트코인 (BTC)', '비트코인', 'BTC'] }
  ];

  /* 지수 이름으로 data.market 안의 행을 찾는다 (homeRows · brief · groups 어디에 있든).
     처음엔 공백·대소문자를 지운 정확 일치, 없으면 앞부분 일치 → '나스닥'이 '나스닥 100'을
     잘못 집지 않으면서, 제목에 날짜가 붙은 그룹('국내 증시 12/7(월) 장 마감…')도 걸린다. */
  function marketRowByNames(names) {
    var m = (data && data.market) || {};
    var pools = [];
    if (m.brief) { pools.push(m.brief.highlights || []); pools.push(m.brief.rest || []); }
    pools.push(m.homeRows || []);
    (m.groups || []).forEach(function (g) { pools.push(g.rows || []); });
    function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, '').toUpperCase(); }
    var wants = (names || []).map(norm);
    var mode, w, p, rows, r, nm;
    for (mode = 0; mode < 2; mode++) {
      for (w = 0; w < wants.length; w++) {
        for (p = 0; p < pools.length; p++) {
          rows = pools[p];
          for (r = 0; r < rows.length; r++) {
            nm = norm(rows[r] && (rows[r].k || rows[r].name));
            if (!nm) continue;
            if (mode === 0 ? nm === wants[w] : nm.indexOf(wants[w]) === 0) return rows[r];
          }
        }
      }
    }
    return null;
  }

  /* 한 칸의 등락률·값 — data.json(이미 applyLive가 실시간으로 덮어쓴 상태) 우선,
     행이 아예 없으면 LIVE(야후·네이버·코인게코)에서 직접 채운다. */
  function tickerQuote(s) {
    var row = marketRowByNames(s.names);
    var pct = row && row.pct != null && isFinite(row.pct) ? Number(row.pct) : null;
    var val = row ? (row.value != null ? row.value : row.v) : null;
    var q = s.live && LIVE ? LIVE[s.live] : null;
    if (q && q.px != null) {
      if (pct == null && q.chg != null && isFinite(q.chg)) pct = Math.round(q.chg * 100) / 100;
      if (val == null || val === '') val = fmtLive(q.px, s.t);
    }
    return { pct: pct, val: val == null ? '' : String(val) };
  }

  function renderTicker() {
    var cells = TICKER_SPEC.map(function (s) {
      var q = tickerQuote(s);
      var ss = tickerSession(s.kind);
      var href = invUrl(s.inv);
      return '<a class="tk" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer"' +
        ' title="' + esc(s.label + ' — 인베스팅닷컴에서 보기') + '"' +
        ' aria-label="' + esc(s.label + ' ' + (q.pct == null ? '' : pctText(q.pct)) + ' · 인베스팅닷컴') + '">' +
        '<span class="tk-hd"><span class="tk-nm">' + esc(s.label) + '</span>' +
          '<em class="tk-st tk-' + ss.key + '"><i class="tk-dot"></i>' + ss.label + '</em></span>' +
        '<b class="' + pctClass(q.pct) + '">' + pctText(q.pct) + '</b>' +
        '<u class="tk-v">' + (q.val ? esc(q.val) : '—') + '</u>' +
      '</a>';
    }).join('');
    $('#ticker').innerHTML =
      '<div class="tk-bar"><span class="tk-cap">주요 지수</span>' +
        '<button class="tk-more" type="button" data-go="market">시황 전체 ›</button></div>' + cells;
  }

  /* ── 지수 아래 장 상태 표기 (2026-12-03 사용자 지시) ─────────────
     "지수 아래 코스피는 장전 / 나스닥은 장마감 / 비트코인은 실시간 이렇게 표기.
      장 개시하면 장중으로 변경. 장중일 때 점멸 효과"
       · 코스피(Asia/Seoul) : 평일 09:00~15:30 장중 · 00:00~08:59 장전 · 그 밖·주말 장마감
       · 나스닥(America/New_York): 평일 09:30~16:00 장중 · 04:00~09:29 장전(프리마켓) · 그 밖·주말 장마감
       · 비트코인 : 24시간 거래라 항상 실시간
     서머타임은 Intl 시간대 계산이라 자동 반영되고, 네이버 장 상태(LIVE_KR)가 있으면 휴장·조기마감을 따른다. */
  function tickerState(kind, t, liveSt, liveSeen) {
    if (kind === 'btc') return { key: 'live', label: '실시간' };
    if (!t || t.wd === 0 || t.wd === 6) return { key: 'closed', label: '장마감' };
    var m = t.mins;
    var isOpen = kind === 'kr' ? (m >= 540 && m <= 930) : (m >= 570 && m < 960);
    var isPre = kind === 'kr' ? (m < 540) : (m >= 240 && m < 570);
    /* 2026-12-08 수정: 네이버 장 상태(LIVE_KR)는 한국장 상태다. 미국 칸에 그대로 쓰면
       한국장이 열린 낮에 미국(S&P·나스닥)까지 '장중'으로 잘못 뜬다(실제 19시 ET 애프터마켓).
       그래서 LIVE_KR은 kind === 'kr'에만 반영한다. */
    var st = kind === 'kr' ? String(liveSt || '').toUpperCase() : '';
    var seenFresh = kind === 'kr' && liveSeen && (Date.now() - liveSeen) < 15 * 60000;   // 15분 안에 받은 장 상태만 믿는다
    if (seenFresh && st === 'OPEN') return { key: 'open', label: '장중' };
    if (seenFresh && st === 'CLOSE' && isOpen) return { key: 'closed', label: '장마감' };  // 휴장일·조기마감
    if (isOpen) return { key: 'open', label: '장중' };
    if (isPre) return { key: 'pre', label: '장전' };
    if (kind === 'us' && m >= 960 && m < 1200) return { key: 'after', label: '애프터마켓' };
    return { key: 'closed', label: '장마감' };
  }
  function tickerSession(kind) {
    var t = kind === 'btc' ? null : tzParts(kind === 'kr' ? 'Asia/Seoul' : 'America/New_York');
    return tickerState(kind, t, LIVE_KR.status, LIVE_KR.seen);
  }

  /* ── 장 상태 (KST 기준 자동 계산) ───────────── */
  function tzParts(tz) {
    var o = {};
    try {
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(new Date()).forEach(function (p) { o[p.type] = p.value; });
    } catch (e) { return null; }
    var wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday);
    var h = parseInt(o.hour, 10) % 24, m = parseInt(o.minute, 10);
    if (isNaN(h) || isNaN(m)) return null;
    return { wd: wd, mins: h * 60 + m };
  }
  function krSession() {
    var t = tzParts('Asia/Seoul');
    var clock;
    if (!t || t.wd === 0 || t.wd === 6) {
      clock = { key: 'closed', label: '장마감' };
    } else {
      var m = t.mins;
      if (m >= 480 && m < 540) clock = { key: 'pre', label: '장전' };
      else if (m >= 540 && m < 930) clock = { key: 'open', label: '장중' };
      else if (m >= 930 && m < 1200) clock = { key: 'after', label: '애프터마켓' };
      else clock = { key: 'closed', label: '장마감' };
    }
    // 네이버 장 상태가 있으면 공휴일까지 반영 (15분 안에 받은 값만 믿는다 — 어제 'OPEN'이 남아 휴장일에 장중으로 보이지 않게)
    var st = String(LIVE_KR.status || '').toUpperCase();
    var fresh = LIVE_KR.seen && (Date.now() - LIVE_KR.seen) < 15 * 60000;
    if (fresh && st === 'OPEN') return { key: 'open', label: '장중' };
    if (fresh && st === 'CLOSE' && clock.key === 'open') return { key: 'closed', label: '장마감' };
    return clock;
  }
  function usSession() {
    var t = tzParts('America/New_York');
    if (!t || t.wd === 0 || t.wd === 6) return { key: 'closed', label: '장마감' };
    var m = t.mins;
    if (m >= 240 && m < 570) return { key: 'pre', label: '프리마켓' };
    if (m >= 570 && m < 960) return { key: 'open', label: '장중' };
    if (m >= 960 && m < 1200) return { key: 'after', label: '애프터마켓' };
    return { key: 'closed', label: '장마감' };
  }
  /* ── 시황 라벨·시각 문구 (2026-12-08) ─────────────────────────────
     사용자 지적: "오늘 화요일인데 실시간 업데이트가 안 되고 월요일 장마감이라고 나온다".
     값은 살아나도 data.json에 박힌 '12/7(월) 장 마감' 라벨·asOf가 그대로 남아 있었음.
     표시 문구는 저장값이 아니라 지금 시각의 장 상태로 만든다. */
  var WD_KO = ['일', '월', '화', '수', '목', '금', '토'];
  function kstNow() {
    var o = {};
    try {
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', weekday: 'short',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(new Date()).forEach(function (p) { o[p.type] = p.value; });
    } catch (e) { return { md: '', hm: '' }; }
    var h = parseInt(o.hour, 10) % 24;
    return {
      md: parseInt(o.month, 10) + '/' + parseInt(o.day, 10) + '(' + (WD_KO[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday)] || '') + ')',
      hm: (h < 10 ? '0' : '') + h + ':' + o.minute
    };
  }
  function krStateText(s) {          // 코스피 표기: 장전 / 장중 / 시간외 / 정규장 마감
    s = s || krSession();
    return s.key === 'open' ? '장중' : s.key === 'pre' ? '장전' : s.key === 'after' ? '시간외' : '정규장 마감';
  }
  function usStateText(s) {          // 미국 표기: 프리마켓 / 장중 / 애프터마켓 / 장마감
    s = s || usSession();
    return s.key === 'open' ? '장중' : s.key === 'pre' ? '프리마켓' : s.key === 'after' ? '애프터마켓' : '장마감';
  }
  function marketAsOfText() {
    var n = kstNow();
    return n.md + ' ' + n.hm + ' · 코스피 ' + krStateText() + ' · 미국 ' + usStateText() +
      (marketLiveFresh() ? ' · 실시간 반영' : ' · 아침 06:00 브리핑 값');
  }
  function marketLiveFresh() {        // 10분 안에 실시간 시세가 반영됐는가
    return !!(data && data.marketLive && data.marketLive.at && (Date.now() - data.marketLive.at) < 10 * 60000);
  }
  /* 그룹 제목의 '12/7(월) 장 마감' 같은 정적 문구를 지금 장 상태로 바꾼다 */
  function marketGroupTitle(t) {
    var s = String(t || '');
    var fresh = marketLiveFresh();
    if (/^국내\s*증시/.test(s)) return '국내 증시 · ' + krStateText() + ' (한국거래소)';
    if (/^국내\s*주요\s*종목/.test(s)) return '국내 주요 종목 · ' + krStateText();
    if (/^미국\s*증시/.test(s)) {        // 현물 지수는 정규장 종가까지만 움직인다 — 시간외는 '지수 선물' 줄이 보여 준다
      return '미국 증시 · ' + (usSession().key === 'open' ? '장중' : '정규장 마감');
    }
    if (/^미국\s*주요\s*종목/.test(s)) return '미국 주요 종목 · ' + usStateText();
    if (/^인기\s*종목/.test(s)) return '인기 종목 · ' + usStateText();
    /* 원자재·가상자산·금리는 실시간 값이 들어오면 제목에 박힌 정산 날짜를 지운다 */
    if (fresh && /^원자재/.test(s)) return '원자재 · 실시간 (COMEX·ICE)';
    if (fresh && /^가상자산/.test(s)) return '가상자산 · 24시간 실시간';
    if (fresh && /^금리/.test(s)) return '금리 · 환율 · 실시간';
    return s;
  }
  function marketHeroLabel() {
    var n = kstNow();
    return marketLiveFresh() ? '실시간 ' + krStateText() : n.md + ' ' + krStateText();
  }
  function sessionBadges() {
    var kr = krSession(), us = usSession();
    var now = new Date().toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' });
    return '<div class="sess">' +
      '<span class="sess-b ' + kr.key + '">🇰🇷 ' + kr.label + '</span>' +
      '<span class="sess-b ' + us.key + '">🇺🇸 ' + us.label + '</span>' +
      '<span class="sess-t">' + now + ' KST</span>' +
      '</div>';
  }
  function renderSession() {
    var box = $('#marketSession');
    if (box) box.innerHTML = sessionBadges();
    var bx2 = $('#briefSession');
    if (bx2) bx2.innerHTML = sessionBadges();
  }

  /* ── 실시간 시세 ─────────────────────────────────────────
     asset-monitor(jongringer/asset-monitor)에서 검증한 소스와 CORS 프록시 체인을 그대로 쓴다.
       · 지수·금·원유·환율·미국채  : Yahoo Finance spark (프록시 경유)
       · 코스피·코스닥·삼성전자·SK하이닉스 : 네이버 증권 polling (프록시 경유, 7초 갱신)
       · 비트코인·이더리움 : OKX·Binance 거래소 체결가 (CORS 허용, 직접) → CoinGecko → CoinPaprika
     프록시를 모두 못 쓰면 조용히 data.json 값을 그대로 둔다(화면은 절대 비지 않는다). */
  var LIVE = {};          // sym -> {px, chg}
  var LIVE_KR = {};       // 네이버 장 상태
  var LIVE_BASE_ASOF = null;

  function getText(url, ms) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, ms || 6000);
    return fetch(url, { signal: ctl.signal, cache: 'no-store', mode: 'cors', credentials: 'omit' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (t) { clearTimeout(timer); return t; }, function (e) { clearTimeout(timer); throw e; });
  }
  function jsonLoose(txt) {           // 프록시가 앞뒤에 안내문을 붙여도 JSON만 뽑는다
    if (!txt) throw new Error('empty');
    var i = txt.indexOf('{'), j = txt.lastIndexOf('}');
    if (i < 0 || j < i) throw new Error('not json');
    return JSON.parse(txt.slice(i, j + 1));
  }
  /* 2026-12-08 실측: allorigins·codetabs·cors.lol은 지금 죽었거나 CORS를 거부하고 r.jina.ai만 살아 있다.
     r.jina.ai를 두 번째에 두어 먼저 붙게 하고, 기본 제한 시간을 10초로 늘렸다(처음 호출은 2~9초). */
  var PX_ROUTES = [
    function (u) { return u; },
    function (u) { return 'https://r.jina.ai/' + u; },
    function (u) { return 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u); },
    function (u) { return 'https://api.codetabs.com/v1/proxy/?quest=' + encodeURIComponent(u); },
    function (u) { return 'https://api.cors.lol/?url=' + encodeURIComponent(u); }
  ];
  /* 1차(직접·r.jina.ai)를 동시에 던지고, 둘 다 실패했을 때만 나머지 프록시를 시도한다.
     매번 5개를 다 던지면 폰 데이터만 축내고 죽은 프록시 응답만 쌓인다. */
  function proxyGet(target, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      function wave(list, timeout, next) {
        var fails = 0;
        if (!list.length) { if (next) next(); else reject(new Error('all routes failed')); return; }
        list.forEach(function (f) {
          getText(f(target), timeout).then(jsonLoose).then(function (d) {
            if (done) return;
            done = true; resolve(d);
          }).catch(function () {
            if (!done && ++fails === list.length && next) next();
          });
        });
      }
      wave(PX_ROUTES.slice(0, 2), ms || 10000, function () {
        /* 2026-12-11 수정: 마지막 단계가 모두 실패하면 반드시 reject.
           예전엔 next가 null이라 프로미스가 영영 끝나지 않아, Yahoo 프록시가 다 죽은 날에는
           Promise.all(fetchLiveQuotes)이 안 끝나 코인·금까지 한 번도 화면에 반영되지 않았다(실측: r.jina.ai 401). */
        wave(PX_ROUTES.slice(2), 6000, function () { reject(new Error('all routes failed')); });
      });
    });
  }
  function num(s) {
    var v = parseFloat(String(s == null ? '' : s).replace(/,/g, ''));
    return isFinite(v) ? v : null;
  }

  /* 1) Yahoo spark — 지수·원자재·환율·미국채 (+ 2026-12-03 인베스팅닷컴 인기 종목의 선물·미국 종목·은·천연가스·엔)
     Yahoo spark는 한 번에 20심볼까지만 받는다(24심볼로 보내면 'Number of symbols needs to be less than or equal to 20'으로
     통째로 실패해 지수·금·환율까지 멈춘다) → 18개씩 나눠 병렬로 부른다. */
  var YAHOO_SYMS = ['^GSPC', '^DJI', '^IXIC', '^NDX', '^RUT', '^SOX', '^VIX', '^KS200', 'GC=F', 'CL=F', 'BZ=F', 'KRW=X', '^TNX',
    'NQ=F', 'ES=F', 'NVDA', 'MU', 'TSLA', 'SOXL', 'SKHY', 'SI=F', 'NG=F', 'JPY=X', 'JPYKRW=X',
    /* 2026-12-08: 시황 '미국 주요 종목 10선'·달러인덱스도 실시간으로 */
    'AVGO', 'AMD', 'TSM', 'MSFT', 'META', 'AAPL', 'GOOGL', 'DX-Y.NYB'];
  function fetchYahooChunk(syms) {
    var target = 'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' +
      encodeURIComponent(syms.join(',')) + '&range=1d&interval=1d&_=' + Date.now();
    return proxyGet(target, 10000).then(function (d) {
      var n = 0;
      syms.forEach(function (sym) {
        var node = d && d[sym];
        if (!node) return;
        var px = (node.close && node.close.length) ? node.close[node.close.length - 1] : null;
        if ((px == null || !isFinite(px)) && isFinite(node.fulldayPrice)) px = node.fulldayPrice;
        if (px == null || !isFinite(px)) return;
        var chg = (isFinite(node.chartPreviousClose) && node.chartPreviousClose)
          ? (px - node.chartPreviousClose) / node.chartPreviousClose * 100
          : (isFinite(node.fulldayChangePercent) ? node.fulldayChangePercent : null);
        LIVE[sym] = { px: px, chg: (chg != null && isFinite(chg)) ? chg : null,
          prev: isFinite(node.chartPreviousClose) ? node.chartPreviousClose : null,
          fdPx: isFinite(node.fulldayPrice) ? node.fulldayPrice : null,     // 시간외(프리/애프터) 최근가
          fdChg: isFinite(node.fulldayChangePercent) ? node.fulldayChangePercent : null };
        n++;
      });
      if (!n) throw new Error('no yahoo symbols');
      return n;
    });
  }
  function fetchYahoo() {
    var chunks = [];
    for (var i = 0; i < YAHOO_SYMS.length; i += 18) chunks.push(YAHOO_SYMS.slice(i, i + 18));
    return Promise.all(chunks.map(function (c) { return fetchYahooChunk(c).catch(function () { return 0; }); }))
      .then(function (ns) {
        var total = 0;
        ns.forEach(function (x) { total += x; });
        if (!total) throw new Error('no yahoo symbols');
        return total;
      });
  }

  /* 2) 네이버 증권 polling — 코스피·코스닥, 삼성전자·SK하이닉스 */
  function fetchNaver(path, codes) {
    var target = 'https://polling.finance.naver.com/api/realtime/' + path + '/' + codes.join(',') + '?_=' + Date.now();
    return proxyGet(target, 10000).then(function (d) {
      var arr = d && d.datas;
      if (!Array.isArray(arr) || !arr.length) throw new Error('bad payload');
      var n = 0;
      arr.forEach(function (row) {
        if (!row) return;
        var code = String(row.itemCode || '').toUpperCase();
        var px = num(row.closePriceRaw != null ? row.closePriceRaw : row.closePrice);
        if (px == null || px <= 0) return;
        var chg = num(row.fluctuationsRatioRaw != null ? row.fluctuationsRatioRaw : row.fluctuationsRatio);
        var diff = num(row.compareToPreviousClosePriceRaw != null ? row.compareToPreviousClosePriceRaw : row.compareToPreviousClosePrice);
        LIVE[code] = { px: px, chg: chg, prev: (diff != null ? px - diff : null) };
        if (row.marketStatus) LIVE_KR.status = String(row.marketStatus);
        if (row.localTradedAt) LIVE_KR.at = row.localTradedAt;
        LIVE_KR.seen = Date.now();          // 지수 아래 '장중/장마감' 판정이 오래된 상태를 믿지 않게
        n++;
      });
      if (!n) throw new Error('no naver rows');
      return n;
    });
  }

  /* 3) 비트코인·이더리움 — 2026-12-11 사용자 요청: "거래소 실시간 시세를 1순위로".
     1순위(두 거래소를 동시에 던져 먼저 답한 쪽이 이김) : OKX(/api/v5/market/ticker) · Binance(data-api.binance.vision)
       — 키 없음·CORS 허용·0.2~0.4초, 체결가라 CoinGecko(1분 캐시)보다 촘촘하다. 한 곳이 지역 차단(451)·점검이어도 다른 한 곳이 채운다.
     2순위 CoinGecko(가끔 429) → 3순위 CoinPaprika.
     어느 출처가 채웠는지는 window.LIVE_CRYPTO = {src, ms, at}에 남긴다(점검용, 화면 표시는 없다).
     등락률은 셋 다 '24시간 전 대비'로 맞춘다 — OKX는 (last-open24h)/open24h, Binance는 priceChangePercent. */
  function okxOne(instId) {
    return withTimeout(fetch('https://www.okx.com/api/v5/market/ticker?instId=' + instId, { cache: 'no-store' }), 4000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        var d = j && j.data && j.data[0];
        var px = num(d && d.last), open = num(d && d.open24h);
        if (px == null || px <= 0) throw new Error('bad okx');
        return { px: px, chg: (open ? (px - open) / open * 100 : null) };
      });
  }
  function okxPair() {
    return Promise.all([okxOne('BTC-USDT'), okxOne('ETH-USDT')]).then(function (q) {
      return { BTC: q[0], ETH: q[1] };
    });
  }
  function binancePair() {
    var url = 'https://data-api.binance.vision/api/v3/ticker/24hr?symbols=' + encodeURIComponent('["BTCUSDT","ETHUSDT"]');
    return withTimeout(fetch(url, { cache: 'no-store' }), 4000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (arr) {
        if (!Array.isArray(arr)) throw new Error('bad binance');
        var out = {};
        arr.forEach(function (row) {
          var sym = row && (row.symbol === 'BTCUSDT' ? 'BTC' : (row.symbol === 'ETHUSDT' ? 'ETH' : ''));
          if (!sym) return;
          var px = num(row.lastPrice), chg = num(row.priceChangePercent);
          if (px == null || px <= 0) return;
          out[sym] = { px: px, chg: chg };
        });
        if (!out.BTC || !out.ETH) throw new Error('no binance');
        return out;
      });
  }
  function cgPair() {
    return withTimeout(fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true&_=' + Date.now(), { cache: 'no-store' }), 6000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (q) {
        var out = {};
        if (q && q.bitcoin && isFinite(q.bitcoin.usd)) out.BTC = { px: q.bitcoin.usd, chg: q.bitcoin.usd_24h_change };
        if (q && q.ethereum && isFinite(q.ethereum.usd)) out.ETH = { px: q.ethereum.usd, chg: q.ethereum.usd_24h_change };
        if (!out.BTC && !out.ETH) throw new Error('no coingecko');
        return out;
      });
  }
  function cryptoCp(id, sym) {                 // CoinPaprika — 마지막 보험
    return withTimeout(fetch('https://api.coinpaprika.com/v1/tickers/' + id + '?quotes=USD&_=' + Date.now(), { cache: 'no-store' }), 6000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        var q = j && j.quotes && j.quotes.USD;
        if (!q || !isFinite(q.price)) throw new Error('bad crypto');
        var o = {};
        o[sym] = { px: q.price, chg: q.percent_change_24h };
        return o;
      });
  }
  function cpPair() {
    return Promise.all([
      cryptoCp('btc-bitcoin', 'BTC').catch(function () { return {}; }),
      cryptoCp('eth-ethereum', 'ETH').catch(function () { return {}; })
    ]).then(function (os) {
      var out = {};
      os.forEach(function (o) {
        for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
      });
      if (!out.BTC && !out.ETH) throw new Error('no coinpaprika');
      return out;
    });
  }
  function fetchCrypto() {
    var t0 = Date.now();
    var pick = new Promise(function (resolve, reject) {   // 거래소 두 곳 동시 요청 — 먼저 온 쪽(BTC·ETH 한 묶음)만 쓴다
      var left = 2, done = false;
      function win(src) {
        return function (q) { if (done) return; done = true; resolve({ src: src, q: q }); };
      }
      function lose() { if (!done && --left === 0) reject(new Error('no exchange crypto')); }
      okxPair().then(win('okx'), lose);
      binancePair().then(win('binance'), lose);
    })
      .catch(function () {
        return cgPair().then(function (q) { return { src: 'coingecko', q: q }; })
          .catch(function () { return cpPair().then(function (q) { return { src: 'coinpaprika', q: q }; }); });
      });
    return pick.then(function (res) {
      var q = res.q || {}, n = 0;
      ['BTC', 'ETH'].forEach(function (sym) {
        var e = q[sym];
        if (!e || e.px == null || !isFinite(e.px)) return;
        LIVE[sym] = { px: e.px, chg: (e.chg != null && isFinite(e.chg)) ? e.chg : null };
        n++;
      });
      if (!n) throw new Error('no crypto');
      if (typeof window !== 'undefined') window.LIVE_CRYPTO = { src: res.src, ms: Date.now() - t0, at: Date.now() };
      return n;
    });
  }

  /* 4) 금 현물(XAU/USD) — api.gold-api.com (CORS 허용, 키 없음). COMEX 선물(GC=F)과 다른 '현물' 값
     2026-12-01 사용자 요청: 브리핑 굵직한 타일의 브렌트유 자리를 금 현물로 교체 */
  function fetchGoldSpot() {
    /* 2026-12-08 수정: 이 API는 주소에 ?_= 같은 쿼리를 붙이면 404를 낸다(실측). 쿼리 없이 cache:'no-store'로만 부른다. */
    return withTimeout(fetch('https://api.gold-api.com/price/XAU', { cache: 'no-store' }), 6000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        var px = num(j && j.price);
        if (px == null || px <= 0) throw new Error('bad gold price');
        LIVE['XAU'] = { px: px, chg: null, prev: null, at: Date.now() };
        return 1;
      });
  }

  /* ── KBS 뉴스 속보 (공식 JSON API, CORS 허용) ── */
  var KBS_LOGO = '<svg class="kbs-logo" viewBox="0 0 36 18" width="36" height="18" role="img" aria-label="KBS">' +
    '<rect width="36" height="18" rx="4" fill="#004EA2"/>' +
    '<text x="18" y="13.4" text-anchor="middle" fill="#fff" font-family="Pretendard,\'Apple SD Gothic Neo\',\'Malgun Gothic\',Roboto,Arial,sans-serif" font-size="12.4" font-weight="800" letter-spacing="0.2">KBS</text></svg>';
  var KBS = { at: 0, items: [] };
  function kbsParse(d) {
    var arr = d && d.data;
    if (!Array.isArray(arr) || !arr.length) throw new Error('no kbs news');
    KBS.items = arr.map(function (n) {
      return { t: String(n.newsTitle || '').trim(), c: String(n.newsCode || ''), at: String(n.serviceTime || '') };
    }).filter(function (n) { return n.t && n.c; });
    KBS.at = Date.now();
    if (!KBS.items.length) throw new Error('empty kbs');
    return KBS.items.length;
  }
  function fetchKbs() {
    var url = 'https://news.kbs.co.kr/api/getNewsList?currentPageNo=1&rowsPerPage=10&exceptPhotoYn=Y&contentsCode=0004&_=' + Date.now();
    return withTimeout(fetch(url, { cache: 'no-store' }), 6000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(kbsParse)
      .catch(function () { return proxyGet(url, 6500).then(kbsParse); });
  }
  function kbsItems() {
    if (KBS.items.length) return KBS.items;
    return (data && data.kbsNews) || [];
  }
  function kbsURL(code) {
    return 'https://news.kbs.co.kr/news/pc/view/view.do?ncd=' + encodeURIComponent(code);
  }
  function hhmmOf(s) {
    var m = /(\d{2}):(\d{2}):\d{2}$/.exec(String(s || ''));
    return m ? m[1] + ':' + m[2] : '';
  }
  function maybeFetchKbs(maxAge) {
    if (Date.now() - KBS.at < (maxAge || 120000)) return;
    fetchKbs().then(function () {
      paintNews();                                  // 홈 '브리핑' 뱃지의 속보 줄도 새 속보로
      var ov = $('#overview');
      if (ov && ov.classList.contains('open')) renderOverview();
    }).catch(function () {});
  }

  /* ── 홈 '브리핑' 뱃지의 KBS 속보 미터기 ────────────────
     2026-12-01 사용자 요청 ① "브리핑 이모티콘 아래 브리핑 반복은 뭐야. 속보를 예전 주유소
       미터기처럼 5초마다 딸깍 딸깍 넘겨줘"
                   ② "양옆 근무랑 날씨 안겹칠 크기로 최대한 길게. 넘어가는건 스크롤 처리.
       스크롤 끝나면 뒤집어지는 효과. 속보는 3개 정도만 반복. 최신 주요 속보로"
                   ③ "날씨와 브리핑 순서를 바꾸자. 끝에서 밀고 들어오는 효과가 좋겠어."
                      "속보 스크롤 왼쪽 정확히 시작문구에서 멈춰서 2초 정도 후 옆으로 스크롤.
                       양옆 흐린 디졸브 말고 딱 끊어서 글자 나오게"
                   ④ "브리핑 스크롤 끝나고 1초 머물자. 그리고 다음꺼 나오는것도 밀고 들어오는게 아니라
                       뒤집히는 효과. 계수기처럼. 앞뒷면 뒤집기 효과"
     · 목록: KBS 실시간 속보 API 1순위, 실패·로딩 전엔 data.json의 kbsNews — 최신 3개만 순환.
     · 동작: 왼쪽 첫 글자에서 2초 정지 → 제목이 칸보다 길면 끝까지 천천히 스크롤 → 끝나고 1초 머묾
             → 계수기처럼 rotateX로 앞뒷면이 착 뒤집혀 다음 속보가 왼쪽 첫 글자 자리에 선다(짧은 제목은 4초).
     · 좌우 흐린 디졸브(mask) 없이 overflow:hidden 경계에서 글자가 딱 끊긴다.
     · 칸 순서는 종합 · 근무 · 날씨 · 브리핑 — 속보 칸이 맨 오른쪽 끝(넓은 칸)이다. */
  /* ══ 📰 주요뉴스 — 네이버·다음 실시간 Top 10 (2026-12-03) ══════════════
     사용자 요청(#26967·#26979)
       · 하단 스크롤 바 = 주요뉴스. 네이버 주요뉴스 Top 10 · 다음 주요뉴스 Top 10을 번갈아 흐른다.
       · 브리핑 시트 맨 아래에도 같은 목록. 브리핑을 열 때마다·앱을 열 때마다 실시간으로 다시 받는다.
       · 오전 6시 브리핑 저장본(data.json)이 기준이고, 그 위에 실시간 값을 덮어 보여 준다.
     포털은 CORS를 열어 주지 않으므로 두 갈래 길을 동시에 던져 먼저 성공한 쪽을 쓴다.
       ① r.jina.ai  — 본문을 마크다운으로 읽어 제목·링크만 뽑는다 (1~4초, 평소 이 길)
       ② allorigins — 원문 HTML을 그대로 받아 파싱 (느리지만 될 때가 있어 보험으로 둔다)
     둘 다 실패하면 ③ data.json의 newsTop(매일 06:00 저장본) ④ 이 기기의 마지막 성공본.
     어느 쪽이든 화면은 절대 비지 않는다. */
  var NEWS = { naver: [], daum: [], at: 0, snapAt: '', src: '', busy: null, err: '', tab: 'daum' };
  var NEWS_CACHE = 'pickleOffice.newsTop.v1';

  function newsClean(t) {
    return String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  }
  function newsUniq(list) {
    var out = [], seen = {};
    (list || []).forEach(function (x) {
      if (!x || !x.t || !x.u || seen[x.u]) return;
      seen[x.u] = 1;
      out.push(x);
    });
    return out;
  }
  /* ① jina 마크다운 — 네이버: '분야별 주요뉴스' 아래 번호 없는 링크 15건(그중 10건) */
  function parseNaverMd(md) {
    var s = String(md || ''), i = s.indexOf('분야별 주요뉴스');
    if (i < 0) return [];
    var lines = s.slice(i, i + 14000).split('\n'), out = [];
    for (var k = 0; k < lines.length && out.length < 10; k++) {
      var line = lines[k];
      if (line.indexOf('*   [') !== 0) continue;
      var m = line.match(/\[([^\]]+)\]\((https:\/\/n\.news\.naver\.com\/mnews\/article\/\d+\/\d+\?[^)\s]+)/);
      if (!m) continue;
      var t = newsClean(m[1]);
      if (t) out.push({ t: t, u: m[2], p: '네이버' });
    }
    return newsUniq(out);
  }
  /* ① jina 마크다운 — 다음: '이 시각 주요 뉴스' 아래 9~10건 */
  function parseDaumMd(md) {
    var s = String(md || ''), i = s.indexOf('이 시각 주요 뉴스');
    if (i < 0) return [];
    var rest = s.slice(i);
    var end = rest.indexOf('새로운 뉴스', 10);
    if (end > 0) rest = rest.slice(0, end);
    var lines = rest.split('\n'), out = [];
    for (var k = 0; k < lines.length && out.length < 10; k++) {
      var line = lines[k];
      if (line.indexOf('*   [') !== 0) continue;
      var mu = line.match(/\((https:\/\/v\.daum\.net\/v\/\d+)\)/);
      var mt = line.match(/\*\*(.+?)\*\*/);
      if (!mu || !mt) continue;
      var tail = line.slice(line.indexOf(mt[0]) + mt[0].length);
      var mp = tail.match(/([^\s\]]{1,15}?)\s+\d+\s*(?:분|시간|초)\s*전/);
      var t = newsClean(mt[1]);
      if (t) out.push({ t: t, u: mu[1], p: mp ? mp[1] : '다음' });
    }
    return newsUniq(out);
  }
  /* ② 원문 HTML — 네이버: 오른쪽 '분야별 주요뉴스' 링크(1~15위) */
  function parseNaverHtml(html) {
    try {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var as = doc.querySelectorAll('a[data-nlog-area="right.section_main_news.article"]');
      var out = [];
      for (var i = 0; i < as.length && out.length < 10; i++) {
        var a = as[i];
        var t = newsClean(a.getAttribute('title') || a.textContent);
        var u = a.getAttribute('href') || '';
        if (!t || u.indexOf('n.news.naver.com') < 0) continue;
        out.push({ t: t, u: u, p: '네이버' });
      }
      return newsUniq(out);
    } catch (e) { return []; }
  }
  /* ② 원문 HTML — 다음: 첫 list_newsheadline2 가 '이 시각 주요 뉴스' */
  function parseDaumHtml(html) {
    try {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var ul = doc.querySelector('ul.list_newsheadline2');
      if (!ul) return [];
      var as = ul.querySelectorAll('a.item_newsheadline2');
      var out = [];
      for (var i = 0; i < as.length && out.length < 10; i++) {
        var a = as[i];
        var u = a.getAttribute('href') || '';
        var t = '';
        try { t = decodeURIComponent(a.getAttribute('data-title') || ''); } catch (e) {}
        if (!t) { var st = a.querySelector('.tit_txt'); t = st ? st.textContent : ''; }
        t = newsClean(t);
        if (!t || u.indexOf('v.daum.net') < 0) continue;
        var pr = a.querySelector('.con_txt .txt_info');
        out.push({ t: t, u: u, p: pr ? newsClean(pr.textContent) : '다음' });
      }
      return newsUniq(out);
    } catch (e) { return []; }
  }
  /* 원문 바이트를 받아 charset(네이버는 EUC-KR)·에 따라 풀어 준다 */
  function fetchBuf(url, ms) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, ms || 9000);
    return fetch(url, { signal: ctl.signal, cache: 'no-store', mode: 'cors', credentials: 'omit' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
      .then(function (b) { clearTimeout(timer); return b; }, function (e) { clearTimeout(timer); throw e; });
  }
  function newsDecode(buf) {
    var head = '';
    try { head = new TextDecoder('utf-8').decode(new Uint8Array(buf).subarray(0, 2048)).toLowerCase(); } catch (e) {}
    var enc = 'utf-8';
    var m = head.match(/charset=["']?([a-z0-9_-]+)/);
    if (m && /euc|ks_c|cp949|ms949/.test(m[1])) enc = 'euc-kr';
    try { return new TextDecoder(enc).decode(buf); } catch (e) { return new TextDecoder('utf-8').decode(buf); }
  }
  function newsViaJina(url, portal) {
    return getText('https://r.jina.ai/' + url, 15000).then(function (txt) {
      var list = portal === 'naver' ? parseNaverMd(txt) : parseDaumMd(txt);
      if (list.length < 3) throw new Error('jina parse fail');
      return list;
    });
  }
  function newsViaHtml(url, portal) {
    return fetchBuf('https://api.allorigins.win/raw?url=' + encodeURIComponent(url), 26000).then(function (buf) {
      var html = newsDecode(buf);
      var list = portal === 'naver' ? parseNaverHtml(html) : parseDaumHtml(html);
      if (list.length < 3) throw new Error('html parse fail');
      return list;
    });
  }
  function newsPortal(portal) {
    var t = Date.now();
    var url = portal === 'naver'
      ? 'https://news.naver.com/main/list.naver?mode=LSD&mid=sec&_=' + t
      : 'https://news.daum.net/?_=' + t;
    return new Promise(function (resolve, reject) {
      var done = false, fails = 0;
      function ok(list) { if (done) return; done = true; resolve(list); }
      function no() { if (!done && ++fails >= 2) { done = true; reject(new Error('news routes failed')); } }
      newsViaJina(url, portal).then(ok, no);
      newsViaHtml(url, portal).then(ok, no);
    });
  }
  function newsSaveCache() {
    try {
      localStorage.setItem(NEWS_CACHE, JSON.stringify({
        naver: NEWS.naver.slice(0, 10), daum: NEWS.daum.slice(0, 10), at: NEWS.at
      }));
    } catch (e) {}
  }
  function newsLoadCache() {
    try {
      var o = JSON.parse(localStorage.getItem(NEWS_CACHE) || 'null');
      if (!o || !o.at) return false;
      if (o.naver && o.naver.length) NEWS.naver = o.naver.slice(0, 10);
      if (o.daum && o.daum.length) NEWS.daum = o.daum.slice(0, 10);
      NEWS.at = +o.at || 0;
      return !!(NEWS.naver.length || NEWS.daum.length);
    } catch (e) { return false; }
  }
  /* ③ data.json 저장본 — 매일 06:00 브리핑이 남긴 목록. 기기의 마지막 성공본이 없거나 더 낡았으면 이걸 쓴다 */
  function newsLoadSnapshot() {
    var s = data && data.newsTop;
    if (!s) return false;
    var at = s.asOf ? Date.parse(String(s.asOf).replace(/\s+/g, 'T')) : 0;
    var snapMs = isFinite(at) ? at : 0;
    if (NEWS.at && snapMs && snapMs <= NEWS.at) return false;      // 기기 저장본이 더 새로우면 그대로
    var nv = (s.naver || []).filter(function (x) { return x && x.t && x.u; }).slice(0, 10);
    var dm = (s.daum || []).filter(function (x) { return x && x.t && x.u; }).slice(0, 10);
    if (!nv.length && !dm.length) return false;
    if (nv.length) NEWS.naver = nv;
    if (dm.length) NEWS.daum = dm;
    NEWS.snapAt = String(s.asOf || '').slice(11, 16) || '06:00';
    if (!NEWS.at) NEWS.at = 0;
    return true;
  }
  function newsClock(ms) {
    if (!ms) return '';
    try {
      return new Date(ms).toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) { return ''; }
  }
  function newsLabel() {
    if (NEWS.at) return '실시간 ' + newsClock(NEWS.at) + ' 갱신';
    if (NEWS.snapAt) return '아침 ' + NEWS.snapAt + ' 저장본';
    return NEWS.err ? '연결하지 못했어요' : '불러오는 중…';
  }
  /* 목록을 받은 뒤 화면 세 곳(스크롤 바 · 브리핑 시트 · 주요뉴스 시트)만 다시 그린다 */
  function newsPaint() {
    try { paintNews(); } catch (e) {}
    var nEl = $('#news');
    if (nEl && nEl.classList.contains('open')) renderNewsSheet();
    briefNewsPaint();
  }
  function newsRefresh() {
    if (NEWS.busy) return NEWS.busy;
    NEWS.busy = Promise.all([
      newsPortal('naver').catch(function () { return null; }),
      newsPortal('daum').catch(function () { return null; })
    ]).then(function (res) {
      NEWS.busy = null;
      var got = 0;
      if (res[0] && res[0].length) { NEWS.naver = res[0]; got++; }
      if (res[1] && res[1].length) { NEWS.daum = res[1]; got++; }
      if (got) {
        NEWS.at = Date.now();
        NEWS.err = '';
        newsSaveCache();
      } else if (!NEWS.naver.length && !NEWS.daum.length) {
        NEWS.err = '연결 실패';
        newsLoadSnapshot();
      }
      newsPaint();
      return NEWS;
    }, function () {
      NEWS.busy = null;
      NEWS.err = '연결 실패';
      if (!NEWS.naver.length && !NEWS.daum.length) newsLoadSnapshot();
      newsPaint();
      return NEWS;
    });
    return NEWS.busy;
  }
  /* ── 주요뉴스 시트 ─────────────────────────────── */
  function newsRowsHtml(list, compact) {
    if (!list || !list.length) {
      return '<div class="news-empty">아직 받아 오지 못했어요.<br>' + (compact ? '' : '잠시 뒤 <b>↻ 새로고침</b>을 눌러 주세요.') + '</div>';
    }
    return list.map(function (x, i) {
      var sub = x.p || '';
      if (sub === '네이버' || sub === '다음') sub = '';      // 탭 제목과 같은 말은 두 번 쓰지 않는다
      return '<a class="news-it" href="' + esc(x.u) + '" target="_blank" rel="noopener noreferrer">' +
        '<span class="rk">' + (i + 1) + '</span>' +
        '<span class="tt"><b>' + esc(x.t) + '</b>' + (sub && !compact ? '<i>' + esc(sub) + '</i>' : '') + '</span>' +
      '</a>';
    }).join('');
  }
  function renderNewsSheet() {
    var seg = $('#newsSeg');
    if (seg) {
      var btns = seg.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var k = btns[i].getAttribute('data-news');
        btns[i].classList.toggle('on', k === NEWS.tab);
        var cnt = (k === 'naver' ? NEWS.naver : NEWS.daum).length;
        var b = btns[i].querySelector('b');
        if (b) b.textContent = cnt;
      }
    }
    var sub = $('#newsSub');
    if (sub) sub.textContent = '다음 ' + NEWS.daum.length + ' · 네이버 ' + NEWS.naver.length + '건';
    var live = $('#newsLive');
    if (live) {
      live.innerHTML = '<span class="dot' + (NEWS.at ? '' : ' warn') + '"></span><span>' +
        esc(newsLabel()) + (NEWS.at ? ' · 기사를 누르면 원문이 열려요' : '') + '</span>';
    }
    var box = $('#newsList');
    if (box) box.innerHTML = newsRowsHtml(NEWS.tab === 'daum' ? NEWS.daum : NEWS.naver, false);
  }
  /* 브리핑 시트 맨 아래 주요뉴스 블록만 갱신(스크롤 위치를 건드리지 않게) */
  function briefNewsHtml(compact) {
    /* 2026-12-03 사용자 지시(#27043): 다음 주요뉴스를 네이버보다 위에 */
    return '<div class="brief-blk brief-news" id="briefNewsBlk">' +
      '<h5 class="brief-news-h">📰 주요뉴스' +
        '<span>' + esc(newsLabel()) + '</span></h5>' +
      '<div class="news-sub">다음 주요뉴스 ' + NEWS.daum.length + '건</div>' +
      '<div class="news-list">' + newsRowsHtml(NEWS.daum, true) + '</div>' +
      '<div class="news-sub">네이버 주요뉴스 ' + NEWS.naver.length + '건</div>' +
      '<div class="news-list">' + newsRowsHtml(NEWS.naver, true) + '</div>' +
      '<button class="pill pill-ghost" data-sheet="news" style="margin-top:12px">주요뉴스 크게 보기 →</button>' +
    '</div>';
  }
  function briefNewsPaint() {
    var el = $('#briefNewsBlk');
    if (!el) return;
    var wrap = document.createElement('div');
    wrap.innerHTML = briefNewsHtml(true);
    var nu = wrap.firstChild;
    if (nu) el.parentNode.replaceChild(nu, el);
  }

  /* ── 홈 주요뉴스 스크롤 바의 목록 ── */
  var NW = { i: 0, timer: null, el: null, running: false, hold: 2000, raf: 0 };
  function newsList() {
    /* 2026-12-03 사용자 요청(#26967): 하단 바를 '주요뉴스'로 바꾸고
       네이버 주요뉴스 Top 10 · 다음 주요뉴스 Top 10을 [네이버]/[다음] 표기로 번갈아 흐르게 한다. */
    var out = [], nv = NEWS.naver || [], dm = NEWS.daum || [], i;
    for (i = 0; i < 10; i++) {
      if (dm[i] && dm[i].t) out.push('[다음] ' + dm[i].t);
      if (nv[i] && nv[i].t) out.push('[네이버] ' + nv[i].t);
    }
    return out;
  }
  function nwAt(ms, fn) { clearTimeout(NW.timer); NW.timer = setTimeout(fn, ms); }
  function nwBox() { return NW.el && document.body.contains(NW.el) ? NW.el : null; }
  function nwTx() { return NW.el ? NW.el.querySelector('.nw-tx') : null; }
  function nwLine() { return NW.el ? NW.el.querySelector('.nw-ln') : null; }
  /* 움직임은 CSS transition 대신 rAF로 직접 그린다.
     #status는 30초마다(실시간 갱신 때도) 다시 그려져 이 노드를 새 칸으로 옮기는데,
     옮길 때 CSS transition은 끊겨 끝자리로 건너뛰어 버린다. rAF는 그대로 이어진다. */
  function nwStopAnim() { if (NW.raf) { cancelAnimationFrame(NW.raf); NW.raf = 0; } }
  function nwMove(from, to, dur, cb) {
    nwStopAnim();
    var tx = nwTx();
    if (!tx) { if (cb) cb(); return; }
    var t0 = performance.now();
    (function step() {
      var k = Math.min(1, (performance.now() - t0) / dur);
      tx.style.transition = 'none';
      tx.style.transform = 'translateX(' + (from + (to - from) * k).toFixed(2) + 'px)';
      if (k < 1) NW.raf = requestAnimationFrame(step);
      else { NW.raf = 0; if (cb) cb(); }
    })();
  }
  function nwSetText(t) {
    var tx = nwTx();
    if (!tx) return;
    var list = newsList();
    if (NW.i >= list.length) NW.i = 0;
    nwStopAnim();
    tx.style.transition = 'none';
    tx.style.transform = 'translateX(0)';
    tx.textContent = t;
  }
  /* 뱃지 칸 안에 속보 줄을 끼워 넣는다. #status는 30초마다 다시 그려지므로
     같은 노드(NW.el)를 새 칸으로 옮겨 넣어 스크롤·밀어 넣기가 끊기지 않게 한다. */
  function nwMount(slot) {
    if (!slot) return;
    if (!NW.el) {
      NW.el = document.createElement('span');
      NW.el.className = 'nw';
      NW.el.innerHTML = '<span class="nw-ln"><span class="nw-tx"></span></span>';
    }
    if (!NW.running) {
      var list = newsList();
      nwSetText(list.length ? list[NW.i] : '주요뉴스 불러오는 중');
    }
    slot.appendChild(NW.el);
    if (!NW.running) { NW.running = true; nwAt(NW.hold, nwScroll); }
  }
  function paintNews() {
    if (!NW.el) return;
    var list = newsList();
    if (!list.length) return;
    NW.i = 0;
    if (nwBox()) nwSetText(list[0]);
    NW.running = true;
    nwAt(NW.hold, nwScroll);                  // 첫 속보도 시작 문구에서 2초 정지
  }
  /* 1단계: 왼쪽 시작 문구에서 2초 정지한 뒤 가로 스크롤 */
  function nwScroll() {
    var box = nwBox(), tx = nwTx();
    if (!box || !tx) { nwAt(1200, nwScroll); return; }
    if (document.hidden) { nwAt(1200, nwScroll); return; }
    var list = newsList();
    if (list.length < 2) { nwAt(2600, nwScroll); return; }
    var over = Math.round(tx.scrollWidth - box.clientWidth);
    if (over > 3) {
      box.classList.remove('ctr');
      var dur = Math.max(2200, Math.round(over / 30 * 1000));   // 초당 30px로 천천히
      nwMove(0, -(over + 3), dur);
      nwAt(dur + 1000, nwFlip);                                 // 스크롤 끝나고 1초 머물다 뒤집기
    } else {
      box.classList.add('ctr');
      nwStopAnim();
      tx.style.transition = 'none';
      tx.style.transform = 'translateX(0)';
      nwAt(4000, nwFlip);                                       // 짧은 제목은 4초 보여 주고 뒤집기
    }
  }
  /* 2단계: 계수기(주유소 미터기)처럼 앞뒷면을 위아래로 착 뒤집어 다음 속보
     2026-12-01 사용자 지시: "다음꺼 나오는것도 밀고 들어오는게 아니라 뒤집히는 효과. 계수기처럼.
     앞뒷면 뒤집기 효과" → rotateX 3D 플립으로 바꾸고, 스크롤 끝나고 1초 머무게 한다. */
  function nwFlip() {
    var box = nwBox(), ln = nwLine(), list = newsList();
    if (!box || !ln || list.length < 2) { nwAt(1600, nwScroll); return; }
    NW.i = (NW.i + 1) % list.length;
    nwRotate(0, 88, 170, function () {                       // 앞면이 위로 접혀 사라지고
      nwStopAnim();
      var tx = nwTx();
      if (tx) {
        tx.style.transition = 'none';
        tx.style.transform = 'translateX(0)';                // 새 속보는 왼쪽 첫 글자 자리에 선다
        tx.textContent = list[NW.i];
      }
      var ln2 = nwLine();
      if (!ln2) { nwAt(NW.hold, nwScroll); return; }
      void ln2.offsetWidth;
      nwRotate(-88, 0, 200, function () { nwAt(NW.hold, nwScroll); });   // 뒷면이 아래에서 펼쳐지며 도착 → 2초 정지
    });
  }
  function nwRotate(from, to, dur, cb) {
    nwStopAnim();
    var ln = nwLine();
    if (!ln) { if (cb) cb(); return; }
    var t0 = performance.now();
    (function step() {
      var k = Math.min(1, (performance.now() - t0) / dur);
      var e = from + (to - from) * (from < to ? k * k : 1 - (1 - k) * (1 - k));
      ln.style.transform = 'rotateX(' + e.toFixed(1) + 'deg)';
      ln.style.opacity = String(Math.max(0, 1 - Math.abs(e) / 92).toFixed(3));
      if (k < 1) NW.raf = requestAnimationFrame(step);
      else { NW.raf = 0; if (cb) cb(); }
    })();
  }

  /* 지표 이름 → 실시간 심볼 */
  var LIVE_ALIAS = {
    'S&P 500': { sym: '^GSPC', t: 'idx' },
    '다우존스30': { sym: '^DJI', t: 'idx' },
    '다우지수': { sym: '^DJI', t: 'idx' },
    '나스닥 종합': { sym: '^IXIC', t: 'idx' },
    '나스닥': { sym: '^IXIC', t: 'idx' },
    '나스닥100': { sym: '^NDX', t: 'idx' },
    '러셀2000': { sym: '^RUT', t: 'idx' },
    '필라델피아 반도체(SOX)': { sym: '^SOX', t: 'idx' },
    'VIX': { sym: '^VIX', t: 'idx' },
    '코스피': { sym: 'KOSPI', t: 'idx' },
    '코스닥': { sym: 'KOSDAQ', t: 'idx' },
    '코스피200': { sym: 'KPI200', t: 'idx' },   // 2026-12-08: Yahoo ^KS200은 장중에 안 움직인다 → 네이버 KPI200(실시간)
    '삼성전자': { sym: '005930', t: 'kr' },
    'SK하이닉스': { sym: '000660', t: 'kr' },
    '비트코인': { sym: 'BTC', t: 'usd0' },
    '비트코인 (BTC)': { sym: 'BTC', t: 'usd0' },
    'BTC': { sym: 'BTC', t: 'usd0' },
    '이더리움 (ETH)': { sym: 'ETH', t: 'usd' },
    '금 현물': { sym: 'XAU', t: 'usd', proxy: 'GC=F' },   // 현물 등락률 출처가 없을 땐 같은 금의 선물 등락률로 방향을 띄운다
    '금 (COMEX)': { sym: 'GC=F', t: 'usd' },
    '금': { sym: 'GC=F', t: 'usd' },
    'WTI': { sym: 'CL=F', t: 'usd' },
    '브렌트': { sym: 'BZ=F', t: 'usd' },
    '브렌트유': { sym: 'BZ=F', t: 'usd' },
    '원/달러': { sym: 'KRW=X', t: 'krw' },
    '미 국채 10년물': { sym: '^TNX', t: 'pct' },
    '미국채 10년물': { sym: '^TNX', t: 'pct' },   // 브리핑 요약은 띄어쓰기 없는 이름을 쓴다
    /* 인베스팅닷컴 인기 종목 (2026-12-03) */
    'US Tech 100': { sym: 'NQ=F', t: 'idx' },
    'US 500': { sym: 'ES=F', t: 'idx' },
    '엔비디아 (NVDA)': { sym: 'NVDA', t: 'usd', ext: true },
    '마이크론 테크놀로지 (MU)': { sym: 'MU', t: 'usd', ext: true },
    '브로드컴 AVGO': { sym: 'AVGO', t: 'usd', ext: true },
    'AMD': { sym: 'AMD', t: 'usd', ext: true },
    '마이크론 MU': { sym: 'MU', t: 'usd', ext: true },
    'TSMC ADR TSM': { sym: 'TSM', t: 'usd', ext: true },
    '마이크로소프트 MSFT': { sym: 'MSFT', t: 'usd', ext: true },
    '메타 META': { sym: 'META', t: 'usd', ext: true },
    '애플 AAPL': { sym: 'AAPL', t: 'usd', ext: true },
    '알파벳 GOOGL': { sym: 'GOOGL', t: 'usd', ext: true },
    '엔비디아 NVDA': { sym: 'NVDA', t: 'usd', ext: true },
    '테슬라 TSLA': { sym: 'TSLA', t: 'usd', ext: true },
    '달러인덱스 (DXY)': { sym: 'DX-Y.NYB', t: 'idx' },
    '테슬라 (TSLA)': { sym: 'TSLA', t: 'usd', ext: true },
    'SOXL (반도체 3배)': { sym: 'SOXL', t: 'usd', ext: true },
    'SK하이닉스 ADR (SKHY)': { sym: 'SKHY', t: 'usd', ext: true },
    '은 (SI)': { sym: 'SI=F', t: 'usd' },
    '천연가스 (NG)': { sym: 'NG=F', t: 'usd' },
    '엔/원': { sym: 'JPYKRW=X', t: 'krw4' },
    '달러/엔': { sym: 'JPY=X', t: 'fx' }
  };
  function fmtLive(v, t) {
    if (v == null || !isFinite(v)) return null;
    if (t === 'kr') return Math.round(v).toLocaleString('ko-KR') + '원';
    if (t === 'krw4') return Number(v).toLocaleString('ko-KR', { minimumFractionDigits: 4, maximumFractionDigits: 4 }) + '원';
    if (t === 'fx') return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (t === 'usd') return '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (t === 'usd0') return '$' + Math.round(v).toLocaleString('en-US');
    if (t === 'krw') return Number(v).toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '원';
    if (t === 'pct') return Number(v).toFixed(2) + '%';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function applyLive() {
    if (!data || !data.market) return 0;
    ensureMarketExtras(data.market);
    var changed = 0;
    function put(row, key) {
      if (!row || key == null) return;
      var a = LIVE_ALIAS[String(key).trim()];
      if (!a) return;
      var q = LIVE[a.sym];
      if (!q || q.px == null) return;
      var val = fmtLive(q.px, a.t);
      if (val == null) return;
      if ('v' in row) row.v = val;
      if ('value' in row) row.value = val;
      var chg = q.chg;
      if ((chg == null || !isFinite(chg)) && row.prev != null && isFinite(row.prev) && Number(row.prev) > 0) {
        chg = (q.px - Number(row.prev)) / Number(row.prev) * 100;      // 전일 종가(prev)가 있으면 그 기준으로 직접 계산
      }
      if ((chg == null || !isFinite(chg)) && a.proxy) {                 // 현물처럼 등락률이 없는 값은 같은 자산의 선물 등락률
        var pq = LIVE[a.proxy];
        if (pq && pq.chg != null && isFinite(pq.chg)) chg = pq.chg;
      }
      row.pct = (chg == null || !isFinite(chg)) ? null : Math.round(chg * 100) / 100;
      if (a.t === 'pct') {
        row.pct = null;
        if (q.prev != null) {
          var bp = Math.round((q.px - q.prev) * 100);
          row.sub = (bp >= 0 ? '+' : '-') + Math.abs(bp) + 'bp';
        }
      } else if (q.prev != null && typeof row.sub === 'string' && /^[+-]?[\d,]+(\.\d+)?$/.test(row.sub.trim())) {
        var dd = q.px - q.prev;
        var st = (dd >= 0 ? '+' : '-');
        if (a.t === 'kr') st += Math.round(Math.abs(dd)).toLocaleString('ko-KR');
        else st += Math.abs(dd).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        row.sub = st;
      }
      /* 2026-12-08: 국내 행의 '12/7(월) 장 마감 · -4.12'·'예상 181,935원(-1.92%)' 같은 어제 문구가
         실시간 값 옆에 그대로 남지 않게 지금 시세로 다시 적는다. */
      if (a.t === 'kr' || a.sym === 'KOSPI' || a.sym === 'KOSDAQ') {
        var hmN = kstNow().hm, liveTxt;
        if (q.prev != null && isFinite(q.prev)) {
          var d2 = q.px - q.prev;
          liveTxt = (d2 >= 0 ? '+' : '-') +
            (a.t === 'kr' ? Math.abs(Math.round(d2)).toLocaleString('ko-KR') + '원' : Math.abs(d2).toFixed(2)) +
            ' · ' + hmN + ' 현재';
        } else {
          liveTxt = '실시간 · ' + hmN + ' 현재';
        }
        /* 어제 문구뿐 아니라 앞서 이 코드가 써 둔 '· 09:24 현재'도 다시 시각으로 갱신한다 */
        var stale = /예상|장\s*마감|정규장|\d{1,2}\/\d{1,2}\(|·\s*\d{2}:\d{2}\s*현재/;
        if (typeof row.sub === 'string' && stale.test(row.sub)) row.sub = liveTxt;
        if (typeof row.note === 'string' && stale.test(row.note)) row.note = liveTxt;   // 브리핑 요약은 note를 쓴다
      }
      /* 환율: 어제 마감 대비 '원' 표기를 실시간 차이로 */
      if (a.t === 'krw' && q.prev != null && isFinite(q.prev)) {
        var wd = q.px - q.prev;
        row.sub = (wd >= 0 ? '+' : '-') + Math.abs(wd).toFixed(2) + '원';
      }
      /* 미국 종목: 정규장 종가가 기준이고, 시간외(프리/애프터) 거래가 있으면 그 값을 함께 적는다 */
      if ((row.ext || a.ext) && q.fdPx != null && isFinite(q.fdPx) && Math.abs(q.fdPx - q.px) > 0.004) {
        var fd = q.fdPx, fdd = fd - q.px;
        var fpp = q.px ? (fdd / q.px * 100) : null;
        row.sub = '시간외 ' + fmtLive(fd, 'usd') + ' ' + (fdd >= 0 ? '+' : '-') + Math.abs(fdd).toFixed(2) +
          (fpp == null ? '' : ' (' + (fpp >= 0 ? '+' : '-') + Math.abs(fpp).toFixed(2) + '%)');
      }
      changed++;
    }
    var m = data.market;
    (m.homeRows || []).forEach(function (r) { put(r, r.k); });
    if (m.brief) {
      (m.brief.highlights || []).forEach(function (r) { put(r, r.k); });
      (m.brief.rest || []).forEach(function (r) { put(r, r.k); });
    }
    (m.groups || []).forEach(function (g) {
      (g.rows || []).forEach(function (r) { put(r, r.name); });
    });
    if (m.hero) {
      var ha = LIVE_ALIAS[m.hero.name];
      var hq = ha && LIVE[ha.sym];
      if (hq && hq.px != null) {
        var hv = fmtLive(hq.px, ha.t);
        if (hv != null) {
          m.hero.value = hv;
          m.hero.pct = (hq.chg == null || !isFinite(hq.chg)) ? null : Math.round(hq.chg * 100) / 100;
          changed++;
        }
      }
    }
    if (changed) {
      data.liveAt = new Date().toISOString();
      data.marketLive = { at: Date.now(), n: changed };     // '실시간 반영' 판단용
      if (LIVE_BASE_ASOF == null) LIVE_BASE_ASOF = m.asOf || '';
      /* 저장값의 '12/7(월) 정규장 마감 · 12/8(화) 06:00 아침 브리핑'을 그대로 뒤에 붙이면
         화요일 장중에 '월요일 장마감'이 계속 보인다 → 지금 장 상태로 다시 쓴다. */
      m.asOf = marketAsOfText();
      if (m.hero) {
        m.hero.label = marketHeroLabel();
        var hq = LIVE['KOSPI'];
        if (hq && hq.px != null) {
          var nw = kstNow(), dTxt = '';
          if (hq.prev != null && isFinite(hq.prev)) {
            var hd = hq.px - hq.prev;
            dTxt = ' · 전일 대비 ' + (hd >= 0 ? '+' : '-') + Math.abs(hd).toFixed(2);
          }
          m.hero.sub = nw.md + ' ' + krStateText() + dTxt + ' · ' + nw.hm + ' 현재';
        }
      }
      if (m.brief && m.brief.asOf) m.brief.asOf = m.asOf;
    } else if (m && !marketLiveFresh()) {
      /* 실시간 값을 하나도 못 받아도 시각·장 상태 문구는 지금 것으로 (월요일 문구가 남지 않게) */
      m.asOf = marketAsOfText();
      if (m.brief && m.brief.asOf) m.brief.asOf = m.asOf;
    }
    return changed;
  }

  var liveRetry = null;
  var liveStartAt = 0;        // 마지막으로 시세 요청을 띄운 시각 — 열기·복귀가 겹쳐도 같은 순간에 두 번 요청하지 않는다
  var liveInflight = null;    // 진행 중인 시세 요청 (겹치면 이 결과를 함께 쓴다)
  function scheduleLiveRetry() {          // 첫 호출이 프록시 지연으로 비면 12초 뒤 한 번 더
    if (liveRetry) return;
    liveRetry = setTimeout(function () { liveRetry = null; refreshMarketLive(true); }, 12000);
  }
  /* 2026-12-11 사용자 요청: "피클비서실 열자마자 시황".
     앱을 열거나 앱으로 되돌아오면 data.json·뉴스·날씨를 기다리지 않고
     실시간 시세(지수·국내주식·코인·금) 요청을 가장 먼저 보낸다.
     받은 값은 LIVE에 담기고, 저장본(data)이 도착하는 대로 applyLive()가 화면 값을 덮어 그린다. */
  function fetchLiveQuotes() {
    return Promise.all([
      fetchYahoo().catch(function () { return 0; }),
      fetchNaver('domestic/index', ['KOSPI', 'KOSDAQ', 'KPI200']).catch(function () { return 0; }),
      fetchNaver('domestic/stock', ['005930', '000660']).catch(function () { return 0; }),
      fetchCrypto().catch(function () { return 0; }),
      fetchGoldSpot().catch(function () { return 0; })
    ]).then(function (ns) {
      var n = 0;
      ns.forEach(function (x) { n += (x || 0); });
      return n;
    });
  }
  function marketLivePaint() {            // 이미 받아 둔 실시간 값을 지금 화면에 반영
    if (!data) return 0;
    var n = applyLive();
    if (n) renderAll();
    return n;
  }
  /* 부팅 즉시 시세 요청 — 저장본(data.json)이 아직 없어도 먼저 보낸다 */
  function marketLiveFirst() {
    if (liveInflight && Date.now() - liveStartAt < 1500) return liveInflight;
    liveStartAt = Date.now();
    liveInflight = fetchLiveQuotes().then(function (n) {
      if (!n) { marketLivePaint(); scheduleLiveRetry(); }
      return n;
    });
    return liveInflight;
  }
  // 시황 새로고침: data.json + 실시간 시세(지수·국내주식·코인)
  function refreshMarketLive(silent) {
    /* 열기(boot)·복귀(visibilitychange·pageshow)·타이머가 겹쳐 불러도 1.5초 안에는 한 번만 요청한다 */
    if (liveInflight && Date.now() - liveStartAt < 1500) return liveInflight;
    liveStartAt = Date.now();
    if (!silent) toast('시황 새로고침 중…', 1200);
    var loadP = silent ? Promise.resolve(null) : loadData().catch(function () { return null; });
    var jobs = [fetchLiveQuotes()];
    if (!silent) jobs.push(fetchKbs().catch(function () { return 0; }));
    var loadIdx = jobs.length;
    jobs.push(loadP);
    liveInflight = Promise.all(jobs);
    return liveInflight.then(function (res) {
      if (res[loadIdx]) { data = res[loadIdx]; LIVE_BASE_ASOF = null; }
      var n = applyLive();
      if (data) renderAll();
      if (!silent) {
        if (n) toast('시황 새로고침 · ' + n + '개 지표 실시간 반영', 2600);
        else toast('시황 새로고침 · 지금은 저장된 값으로 표시해요', 2600);
      } else if (!n) {
        scheduleLiveRetry();
      }
      return n;
    });
  }

  /* ── 렌더: 홈 카드 4장 ─────────────────────── */
  function renderHome() {

    // 다음 알람
    var d = new Date();
    var na = nextAlarm();
    var todayShift = shiftOf(iso(d));
    var naTime = na ? na.time : '—';
    var naMeta = na
      ? (na.today ? '오늘 ' : shortDate(parseISO(na.dateStr)) + ' ') + na.shift + ' · ' + inText(na.mins)
      : '알람 없음';
    var tm = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    var tmShift = shiftOf(iso(tm));
    var tmAlarm = alarmOf(tmShift);
    var alarms = ['일근', '조근', '야근'].map(function (s) {
      return '<div class="al"><span>' + s + '</span><b>' + alarmOf(s) + '</b></div>';
    }).join('');

    var eduList = (data && data.education) || [];
    var grid = [
      // 1) 연두 — 오늘의 교육 (TED 1 · AI 소식 3 · IT 신기술 1 · 경제·역사·과학 · 독서, 매일 06:00 갱신)
      '<article class="card card-mint">' +
        '<div class="card-head">' +
          '<span class="ci">' + eduCapOutline() + '</span>' +
          '<h2>교육<span class="en">Learning</span></h2>' +
        '</div>' +
        eduCapSvg(46) +
        '<div class="card-body">' +
          '<div class="edu-card-t">오늘의 추천 ' + (eduList.length || 8) + '편</div>' +
          '<div class="tiny muted edu-card-s">매일 6시 갱신</div>' +
          '<div class="edu-card-c">TED · AI · IT · 교양 · 독서</div>' +
        '</div>' +
        '<button class="pill pill-mint" data-sheet="edu">교육 보기 →</button>' +
      '</article>',

      // 2) 크림노랑 — 알람시계 (근무 알람)
      '<article class="card card-butter">' +
        '<div class="card-head">' +
          '<span class="ci"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#96682A" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13.4" r="7.2"/><path d="M12 10v3.6l2.3 1.4"/><path d="M5.4 5.2 3.2 7.4M18.6 5.2l2.2 2.2"/><path d="M6 21.4l1.2-1.6M18 21.4l-1.2-1.6" stroke-width="1.6"/></svg></span>' +
          '<h2>알람<span class="en">근무</span></h2>' +
        '</div>' +
        '<img class="card-illo" src="img/illo_alarm.png" alt="">' +
        '<div class="card-body">' +
          '<div style="font-size:23px;font-weight:800;letter-spacing:-1px;line-height:1.1" id="cardAlarmTime">' + naTime + '</div>' +
          '<div class="tiny" style="margin-top:1px">' + esc(naMeta) + '</div>' +
          '<div class="tiny muted">' + (tmAlarm ? '다음 ' + shortDate(tm) + ' ' + tmShift + ' ' + tmAlarm : '내일은 비번') + '</div>' +
        '</div>' +
        '<button class="pill pill-butter" id="shiftBtn">알람 설정하기 ▶</button>' +
      '</article>',

      // 3) 연보라 — 일정 & 노트 (삼성 노트 / 앱 내 음성 메모)
      '<article class="card card-lav">' +
        '<div class="card-head">' +
          '<span class="ci"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#5B3E86" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5.6 4.4h9.2L19 8.6V19a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 19V6A1.6 1.6 0 0 1 5.6 4.4z"/><path d="M14.4 4.6V9h4.4"/><path d="M7.6 13h7M7.6 16.4h4.6"/></svg></span>' +
          '<h2>일정 &amp; 노트<span class="en">Notes</span></h2>' +
        '</div>' +
        '<img class="card-illo" src="img/illo_notes.png" alt="">' +
        '<div class="card-body">' +
          '<div style="font-weight:800;font-size:13px;letter-spacing:-0.4px">' + dateLabel(d) + '</div>' +
          '<div class="tiny" style="display:flex;align-items:center;gap:6px;margin-top:2px">' + shiftBadge(todayShift) +
            '<span class="muted">' + (data.today.schedule && data.today.schedule.length ? esc(data.today.schedule[0]) : '일정 없음') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="pill-row">' +
          '<button class="pill pill-lav" id="notesBtn">노트 열기 →</button>' +
          '<button class="pill-mic" id="notesMicBtn" type="button" aria-label="음성으로 노트 적기" aria-pressed="false" title="말로 노트 적기">' +
            '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2.6" width="6" height="11" rx="3"/><path d="M5.6 11.2a6.4 6.4 0 0 0 12.8 0"/><path d="M12 17.6V21M9.2 21h5.6"/></svg>' +
          '</button>' +
        '</div>' +
      '</article>',

      // 4) 연분홍 — AI 어시스턴트 (피클 / 제미나이)
      '<article class="card card-pink">' +
        '<div class="card-head">' +
          '<span class="ci"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#8E4A44" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="12" rx="4"/><path d="M12 3.4v3.4"/><circle cx="9" cy="13" r="1.2" fill="#8E4A44" stroke="none"/><circle cx="15" cy="13" r="1.2" fill="#8E4A44" stroke="none"/><path d="M2.6 11v3M21.4 11v3"/></svg></span>' +
          '<h2>AI Assistant<span class="en">Pickle · Gemini</span></h2>' +
        '</div>' +
        '<img class="card-illo" src="img/illo_ai.png" alt="">' +
        '<div class="card-body">' +
          '<div class="tiny">무엇이든 물어보세요.<br>피클에게, 또는 제미나이로 바로.</div>' +
        '</div>' +
        '<div class="pill-row">' +
          '<button class="pill pill-pink pill-only" id="pickleBtn" aria-label="피클 앱 열기"><img class="pill-ic" src="img/pickle.png" alt="" width="24" height="24"></button>' +
          '<button class="pill pill-ghost pill-only" id="geminiBtn" aria-label="제미나이 열기"><img class="pill-ic" src="img/gemini.png" alt="" width="30" height="30"></button>' +
        '</div>' +
      '</article>'
    ];
    $('#grid').innerHTML = grid.join('');
  }

  /* ── 교육 카드 아이콘 (학사모) ─────────────────
     2026-12-01 사용자 요청: 할 일 카테고리를 교육으로 바꾸고, 아이콘은 학사모로. */
  function eduCapOutline() {
    return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#4E6B33" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M12 4.1 20.7 8.1 12 12.1 3.3 8.1z"/>' +
      '<path d="M6.5 10.3v3.1c0 1.5 2.5 2.7 5.5 2.7s5.5-1.2 5.5-2.7v-3.1"/>' +
      '<path d="M20.3 8.6v4.4"/><circle cx="20.3" cy="14.4" r="1.05"/></svg>';
  }
  function eduCapSvg(size) {
    var s = size || 46;
    return '<svg class="card-illo edu-cap" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M6.1 10.3v3.1a5.9 2.8 0 0 0 11.8 0v-3.1z" fill="#98BE74"/>' +
      '<path d="M12 3.5 21.3 7.9 12 12.3 2.7 7.9z" fill="#7FA85B"/>' +
      '<path d="M20.9 8.5v4.8" fill="none" stroke="#5D8340" stroke-width="1.25" stroke-linecap="round"/>' +
      '<circle cx="20.9" cy="14" r="1.15" fill="#E5BA4E"/>' +
      '</svg>';
  }

  /* ── 렌더: 오늘의 교육 (data.json education 8편) ── */
  var EDU_SECTIONS = [
    { cat: 'TED', name: 'TED 최신', num: '1', note: '오늘 볼 강연 한 편' },
    { cat: 'AI 소식', name: 'AI 최근 소식', num: '2', note: '요즘 AI 흐름' },
    { cat: 'IT 신기술', name: 'IT기기 신기술', num: '3', note: '새로 나온 기기·기술' },
    { cat: '경제·역사·과학', name: '경제·역사·과학 학습', num: '4', note: 'BODA · 제목없음TV · 지구본연구소' },
    /* 2026-12-01 사용자 요청: "교육에 독서 넣자. 유튜브 책 읽어주기 넣어주면 됨." */
    { cat: '독서', name: '독서 · 유튜브 책 읽어주기', num: '5', note: '책 낭독 · 오디오북' }
  ];
  function kstYmd(d) {
    try { return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }); }
    catch (e) { return d.toISOString().slice(0, 10); }
  }
  function eduDate(s) {
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d.getTime())) return '';
    var ymd = kstYmd(d);
    if (ymd === kstYmd(new Date())) return '오늘';
    if (ymd === kstYmd(new Date(Date.now() - 86400000))) return '어제';
    try {
      if (d.getFullYear() !== new Date().getFullYear()) {
        return d.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric' });
      }
      return d.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' });
    } catch (e) { return ymd.slice(5).replace('-', '/'); }
  }
  function eduItemHtml(v) {
    var id = String(v.id || '');
    var url = v.url || ('https://www.youtube.com/watch?v=' + id);
    var thumb = v.thumb || ('https://i.ytimg.com/vi/' + id + '/hqdefault.jpg');
    return '<a class="edu-item" href="' + esc(url) + '" target="_blank" rel="noopener">' +
      '<span class="edu-thumb"><img src="' + esc(thumb) + '" alt="" loading="lazy" width="320" height="180"></span>' +
      '<span class="edu-txt">' +
        '<span class="edu-badge">' + esc(v.category || '') + '</span>' +
        '<b class="edu-title">' + esc(v.title || '') + '</b>' +
        '<span class="edu-meta">' + esc(v.channel || '') + (v.publishedAt ? ' · ' + esc(eduDate(v.publishedAt)) : '') + '</span>' +
      '</span>' +
    '</a>';
  }
  function renderEdu() {
    var body = $('#eduBody');
    if (!body) return;
    var list = (data && data.education) || [];
    if (!list.length) {
      body.innerHTML = '<div class="panel" style="margin-top:12px">오늘의 교육 영상을 아직 받지 못했어요.<br>' +
        '<span class="tiny muted">매일 아침 6시에 새로 채워집니다. 잠시 뒤 다시 열어 주세요.</span></div>';
      return;
    }
    var used = {};
    var html = EDU_SECTIONS.map(function (s) {
      var items = list.filter(function (v) { return String(v.category || '') === s.cat; });
      items.forEach(function (v) { used[v.id] = 1; });
      if (!items.length) return '';
      return '<div class="edu-sec">' +
        '<div class="edu-sh"><h4><i class="edu-num">' + s.num + '</i>' + esc(s.name) +
          (items.length > 1 ? '<em>' + items.length + '</em>' : '') + '</h4>' +
          '<span>' + esc(s.note) + '</span></div>' +
        items.map(eduItemHtml).join('') +
      '</div>';
    }).join('');
    var rest = list.filter(function (v) { return !used[v.id]; });
    if (rest.length) {
      html += '<div class="edu-sec"><div class="edu-sh"><h4><i class="edu-num">＋</i>그 밖의 추천</h4><span></span></div>' +
        rest.map(eduItemHtml).join('') + '</div>';
    }
    body.innerHTML = html;
    var sub = $('#eduSub');
    if (sub) sub.textContent = '추천 ' + list.length + '편 · 매일 6시 갱신';
    var hero = $('#eduHeroTitle');
    if (hero) hero.textContent = '오늘의 추천 ' + list.length + '편';
  }

  /* ── 인베스팅닷컴 바로가기 (2026-12-03 사용자 요청) ─────────────
     "시황 누르면 거기 지수, 종목 인베스팅닷컴 이동되게"
     시황·브리핑·종합에 나오는 지수·종목·원자재·환율·채권·가상자산·야간선물을 누르면
     kr.investing.com 의 해당 페이지가 새 탭에서 열린다. 경로(slug)는 2026-12-03
     kr.investing.com 페이지에서 하나씩 확인했고, 이름이 조금 달라도 걸리도록 정규식으로 잇는다.
     가상자산은 통화를 URL에 박아 USD 페어(btc-usd·eth-usd)로 연다 — 통화 선택이 남아 있는
     브라우저에서는 /crypto/bitcoin 이 유로(EUR)로 열려서 2026-12-03 사용자 요청으로 고정했다.
     목록에 없는 이름이 들어오면 인베스팅닷컴 검색으로 보내 클릭이 헛돌지 않게 한다. */
  var INV_ROOT = 'https://kr.investing.com';
  var INV_ARW = '<span class="inv-arw" aria-hidden="true">↗</span>';
  var INV_ROUTES = [
    /* 2026-12-03 사용자 요청(#인기 종목): 인베스팅닷컴 '인기 종목'의 미국 종목·선물·원자재·환율.
       이름에 다른 낱말이 섞여도(SOXL⊃SOX, SK하이닉스 ADR⊃SK하이닉스) 먼저 걸리게 위에서부터 둔다. */
    { re: /us\s*tech\s*100|나스닥\s*100|ndx|nq=f/i,        p: '/indices/nq-100-futures' },
    { re: /us\s*500|us500|es=f/i,                          p: '/indices/us-spx-500-futures' },
    { re: /sk\s*hynix|sk하이닉스[^|]*(adr|skhy)|skhy/i,     p: '/equities/sk-hynix-adr' },
    { re: /soxl|direxion/i,                                p: '/etfs/direxion-dly-semiconductor-bull-3x' },
    { re: /엔비디아|nvidia|nvda/i,                          p: '/equities/nvidia-corp' },
    { re: /마이크론|micron|\bmu\b/i,                        p: '/equities/micron-tech' },
    { re: /테슬라|tesla|tsla/i,                             p: '/equities/tesla-motors' },
    { re: /천연가스|natural\s*gas|ng=f/i,                  p: '/commodities/natural-gas' },
    { re: /은\s*\(|^은|silver|si=f/i,                      p: '/commodities/silver' },
    { re: /엔\s*\/\s*원|jpy\s*\/?\s*krw/i,                  p: '/currencies/jpy-krw' },
    { re: /달러\s*\/\s*엔|usd\s*\/?\s*jpy/i,                p: '/currencies/usd-jpy' },
    { re: /야간|k200|kospi\s*200\s*(선물|futures)/i,      p: '/indices/korea-200-futures' },  // 야간 종가·야간 고가/저가
    { re: /코스피\s*200|kospi\s*200|ks200/i,              p: '/indices/kospi-200' },
    { re: /코스닥|kosdaq|kq11/i,                          p: '/indices/kosdaq' },
    { re: /코스피|kospi|ks11/i,                           p: '/indices/kospi' },
    { re: /다우|dow/i,                                    p: '/indices/us-30' },
    { re: /s&p|스탠더드|us500/i,                          p: '/indices/us-spx-500' },
    { re: /나스닥|nasdaq/i,                               p: '/indices/nasdaq-composite' },
    { re: /필라델피아|sox/i,                              p: '/indices/phlx-semiconductor' },
    { re: /삼성전자|005930/i,                             p: '/equities/samsung-electronics-co-ltd' },
    { re: /하이닉스|000660/i,                             p: '/equities/sk-hynix-inc' },
    { re: /비트코인|btc/i,                                p: '/crypto/bitcoin/btc-usd' },  // USD 고정(유로 방지)
    { re: /이더리움|eth/i,                                p: '/crypto/ethereum/eth-usd' },  // USD 고정(유로 방지)
    { re: /금\s*현물|xau/i,                               p: '/currencies/xau-usd' },
    { re: /국채|채권|금리|10\s*년물|t-note|t-bond/i,       p: '/rates-bonds/us-10-yr-t-note' },
    { re: /달러\s*인덱스|달러지수|dxy/i,                   p: '/currencies/us-dollar-index' },
    { re: /원\s*\/\s*달러|달러\s*\/\s*원|usd\s*\/?\s*krw/i, p: '/currencies/usd-krw' },
    { re: /브렌트|brent/i,                                p: '/commodities/brent-oil' },
    { re: /wti|원유|유가|crude/i,                          p: '/commodities/crude-oil' },
    { re: /금|gold|comex/i,                               p: '/commodities/gold' }
  ];
  function invPath(name) {
    var n = String(name == null ? '' : name).trim();
    if (!n) return null;
    for (var i = 0; i < INV_ROUTES.length; i++) {
      if (INV_ROUTES[i].re.test(n)) return INV_ROUTES[i].p;
    }
    return null;
  }
  function invUrl(name) {
    var p = invPath(name);
    var n = String(name == null ? '' : name).trim();
    return p ? (INV_ROOT + p) : (INV_ROOT + '/search/?q=' + encodeURIComponent(n));
  }
  /* 행 하나를 <a>로 감싸 새 탭에서 인베스팅닷컴을 연다 */
  function invLink(cls, name, inner, tag) {
    var t = tag || 'a';
    return '<' + t + ' class="' + cls + '" href="' + esc(invUrl(name)) + '" target="_blank" rel="noopener noreferrer"' +
      ' title="' + esc(String(name == null ? '' : name) + ' — 인베스팅닷컴에서 보기') + '">' + inner + '</' + t + '>';
  }

  /* ── 브리핑 항목 → 실제 뉴스·날씨로 (2026-12-04 사용자 요청) ─────────────
     "브리핑에서 오늘의 뉴스, 날씨 이런것도 어플로 이동하게 누르면 이동하게 해주고,
      추적중도 링크 누르면 뉴스로 이동하게 해줘."
     · data.json 기사에 url이 있으면 그 기사로, 없으면(추적 중처럼 url이 없는 항목)
       제목으로 네이버 뉴스 '최신순' 검색 주소를 화면에서 만들어 보낸다.
       → data.json이 매일 06:00에 통째로 새로 만들어져도 빠짐없이 눌린다. */
  function newsQuery(title) {
    var t = String(title == null ? '' : title);
    var head = t.split(/\s*[—–]\s*|\s*\|\s*/)[0];        // '—' 앞이 핵심어인 경우가 많다
    if (head && head.replace(/\s+/g, '').length >= 6) t = head;
    t = t.replace(/[\[\]{}()<>「」『』"'“”‘’]/g, ' ').replace(/·/g, ' ').replace(/\s+/g, ' ').trim();
    if (t.length > 60) t = t.slice(0, 60).replace(/\s+\S*$/, '');
    return t;
  }
  function newsSearchUrl(title, latest) {
    var q = newsQuery(title) || '오늘의 뉴스';
    return 'https://search.naver.com/search.naver?where=news' + (latest ? '&sort=1' : '') +
      '&query=' + encodeURIComponent(q);
  }
  /* 기사·추적 항목 하나의 이동 주소 — url이 있으면 원문, 없으면 제목 검색 */
  function itemUrl(o, latest) {
    var u = o && (o.url || o.link || o.href);
    if (u && /^https?:/i.test(String(u))) return String(u);
    return newsSearchUrl((o && (o.title || o.t)) || '', latest);
  }
  var GO_ARW = '<span class="go-arw" aria-hidden="true">↗</span>';     // 새 탭(기사·날씨로)
  var IN_ARW = '<span class="go-arw in" aria-hidden="true">›</span>';   // 앱 안 다른 화면으로

  /* ── 인베스팅닷컴 '인기 종목'에만 있는 지표 채우기 (2026-12-03 사용자 요청) ────────
     사용자가 인베스팅닷컴 인기 종목 화면 사진을 보내며 "시황에 빠진 항목 모두 추가"라고 했다.
     data.json은 매일 06:00에 통째로 새로 만들어지므로 거기에 넣으면 사라진다 → 화면에서 채운다.
     이미 같은 이름이 있으면(앞으로 data.json이 실어 보내도) 두 번 넣지 않는다. */
  var MK_EXTRA_GROUPS = [
    { title: '지수 선물', anchor: /미국\s*증시/, note: 'CME 미국 지수 선물 · 실시간', rows: [
      { name: 'US Tech 100', sub: '나스닥100 선물 (NQ)', value: '—' },
      { name: 'US 500', sub: 'S&P 500 선물 (ES)', value: '—' }
    ] },
    { title: '인기 종목', anchor: /지수\s*선물/, note: '미국 정규장 · 시간외(애프터) 병기', rows: [
      { name: '엔비디아 (NVDA)', value: '—', ext: true },
      { name: '마이크론 테크놀로지 (MU)', value: '—', ext: true },
      { name: '테슬라 (TSLA)', value: '—', ext: true },
      { name: 'SOXL (반도체 3배)', sub: 'Direxion Daily Semiconductor Bull 3X', value: '—', ext: true },
      { name: 'SK하이닉스 ADR (SKHY)', sub: '나스닥 ADR · 국내 SK하이닉스와 별개', value: '—', ext: true }
    ] }
  ];
  var MK_EXTRA_ROWS = [
    { in: /원자재/, rows: [
      { name: '은 (SI)', sub: 'SI 선물', value: '—' },
      { name: '천연가스 (NG)', sub: 'NG 선물', value: '—' }
    ] },
    { in: /금리/, rows: [
      { name: '엔/원', sub: '1엔당 원화 (JPY/KRW)', value: '—' },
      { name: '달러/엔', sub: 'USD/JPY', value: '—' }
    ] }
  ];
  function mkExtraRow(r) {
    var o = { name: r.name, sub: r.sub || '', value: r.value || '—' };
    if (r.ext) o.ext = true;
    return o;
  }
  function ensureMarketExtras(m) {
    if (!m || !Array.isArray(m.groups)) return false;
    var changed = false;
    function has(name) {
      for (var i = 0; i < m.groups.length; i++) {
        var rows = m.groups[i].rows || [];
        for (var j = 0; j < rows.length; j++) if (String(rows[j].name).trim() === name) return true;
      }
      return false;
    }
    function groupOf(re) {
      for (var i = 0; i < m.groups.length; i++) if (re.test(String(m.groups[i].title || ''))) return m.groups[i];
      return null;
    }
    MK_EXTRA_ROWS.forEach(function (spec) {
      var g = groupOf(spec.in);
      if (!g) return;
      spec.rows.forEach(function (r) { if (!has(r.name)) { g.rows.push(mkExtraRow(r)); changed = true; } });
    });
    MK_EXTRA_GROUPS.forEach(function (spec) {
      var g = groupOf(new RegExp('^' + String(spec.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
      if (!g) {
        g = { title: spec.title, note: spec.note, rows: [] };
        var at = -1;
        for (var i = 0; i < m.groups.length; i++) if (spec.anchor.test(String(m.groups[i].title || ''))) at = i;
        if (at >= 0) m.groups.splice(at + 1, 0, g); else m.groups.push(g);
        changed = true;
      }
      spec.rows.forEach(function (r) { if (!has(r.name)) { g.rows.push(mkExtraRow(r)); changed = true; } });
    });
    return changed;
  }

  /* ── 렌더: 시황 ─────────────────────────────── */
  function renderMarket() {
    var m = data.market;
    ensureMarketExtras(m);
    $('#marketHero').innerHTML = invLink('hero hero-inv', m.hero.name,
      '<span class="lbl">' + esc(m.hero.name) + ' · ' + esc(marketHeroLabel()) + INV_ARW + '</span>' +
      '<span class="big"><b>' + esc(m.hero.value) + '</b><span class="chip ' + pctClass(m.hero.pct) + '">' + pctText(m.hero.pct) + '</span></span>' +
      '<p>' + esc(m.hero.sub) + '</p>');

    var groupsHtml = (m.groups || []).map(function (g) {
      var rows = g.rows.map(function (r) {
        var chip = r.pct == null ? '<span class="chip flat">—</span>' : '<span class="chip ' + pctClass(r.pct) + '">' + pctText(r.pct) + '</span>';
        return invLink('row row-inv', r.name,
          '<span class="nm">' + esc(r.name) + INV_ARW + (r.sub ? '<i>' + esc(r.sub) + '</i>' : '') + '</span>' +
          (r.value && r.value !== '—' ? '<span class="vl">' + esc(r.value) + '</span>' : '') + chip);
      }).join('');
      var gnote = (marketLiveFresh() && /^국내\s*주요\s*종목/.test(String(g.title))) ? '코스피 현재가 · 실시간' : (g.note || '');
      return '<div class="sec"><div class="sec-head sub-below"><h3 style="font-size:14.5px">' + esc(marketGroupTitle(g.title)) + '</h3><span>' + esc(gnote) + '</span></div><div class="panel">' + rows + '</div></div>';
    }).join('');
    $('#marketGroups').innerHTML = groupsHtml +
      '<p class="inv-hint">↗ 지수·종목·원자재·환율을 누르면 인베스팅닷컴에서 바로 열립니다</p>';

    $('#marketAsOf').textContent = marketAsOfText();
    $('#marketNotes').innerHTML = (m.notes || []).map(function (n) {
      return '<h4>' + esc(n.title) + '</h4><p style="margin:0;font-size:12.5px;line-height:1.65;color:#6F6858">' + esc(n.body) + '</p>';
    }).join('') || '<div class="tiny muted">정리된 메모가 없습니다.</div>';
  }

  /* ── 렌더: 캘린더 ───────────────────────────── */
  function renderCalendar() {
    var today = new Date();
    var todayShift = shiftOf(iso(today));
    var na = nextAlarm();

    $('#todayCard').innerHTML =
      '<div class="today-card">' +
        '<div class="dt">' + dateLabel(today) + ' · ' + esc((data.weather && data.weather.place) || '목동') + ' ' + esc((data.weather && data.weather.now) || '') + '</div>' +
        '<div class="line">' + shiftBadge(todayShift) +
          '<span class="al">' + (alarmOf(todayShift) ? '알람 ' + alarmOf(todayShift) : '알람 없음') + '</span>' +
        '</div>' +
        '<div class="sub">' + (data.today.schedule && data.today.schedule.length
          ? data.today.schedule.map(esc).join(' · ')
          : '오늘 잡힌 일정은 없습니다. ' + esc((data.weather && data.weather.sky) || '') + ' · 최고 ' + esc((data.weather && data.weather.high) || '') + ' / 최저 ' + esc((data.weather && data.weather.low) || '')) + '</div>' +
      '</div>';

    // 알람시계
    var alarms = ['일근', '조근', '야근'].map(function (s) {
      return '<div class="al"><span>' + s + '</span><b>' + alarmOf(s) + '</b></div>';
    }).join('');
    $('#alarmPanel').innerHTML =
      '<div class="alarm-box">' +
        '<div><div class="alarm-time" id="alarmTime">' + (na ? na.time : '—') + '</div>' +
        '<div class="alarm-meta">' + (na ? (na.today ? '오늘 ' : shortDate(parseISO(na.dateStr)) + ' ') + na.shift + ' 출근 · ' + inText(na.mins) : '예정된 알람이 없습니다') + '</div></div>' +
        '<img src="img/illo_alarm.png" alt="" style="width:62px;height:62px;object-fit:contain;margin-left:auto">' +
      '</div>' +
      '<div class="alarm-list">' + alarms + '</div>' +
      '<button class="pill pill-butter" id="shiftAppBtn" style="margin-top:12px">근무표 열기 ▶</button>';

    // 근무표 14일
    var rows = '';
    var first = null, last = null;
    for (var i = 0; i < 14; i++) {
      var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      var ds = iso(d);
      if (i === 0) first = d;
      last = d;
      var sh = shiftOf(ds);
      var al = alarmOf(sh);
      rows += '<div class="shift-day ' + shiftTone(sh) + (i === 0 ? ' is-today' : '') + '" data-cal="' + ds + '" role="button" tabindex="0" aria-label="' + esc(dateLabel(d) + ' ' + sh + ' 근무 수정') + '">' +
        '<div class="d">' + (i === 0 ? '오늘' : shortDate(d)) + '<i>' + (i === 0 ? dateLabel(d) : '') + '</i></div>' +
        shiftBadge(sh) +
        '<div class="t">' + (al || '—') + '</div></div>';
    }
    $('#shiftPanel').innerHTML = '<div class="shift-list">' + rows + '</div>';
    if (first && last) $('#shiftRange').textContent = shortDate(first) + ' ~ ' + shortDate(last);

    renderMonth();                     // 2026-12-01: 월 달력 — 날짜를 누르면 그날 근무를 고친다

    // 주요 일정
    $('#upcomingPanel').innerHTML = '<div class="upcoming">' + (data.upcoming || []).map(function (u) {
      return '<div class="uc"><div class="dt">' + esc(u.date) + '</div><div class="tt">' + esc(u.title) + (u.note ? '<i>' + esc(u.note) + '</i>' : '') + '</div></div>';
    }).join('') + '</div>';

    $('#shiftLink').innerHTML =
      '<p style="margin:0;font-size:12.5px;line-height:1.65;color:#6F6858">근무표 열기(kbs-4shift)의 근무를 그대로 따르고, 일근 → 야근 → 조근 → 비번 4일 주기로 계산합니다. 대근·휴가는 근무표 변경 내역을 반영해요.</p>' +
      '<p id="shiftMasterInfo" style="margin:7px 0 0;font-size:10.5px;line-height:1.5;color:#A29A88">' + esc(shiftMasterLabel()) + '</p>' +
      '<button class="pill pill-ghost" id="shiftMasterSync" style="margin-top:10px">근무표에서 새로 받기</button>';
  }
  function shiftMasterLabel() {
    if (!SHIFT_MASTER.updatedAt && !SHIFT_MASTER.version) return '근무표에서 받아 둔 값이 아직 없어 data.json 값으로 보여 줍니다.';
    return '근무표 ' + (SHIFT_MASTER.version ? 'v' + SHIFT_MASTER.version : '') +
      (SHIFT_MASTER.updatedAt ? ' · ' + String(SHIFT_MASTER.updatedAt).replace(' ', ' ') : '') + ' 기준';
  }

  /* ── 렌더: 월 달력 (2026-12-01) ────────────────
     날짜 칸을 누르면 그날 근무를 고치는 시트가 열린다. 칸에는 짧은 근무 이름을 성격별 색으로운다. */
  var CAL = { y: null, m: null, sel: null };
  function calEnsure() {
    if (CAL.y != null) return;
    var t = new Date();
    CAL.y = t.getFullYear();
    CAL.m = t.getMonth();
  }
  function renderMonth() {
    var box = $('#calPanel');
    if (!box) return;
    calEnsure();
    var y = CAL.y, m = CAL.m;
    $('#calMonth').textContent = y + '년 ' + (m + 1) + '월';
    var startPad = new Date(y, m, 1).getDay();
    var days = new Date(y, m + 1, 0).getDate();
    var todayStr = iso(new Date());
    var html = '<div class="cal-wd">' + WD.map(function (w, i) {
      return '<span class="' + (i === 0 ? 'sun' : i === 6 ? 'sat' : '') + '">' + w + '</span>';
    }).join('') + '</div><div class="cal-grid">';
    for (var p = 0; p < startPad; p++) html += '<span class="cal-cell empty"></span>';
    for (var d = 1; d <= days; d++) {
      var ds = y + '-' + pad(m + 1) + '-' + pad(d);
      var sh = shiftOf(ds);
      var dow = (startPad + d - 1) % 7;
      var cls = 'cal-cell ' + shiftTone(sh) +
        (shiftIsDaegun(sh) ? ' is-dg' : '') +
        (ds === todayStr ? ' is-today' : '') +
        (ds === CAL.sel ? ' is-sel' : '') +
        (dow === 0 ? ' sun' : dow === 6 ? ' sat' : '');
      html += '<button type="button" class="' + cls + '" data-cal="' + ds + '" aria-label="' + esc((m + 1) + '월 ' + d + '일 ' + sh + ' · 근무 수정') + '">' +
        '<b>' + d + '</b>' + shortShiftHtml(sh) + '</button>';
    }
    html += '</div>';
    html += '<p class="cal-hint">날짜를 누르면 그날 근무를 바로 고칠 수 있어요. ' +
      (Object.keys(SHIFT_OVR).length ? '직접 고친 날 ' + Object.keys(SHIFT_OVR).length + '일.' : '') + '</p>';
    box.innerHTML = html;
  }
  function calMove(delta) {
    calEnsure();
    var d = new Date(CAL.y, CAL.m + delta, 1);
    CAL.y = d.getFullYear();
    CAL.m = d.getMonth();
    renderMonth();
  }

  /* ── 날짜별 근무 수정 시트 ────────────────────────
     사용자 지시: "수정할 수 있게도 해줘. 일근+야근대근 이럴 수 있거든."
     → 기본 근무 10가지 한 번에 고르기 + 조합 만들기(기본+추가) + 직접 입력 + 기본값 되돌리기. */
  var SE = { date: '', base: '', extras: [] };
  var SE_BASE = ['일근', '야근', '조근', '비번'];
  var SE_EXTRA = ['야근대근', '일근대근', '조근대근', '일근휴가', '야근휴가', '조근휴가'];
  function seComboValue() {
    var parts = [];
    if (SE.base) parts.push(SE.base);
    SE.extras.forEach(function (x) { if (x && x !== SE.base) parts.push(x); });
    return parts.join('+') || '비번';
  }
  function openShiftEdit(ds) {
    if (!ds) return;
    SE.date = ds;
    CAL.sel = ds;
    var d = parseISO(ds);
    CAL.y = d.getFullYear();
    CAL.m = d.getMonth();
    seInitCombo(shiftOf(ds));
    openSheet('shiftEdit');
    renderShiftEdit();
    renderMonth();
  }
  /* 지금 근무 이름을 '기본 + 더하기'로 나눠 조합 만들기 칸에 올린다 */
  function seInitCombo(val) {
    var parts = String(val == null ? '' : val).split('+').map(function (s) { return s.trim(); }).filter(Boolean);
    SE.base = parts.filter(function (p) { return SE_BASE.indexOf(p) >= 0; })[0] || '';
    SE.extras = parts.filter(function (p) { return SE_BASE.indexOf(p) < 0; });
  }
  function seSave(ds, val, msg) {
    if (!ds) return;
    shiftSetOvr(ds, val);
    CAL.sel = ds;
    seInitCombo(shiftOf(ds));
    if (data) renderAll();            // 달력·홈 근무 뱃지·알람 카드·오늘·다가오는 일정까지 다시 그린다
    renderShiftEdit();
    toast(msg || (shiftOf(ds) + '으로 저장했어요'), 2000);
  }
  function renderShiftEdit() {
    var ds = SE.date;
    var box = $('#seBody');
    if (!ds || !box) return;
    var d = parseISO(ds);
    $('#seDate').textContent = dateLabel(d);
    var cur = shiftOf(ds);
    var al = alarmOf(cur);
    var mine = !!SHIFT_OVR[ds];

    var html = '';
    html += '<div class="se-cur">' + shiftBadge(cur) +
      '<span class="al">' + (al ? '알람 ' + al : '알람 없음') + '</span>' +
      '<span class="src">' + (mine ? '직접 고침' : '근무표') + '</span></div>';

    /* 2026-12-01 사용자 지시: "일근 조근 야근 버튼을 눌러서 수정가능하게. 선택 또는 직접입력으로."
       → 기본 근무 네 칸을 크게 두고, 누르면 그 자리에서 저장한다. */
    html += '<span class="se-lab">근무 선택 · 누르면 바로 저장</span>';
    html += '<div class="se-grid se-grid4">' +
      ['일근', '조근', '야근', '비번'].map(function (s) {
        return '<button type="button" class="se-chip ' + shiftTone(s) + (cur === s ? ' on' : '') + '" data-se-set="' + s + '">' + s + '</button>';
      }).join('') + '</div>';

    html += '<span class="se-lab" style="margin-top:12px">대근 · 휴가 (한 번에)</span>';
    html += '<div class="se-grid">' +
      ['일근대근', '야근대근', '조근대근', '일근휴가', '야근휴가', '조근휴가'].map(function (s) {
        return '<button type="button" class="se-chip ' + shiftTone(s) + (cur === s ? ' on' : '') + '" data-se-set="' + s + '">' + shiftNameHtml(s) + '</button>';
      }).join('') + '</div>';

    html += '<div class="dr-title">조합 만들기 (일근+야근대근)</div><div class="se-combo">';
    html += '<span class="lbl">기본 근무</span><div class="row">' +
      SE_BASE.map(function (s) {
        return '<button type="button" class="' + (SE.base === s ? 'on' : '') + '" data-se-base="' + s + '">' + s + '</button>';
      }).join('') +
      '<button type="button" class="' + (SE.base === '' ? 'on' : '') + '" data-se-base="">없음</button></div>';
    html += '<span class="lbl" style="margin-top:8px">더하기 (여러 개 가능)</span><div class="row">' +
      SE_EXTRA.map(function (s) {
        return '<button type="button" class="' + (SE.extras.indexOf(s) >= 0 ? 'on' : '') + '" data-se-extra="' + s + '">' + s + '</button>';
      }).join('') + '</div>';
    html += '<div class="se-prev">' + shiftBadge(seComboValue()) +
      '<span class="pv">이 조합으로</span>' +
      '<button type="button" class="pill pill-mint" id="seSaveCombo" style="margin:0 0 0 auto;width:auto;padding:0 14px;height:32px">저장</button></div>';
    html += '</div>';

    html += '<div class="dr-title">직접 입력</div><div class="se-input">' +
      '<input id="seText" type="text" autocomplete="off" autocapitalize="off" enterkeyhint="done" ' +
      'placeholder="예) 일근+야근대근" value="' + esc(cur) + '" aria-label="그날 근무 직접 입력">' +
      '<button type="button" id="seTextSave">저장</button></div>';

    html += '<button class="pill pill-ghost" id="seReset" style="margin-top:12px">근무표 기본값으로 되돌리기</button>';
    html += '<p class="se-note">' + (mine
      ? '이 날은 직접 고친 값(' + esc(cur) + ')으로 보여 줍니다. 되돌리면 근무표 값으로 돌아가요.'
      : '지금은 근무표 값입니다. 고치면 이 기기에 날짜별로 저장돼 달력·홈 근무·알람·할 일에 모두 반영됩니다.') + '</p>';
    box.innerHTML = html;
  }

  /* ── 렌더: 인사이트 ─────────────────────────── */
  /* 2026-12-08: 4색 톤(블루·세이지·플럼·골드)을 사알짝 — 맨 위 한눈 요약 타일과 맨 아래 딥네이비 요약 바.
     숫자는 모두 data.json의 기존 배열 길이에서만 센다(새 값·새 동작 없음). */
  var IN_BAR_ICON = '<span class="ib-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 3.6l1.9 4.7 4.7 1.9-4.7 1.9L12 16.8l-1.9-4.7L5.4 10.2l4.7-1.9z"/><path d="M17.6 16.2l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z"/></svg></span>';
  function renderInsights() {
    var d = new Date();
    $('#newsDate').textContent = (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
    var news = data.news || [];
    $('#newsPanel').innerHTML = news.map(function (n) {
      return '<a class="news" href="' + esc(n.url) + '" target="_blank" rel="noopener">' +
        '<span class="tag">' + esc(n.tag) + '</span>' +
        '<h5>' + esc(n.title) + '</h5>' +
        '<p>' + esc(n.summary) + '</p>' +
        '<div class="src">' + esc(n.source) + ' <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg></div>' +
      '</a>';
    }).join('');

    var trk = trackedItems();
    $('#trkCount').textContent = trk.length + '건';
    $('#trkPanel').innerHTML = trk.map(function (t, i) {
      return '<div class="trk"><span class="dot' + (i === 0 ? ' hot' : '') + '"></span><div>' +
        '<h5>' + esc(t.title) + '</h5><p>' + esc(t.detail) + '</p>' +
        (t.when ? '<span class="when">' + esc(t.when) + '</span>' : '') + '</div></div>';
    }).join('');

    var wait = waitingItems();
    $('#waitPanel').innerHTML = wait.map(function (w) {
      return '<div class="trk"><span class="dot"></span><div><h5 style="font-size:13px">' + esc(w.title) + '</h5><p>' + esc(w.detail) + '</p></div></div>';
    }).join('') || '<div class="tiny muted">대기 중인 건이 없습니다.</div>';

    /* 한눈 요약 타일 3개 — 뉴스·추적·결정 대기 건수 */
    var sumEl = $('#inSum');
    if (sumEl) {
      sumEl.innerHTML =
        '<div class="in-t t-blue"><span>경제뉴스</span><b>' + news.length + '</b><i>건</i></div>' +
        '<div class="in-t t-sage"><span>추적 중</span><b>' + trk.length + '</b><i>건</i></div>' +
        '<div class="in-t t-plum"><span>결정 대기</span><b>' + wait.length + '</b><i>건</i></div>';
    }

    /* 딥네이비 요약 바 — 오늘 챙길 것 한 줄 */
    var barEl = $('#inBar');
    if (barEl) {
      barEl.innerHTML = IN_BAR_ICON +
        '<span class="ib-tx"><b>오늘 챙길 것 <em>' + (news.length + trk.length + wait.length) + '</em>건</b>' +
        '<i>뉴스 ' + news.length + ' · 추적 ' + trk.length + ' · 결정 대기 ' + wait.length + '</i></span>';
    }
  }

  /* ══ 📰 경제신문 — 매일경제 전용 (2026-12-08 사용자 요청) ═════════════════════
     "매일경제만. 한국경제 없애고." · "PDF 이미지로 보이게도 해줘. 마음껏 확대해서 종이신문 보는 느낌으로."
     · 제호(제호·날짜 칩·1면 톱·체크리스트·한줄 메모)는 종이 신문 감성 그대로 두고,
       그 아래에 1면·2면 지면 이미지를 2열 카드로 놓고 탭하면 전체화면 확대 뷰어로 연다.
     · 지면 이미지는 매일경제가 로그인 없이 공개하는 1면·2면 JPG. 뷰어에는 e신문(digital.mk.co.kr)이
       확대할 때 쓰는 원본 `page/01_NN_BIG.jpg` (2,300×3,154, 300dpi)를 물린다(2026-12-09 확인).
       카드 썸네일만 resize(600×822)로 따로 받고, 예전 `01_NN_ORG.jpg`(1,150×1,577)는 절반 화질이다.
       PDF 지면보기는 로그인·결제가 필요해 쓰지 않는다(2026-12-08 확인).
     · 기사·URL·이미지 주소는 data.json 의 newspaper 값만 쓴다(화면에서 지어내지 않는다).
     · 체크 상태(기사별)·한줄 메모(날짜별)는 이 기기 localStorage 에만 저장한다. */
  var PAPER_CK_KEY = 'pickleOffice.paperCheck.v1';
  var PAPER_MEMO_KEY = 'pickleOffice.paperMemo.v1';
  var PAPER = { tab: 'page', day: 0, memoT: 0 };

  function pjLoad(key) {
    try {
      var o = JSON.parse(localStorage.getItem(key) || '{}');
      return (o && typeof o === 'object' && !(o instanceof Array)) ? o : {};
    } catch (e) { return {}; }
  }
  function pjSave(key, o) { try { localStorage.setItem(key, JSON.stringify(o)); } catch (e) {} }
  function paperN() { return (data && data.newspaper) || null; }
  function paperMK() {
    var n = paperN();
    return (n && (n.paper || (n.papers || [])[0])) || null;   // 예전 데이터(papers 배열)도 그대로 읽는다
  }
  function paperDays() {
    var n = paperN();
    var a = (n && n.days) || [];
    if (a.length) return a;
    var p = paperMK();
    if (n && p && n.date) {
      /* 옛 데이터로도 카드가 비지 않게 — 그날 1·2면 공개 이미지 주소를 만든다 */
      var u = 'https://wimg.mk.co.kr/mkde/' + n.date.replace(/-/g, '/') + '/page/01_';
      return [{ date: n.date, label: n.dateLabel || '', chip: n.chip || '', weekday: '', pages: 36, today: true,
        images: [{ face: '1면', page: 1, w: 2300, h: 3154, url: u + '01_BIG.jpg' },
                 { face: '2면', page: 2, w: 2300, h: 3154, url: u + '02_BIG.jpg' }] }];
    }
    return [];
  }
  function paperDay(i) { var a = paperDays(); return a[i] || a[0] || null; }
  /* 카드 썸네일 — 매일경제 이미지 서버의 resize(600×822)로 받는다.
     예전 300×411 은 2열 카드(안드로이드 DPR 2.6~3 이면 실제 440~510px)에 모자라 흐릿했다.
     600px 이면 카드에서 또렷하고 한 장 150KB 정도로 2장도 부담없다. 누르면 2,300px 원본. */
  function paperThumb(url) {
    var m = String(url || '').match(/^(https?:\/\/wimg\.mk\.co\.kr\/)mkde\//);
    return m ? (m[1] + 'resize/600/822/mkde/' + String(url).split('/mkde/')[1]) : url;
  }
  function paperDate() { var n = paperN(); return (n && n.date) || iso(new Date()); }
  function paperMemoGet() { return String(pjLoad(PAPER_MEMO_KEY)[paperDate()] || ''); }
  function paperMemoSet(v) {
    var o = pjLoad(PAPER_MEMO_KEY);
    if (v) o[paperDate()] = v; else delete o[paperDate()];
    pjSave(PAPER_MEMO_KEY, o);
  }
  function paperCkToggle(key) {
    var o = pjLoad(PAPER_CK_KEY);
    if (o[key]) delete o[key]; else o[key] = 1;
    pjSave(PAPER_CK_KEY, o);
    return !!o[key];
  }

  var PP_CK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.6 10 17.6 19 7.4"/></svg>';

  function paperMemoHTML() {
    return '<div class="pp-memo">' +
      '<div class="pp-memo-h"><b>한줄 메모</b><span data-paper-memo-state>자동 저장</span></div>' +
      '<textarea class="pp-memo-tx" data-paper-memo rows="3" placeholder="이 날 지면에서 챙길 것 한 줄" aria-label="지면 한줄 메모">' + esc(paperMemoGet()) + '</textarea>' +
      '</div>';
  }

  function renderPaper() {
    lnAutoSoon();                       // 🗞️ 실시간 뉴스 탭이면 5분 지났을 때 조용히 새로 받는다 (2026-12-09)
    if (PAPER_SRC === 'hk' && paperCur() === 'hk') { renderPaperHK(); return; }
    renderPaperMK();
  }

  function renderPaperMK() {
    var box = $('#paperBody');
    if (!box) return;
    var n = paperN(), p = paperMK(), days = paperDays();
    if (!p) {
      box.innerHTML = '<div class="pp">' + paperSwitchHTML() + '<div class="pp-empty"><b>매일경제 지면을 아직 받지 못했어요</b>' +
        '<span>잠시 뒤 새로고침하면 오늘 지면과 1·2면 이미지가 들어옵니다.</span></div></div>';
      return;
    }
    if (PAPER.day < 0 || PAPER.day >= days.length) PAPER.day = 0;
    var dk = paperDate();
    var ck = pjLoad(PAPER_CK_KEY);
    var day = paperDay(PAPER.day);
    var dayToday = !!(day && (day.today || day.date === dk));
    var h = '<div class="pp">' + paperSwitchHTML();
    /* 제호 — 실제 지면에서 뜬 매일경제 로고 + 주황 띠(img/mk-masthead.png) + 빨간 테두리 [신문보기] + 날짜·보관 안내 */
    h += '<div class="pp-mast">';
    h += '<div class="pp-title-row"><h1 class="pp-name"><img class="pp-logo" src="img/mk-masthead.png" width="196" height="68" alt="' + esc(p.name || '매일경제') + '"></h1>' +
      '<a class="pp-open" href="' + esc(p.paperUrl || '#') + '" target="_blank" rel="noopener" aria-label="매일경제 오늘 지면 열기">신문보기</a></div>';
    h += '<div class="pp-dateline">' + esc(n.dateLabel || '') + ' · 지면 ' + (days.length || 1) + '일 보관</div>';
    h += '</div>';

    /* 상단 2탭 */
    h += '<div class="pp-tabs" role="tablist">' +
      '<button class="pp-tab' + (PAPER.tab === 'live' ? '' : ' on') + '" type="button" role="tab" data-paper-tab="page" aria-selected="' + (PAPER.tab !== 'live') + '">📰 지면</button>' +
      '<button class="pp-tab' + (PAPER.tab === 'live' ? ' on' : '') + '" type="button" role="tab" data-paper-tab="live" aria-selected="' + (PAPER.tab === 'live') + '">🗞️ 실시간 뉴스</button>' +
      '</div>';

    if (PAPER.tab === 'live') {
      /* ── 실시간 경제뉴스 (매일경제만) ── */
      var list = (n.realtime || []).filter(function (x) { return !x.paper || /매일경제|매경/.test(x.paper); });
      h += '<div class="pp-live-hd"><b>실시간 경제뉴스</b><span>매일경제 최신 ' + list.length + '건</span></div>';
      h += lnBarHTML('mk');
      if (!list.length) {
        h += '<div class="pp-empty"><b>실시간 뉴스를 아직 받지 못했어요</b><span>🔄 새로고침을 누르면 지금 매일경제 기사를 바로 받아 옵니다.</span></div>';
      } else {
        h += '<div class="pp-live">' + list.map(function (x) {
          return '<a class="pp-li" href="' + esc(x.url) + '" target="_blank" rel="noopener">' +
            '<div class="pp-li-hd"><span class="pp-time">' + esc(x.when || '') + '</span>' +
            '<span class="pp-paper">매일경제</span></div>' +
            '<div class="pp-li-t">' + esc(x.title) + '</div>' +
            (x.summary ? '<p class="pp-li-d">' + esc(x.summary) + '</p>' : '') +
            '<div class="pp-li-go">원문 보기 ↗</div></a>';
        }).join('') + '</div>';
      }
      h += '<p class="pp-foot">매일경제 홈페이지의 최신 기사 중 경제·증시·부동산 소식만 골라 담았습니다.</p>';
      h += paperMemoHTML();
    } else {
      /* ── 지면: 3일 날짜 칩 + 그날 지면 머리 (제목 고딕 · 요약 타자체) ── */
      h += '<div class="pp-days" role="tablist" aria-label="지면 날짜">' + days.map(function (x, i) {
        var on = i === PAPER.day;
        return '<button class="pp-day' + (on ? ' on' : '') + '" type="button" role="tab" aria-selected="' + on + '" data-paper-day="' + i + '">' +
          '<b>' + esc(x.chip || '') + '</b>' +
          '<span>' + esc(x.weekday || '') + ' · ' + esc(String(x.pages || '')) + '면</span>' +
          '</button>';
      }).join('') + '</div>';

      h += '<div class="pp-dayhead">' +
        '<div class="pp-dh-l"><h2>' + esc(day.label || '') + '</h2>' + (dayToday ? '<span class="pp-today">TODAY</span>' : '') + '</div>' +
        '<div class="pp-dh-s">' + esc(String(day.pages || '')) + '면 · 1·2면 수록' + (dayToday ? '' : ' · 지난 지면') + '</div>' +
        '</div>';

      if (dayToday) {
        /* 1면 톱 — 신문 헤드라인 바 + 굵은 고딕 제목(요약은 CSS에서 타자체) */
        var lead = p.lead || (p.articles || [])[0];
        if (lead) {
          h += '<div class="pp-hero">' +
            '<div class="pp-hero-hd"><span>1면 톱</span><i>' + esc(p.name || '매일경제') + '</i></div>' +
            '<a href="' + esc(lead.url) + '" target="_blank" rel="noopener"><h2>' + esc(lead.title) + '</h2>' +
            (lead.deck ? '<p class="pp-deck">' + esc(lead.deck) + '</p>' : '') + '</a>' +
            '<div class="pp-hero-meta"><span class="pp-face">' + esc(lead.face || '1면') + '</span>' +
            '<a class="pp-go" href="' + esc(lead.url) + '" target="_blank" rel="noopener">원문 보기 ↗</a></div>' +
            '</div>';
        }

        /* 1면 주요 기사 체크리스트 */
        var arts = p.articles || [];
        h += '<div class="pp-sec"><h3>1면 주요 기사</h3><span>체크하며 보기 · ' + arts.length + '건</span></div>';
        h += '<div class="pp-list">' + arts.map(function (a) {
          var key = dk + '|' + a.id;
          var on = !!ck[key];
          return '<div class="pp-item' + (on ? ' on' : '') + '">' +
            '<button class="pp-ck" type="button" data-paper-check="' + esc(key) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + esc(a.title) + ' 읽음 표시">' + PP_CK + '</button>' +
            '<div class="pp-it">' +
            /* 제목 + 요약 전체가 기사 링크 — 2026-12-09 사용자 지시 "기사요약 부분 눌러도 기사로 이동" */
            '<a class="pp-it-lnk" href="' + esc(a.url) + '" target="_blank" rel="noopener">' +
            '<span class="pp-it-t">' + esc(a.title) + '</span>' +
            (a.summary ? '<p class="pp-it-d">' + esc(a.summary) + '</p>' : '') + '</a>' +
            '<div class="pp-it-m"><span class="pp-face">' + esc(a.face || '') + '</span>' +
            '<a class="pp-go" href="' + esc(a.url) + '" target="_blank" rel="noopener">원문 ↗</a></div>' +
            '</div></div>';
        }).join('') + '</div>';

        h += paperMemoHTML();
      } else {
        /* 지난 지면 — 기사 목록은 오늘 것만 있어서 이미지와 안내만 */
        h += '<div class="pp-past"><b>' + esc(day.label || '') + ' 지면</b>' +
          '<span>지난 지면은 1·2면 이미지로 봅니다. 오늘 기사 목록은 오늘 지면에 있어요.</span>' +
          '<button type="button" class="pp-past-btn" data-paper-day="0">오늘 지면 보기</button></div>';
      }

      /* 지면 이미지 2열 카드 — 탭하면 전체화면 확대 뷰어 */
      var imgs = day.images || [];
      h += '<div class="pp-sec pp-sec-pg"><h3>지면으로 보기</h3><span>탭해서 크게 · 두 손가락 확대</span></div>';
      h += '<div class="pp-pages">' + imgs.map(function (im, i) {
        return '<button class="pp-page" type="button" data-paper-page="' + i + '" aria-label="' + esc(im.face || (i + 1) + '면') + ' 크게 보기">' +
          '<span class="pp-page-im"><img src="' + esc(paperThumb(im.url)) + '" alt="' + esc((p.name || '매일경제') + ' ' + (day.chip || '') + ' ' + (im.face || '')) + '" loading="eager" decoding="async" onerror="this.onerror=null;this.src=\'' + esc(im.url) + '\'"></span>' +
          '<span class="pp-page-ft"><b>' + esc(im.face || (i + 1) + '면') + '</b><i>탭해서 크게</i></span>' +
          '<span class="pp-zoom-badge">확대</span>' +
          '</button>';
      }).join('') + '</div>';
      h += '<p class="pp-foot">지면 이미지는 매일경제가 공개하는 1면·2면 원본(2,300×3,154px, 300dpi)입니다.</p>';
    }

    h += '</div>';
    box.innerHTML = h;
  }

  /* ══ 📰 한국경제 — 매일경제와 똑같은 포맷 (2026-12-09 사용자 지시) ═══════════
     "잘안되네. 매일경제와 똑같은 포맷으로 꾸며줘. 아주 똑같이" · "한국경제 타이틀 이미지 신문에서 뽑아주고"
     · 매일경제 코너와 **같은 부품(pp-*)**만 쓴다 — 클래스 이름까지 같아서 글씨체·색·여백이 매일경제와 같다:
       제호(+신문보기) · 날짜·보관 안내 · 2탭(📰 지면 / 🗞️ 실시간 뉴스) · 날짜 칩 · TODAY · 1면 톱 ·
       1면 주요 기사 체크리스트 · 한줄 메모 · 지면 이미지 카드 · 전체화면 확대 뷰어
     · 데이터: data.json 의 newspaperHK (scripts/fetch_hankyung.py 가 매일 아침 수집)
       — days: 최근 발행일 3일, 그날 1~3면 이미지 (카드 썸네일 464px · 뷰어 300dpi 원본)
       — realtime: 한경 전체뉴스 RSS 최신 기사
       — faces: 나머지 면(증권·마켓·부동산 등) — 보조 접근용 목록
       — PDF 파일은 한경 유료(1개월·1일 결제) 전용이라 쓰지 않는다. PDF인 척하지 않는다.
     · 읽음 체크(1면 기사) · 한줄 메모(날짜)는 이 기기 localStorage 에만 저장 */
  /* 2026-12-09 사용자 지시 "한경 매경 순서 바꿔줘" — 경제신문에 들어가면 **한국경제가 먼저** 열린다.
     매일경제는 스위치 오른쪽 두 번째. (data.json 에 한경 지면이 아직 없으면 매일경제로 물러난다) */
  var PAPER_SRC = 'hk';
  var HK = { all: false };
  var HK_CK_KEY = 'pickleOffice.hkCheck.v1';
  var HK_MEMO_KEY = 'pickleOffice.hkMemo.v1';

  /* 지금 보여 줄 신문 — 한경 지면이 아직 없으면 매일경제로 물러난다(빈 화면 방지) */
  function paperCur() {
    if (PAPER_SRC !== 'hk') return 'mk';
    return (hkDays().length || !paperDays().length) ? 'hk' : 'mk';
  }

  /* 신문 고르기 스위치 — 글자 대신 각 신문 제호 이미지 (2026-12-09 사용자 지시)
     순서: [한국경제] [매일경제] — 2026-12-09 "한경 매경 순서 바꿔줘" */
  function paperSwitchHTML() {
    var cur = paperCur();
    return '<div class="psw" role="tablist" aria-label="신문 고르기">' +
      '<button class="psw-b' + (cur === 'hk' ? ' on' : '') + '" type="button" role="tab" aria-selected="' + (cur === 'hk') + '" data-paper-src="hk">' +
        '<img src="img/hk-masthead.png" alt="한국경제" width="110" height="27"></button>' +
      '<button class="psw-b' + (cur === 'mk' ? ' on' : '') + '" type="button" role="tab" aria-selected="' + (cur === 'mk') + '" data-paper-src="mk">' +
        '<img src="img/mk-masthead.png" alt="매일경제" width="78" height="27"></button>' +
      '</div>';
  }

  function hkN() { return (data && data.newspaperHK) || null; }
  function hkPaper() { var n = hkN(); return (n && n.paper) || null; }
  function hkDays() { var n = hkN(); return (n && n.days) || []; }
  function hkDay(i) { var a = hkDays(); return a[i] || a[0] || null; }
  function hkFaces() { var n = hkN(); return (n && n.faces) || []; }
  function hkFaceOf(code) {
    var a = hkFaces();
    for (var i = 0; i < a.length; i++) if (a[i].face === code) return a[i];
    return null;
  }
  function hkBadge(f) { return (f.part || String(f.face).charAt(0)) + f.no; }
  function hkName(f) { var n = (f && f.name) || ''; return n === '*' ? '특집' : n; }
  function hkToday() { var n = hkN(); return (n && n.date) || iso(new Date()); }

  function hkArtKey(face, id) { return hkToday() + '|' + face + '|' + id; }
  function hkArtOn(face, id) { return !!pjLoad(HK_CK_KEY)[hkArtKey(face, id)]; }
  function hkArtToggle(face, id) {
    var o = pjLoad(HK_CK_KEY), k = hkArtKey(face, id);
    if (o[k]) delete o[k]; else o[k] = 1;
    pjSave(HK_CK_KEY, o);
    return !!o[k];
  }
  function hkMemoGet() { return String(pjLoad(HK_MEMO_KEY)[hkToday()] || ''); }
  function hkMemoSet(v) {
    var o = pjLoad(HK_MEMO_KEY);
    if (v) o[hkToday()] = v; else delete o[hkToday()];
    pjSave(HK_MEMO_KEY, o);
  }
  /* 매일경제의 paperMemoHTML 과 같은 모양 — 저장 키만 한국경제 날짜로 따로 둔다 */
  function hkMemoHTML() {
    return '<div class="pp-memo">' +
      '<div class="pp-memo-h"><b>한줄 메모</b><span data-hk-memo-state>자동 저장</span></div>' +
      '<textarea class="pp-memo-tx" data-hk-memo rows="3" placeholder="이 날 지면에서 챙길 것 한 줄" aria-label="지면 한줄 메모">' + esc(hkMemoGet()) + '</textarea>' +
      '</div>';
  }

  /* ══ 🗞️ 실시간 뉴스 — 브라우저가 직접 받는 자동·수동 갱신 (2026-12-09 사용자 지시) ═══════════
     "자동으로 못하나? 안되면 새로고침 버튼 만들어줘"
     GitHub Actions schedule 이 멈춰 17:33 목록이 굳어 있어서, 이제 브라우저가 RSS 를 직접 받아 파싱한다.
     · 자동: 🗞️ 실시간 뉴스 탭을 열 때(경제신문 진입 포함) 마지막으로 받은 지 5분이 지났으면 백그라운드로 fetch
     · 수동: 목록 위 🔄 새로고침 — 캐시를 무시하고 즉시 다시 받는다(누르는 동안 ⏳ 갱신 중…, 중복 클릭 막음)
     · 통로: r.jina.ai 에 X-Return-Format: text 를 주면 원본 XML 이 그대로 오고 CORS 가 열린다(2026-12-09 실측 성공).
             안 되면 rss2json(JSON) 으로 물러난다. allorigins(522)·codetabs(521) 는 그날 죽어 있었고
             corsproxy.io·cors.lol 은 API 키를 요구해 쓸 수 없다.
     · 한국경제 all-news → 실패하면 경제·금융·부동산 피드 / 매일경제는 경제·기업·증권·부동산 4피드 병합
     · 실패해도 data.json 목록을 그대로 둔다(받은 것만 교체 — 화면이 비지 않는다)
     · 기기에 마지막 성공본을 남겨, 다음에 열 때 data.json(06:00·17:33)보다 새것이면 그것부터 보여 준다 */
  var LN_TTL = 5 * 60 * 1000;
  var LN_KEY = 'pickleOffice.liveNews.v1';
  var LN = { hk: { at: 0, busy: false, err: '' }, mk: { at: 0, busy: false, err: '' } };
  var LN_FEEDS = {
    hk: ['https://www.hankyung.com/feed/all-news',
      'https://www.hankyung.com/feed/economy',
      'https://www.hankyung.com/feed/finance',
      'https://www.hankyung.com/feed/realestate'],
    mk: ['https://www.mk.co.kr/rss/30100041/',
      'https://www.mk.co.kr/rss/50100032/',
      'https://www.mk.co.kr/rss/50200011/',
      'https://www.mk.co.kr/rss/50300009/']
  };

  function lnPaperName(src) { return src === 'hk' ? '한국경제' : '매일경제'; }
  function lnPad(n) { return (n < 10 ? '0' : '') + n; }
  function lnHM(d) {
    var t = new Date(d.getTime() + 9 * 3600 * 1000);       // 기기 시간대와 상관없이 KST 로 적는다
    return lnPad(t.getUTCHours()) + ':' + lnPad(t.getUTCMinutes());
  }
  function lnIso(d) { var t = new Date(d.getTime() + 9 * 3600 * 1000); return t.toISOString().slice(0, 19) + '+09:00'; }
  function lnUnesc(s) {
    return String(s == null ? '' : s)
      .replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  function lnText(s) {
    var t = String(s == null ? '' : s).replace(/<!\[CDATA\[|\]\]>/g, ' ');
    t = lnUnesc(t.replace(/<[^>]*>/g, ' '));
    return t.replace(/\s+/g, ' ').trim();
  }
  /* RSS description 이 있으면 앞 두 문장만 — 없으면 빈 문자열(제목·시각·링크는 그대로 보인다)
     매일경제 RSS 본문은 '..' 로 잘려 오고 소제목과 본문이 붙어 있어, 홀로 남은 마침표를 턴다 */
  function lnSentences(s, n) {
    var t = lnText(s);
    if (!t) return '';
    var m = t.match(/[^.!?。]*[.!?。]/g);
    var out = (m && m.length ? m.slice(0, n).join(' ') : t);
    out = out.replace(/(^|\s)\.(?=\s|$)/g, ' ').replace(/\.{2,}$/, '').replace(/\s+/g, ' ').trim();
    if (out.length > 190) out = out.slice(0, 188).replace(/\s+\S*$/, '');
    if (out && !/[.!?。…]$/.test(out)) out += '…';
    return out;
  }
  function lnDate(s) {
    var v = String(s == null ? '' : s).trim();
    if (!v) return null;
    var m = v.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);   // rss2json 은 '2026-12-09 09:44:14' (KST, 시간대 없음)
    if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5], +(m[6] || 0)));
    var d = new Date(v);
    return isFinite(d.getTime()) ? d : null;
  }
  function lnRow(o) {
    var title = lnText(o && o.title).replace(/\s*[-–|]\s*(한국경제|매일경제|매경)\s*$/, '').trim();
    var url = lnText((o && o.link) || '');          // RSS 링크는 <![CDATA[…]]> 로 감싸여 온다 — 벗겨야 http 로 시작한다
    var d = lnDate(o && o.date);
    if (!title || !/^https?:/i.test(url) || !d) return null;
    return { d: d, title: title, url: url, summary: lnSentences(o.desc, 2) };
  }
  function lnTag(blk, name) {
    var m = blk.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + name + '>', 'i'));
    return m ? m[1] : '';
  }
  function lnXml(xml) {
    if (!xml || xml.indexOf('<item') < 0) throw new Error('not rss');
    var out = [], re = /<item[\s>][\s\S]*?<\/item>/gi, m;
    while ((m = re.exec(xml))) {
      var b = m[0];
      out.push(lnRow({ title: lnTag(b, 'title'), link: lnTag(b, 'link'),
        desc: lnTag(b, 'description'), date: lnTag(b, 'pubDate') || lnTag(b, 'dc:date') }));
    }
    return out.filter(Boolean);
  }
  function lnFetch(url, headers, ms) {
    var ctl = new AbortController();
    var tm = setTimeout(function () { ctl.abort(); }, ms || 13000);
    var opt = { signal: ctl.signal, cache: 'no-store', mode: 'cors', credentials: 'omit' };
    if (headers) opt.headers = headers;
    return fetch(url, opt).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function (t) { clearTimeout(tm); return t; }, function (e) { clearTimeout(tm); throw e; });
  }
  function lnFeedRows(feed) {
    return lnFetch('https://r.jina.ai/' + feed, { 'x-return-format': 'text' }, 13000)
      .then(lnXml)
      .catch(function () {
        return lnFetch('https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(feed) + '&count=20', null, 13000)
          .then(function (t) {
            var j = JSON.parse(t);
            if (!j || j.status !== 'ok' || !j.items || !j.items.length) throw new Error('rss2json');
            return j.items.map(function (it) {
              return lnRow({ title: it.title, link: it.link, desc: it.description, date: it.pubDate });
            }).filter(Boolean);
          });
      });
  }
  /* pubDate 최신순 · 제목/링크 중복 제거 · 상위 10건 */
  function lnTop(rows) {
    var seenT = {}, seenU = {}, out = [];
    rows.filter(Boolean).sort(function (a, b) { return b.d - a.d; }).forEach(function (r) {
      var kt = r.title.replace(/\s+/g, '').slice(0, 60);
      if (seenT[kt] || seenU[r.url]) return;
      seenT[kt] = 1; seenU[r.url] = 1;
      out.push(r);
    });
    return out.slice(0, 10);
  }
  function lnFetchPaper(src) {
    var feeds = LN_FEEDS[src];
    if (src === 'hk') {
      /* 1순위 all-news, 실패하면 다음 섹션 피드로 물러난다 */
      var i = 0;
      var next = function () {
        if (i >= feeds.length) return Promise.reject(new Error('no feed'));
        return lnFeedRows(feeds[i++]).then(function (rows) { return rows.length ? rows : next(); }, next);
      };
      return next().then(function (rows) {
        return lnTop(rows).map(function (r) { return lnItem(r, '한국경제'); });
      });
    }
    return Promise.all(feeds.map(function (f) { return lnFeedRows(f).catch(function () { return []; }); }))
      .then(function (groups) {
        var rows = [];
        groups.forEach(function (g) { rows = rows.concat(g || []); });
        return lnTop(rows).map(function (r) { return lnItem(r, '매일경제'); });
      });
  }
  function lnItem(r, paper) {
    return { when: lnHM(r.d), paper: paper, title: r.title, summary: r.summary || '', url: r.url };
  }
  function lnNode(src) { return src === 'hk' ? hkN() : paperN(); }
  function lnLabel(n, src, count, d) {
    var day = (n && n.dateLabel) ? n.dateLabel + (n.pages ? ' 지면 ' + n.pages + '면 · ' : ' · ') : '';
    return lnPaperName(src) + ' ' + day + '실시간 뉴스 ' + count + '건 · ' + lnHM(d) + ' 기준';
  }
  function lnApply(src, items) {
    var n = lnNode(src);
    if (!n || !items.length) return false;
    var now = new Date();
    n.realtime = items;
    n.collectedAt = lnIso(now);
    n.collectedLabel = lnLabel(n, src, items.length, now);
    LN[src].at = now.getTime();
    var c = pjLoad(LN_KEY);
    c[src] = { at: LN[src].at, label: n.collectedLabel, items: items };
    pjSave(LN_KEY, c);
    return true;
  }
  /* 이 기기의 마지막 성공본 — data.json 목록보다 새것일 때만 덮어 보여 준다 */
  function lnRestore() {
    var c = pjLoad(LN_KEY);
    ['hk', 'mk'].forEach(function (src) {
      var n = lnNode(src), row = c[src];
      var dataAt = (n && n.collectedAt) ? (Date.parse(n.collectedAt) || 0) : 0;
      if (row && row.items && row.items.length && row.at && row.at >= dataAt) {
        n.realtime = row.items;
        if (row.label) n.collectedLabel = row.label;
        LN[src].at = row.at;
      } else if (dataAt) {
        LN[src].at = dataAt;           // data.json 목록을 '마지막으로 받은 것'으로 친다
      }
    });
  }
  function lnAtText(src) {
    var st = LN[src];
    if (st.busy) return '갱신 중…';
    if (st.err) return st.err;
    if (!st.at) return '아직 받지 못했어요';
    var hm = lnHM(new Date(st.at));
    var min = Math.max(0, Math.round((Date.now() - st.at) / 60000));
    if (min <= 1) return '방금 갱신 (' + hm + ' 기준)';
    if (min < 60) return min + '분 전 갱신 (' + hm + ' 기준)';
    return hm + ' 갱신';
  }
  function lnBarHTML(src) {
    var busy = !!LN[src].busy;
    return '<div class="pp-livebar" data-ln-bar="' + src + '">' +
      '<span class="pp-liveat' + (LN[src].err ? ' err' : '') + '" data-ln-at>' + esc(lnAtText(src)) + '</span>' +
      '<button class="pp-rf' + (busy ? ' on' : '') + '" type="button" data-ln-refresh="' + src + '"' +
        (busy ? ' disabled aria-busy="true"' : '') + '>' +(busy ? '⏳ 갱신 중…' : '🔄 새로고침') + '</button></div>';
  }
  /* 화면 전체를 다시 그리지 않고 버튼·시각만 바꾼다(메모 상자·스크롤이 흔들리지 않게) */
  function lnPaintBusy(src) {
    var bar = document.querySelector('[data-ln-bar="' + src + '"]');
    if (!bar) return;
    var at = bar.querySelector('[data-ln-at]'), btn = bar.querySelector('[data-ln-refresh]');
    if (at) { at.textContent = lnAtText(src); at.classList.toggle('err', !!LN[src].err); }
    if (btn) {
      btn.disabled = !!LN[src].busy;
      btn.classList.toggle('on', !!LN[src].busy);
      btn.textContent = LN[src].busy ? '⏳ 갱신 중…' : '🔄 새로고침';
    }
  }
  function lnRefresh(src, manual) {
    var st = LN[src];
    if (st.busy) return st.busy;                    // 이미 받는 중이면 그 요청을 그대로 돌려준다
    st.busy = true; st.err = '';
    if (currentView === 'paper') lnPaintBusy(src);
    st.busy = lnFetchPaper(src).then(function (items) {
      st.busy = false;
      if (items && items.length) {
        st.err = '';
        lnApply(src, items);
      } else {
        st.err = '새 소식이 없어 기존 목록을 보여 드려요';
        st.at = Date.now();
      }
      if (currentView === 'paper') renderPaper();
      return items;
    }, function () {
      st.busy = false;
      st.err = manual ? '지금은 받지 못했어요 · 기존 목록 유지' : '기존 목록 유지 · 잠시 뒤 다시 시도';
      st.at = Date.now();                          // 실패해도 5분은 쉰다(탭 열 때마다 두드리지 않게)
      if (currentView === 'paper') renderPaper();
      return null;
    });
    return st.busy;
  }
  var LN_TIMER = 0;
  function lnAutoSoon() {
    if (LN_TIMER || PAPER.tab !== 'live') return;
    LN_TIMER = setTimeout(function () { LN_TIMER = 0; lnAuto(); }, 400);   // 그리는 도중이 아닐 때 한 번만
  }
  function lnAuto() {
    if (currentView !== 'paper' || PAPER.tab !== 'live') return;
    var src = paperCur() === 'hk' ? 'hk' : 'mk';
    if (LN[src].busy) return;
    if (Date.now() - LN[src].at < LN_TTL) return;
    lnRefresh(src, false);
  }

  /* 1면 톱 — 매일경제 pp-hero 와 같은 카드(네이비 머리 · 굵은 고딕 제목 · 타자체 요약) */
  function hkHeroHTML(f, a, p) {
    if (!a) return '';
    var href = a.url || (f && f.viewUrl) || '#';
    var go = a.url ? '원문 보기 ↗' : '지면에서 보기 ↗';
    return '<div class="pp-hero">' +
      '<div class="pp-hero-hd"><span>1면 톱</span><i>' + esc((p && p.name) || '한국경제') + '</i></div>' +
      '<a href="' + esc(href) + '" target="_blank" rel="noopener"><h2>' + esc(a.title) + '</h2>' +
      (a.summary ? '<p class="pp-deck hkdeck">' + esc(a.summary) + '</p>' : '') + '</a>' +
      '<div class="pp-hero-meta"><span class="pp-face">' + esc(f.no) + '면 · ' + esc(hkName(f)) + '</span>' +
      '<a class="pp-go" href="' + esc(href) + '" target="_blank" rel="noopener">' + go + '</a></div>' +
      '</div>';
  }

  /* 1면 주요 기사 한 줄 — 매일경제 pp-item 과 같은 부품(원형 체크 · 고딕 제목 · 타자체 요약 · 면 배지 · 원문 링크) */
  function hkItemHTML(f, a, ck) {
    var on = !!ck[hkArtKey(f.face, a.id)];
    var href = a.url || f.viewUrl || '#';
    return '<div class="pp-item' + (on ? ' on' : '') + '">' +
      '<button class="pp-ck" type="button" data-hk-ck="' + esc(f.face + '|' + a.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + esc(a.title) + ' 읽음 표시">' + PP_CK + '</button>' +
      '<div class="pp-it">' +
      /* 제목 + 요약 전체가 기사 링크 — 2026-12-09 사용자 지시 "기사요약 부분 눌러도 기사로 이동" */
      '<a class="pp-it-lnk" href="' + esc(href) + '" target="_blank" rel="noopener">' +
      '<span class="pp-it-t">' + esc(a.title) + '</span>' +
      (a.summary ? '<p class="pp-it-d">' + esc(a.summary) + '</p>'
        : '<p class="pp-it-none">본문은 한경 지면에서 봅니다</p>') + '</a>' +
      '<div class="pp-it-m"><span class="pp-face">' + esc(f.no) + '면 · ' + esc(hkName(f)) + '</span>' +
      '<a class="pp-go" href="' + esc(href) + '" target="_blank" rel="noopener">' + (a.url ? '원문 ↗' : '지면에서 ↗') + '</a></div>' +
      '</div></div>';
  }

  /* 지면 카드 — 매일경제 pp-page 와 같은 카드. 썸네일은 가벼운 464px 미리보기, 누르면 300dpi 원본을 뷰어로 */
  function hkPageCardHTML(day, im, i, nm) {
    return '<button class="pp-page" type="button" data-hk-page="' + i + '" aria-label="' + esc((im.face || (i + 1) + '면') + ' 크게 보기') + '">' +
      '<span class="pp-page-im hkp"><img src="' + esc(im.thumb || im.url) + '" alt="' + esc((nm || '한국경제') + ' ' + (day.chip || '') + ' ' + (im.face || '')) + '" loading="lazy" decoding="async" onerror="this.onerror=null;this.src=\'' + esc(im.url) + '\'"></span>' +
      '<span class="pp-page-ft"><b>' + esc(im.face || (i + 1) + '면') + '</b><i>' + (im.w > 1000 ? '300dpi' : '미리보기') + ' · 탭해서 크게</i></span>' +
      '<span class="pp-zoom-badge">확대</span>' +
      '</button>';
  }

  /* 나머지 면(증권·마켓·부동산 등) — 매일경제 화면 흐름을 해치지 않게 접어 둔 보조 목록 */
  function hkAllHTML(n) {
    var faces = hkFaces();
    var rest = Math.max(0, (n && n.pages ? n.pages : faces.length) - 3);
    var h = '<div class="pp-past">' +
      '<b>나머지 ' + rest + '면 지면</b>' +
      '<span>증권·마켓·부동산·산업 면입니다. 공개된 미리보기(464px) 화질이라 크게 확대하면 흐려집니다.</span>' +
      '<button type="button" class="pp-past-btn" data-hk-all="1">' + (HK.all ? '지면 목록 닫기' : '지면 목록 보기') + '</button>';
    if (HK.all) {
      h += '<div class="pp-all">' + faces.map(function (f) {
        return '<button type="button" class="pp-all-row" data-hk-face="' + esc(f.face) + '">' +
          '<b>' + esc(hkBadge(f)) + '면</b>' +
          '<span>' + esc(hkName(f) || '지면') + '</span>' +
          '<i>' + (f.articles || []).length + '건 ›</i></button>';
      }).join('') + '</div>';
    }
    return h + '</div>';
  }

  function renderPaperHK() {
    var box = $('#paperBody');
    if (!box) return;
    var n = hkN(), p = hkPaper(), days = hkDays();
    var h = '<div class="pp">' + paperSwitchHTML();
    if (!n || !days.length) {
      box.innerHTML = h + '<div class="pp-empty"><b>한국경제 지면을 아직 받지 못했어요</b>' +
        '<span>아침 6시 갱신 때 오늘 지면과 1~3면 이미지를 받아 옵니다. 잠시 뒤 다시 열어 주세요.</span></div></div>';
      return;
    }
    if (PAPER.day < 0 || PAPER.day >= days.length) PAPER.day = 0;
    var day = hkDay(PAPER.day);
    var dayToday = !!(day && (day.today || day.date === hkToday()));
    var ck = pjLoad(HK_CK_KEY);
    var nm = (p && p.name) || '한국경제';

    /* 제호 — 신문 1면에서 뽑은 제호 이미지(img/hk-masthead.png) + 빨간 테두리 [신문보기] + 날짜·보관 안내 */
    h += '<div class="pp-mast">';
    h += '<div class="pp-title-row"><h1 class="pp-name"><img class="pp-logo hkl" src="img/hk-masthead.png" width="196" height="68" alt="' + esc(nm) + '"></h1>' +
      '<a class="pp-open" href="' + esc((p && p.paperUrl) || '#') + '" target="_blank" rel="noopener" aria-label="한국경제 오늘 지면 열기">신문보기</a></div>';
    h += '<div class="pp-dateline">' + esc(n.dateLabel || '') + ' · 지면 ' + days.length + '일 보관</div>';
    h += '</div>';

    /* 상단 2탭 — 매일경제와 똑같이 */
    h += '<div class="pp-tabs" role="tablist">' +
      '<button class="pp-tab' + (PAPER.tab === 'live' ? '' : ' on') + '" type="button" role="tab" data-paper-tab="page" aria-selected="' + (PAPER.tab !== 'live') + '">📰 지면</button>' +
      '<button class="pp-tab' + (PAPER.tab === 'live' ? ' on' : '') + '" type="button" role="tab" data-paper-tab="live" aria-selected="' + (PAPER.tab === 'live') + '">🗞️ 실시간 뉴스</button>' +
      '</div>';

    if (PAPER.tab === 'live') {
      /* ── 실시간 경제뉴스 (한국경제) ── */
      var list = (n.realtime || []);
      h += '<div class="pp-live-hd"><b>실시간 경제뉴스</b><span>한국경제 최신 ' + list.length + '건</span></div>';
      h += lnBarHTML('hk');
      if (!list.length) {
        h += '<div class="pp-empty"><b>실시간 뉴스를 아직 받지 못했어요</b><span>🔄 새로고침을 누르면 지금 한국경제 기사를 바로 받아 옵니다.</span></div>';
      } else {
        h += '<div class="pp-live">' + list.map(function (x) {
          return '<a class="pp-li" href="' + esc(x.url) + '" target="_blank" rel="noopener">' +
            '<div class="pp-li-hd"><span class="pp-time">' + esc(x.when || '') + '</span>' +
            '<span class="pp-paper">한국경제</span></div>' +
            '<div class="pp-li-t">' + esc(x.title) + '</div>' +
            (x.summary ? '<p class="pp-li-d">' + esc(x.summary) + '</p>' : '') +
            '<div class="pp-li-go">원문 보기 ↗</div></a>';
        }).join('') + '</div>';
      }
      h += '<p class="pp-foot">한국경제 홈페이지의 전체뉴스 최신 기사입니다.</p>';
      h += hkMemoHTML();
    } else {
      /* ── 지면: 3일 날짜 칩 + 그날 지면 머리 ── */
      h += '<div class="pp-days" role="tablist" aria-label="지면 날짜">' + days.map(function (x, i) {
        var on = i === PAPER.day;
        return '<button class="pp-day' + (on ? ' on' : '') + '" type="button" role="tab" aria-selected="' + on + '" data-paper-day="' + i + '">' +
          '<b>' + esc(x.chip || '') + '</b>' +
          '<span>' + esc(x.weekday || '') + ' · ' + esc(String(x.pages || '')) + '면</span>' +
          '</button>';
      }).join('') + '</div>';

      h += '<div class="pp-dayhead">' +
        '<div class="pp-dh-l"><h2>' + esc(day.label || '') + '</h2>' + (dayToday ? '<span class="pp-today">TODAY</span>' : '') + '</div>' +
        '<div class="pp-dh-s">' + esc(String(day.pages || '')) + '면 · 1~3면 수록' + (dayToday ? '' : ' · 지난 지면') + '</div>' +
        '</div>';

      if (dayToday) {
        /* 1면 톱 + 1면 주요 기사 체크리스트 + 한줄 메모 */
        var leadF = hkFaceOf('A001') || hkFaces()[0] || null;
        var lead = (leadF && (leadF.articles || [])[0]) || (p && p.lead) || null;
        if (lead) h += hkHeroHTML(leadF || { no: 1, name: '종합' }, lead, p);

        var arts = (leadF && leadF.articles) || [];
        h += '<div class="pp-sec"><h3>1면 주요 기사</h3><span>체크하며 보기 · ' + arts.length + '건</span></div>';
        if (arts.length) {
          h += '<div class="pp-list">' + arts.map(function (a) { return hkItemHTML(leadF, a, ck); }).join('') + '</div>';
        } else {
          h += '<div class="pp-past"><b>1면 기사 목록이 아직 없어요</b><span>지면 이미지로 바로 볼 수 있습니다.</span></div>';
        }
        h += hkMemoHTML();
      } else {
        h += '<div class="pp-past"><b>' + esc(day.label || '') + ' 지면</b>' +
          '<span>지난 지면은 1~3면 이미지로 봅니다. 오늘 기사 목록은 오늘 지면에 있어요.</span>' +
          '<button type="button" class="pp-past-btn" data-paper-day="0">오늘 지면 보기</button></div>';
      }

      /* 지면 이미지 카드 — 매일경제와 같은 2열 카드, 탭하면 전체화면 확대 뷰어(1~3면 300dpi 원본) */
      var imgs = day.images || [];
      h += '<div class="pp-sec pp-sec-pg"><h3>지면으로 보기</h3><span>탭해서 크게 · 두 손가락 확대</span></div>';
      h += '<div class="pp-pages">' + imgs.map(function (im, i) { return hkPageCardHTML(day, im, i, nm); }).join('') + '</div>';

      if (dayToday) h += hkAllHTML(n);

      h += '<p class="pp-foot">지면 이미지는 한국경제가 공개하는 1~3면 원본(2,300×3,348px, 300dpi)입니다.</p>';
    }

    h += '</div>';
    box.innerHTML = h;
  }

  /* ── 🖼 지면 확대 뷰어 — 전체화면 · 핀치 줌(최대 10배) · 드래그 · 면 전환 ─────
     touch-action:none + CSS transform 만으로 움직인다(스크롤·확대 흔들림 없음).
     · 두 손가락: 손가락 사이 중간점을 붙잡은 채 확대/축소
     · 한 손가락: 확대 상태에서 드래그 이동, 원래 크기에서는 좌우로 밀어 면 전환
     · 두 번 탭: 누른 자리 중심 2.6배 ↔ 원래 크기 */
  var PPV = { on: false, src: 'mk', list: null, day: 0, page: 0, s: 1, x: 0, y: 0, w: 0, h: 0, iw: 2300, ih: 3154, pts: {}, pn: 0, drag: null, pinch: null, tap: null, lastTap: null, hintT: 0 };
  /* 배율 상한 — 2026-12-09 오전 "3.2배까지에서 6배까지로 올려줘"에 이어
     같은 날 "배율 10배까지도 가능할까?" 요청으로 상한을 ×10 까지 열었다.
     원본 화소 1:1 배율(natZ)이 폰에서 ×2쯤이라 예전에는 ×3에서 끊었지만,
     지면 글씨를 읽으려면 더 키울 일이 많다. 배율 칩은 1 → 2 → 3 → 4.5 → 6 → 8 → 10 → 1 로 돈다. */
  var PPV_MAX = 10;
  var PPV_MIN = 1;
  var PPV_STEPS = [2, 3, 4.5, 6, 8, 10];

  function ppv$(id) { return document.getElementById(id); }

  function ppvStageSize() {
    var st = ppv$('ppvStage');
    return st ? { w: st.clientWidth, h: st.clientHeight } : { w: 0, h: 0 };
  }

  function ppvFit() {
    var pf = ppv$('ppvFrame');
    var st = ppvStageSize();
    if (!pf || !st.w || !st.h) return;
    var k = Math.min(st.w / PPV.iw, st.h / PPV.ih);
    PPV.w = Math.round(PPV.iw * k);
    PPV.h = Math.round(PPV.ih * k);
    ppvApply();
  }

  function ppvClamp() {
    var st = ppvStageSize();
    var vw = PPV.w * PPV.s, vh = PPV.h * PPV.s;
    var mx = Math.max(0, (vw - st.w) / 2 + 12), my = Math.max(0, (vh - st.h) / 2 + 12);
    if (PPV.s <= 1.001) { PPV.x = 0; PPV.y = 0; return; }
    if (PPV.x > mx) PPV.x = mx;
    if (PPV.x < -mx) PPV.x = -mx;
    if (PPV.y > my) PPV.y = my;
    if (PPV.y < -my) PPV.y = -my;
  }

  /* 확대는 CSS transform 으로 늘리지 않고 **실제 크기(width/height)** 로 그린다.
     2026-12-09 사용자 지시 "이미지 기사 해상도 좀더 개선해주고" —
     안드로이드 크롬은 꽉 맞춘 390px 크기로 한 번 래스터화한 뒤 transform:scale(5) 로 늘리면
     그 작은 비트맵을 그대로 키워 그려 2,300px 원본이어도 글씨가 뭉개졌다.
     크기를 직접 바꾸면 브라우저가 확대된 실크기(예: 1,950px)에 맞춰 원본 화소로 다시 그려
     종이신문처럼 또렷하다. 좌표(PPV.x·y) 계산은 예전 scale 중심 기준과 같게 유지한다. */
  function ppvApply() {
    var pf = ppv$('ppvFrame');
    var st = ppvStageSize();
    if (!pf) return;
    var w = PPV.w * PPV.s, h = PPV.h * PPV.s;
    pf.style.width = Math.round(w) + 'px';
    pf.style.height = Math.round(h) + 'px';
    pf.style.left = Math.round((st.w - w) / 2 + PPV.x) + 'px';
    pf.style.top = Math.round((st.h - h) / 2 + PPV.y) + 'px';
    var z = ppv$('ppvZoom');
    if (z) z.textContent = '×' + PPV.s.toFixed(1);
    var stEl = ppv$('ppvStage');
    if (stEl) stEl.classList.toggle('zoomed', PPV.s > 1.02);
  }

  function ppvZoomAt(ns, px, py) {
    ns = Math.min(PPV.max || PPV_MAX, Math.max(PPV_MIN, ns));
    var st = ppvStageSize();
    var cx = st.w / 2, cy = st.h / 2;
    var ux = (px - cx - PPV.x) / PPV.s, uy = (py - cy - PPV.y) / PPV.s;
    PPV.s = ns;
    PPV.x = px - cx - ux * ns;
    PPV.y = py - cy - uy * ns;
    ppvClamp();
    ppvApply();
  }

  function ppvReset() {
    PPV.s = 1; PPV.x = 0; PPV.y = 0;
    ppvClamp();
    ppvApply();
  }

  /* 위쪽 ×배율 칩을 탭하면 1 → 2 → 3 → 4.5 → 6 → 8 → 10 → 1 로 한 단씩 (최대 ×10까지 닿는다) */
  function ppvCycle(px, py) {
    var mx = PPV.max || PPV_MAX;
    var next = 0;
    for (var i = 0; i < PPV_STEPS.length; i++) {
      if (PPV_STEPS[i] <= mx + 0.001 && PPV_STEPS[i] > PPV.s + 0.12) { next = PPV_STEPS[i]; break; }
    }
    if (!next) { ppvReset(); return; }
    ppvZoomAt(next, px, py);
  }

  /* 뷰어가 넘기는 단위 — 매일경제·한국경제 지면은 날짜(그날 1~3면), 한국경제 전체 지면은 면 하나하나 */
  function ppvItems() {
    if (PPV.src === 'hkd') {
      var n = hkN() || {};
      var nm = (n.paper && n.paper.name) || '한국경제';
      return hkDays().map(function (d) {
        return {
          title: nm + ' ' + (d.chip || '') + ' ' + (d.weekday || ''),
          chip: d.chip || '', weekday: d.weekday || '', pages: d.pages,
          imgs: (d.images || []).map(function (im) { return { face: im.face, url: im.url, w: im.w, h: im.h, hi: im.w > 1000 }; })
        };
      });
    }
    if (PPV.src === 'hk') {
      var n = hkN() || {};
      var nm = (n.paper && n.paper.name) || '한국경제';
      return (PPV.list || hkFaces()).map(function (f) {
        return {
          title: nm + ' ' + (n.chip || '') + ' ' + hkBadge(f) + '면',
          chip: n.chip || '', weekday: '', pages: n.pages,
          face: f,
          imgs: [{
            face: hkBadge(f) + '면 ' + hkName(f),
            url: f.hi || f.preview,
            w: f.hi ? 2300 : 464, h: f.hi ? 3348 : 675,
            hi: !!f.hi, viewUrl: f.viewUrl, articles: f.articles || []
          }]
        };
      });
    }
    var nm = (paperMK() && paperMK().name) || '매일경제';
    return paperDays().map(function (d) {
      return {
        title: nm + ' ' + (d.chip || '') + ' ' + (d.weekday || ''),
        chip: d.chip || '', weekday: d.weekday || '', pages: d.pages,
        imgs: (d.images || []).map(function (im) { return { face: im.face, url: im.url, w: im.w, h: im.h }; })
      };
    });
  }
  function ppvItem(i) { var a = ppvItems(); return a[i] || a[0] || null; }

  function ppvPills() {
    var box = ppv$('ppvPills');
    var it = ppvItem(PPV.day);
    if (!box || !it) return;
    var imgs = it.imgs || [];
    box.innerHTML = imgs.map(function (im, i) {
      return '<button type="button" class="ppv-pill' + (i === PPV.page ? ' on' : '') + '" data-ppv-page="' + i + '" aria-pressed="' + (i === PPV.page) + '">' + esc(im.face || (i + 1) + '면') + '</button>';
    }).join('');
    var pv = ppv$('ppvPrev'), nx = ppv$('ppvNext');
    if (pv) pv.disabled = PPV.page <= 0 && PPV.day <= 0;
    if (nx) nx.disabled = (PPV.page >= imgs.length - 1) && (PPV.day >= ppvItems().length - 1);
  }

  /* 한국경제 면 머리(기사 링크·원본 보기·품질·메모) — 매일경제에서는 숨긴다 */
  function ppvHkBar(im, it) {
    var bar = ppv$('ppvHk'), head = ppv$('ppvHkHead'), src = ppv$('ppvHkSrc'), q = ppv$('ppvHkQ');
    var memoBtn = ppv$('ppvMemoBtn'), memo = ppv$('ppvMemo');
    var isHk = PPV.src === 'hk';
    if (bar) bar.hidden = !isHk;
    if (memoBtn) memoBtn.hidden = !isHk;
    if (!isHk) {
      if (memo) memo.hidden = true;
      if (memoBtn) memoBtn.classList.remove('on');
      return;
    }
    var top = (im.articles || [])[0];
    if (head) {
      if (top && top.url) {
        head.href = top.url; head.target = '_blank'; head.rel = 'noopener';
        head.textContent = (top.title || '') + '  ›';
        head.hidden = false;
      } else if (top) {
        head.removeAttribute('href');
        head.textContent = top.title || '';
        head.hidden = false;
      } else { head.hidden = true; }
    }
    if (src) {
      src.href = im.viewUrl || (hkN() && hkN().paper && hkN().paper.paperUrl) || '#';
      src.textContent = '한경에서 원본으로 크게 보기 ↗';
    }
    if (q) q.textContent = im.hi ? '원본 300dpi' : '미리보기 464px';
    /* 미리보기(464px) 면은 확대해 봐야 글씨가 뭉개지므로, 그 면 기사 제목·요약·원문을 바로 펼쳐 준다 */
    var ab = ppv$('ppvArts'), al = ppv$('ppvArtsList'), an = ppv$('ppvArtsN'), abt = ppv$('ppvArtsBtn');
    var arts = im.articles || [];
    if (abt) abt.hidden = !(isHk && arts.length);
    if (al) {
      al.innerHTML = arts.map(function (a) {
        var u = a.url || im.viewUrl || '#';
        return '<a class="ppv-art" href="' + esc(u) + '" target="_blank" rel="noopener">' +
          '<b>' + esc(a.title) + '</b>' +
          (a.summary ? '<span>' + esc(a.summary) + '</span>' : '<span class="dim">본문은 한경 지면에서 봅니다</span>') +
          '<i>기사 읽기 ›</i></a>';
      }).join('');
    }
    if (an) an.textContent = arts.length ? arts.length + '건 · 미리보기 면은 확대보다 이 목록으로' : '';
    if (ab) {
      if (!isHk) ab.hidden = true;
      else if (!im.hi && arts.length) ab.hidden = false;
    }
    if (abt) abt.classList.toggle('on', !!(ab && !ab.hidden));
    var tx = ppv$('ppvMemoTx');
    if (tx && document.activeElement !== tx) tx.value = hkMemoGet();
    var vEl = ppv$('paperViewer');
    if (vEl) vEl.setAttribute('aria-label', '한국경제 지면 확대');
  }

  function ppvShow(dayIdx, pageIdx) {
    var items = ppvItems();
    if (!items.length) return;
    PPV.day = Math.min(Math.max(0, dayIdx | 0), items.length - 1);
    var it = items[PPV.day];
    var imgs = it.imgs || [];
    PPV.page = Math.min(Math.max(0, pageIdx | 0), Math.max(0, imgs.length - 1));
    var im = imgs[PPV.page];
    if (!im) return;
    var t = ppv$('ppvTitle'), s = ppv$('ppvSub'), img = ppv$('ppvImg'), ld = ppv$('ppvLoad');
    var nm = (PPV.src === 'hk' || PPV.src === 'hkd') ? ((hkN() && hkN().paper && hkN().paper.name) || '한국경제') : ((paperMK() && paperMK().name) || '매일경제');
    if (t) t.textContent = it.title;
    if (s) s.textContent = (im.face || '') + ' · 전체 ' + (it.pages || '') + '면' + (PPV.src !== 'mk' ? (im.hi ? ' · 300dpi 원본' : ' · 미리보기') : '');
    ppvHkBar(im, it);
    var vEl0 = ppv$('paperViewer');
    if (vEl0) vEl0.setAttribute('aria-label', (PPV.src === 'mk' ? '매일경제' : '한국경제') + ' 지면 확대');
    ppvPills();
    PPV.s = 1; PPV.x = 0; PPV.y = 0;
    PPV.iw = im.w || 2300; PPV.ih = im.h || 3154;
    ppvFit();                      /* 원본 크기를 먼저 알기 때문에 받는 동안에도 지면 자리를 잡아 둔다 */
    /* 배율 한도 — 2026-12-09 사용자 요청으로 ×10 까지 연다(예전엔 원본 화소·DPR 로 계산해 ×3).
       미리보기(464px) 면은 ×6 위로는 흐리지만, 조금 더 키워 읽고 싶을 때를 막지 않는다. */
    PPV.max = PPV_MAX;
    ppvApply();
    if (ld) { ld.classList.remove('err'); ld.classList.add('on'); ld.innerHTML = '<i></i>지면 불러오는 중…'; }
    if (img) {
      var tries = 0;
      var done = function () {
        ppvFit(); ppvClamp(); ppvApply();
        if (ld) ld.classList.remove('on');
      };
      img.onload = done;
      img.onerror = function () {
        if (tries++ < 1) {                       /* 한 번은 다시 받아 본다(지면 서버가 느리거나 잠깐 끊길 때) */
          setTimeout(function () { img.src = im.url + (im.url.indexOf('?') < 0 ? '?' : '&') + 'r=' + Date.now(); }, 600);
          return;
        }
        if (ld) { ld.classList.remove('on'); ld.classList.add('err'); ld.innerHTML = '<b>지면 이미지를 불러오지 못했어요</b><span>잠시 뒤 다시 열어 주세요</span>'; }
      };
      img.alt = nm + ' ' + (it.chip || '') + ' ' + (im.face || '');
      img.src = im.url;
      if (img.complete && img.naturalWidth) done();   /* 이미 받아 둔 그림이면 바로 */
    }
    /* 다른 면은 미리 받아 두어 면 전환이 바로 되게 */
    var pre = [];
    if (PPV.src !== 'hkd') {                  /* 한국경제 1~3면 원본은 장당 2MB — 미리 받지 않는다 */
      for (var i = 0; i < imgs.length; i++) {
        if (i !== PPV.page && imgs[i].url) { var p1 = new Image(); p1.src = imgs[i].url; pre.push(p1); }
      }
    }
    if (PPV.src !== 'mk') {                    /* 앞뒤 면 한 장씩 미리 */
      [PPV.day - 1, PPV.day + 1].forEach(function (k) {
        var nx = items[k];
        if (nx && nx.imgs[0] && nx.imgs[0].url) { var p2 = new Image(); p2.src = nx.imgs[0].url; pre.push(p2); }
      });
    }
  }

  function ppvOpen(dayIdx, pageIdx, src, list) {
    var v = ppv$('paperViewer');
    if (!v) return;
    PPV.on = true;
    PPV.src = src === 'hk' ? 'hk' : (src === 'hkd' ? 'hkd' : 'mk');
    PPV.list = (PPV.src === 'hk' && list && list.length) ? list : null;
    v.classList.add('open');
    v.removeAttribute('aria-hidden');
    document.body.style.overflow = 'hidden';
    var ld = ppv$('ppvLoad');
    if (ld) { ld.classList.remove('err'); ld.innerHTML = '<i></i>지면 불러오는 중…'; }
    var mp0 = ppv$('ppvMemo'), mb0 = ppv$('ppvMemoBtn');
    if (mp0) mp0.hidden = true;
    if (mb0) mb0.classList.remove('on');
    var ab0 = ppv$('ppvArts'), abt0 = ppv$('ppvArtsBtn');
    if (ab0) ab0.hidden = true;
    if (abt0) abt0.classList.remove('on');
    ppvShow(dayIdx, pageIdx);
    scheduleBackGuard();           // 지면 뷰어 한 단을 쌓아 둔다 → 뒤로가기는 뷰어만 닫는다(2026-12-09)
    var hint = ppv$('ppvHint');
    if (hint) {
      hint.classList.add('on');
      clearTimeout(PPV.hintT);
      PPV.hintT = setTimeout(function () { hint.classList.remove('on'); }, 3600);
    }
  }

  function ppvClose() {
    var v = ppv$('paperViewer');
    PPV.on = false;
    PPV.pts = {}; PPV.pn = 0; PPV.drag = null; PPV.pinch = null; PPV.tap = null;
    if (v) { v.classList.remove('open'); v.setAttribute('aria-hidden', 'true'); }
    if (!$('.ov.open')) document.body.style.overflow = '';
    scheduleBackGuard();           // ✕·뒤로가기로 닫혔으면 쌓아 둔 그 한 장을 되돌린다(히스토리 동기화)
  }

  function ppvPage(step) {
    var items = ppvItems();
    if (!items.length) return;
    var imgs = items[PPV.day].imgs || [];
    var i = PPV.page + step;
    if (i >= 0 && i < imgs.length) { ppvShow(PPV.day, i); return; }
    /* 다음 면으로 넘어가면 그 면의 첫 이미지 */
    var d = PPV.day + (step > 0 ? 1 : -1);
    if (d < 0 || d >= items.length) return;
    ppvShow(d, step > 0 ? 0 : Math.max(0, (items[d].imgs || []).length - 1));
  }

  /* 포인터(터치·마우스) 하나로 처리 */
  (function ppvGestures() {
    document.addEventListener('pointerdown', function (e) {
      var st = e.target && e.target.closest ? e.target.closest('#ppvStage') : null;
      if (!st || !PPV.on) return;
      PPV.pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      PPV.pn = Object.keys(PPV.pts).length;
      var r = st.getBoundingClientRect();
      if (PPV.pn === 1) {
        PPV.drag = { x0: e.clientX, y0: e.clientY, sx: PPV.x, sy: PPV.y, moved: 0, t: Date.now() };
        PPV.tap = { x: e.clientX - r.left, y: e.clientY - r.top, t: Date.now(), moved: 0 };
      } else if (PPV.pn === 2) {
        var ids = Object.keys(PPV.pts);
        var a = PPV.pts[ids[0]], b = PPV.pts[ids[1]];
        PPV.pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: PPV.s, x0: PPV.x, y0: PPV.y,
          mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top };
        PPV.drag = null;
        ppvClamp();
      }
    }, { passive: true });

    document.addEventListener('pointermove', function (e) {
      if (!PPV.on || !PPV.pts[e.pointerId]) return;
      PPV.pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      var st = ppv$('ppvStage');
      if (!st) return;
      var r = st.getBoundingClientRect();
      if (PPV.pinch && PPV.pn >= 2) {
        var ids = Object.keys(PPV.pts);
        var a = PPV.pts[ids[0]], b = PPV.pts[ids[1]];
        var d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        var ns = Math.min(PPV.max || PPV_MAX, Math.max(PPV_MIN, PPV.pinch.s0 * (d / PPV.pinch.d0)));
        var mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
        /* 확대 중심을 손가락 중간점으로 옮긴다 */
        PPV.s = ns;
        PPV.x = mx - r.width / 2 - ((PPV.pinch.mx - r.width / 2 - PPV.pinch.x0) / PPV.pinch.s0) * ns;
        PPV.y = my - r.height / 2 - ((PPV.pinch.my - r.height / 2 - PPV.pinch.y0) / PPV.pinch.s0) * ns;
        ppvClamp();
        ppvApply();
        if (PPV.tap) PPV.tap.moved = 99;
        return;
      }
      if (PPV.drag) {
        var dx = e.clientX - PPV.drag.x0, dy = e.clientY - PPV.drag.y0;
        PPV.drag.moved = Math.max(PPV.drag.moved, Math.abs(dx) + Math.abs(dy));
        if (PPV.tap) PPV.tap.moved = PPV.drag.moved;
        if (PPV.s > 1.02) {
          PPV.x = PPV.drag.sx + dx;
          PPV.y = PPV.drag.sy + dy;
          ppvClamp();
          ppvApply();
        }
      }
    }, { passive: true });

    function endPointer(e) {
      if (!PPV.on) { PPV.pts = {}; PPV.pn = 0; return; }
      var had = PPV.pts[e.pointerId];
      delete PPV.pts[e.pointerId];
      PPV.pn = Object.keys(PPV.pts).length;
      if (PPV.pn < 2) PPV.pinch = null;
      if (PPV.pn === 1) {
        /* 두 손가락에서 하나를 떼면 남은 손가락으로 바로 끌어 옮길 수 있게 이어 준다 */
        var left = Object.keys(PPV.pts)[0], lp = PPV.pts[left];
        PPV.drag = { x0: lp.x, y0: lp.y, sx: PPV.x, sy: PPV.y, moved: 99, t: Date.now() };
      }
      if (!had) return;
      var st = ppv$('ppvStage');
      if (!st) return;
      var r = st.getBoundingClientRect();
      if (PPV.drag) {
        var dx = e.clientX - PPV.drag.x0, dy = e.clientY - PPV.drag.y0;
        var quick = Date.now() - PPV.drag.t < 320;
        /* 원래 크기에서 좌우로 밀면 면 전환 */
        if (PPV.s <= 1.02 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          ppvPage(dx < 0 ? 1 : -1);
          PPV.drag = null; PPV.tap = null;
          return;
        }
        /* 두 번 탭 = 확대/복귀 */
        if (PPV.tap && PPV.tap.moved < 10 && quick) {
          var now = Date.now(), lp = PPV.lastTap;
          if (lp && now - lp.t < 340 && Math.abs(PPV.tap.x - lp.x) < 44 && Math.abs(PPV.tap.y - lp.y) < 44) {
            if (PPV.s > 1.3) ppvReset();
            else ppvZoomAt(2.6, PPV.tap.x, PPV.tap.y);
            PPV.lastTap = null; PPV.tap = null; PPV.drag = null;
            return;
          }
          PPV.lastTap = { t: now, x: PPV.tap.x, y: PPV.tap.y };
        }
      }
      PPV.drag = null;
    }
    document.addEventListener('pointerup', endPointer, { passive: true });
    document.addEventListener('pointercancel', endPointer, { passive: true });

    /* 데스크톱 휠 확대 */
    document.addEventListener('wheel', function (e) {
      if (!PPV.on) return;
      var st = e.target && e.target.closest ? e.target.closest('#ppvStage') : null;
      if (!st) return;
      e.preventDefault();
      var r = st.getBoundingClientRect();
      ppvZoomAt(PPV.s * (e.deltaY < 0 ? 1.14 : 0.88), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    /* Safari 페이지 확대 제스처 막기 */
    document.addEventListener('gesturestart', function (e) { if (PPV.on) e.preventDefault(); });
  })();

  /* 📰 경제신문 — 탭·날짜·체크·지면 확대 */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#drPaper')) {
      e.preventDefault();
      closeSheet('drawer');
      go('paper');
      return;
    }
    if (t.closest('#ppvClose')) { ppvClose(); return; }
    if (t.closest('#ppvPrev')) { ppvPage(-1); return; }
    if (t.closest('#ppvNext')) { ppvPage(1); return; }
    if (t.closest('#ppvReset')) { ppvReset(); return; }
    if (t.closest('#ppvZoom')) {                       /* 위쪽 ×배율을 탭하면 1 → 2 → 3 → 4.5 → 6 → 8 → 10 → 1 */
      var ssz = ppvStageSize();
      ppvCycle(ssz.w / 2, ssz.h / 2);
      return;
    }
    var vp = t.closest('[data-ppv-page]');
    if (vp) { ppvShow(PPV.day, Number(vp.getAttribute('data-ppv-page')) || 0); return; }
    var tab = t.closest('[data-paper-tab]');
    if (tab) {
      PAPER.tab = tab.getAttribute('data-paper-tab') === 'live' ? 'live' : 'page';
      renderPaper();
      if (PAPER.tab === 'live') lnAuto();          // 탭을 열면 마지막 fetch 가 5분 넘었을 때 자동 갱신
      return;
    }
    var lnb = t.closest('[data-ln-refresh]');
    if (lnb) { lnRefresh(lnb.getAttribute('data-ln-refresh'), true); return; }   // 🔄 새로고침
    var dy = t.closest('[data-paper-day]');
    if (dy) {
      PAPER.day = Number(dy.getAttribute('data-paper-day')) || 0;
      renderPaper();
      return;
    }
    var pg = t.closest('[data-paper-page]');
    if (pg) {
      ppvOpen(PAPER.day, Number(pg.getAttribute('data-paper-page')) || 0);
      return;
    }
    var hpg = t.closest('[data-hk-page]');
    if (hpg) {
      ppvOpen(PAPER.day, Number(hpg.getAttribute('data-hk-page')) || 0, 'hkd');
      return;
    }
    var ckb = t.closest('[data-paper-check]');
    if (ckb) {
      var on = paperCkToggle(ckb.getAttribute('data-paper-check'));
      ckb.setAttribute('aria-pressed', on ? 'true' : 'false');
      var item = ckb.closest('.pp-item');
      if (item) item.classList.toggle('on', on);
      return;
    }

    /* ── 한국경제 ── */
    var sb = t.closest('[data-paper-src]');
    if (sb) {
      PAPER_SRC = sb.getAttribute('data-paper-src') === 'hk' ? 'hk' : 'mk';
      renderPaper();
      if (PAPER.tab === 'live') lnAuto();          // 신문을 바꿔도 실시간 탭이면 자동 갱신
      return;
    }
    if (t.closest('#ppvArtsBtn')) {
      var ab1 = ppv$('ppvArts'), abt1 = ppv$('ppvArtsBtn');
      if (ab1) {
        ab1.hidden = !ab1.hidden;
        if (abt1) abt1.classList.toggle('on', !ab1.hidden);
      }
      return;
    }
    if (t.closest('#ppvMemoBtn')) {
      var mb = ppv$('ppvMemoBtn'), mp = ppv$('ppvMemo');
      if (mp) {
        mp.hidden = !mp.hidden;
        if (mb) mb.classList.toggle('on', !mp.hidden);
        if (!mp.hidden) {
          var it0 = ppvItem(PPV.day), tx0 = ppv$('ppvMemoTx');
          if (tx0) { tx0.value = hkMemoGet(); tx0.focus(); }
        }
      }
      return;
    }
    var hck = t.closest('[data-hk-ck]');
    if (hck) {
      var raw = hck.getAttribute('data-hk-ck'), cut = raw.indexOf('|');
      var on2 = hkArtToggle(raw.slice(0, cut), raw.slice(cut + 1));
      hck.setAttribute('aria-pressed', on2 ? 'true' : 'false');
      var hi2 = hck.closest('.pp-item');
      if (hi2) hi2.classList.toggle('on', on2);
      return;
    }
    if (t.closest('[data-hk-all]')) {
      HK.all = !HK.all;
      renderPaper();
      return;
    }
    var hfa = t.closest('[data-hk-face]');
    if (hfa) {
      var fface = hfa.getAttribute('data-hk-face');
      var fv = hkFaceOf(fface);
      var all = hkFaces();
      if (fv) ppvOpen(Math.max(0, all.indexOf(fv)), 0, 'hk', all);
      return;
    }
  });

  /* 뷰어 키보드 — Esc 닫기, ← → 면 전환 */
  document.addEventListener('keydown', function (e) {
    if (!PPV.on) return;
    if (e.key === 'Escape') ppvClose();
    else if (e.key === 'ArrowLeft') ppvPage(-1);
    else if (e.key === 'ArrowRight') ppvPage(1);
    else if (e.key === '0') ppvReset();
  });

  /* 화면 회전·크기 변화에 지면 맞춤 */
  var ppvRsT = 0;
  window.addEventListener('resize', function () {
    if (!PPV.on) return;
    clearTimeout(ppvRsT);
    ppvRsT = setTimeout(function () {
      ppvFit(); PPV.s = 1; PPV.x = 0; PPV.y = 0; ppvClamp(); ppvApply();
    }, 140);
  });

  /* 한줄 메모는 적는 즉시 이 기기에 저장한다 (두 탭의 메모 칸을 서로 맞춘다) */
  document.addEventListener('input', function (e) {
    var tx = e.target;
    /* 한국경제 지면 뷰어 한줄 메모 */
    if (tx && tx.id === 'ppvMemoTx') {
      hkMemoSet(tx.value);
      var st2 = ppv$('ppvMemoState');
      if (st2) {
        st2.textContent = '저장됨 ✓';
        clearTimeout(PAPER.memoT);
        PAPER.memoT = setTimeout(function () { if (st2) st2.textContent = '자동 저장'; }, 1400);
      }
      return;
    }
    /* 한국경제 코너 한줄 메모 (날짜별) */
    if (tx && tx.hasAttribute && tx.hasAttribute('data-hk-memo')) {
      hkMemoSet(tx.value);
      var hst = document.querySelectorAll('[data-hk-memo-state]');
      for (var m = 0; m < hst.length; m++) hst[m].textContent = '저장됨 ✓';
      clearTimeout(PAPER.memoT);
      PAPER.memoT = setTimeout(function () {
        var h2 = document.querySelectorAll('[data-hk-memo-state]');
        for (var n2 = 0; n2 < h2.length; n2++) h2[n2].textContent = '자동 저장';
      }, 1400);
      return;
    }
    if (!tx || !tx.hasAttribute || !tx.hasAttribute('data-paper-memo')) return;
    paperMemoSet(tx.value);
    var all = document.querySelectorAll('[data-paper-memo]');
    for (var i = 0; i < all.length; i++) { if (all[i] !== tx) all[i].value = tx.value; }
    var st = document.querySelectorAll('[data-paper-memo-state]');
    for (var j = 0; j < st.length; j++) st[j].textContent = '저장됨 ✓';
    clearTimeout(PAPER.memoT);
    PAPER.memoT = setTimeout(function () {
      var s2 = document.querySelectorAll('[data-paper-memo-state]');
      for (var k = 0; k < s2.length; k++) s2[k].textContent = '자동 저장';
    }, 1400);
  });

  /* ── 렌더: 종합 overview ────────────────────── */
  function renderOverview() {
    if (!data || !data.market) return;
    var d = new Date();
    var todayShift = shiftOf(iso(d));
    var na = nextAlarm();
    var w = data.weather || {};
    var ECON_TAG = /유가|금리|환율|원자재|증시|관세|물가|수출|수입|정책|가상자산|반도체|부동산|무역|경기|고용/;
    var news = (data.news || []).slice().sort(function (x, y) {
      return (ECON_TAG.test(y.tag || '') ? 1 : 0) - (ECON_TAG.test(x.tag || '') ? 1 : 0);
    });
    var headline = news[0];
    var m = data.market;
    var groups = m.groups || [];
    var hero = m.hero;
    var html = '';

    html += '<div id="ovwSession">' + sessionBadges() + '</div>';

    var kbs = kbsItems();
    if (kbs.length) {
      var top = kbs[0];
      html += '<a class="ovw-flash" href="' + esc(kbsURL(top.c)) + '" target="_blank" rel="noopener">' +
        '<span class="fl-h">' + KBS_LOGO + '<span class="fl">속보</span></span><b>' + esc(top.t) + '</b>' +
        '<i>KBS 뉴스 · ' + esc(hhmmOf(top.at) || '방금') + '</i></a>';
      if (kbs.length > 1) {
        html += '<div class="ovw-kbs">' + kbs.slice(1, 6).map(function (n) {
          return '<a class="ovw-news" href="' + esc(kbsURL(n.c)) + '" target="_blank" rel="noopener">' +
            '<span class="tg2 k">KBS</span><b>' + esc(n.t) + '</b>' +
            '<i>' + esc(hhmmOf(n.at)) + '</i></a>';
        }).join('') + '</div>';
      }
    } else if (headline) {
      html += '<a class="ovw-flash" href="' + esc(headline.url) + '" target="_blank" rel="noopener">' +
        '<span class="fl">속보</span><b>' + esc(headline.title) + '</b>' +
        (headline.source ? '<i>' + esc(headline.source) + '</i>' : '') + '</a>';
    }

    html += '<div class="ovw-wx">' +
      '<div class="l"><span>' + esc(w.place || '목동') + ' 날씨</span><b>' + esc(w.now || '—') + '</b>' +
      '<i>최저 ' + esc(w.low || '') + ' / 최고 ' + esc(w.high || '') + ' · ' + esc(w.sky || '') + '</i></div>' +
      '<div class="r"><span class="dust">미세먼지 ' + esc(w.dust || '—') + '</span>' +
      '<i>' + esc(w.dustDetail || '') + '</i></div></div>' +
      (w.detail ? '<p class="tiny muted" style="margin:7px 2px 0;line-height:1.55">' + esc(w.detail) + '</p>' : '');

    if (news.length > 1) {
      html += '<div class="ovw-sec"><div class="ovw-h"><h4>주요 경제 뉴스</h4><span>' + (news.length - 1) + '건</span></div>';
      html += news.slice(1).map(function (n) {
        return '<a class="ovw-news" href="' + esc(n.url) + '" target="_blank" rel="noopener">' +
          '<span class="tg2">' + esc(n.tag) + '</span><b>' + esc(n.title) + '</b>' +
          (n.source ? '<i>' + esc(n.source) + '</i>' : '') + '</a>';
      }).join('');
      html += '</div>';
    }

    html += '<div class="ovw-sec"><div class="ovw-h"><h4>전체 시황</h4><span>' + esc(m.asOf || '') + '</span></div>';
    if (hero) {
      html += invLink('ovw-hero', hero.name, '<span>' + esc(hero.name) + INV_ARW + '</span><b>' + esc(hero.value) + '</b>' +
        '<span class="chip ' + pctClass(hero.pct) + '">' + pctText(hero.pct) + '</span>');
    }
    groups.forEach(function (g) {
      html += '<div class="ovw-g"><div class="ovw-gh"><b>' + esc(g.title) + '</b><span>' + esc(g.note || '') + '</span></div>';
      html += (g.rows || []).map(function (r) {
        var chip = r.pct == null ? '<span class="chip flat">—</span>'
          : '<span class="chip ' + pctClass(r.pct) + '">' + pctText(r.pct) + '</span>';
        return invLink('row row-inv', r.name,
          '<span class="nm">' + esc(r.name) + INV_ARW + (r.sub ? '<i>' + esc(r.sub) + '</i>' : '') + '</span>' +
          (r.value && r.value !== '—' ? '<span class="vl">' + esc(r.value) + '</span>' : '') + chip);
      }).join('');
      html += '</div>';
    });
    html += '</div>';

    html += '<div class="ovw-sec"><div class="ovw-h"><h4>오늘 근무 · 일정</h4><span>' + dateLabel(d) + '</span></div>';
    html += '<div class="ovw-today">' + shiftBadge(todayShift) +
      '<span class="al">' + (alarmOf(todayShift) ? '알람 ' + alarmOf(todayShift) : '알람 없음') + '</span>' +
      (na ? '<span class="al">다음 알람 ' + esc(na.time) + ' · ' + esc(na.shift) + ' ' + inText(na.mins) + '</span>' : '') +
      '</div>';
    html += '<p class="tiny muted" style="margin:6px 0 4px">' + esc(w.place || '목동') + ' ' + esc(w.now || '') +
      ' · 최고 ' + esc(w.high || '') + ' / 최저 ' + esc(w.low || '') + ' · ' + esc(w.sky || '') + '</p>';
    if (data.today && data.today.schedule && data.today.schedule.length) {
      html += '<p class="tiny" style="margin:0 0 6px">오늘 일정 · ' + data.today.schedule.map(esc).join(' / ') + '</p>';
    }
    html += (data.upcoming || []).slice(0, 5).map(function (u) {
      return '<div class="uc"><div class="dt">' + esc(u.date) + '</div><div class="tt">' + esc(u.title) +
        (u.note ? '<i>' + esc(u.note) + '</i>' : '') + '</div></div>';
    }).join('');
    html += '</div>';

    var trk = trackedItems();
    if (trk.length) {
      html += '<div class="ovw-sec"><div class="ovw-h"><h4>추적 중</h4><span>' + trk.length + '건</span></div>';
      html += trk.map(function (t) {
        return '<a class="trk trk-go" href="' + esc(itemUrl(t, true)) + '" target="_blank" rel="noopener noreferrer"' +
          ' title="' + esc(t.title + ' — 관련 최신 뉴스 보기') + '">' +
          '<span class="dot"></span><div><h5>' + esc(t.title) + GO_ARW + '</h5><p>' + esc(t.detail) + '</p>' +
          (t.when ? '<span class="when">' + esc(t.when) + '</span>' : '') + '</div></a>';
      }).join('');
      html += '</div>';
    }

    $('#overviewBody').innerHTML = html;
    var od = $('#ovwDate');
    if (od) od.textContent = dateLabel(d);
  }

  /* ── 렌더: 브리핑 sheet ─────────────────────── */
  /* 브리핑 시트 '시황 요약' 구성 (2026-12-01 사용자 지시)
     "오늘의 브리핑 굵직한 정보에서 코스닥 빼고 코스피, 브렌트유 빼고 금 현물로 교체.
      기존 정보들은 아래 글씨로"
     · 굵직한 타일(2열 3행 = 6개): S&P 500 · 다우지수 · 나스닥 · 코스피 · 원/달러 · 금 현물
       - 코스닥 자리 → 코스피, 브렌트유 자리 → 금 현물
       - 나스닥은 빈칸 없이 2×3을 채우려고 굵직한 쪽으로 올렸다(아래 목록에서 빠지지 않게 타일로 표시)
     · 나머지(코스닥·브렌트유·금(COMEX)·야간선물·반도체·가상자산·WTI·미국채)는 타일 아래 글씨 목록으로 */
  var BRIEF_TILES = [
    { k: 'S&P 500', t: '미국 증시', n: 'S&P 500', hl: 1 },
    { k: '다우지수', t: '미국 증시', n: '다우존스', hl: 1 },
    { k: '나스닥', t: '미국 증시', n: '나스닥 종합', hl: 1 },
    { k: '코스피', t: '국내 증시', n: '코스피', hl: 1 },
    { k: '원/달러', t: '환율', n: '원/달러', hl: 1 },
    { k: '금 현물', t: '원자재', n: '금 현물', hl: 1 },
    { k: '코스닥', t: '국내 증시', n: '코스닥' },
    { k: '코스피200 야간선물', t: '야간선물', n: '야간 종가' },
    { k: '삼성전자', t: '국내 주요 종목', n: '삼성전자' },
    { k: 'SK하이닉스', t: '국내 주요 종목', n: 'SK하이닉스' },
    { k: '비트코인', t: '가상자산', n: '비트코인' },
    { k: 'WTI', t: '원자재', n: 'WTI' },
    { k: '브렌트유', t: '원자재', n: '브렌트' },
    { k: '미국채 10년물', t: '환율', n: '미 국채 10년물' },
    { k: '금 (COMEX)', t: '원자재', n: '금 (COMEX)' }
  ];

  /* 금 현물(XAU, api.gold-api.com) 실시간 값만 있는 경우의 타일 */
  function goldSpotRow() {
    var q = LIVE['XAU'];
    if (!q || q.px == null) return null;
    var fut = LIVE['GC=F'];
    return {
      k: '금 현물',
      v: fmtLive(q.px, 'usd'),
      pct: (fut && isFinite(fut.chg)) ? Math.round(fut.chg * 100) / 100 : null,
      sub: 'XAU/oz 현물'
    };
  }

  function briefMarket() {
    var mk = (data && data.market) || {};
    var b = mk.brief || {};
    var groups = mk.groups || [];

    // data.json 브리핑 지표를 이름으로 모아 두고(값·메모 보존), 타일 순서만 새 기준으로 다시 짠다
    var pool = {}, order = [];
    function keep(r) {
      if (!r || r.k == null) return;
      var v = (r.v != null && r.v !== '') ? r.v : r.value;
      if (v == null || v === '') return;
      var k = String(r.k).trim();
      if (!pool[k]) order.push(k);
      pool[k] = { k: k, v: v, pct: (r.pct == null ? null : r.pct), sub: r.sub || r.note || '' };
    }
    (b.highlights || []).forEach(keep);
    (b.rest || []).forEach(keep);

    var pick = [], used = {};
    BRIEF_TILES.forEach(function (p) {
      var row = pool[p.k];
      if (!row) {                                  // 브리핑 블록에 없으면 그룹 구조에서 찾는다
        var g = groups.filter(function (x) { return (x.title || '').indexOf(p.t) >= 0; })[0];
        var r = g && (g.rows || []).filter(function (x) { return (x.name || '').indexOf(p.n) === 0; })[0];
        if (r) row = { k: p.k, v: r.value, pct: r.pct, sub: r.sub || '' };
      }
      if (!row && p.k === '금 현물') row = goldSpotRow();   // 현물 가격은 실시간(XAU)에서
      if (!row) return;
      used[p.k] = 1;
      pick.push({ k: p.k, v: row.v, pct: row.pct, sub: row.sub || '', note: row.sub || '', hl: p.hl });
    });
    // 위 목록에 없는 지표(아침 브리핑이 새로 넣은 것)는 빠뜨리지 않고 아래 글씨로
    order.forEach(function (k) {
      if (used[k]) return;
      var r = pool[k];
      pick.push({ k: r.k, v: r.v, pct: r.pct, sub: r.sub || '', note: r.sub || '', hl: 0 });
    });

    if (!pick.length) {
      return {
        asOf: mk.asOf || '',
        highlights: [],
        restTitle: '주요 지표',
        rest: (mk.homeRows || []).map(function (r) { return { k: r.k, v: r.v, pct: r.pct }; })
      };
    }
    return {
      asOf: b.asOf || mk.asOf || '',
      highlights: pick.filter(function (x) { return x.hl; }),
      restTitle: b.restTitle || '나머지 지표',
      rest: pick.filter(function (x) { return !x.hl; })
    };
  }

  /* 🏠 내 집(목동6단지) 요약 — 브리핑 상단 (2026-12-01 사용자 요청) */
  function briefHomeAptHtml() {
    var h = data && data.homeApt;
    if (!h) return '';
    var rows = (h.rows || []).map(function (r) {
      return '<div class="kv"><span>' + esc(r.k) + '</span><b>' + esc(r.v) + '</b></div>';
    }).join('');
    var news = (h.news || []).map(function (n) {
      return '<div class="kv"><span><a href="' + esc(n.url || '#') + '" target="_blank" rel="noopener">' + esc(n.title) + '</a></span></div>';
    }).join('');
    return '<div class="brief-blk brief-home"><h5>🏠 ' + esc(h.name || '내 집') + ' 소식</h5>' +
      '<p>' + esc(h.line || '') + '</p>' + rows + news +
      (h.note ? '<p style="margin-top:6px;font-size:11px;color:#8A8375">' + esc(h.note) + '</p>' : '') +
      '</div>';
  }

  /* ── 💌 브리핑 엽서(postcard) — 2026-12-08 사용자 요청 ─────────────────
     첨부한 Fedu 항공우편 엽서 스타일로 '오늘의 브리핑' 시트 맨 위를 개편한다.
       · 빨강·파랑 사선(항공우편) 테두리
       · 우상단 우편 소인(PICKLE 아침 우편 · MORNING POST + MM.DD / YYYY) 과 물결 소인선
       · 톱니 우표 안의 피클 + 'PICKLE POST 2026' 캡션
       · 01·02·03 세 줄 요약 (data.json threeLines, 없는 날은 뉴스·시황·날씨에서 자동으로)
     홈 화면과 엽서 아래의 카드(6단지·6타일·나머지 지표·뉴스·추적·날씨)는 그대로 둔다. */

  /* 세 줄 요약 — data.json threeLines 우선, 없거나 모자라면 뉴스 → 시황 → 날씨로 채운다 */
  function postcardLines() {
    var out = [];
    function push(text, tag, num) {
      text = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
      if (!text) return;
      if (out.some(function (x) { return x.text === text; })) return;
      if (out.length >= 3) return;
      out.push({ text: text, tag: String(tag == null ? '' : tag).trim(), num: num || '' });
    }
    var src = (data && data.threeLines) || [];
    if (Array.isArray(src)) {
      src.forEach(function (x) {
        if (!x) return;
        push(x.text || x.t, x.tag, x.num);
      });
    }
    /* 3줄이 없는 날 — 오늘 뉴스 헤드라인으로 (요약이 있으면 80자까지) */
    var news = (data && data.news) || [];
    for (var i = 0; i < news.length && out.length < 3; i++) {
      var n = news[i] || {};
      var sum = String(n.summary || '').replace(/\s+/g, ' ').trim();
      if (sum.length > 58) sum = sum.slice(0, 56).replace(/[\s,.·]$/, '') + '…';
      push(sum || n.title, n.tag);
    }
    /* 그래도 모자라면 시황 6타일 → 날씨 */
    if (out.length < 3) {
      var bm = briefMarket();
      (bm.highlights || []).forEach(function (r) {
        push(r.k + ' ' + r.v + (r.pct == null ? '' : ' (' + pctText(r.pct) + ')'), '시황');
      });
    }
    if (out.length < 3) {
      var w = (data && data.weather) || {};
      push((w.place || '동네') + ' ' + (w.now || '') + ' · 최고 ' + (w.high || '') +
        ' / 최저 ' + (w.low || '') + (w.sky ? ' · ' + w.sky : ''), '날씨');
    }
    out.slice(0, 3).forEach(function (x, i) {
      if (!/^0[1-9]$/.test(x.num)) x.num = '0' + (i + 1);
    });
    return out.slice(0, 3);
  }

  /* 톱니(우표) 프레임 — 테두리를 따라 반원을 오려 낸 SVG 마스크 */
  function pcStampFrameSvg() {
    var w = 66, h = 86, pitch = 6.9, r = 2.3, holes = '', x, y;
    for (x = pitch / 2; x < w; x += pitch) {
      holes += '<circle cx="' + x.toFixed(1) + '" cy="0" r="' + r + '"/>' +
               '<circle cx="' + x.toFixed(1) + '" cy="' + h + '" r="' + r + '"/>';
    }
    for (y = pitch / 2; y < h; y += pitch) {
      holes += '<circle cx="0" cy="' + y.toFixed(1) + '" r="' + r + '"/>' +
               '<circle cx="' + w + '" cy="' + y.toFixed(1) + '" r="' + r + '"/>';
    }
    return '<svg class="pc-stamp-fr" viewBox="-3 -3 ' + (w + 6) + ' ' + (h + 6) + '" aria-hidden="true">' +
      '<defs><mask id="pcPerf" maskUnits="userSpaceOnUse" x="-3" y="-3" width="' + (w + 6) + '" height="' + (h + 6) + '">' +
        '<rect x="-3" y="-3" width="' + (w + 6) + '" height="' + (h + 6) + '" fill="#fff"/>' + holes +
      '</mask></defs>' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#FFFCF3" mask="url(#pcPerf)"/>' +
      '<rect x="2.4" y="2.4" width="' + (w - 4.8) + '" height="' + (h - 4.8) + '" fill="none" ' +
        'stroke="#DFD0B2" stroke-width="0.7"/>' +
      '</svg>';
  }

  /* 우편 소인 — 동그란 소인 + 날짜(MM.DD / YYYY), 카드 우상단에 은은하게 */
  function pcPostmark(at) {
    var mm = pad(at.getMonth() + 1), dd = pad(at.getDate()), yy = String(at.getFullYear());
    return '<svg class="pc-post" viewBox="0 0 100 100" aria-hidden="true" xmlns:xlink="http://www.w3.org/1999/xlink">' +
      '<defs>' +
        '<path id="pcArcTop" d="M12 50a38 38 0 0 1 76 0"/>' +
        '<path id="pcArcBot" d="M20 50a30 30 0 0 0 60 0"/>' +
      '</defs>' +
      '<circle cx="50" cy="50" r="46" fill="none" stroke="#B33A2B" stroke-width="1.5"/>' +
      '<circle cx="50" cy="50" r="19" fill="none" stroke="#B33A2B" stroke-width="0.7" ' +
        'stroke-dasharray="1.6 2.4"/>' +
      '<text class="pc-post-arc"><textPath href="#pcArcTop" xlink:href="#pcArcTop" startOffset="50%" text-anchor="middle">' +
        'PICKLE 아침 우편</textPath></text>' +
      '<text class="pc-post-arc"><textPath href="#pcArcBot" xlink:href="#pcArcBot" startOffset="50%" text-anchor="middle">' +
        'MORNING POST</textPath></text>' +
      '<text class="pc-post-date" x="50" y="53" text-anchor="middle">' + mm + '.' + dd + '</text>' +
      '<text class="pc-post-year" x="50" y="64" text-anchor="middle">' + yy + '</text>' +
      '</svg>';
  }

  /* 물결 소인선 한 줄 (y 위치·너비·진폭) */
  function pcWavePath(y, w, amp) {
    var d = 'M0 ' + y, seg = 12, i;
    for (i = 0; i < w; i += seg) {
      d += ' q' + (seg / 4) + ' ' + (-amp) + ' ' + (seg / 2) + ' 0' +
           ' q' + (seg / 4) + ' ' + amp + ' ' + (seg / 2) + ' 0';
    }
    return d;
  }

  function postcardHtml() {
    var d = new Date();
    var at = (data && data.updatedAt) ? new Date(data.updatedAt) : d;
    if (isNaN(at.getTime())) at = d;
    var lines = postcardLines();
    if (!lines.length) return '';
    /* 도착 시각은 다른 카드의 '아침 6시 정리'와 같은 기준(updatedLabel의 HH:MM)을 쓴다 */
    var lbl = String((data && data.updatedLabel) || '');
    var hm = lbl.match(/(\d{1,2}):(\d{2})/);
    var hh = hm ? pad(+hm[1]) : pad(at.getHours());
    var mm2 = hm ? hm[2] : pad(at.getMinutes());
    var arrived = (at.getMonth() + 1) + '월 ' + at.getDate() + '일(' + WD[at.getDay()] + ') ' +
      hh + ':' + mm2 + ' 도착';
    return '<article class="postcard" aria-label="오늘의 세 줄 요약 엽서">' +
      '<div class="pc-body">' +
        pcPostmark(at) +
        '<div class="pc-head">' +
          '<span class="pc-kicker">세 줄 요약</span>' +
          '<h4 class="pc-title">세 줄이면 감이 와요</h4>' +
          '<p class="pc-sub">바쁜 아침엔 이것만 읽어도 괜찮아요</p>' +
        '</div>' +
        '<svg class="pc-waves" viewBox="0 0 300 20" preserveAspectRatio="none" aria-hidden="true">' +
          '<path d="' + pcWavePath(4, 300, 3) + '"/>' +
          '<path d="' + pcWavePath(10, 300, 3) + '"/>' +
          '<path d="' + pcWavePath(16, 300, 3) + '"/>' +
        '</svg>' +
        '<ol class="pc-lines">' +
          lines.map(function (x) {
            return '<li class="pc-line">' +
              '<span class="pc-num">' + esc(x.num) + '</span>' +
              '<div class="pc-tx">' +
                (x.tag ? '<span class="pc-tag">' + esc(x.tag) + '</span>' : '') +
                '<p>' + esc(x.text) + '</p>' +
              '</div></li>';
          }).join('') +
        '</ol>' +
        '<div class="pc-foot">' +
          '<div class="pc-foot-l">' +
            '<b>' + esc(arrived) + '</b>' +
            '<span>시황 · 뉴스 · 날씨에서 세 줄만 골랐어요</span>' +
          '</div>' +
          '<div class="pc-stamp">' + pcStampFrameSvg() +
            '<span class="pc-stamp-art"><img src="img/pickle.png" alt="피클"></span>' +
            '<span class="pc-stamp-cap">PICKLE POST ' + at.getFullYear() + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function renderBrief() {
    var d = new Date();
    var todayShift = shiftOf(iso(d));
    var na = nextAlarm();
    var w = data.weather || {};
    var st = data.status;
    /* 30초마다 실시간 갱신으로 이 시트를 다시 그리는데, 읽던 자리(스크롤)가 튀지 않게 잡아 둔다 */
    var panel0 = $('#brief .sheet-panel');
    var keepTop = panel0 ? panel0.scrollTop : 0;

    $('#briefDate').textContent = dateLabel(d);
    // 시황: 핵심 6개는 큰 타일, 나머지는 한 줄씩
    var bm = briefMarket();
    var hasGoldSpot = bm.highlights.concat(bm.rest).some(function (r) { return r.k === '금 현물'; });
    var marketHtml = '';
    if (bm.highlights.length) {
      marketHtml += '<div class="brief-mkt">' + bm.highlights.map(function (r) {
        return invLink('brief-hl', r.k,
            '<span class="k">' + esc(r.k) + INV_ARW + '</span>' +
            '<b class="' + pctClass(r.pct) + '">' + esc(r.v) + '</b>' +
            '<span class="ch ' + pctClass(r.pct) + '">' + pctText(r.pct) + '</span>' +
            (r.note ? '<i>' + esc(r.note) + '</i>' : ''));
      }).join('') + '</div>';
    }
    if (bm.rest.length) {
      marketHtml += '<div class="brief-more"><div class="hd">' + esc(bm.restTitle) + '</div>' +
        bm.rest.map(function (r) {
          return invLink('kv kv-inv', r.k,
            '<span><span class="kvt">' + esc(r.k) + INV_ARW + '</span>' + (r.sub ? '<i>' + esc(r.sub) + '</i>' : '') + '</span>' +
            '<b class="' + pctClass(r.pct) + '">' + esc(r.v) + (r.pct == null ? '' : ' ' + pctText(r.pct)) + '</b>');
        }).join('') + '</div>';
    }

    $('#briefBody').innerHTML =
      postcardHtml() +
      '<div id="briefSession"></div>' +
      '<div class="brief-hero"><img src="img/pickle.png" alt="">' +
        '<div><b>' + esc(st.system.main) + ' · 오늘은 ' + esc(todayShift) + '입니다</b>' +
        '<span>' + esc(data.updatedLabel) + ' 기준</span></div></div>' +

      /* 2026-12-03 사용자 요청(#26979): 오전 6시 기준 정리와 열 때마다의 실시간 갱신을 한눈에 구분 */
      '<div class="brief-live" id="briefLive">' +
        '<span>🌅 아침 6시 정리</span><b>' + esc(briefSnapLabel()) + '</b>' +
        '<span class="sep"></span>' +
        '<span>⚡ 실시간</span><b id="briefLiveAt">' + esc(briefLiveLabel()) + '</b>' +
      '</div>' +

      '<div class="brief-blk"><h5>📈 시황 요약</h5>' + marketHtml +
        '<p style="margin-top:8px;font-size:11.5px;color:#8A8375">' + esc(bm.asOf) +
        (hasGoldSpot ? ' · 금 현물 등락률은 COMEX 선물 기준' : '') + '</p></div>' +

      briefHomeAptHtml() +

      /* 2026-12-04 사용자 요청: 오늘의 뉴스 한 줄씩 누르면 그 기사(없으면 제목 뉴스 검색)로 새 탭 이동 */
      '<div class="brief-blk"><h5>🗞 오늘의 뉴스<span class="h5-n">' + ((data.news || []).length) + '건</span></h5>' +
        (((data.news || []).slice(0, 3).map(function (n) {
          return '<a class="bnews" href="' + esc(itemUrl(n)) + '" target="_blank" rel="noopener noreferrer"' +
            ' title="' + esc(n.title + ' — 기사 열기') + '">' +
            '<span class="bt"><b>' + esc(n.title) + '</b>' +
            (n.source ? '<i>' + esc(n.source) + '</i>' : '') + '</span>' + GO_ARW + '</a>';
        }).join('')) || '<p class="tiny muted" style="margin:0">오늘의 뉴스가 아직 정리되지 않았습니다.</p>') +
        '<button type="button" class="bmore" data-sheet="news">실시간 주요뉴스 더 보기' + IN_ARW + '</button>' +
      '</div>' +

      /* 근무·알람 → 앱 안 캘린더(알람 자리)로 이동 */
      '<div class="brief-blk brief-go" data-brief-go="calendar" role="button" tabindex="0"' +
        ' aria-label="캘린더에서 근무와 알람 보기">' +
        '<h5>🕒 근무·알람<span class="h5-go">캘린더에서 보기' + IN_ARW + '</span></h5><p>' +
        '오늘 ' + esc(todayShift) + (alarmOf(todayShift) ? ' · 알람 ' + alarmOf(todayShift) : '') +
        (na ? '<br>다음 알람 ' + esc(na.time) + ' (' + esc(na.shift) + ', ' + inText(na.mins) + ')' : '') +
        ((data.today && data.today.schedule && data.today.schedule.length)
          ? '<br>일정 ' + data.today.schedule.map(esc).join(' / ') : '') +
      '</p></div>' +

      /* 날씨 → 다음 날씨(날씨 뱃지와 같은 곳)에서 자세히. 위치는 뱃지와 같은 기준(최근 GPS → 근무별 동네) */
      '<a class="brief-blk brief-go" id="briefWx" href="' + esc(wxUrl(wxInstantPlace())) + '"' +
        ' target="_blank" rel="noopener noreferrer"' +
        ' title="' + esc((w.place || '목동') + ' 날씨 — 다음 날씨에서 자세히 보기') + '">' +
        '<h5>🌤 ' + esc(w.place || '목동') + ' 날씨<span class="h5-go">다음 날씨' + GO_ARW + '</span></h5><p>' +
        esc(w.now || '') + ' · 최고 ' + esc(w.high || '') + ' / 최저 ' + esc(w.low || '') + ' · ' + esc(w.sky || '') +
        '<br>미세먼지 ' + esc(w.dust || '') + ' (' + esc(w.dustDetail || '') + ')' +
        (w.detail ? '<br><span style="font-size:11.5px;color:#8A8375">' + esc(w.detail) + '</span>' : '') +
      '</p></a>' +

      /* 추적 중 → 그 사건의 최신 뉴스(제목 검색·최신순)로 새 탭 이동 */
      '<div class="brief-blk"><h5>📌 추적 중<span class="h5-n">' + trackedItems().length + '건</span></h5>' +
        ((trackedItems().slice(0, 3).map(function (t) {
          return '<a class="btrk" href="' + esc(itemUrl(t, true)) + '" target="_blank" rel="noopener noreferrer"' +
            ' title="' + esc(t.title + ' — 관련 최신 뉴스 보기') + '">' +
            '<span class="bt"><b>' + esc(t.title) + '</b>' +
            (t.when ? '<i>' + esc(t.when) + '</i>' : '') + '</span>' + GO_ARW + '</a>';
        }).join('')) || '<p class="tiny muted" style="margin:0">추적 중인 건이 없습니다.</p>') +
      '</div>' +

      '<div style="display:flex;gap:8px;margin-top:14px">' +
        '<button class="pill pill-mint" data-go="market" data-close-sheet="1">시황 자세히</button>' +
        '<button class="pill pill-ghost" id="briefRefresh">실시간 새로고침</button>' +
      '</div>' +

      /* 맨 아래 — 실시간 주요뉴스 (브리핑을 열 때마다 다시 받아 온다) */
      briefNewsHtml(true);
    if (panel0 && keepTop) panel0.scrollTop = keepTop;
    renderSession();
  }

  /* 브리핑 상단의 '아침 6시 정리 / 실시간' 표기 */
  function briefSnapLabel() {
    var lbl = (data && data.updatedLabel) || '';
    var m = lbl.match(/(\d{1,2}):(\d{2})/);
    var hhmm = m ? m[1].padStart(2, '0') + ':' + m[2] : '06:00';
    /* 오늘 6시 것이면 '오늘 06:00', 지난 것이면 '12/2 06:00'처럼 날짜를 붙인다 */
    var at = data && data.updatedAt ? new Date(data.updatedAt) : null;
    if (!at || isNaN(at.getTime())) return hhmm;
    var now = new Date();
    var sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
    return sameDay ? '오늘 ' + hhmm : (at.getMonth() + 1) + '/' + at.getDate() + ' ' + hhmm;
  }
  function briefLiveLabel() {
    if (data && data.liveAt) {
      var d = new Date(data.liveAt);
      if (!isNaN(d.getTime())) return '시세 ' + d.toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
    return '시세 ' + new Date().toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' });
  }

  /* ── 내 할 일 한 항목의 덧붙임(줄글 안내 + 내려받기/열기 버튼) ─────────
     data.json presetTasks로 들어온 항목은 detail(줄)과 links([{label,url,download}])를 함께 보여 준다.
     모든 글자는 esc()로 이스케이프하고, 링크는 http(s) 또는 페이지 기준 상대경로만 그린다. */
  function taskExtraHtml(t) {
    var out = '';
    var lines = (t && Array.isArray(t.detail)) ? t.detail.filter(function (x) { return String(x || '').trim(); }) : [];
    if (lines.length) {
      out += '<div class="tx-detail">' + lines.map(function (ln) {
        return '<div>' + esc(ln) + '</div>';
      }).join('') + '</div>';
    }
    var links = (t && Array.isArray(t.links)) ? t.links : [];
    var ok = links.filter(function (l) {
      var u = l && String(l.url || '');
      return u && /^(https?:\/\/|\.{1,2}\/|\/)/i.test(u);
    });
    if (ok.length) {
      out += '<div class="task-links">' + ok.map(function (l) {
        return '<a class="tlink" href="' + esc(l.url) + '"' + (l.download ? ' download' : '') +
          ' target="_blank" rel="noopener noreferrer">' + esc(l.label || l.url) + '</a>';
      }).join('') + '</div>';
    }
    return out;
  }

  /* ── 렌더: 할 일 sheet ──────────────────────── */
  function renderTasks() {
    var store = loadTasks();
    var autosAll = autoTasks(true);                   // 지운 일정까지 포함해 계산해서 '되살리기' 여부를 안다
    var hid = loadAutoHidden();
    var autos = autosAll.filter(function (a) { return !hid[a.key]; });
    var autoDone = loadAutoDone();
    /* 2026-12-01 사용자 요청: "저장된 메모와 내할일 위치가 바뀌었어. 저장된 메모는 맨아래 메모 입력란 바로 위에 노출되게 서로 위치 바꿔줘"
       → 순서: 할 일 입력란 · 내 할 일 · 오늘·다가오는 일정 · 내 메모(index.html에서 아래로 옮김) · 메모 적기 */
    var autoBox = [];                                // 오늘·다가오는 일정(근무표·일정 자동)
    var mineBox = [];                                // 내 할 일(직접 적은 체크리스트)

    autoBox.push('<div class="tg"><h4>오늘 · 다가오는 일정</h4><span class="cnt">근무표·일정 자동</span><span class="sp"></span>' +
      (autos.length < autosAll.length ? '<button class="restore-auto" type="button" data-act="restore-auto">지운 일정 되살리기</button>' : '') + '</div>');
    autos.forEach(function (a) {
      var done = a.kind === 'shift' ? !!autoDone[a.id] : false;
      autoBox.push(
        '<div class="task' + (done ? ' done' : '') + '" data-auto="' + esc(a.id) + '">' +
          '<button class="ck" data-act="tgl-auto" data-id="' + esc(a.id) + '" aria-label="체크">' +
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg></button>' +
          '<div class="body"><div class="tx">' + esc(a.text) + '</div>' +
            '<div class="meta"><span class="tagx ' + (a.kind === 'shift' ? 'shift' : 'auto') + '">' + esc(a.tag) + '</span></div></div>' +
          '<div class="acts"><button class="dtx" data-act="del-auto" data-id="' + esc(a.key) + '" aria-label="이 일정 지우기" title="이 일정 지우기"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
        '</div>');
    });

    var mine = store.items;
    mineBox.push('<div class="tg"><h4>내 할 일</h4><span class="cnt">' + mine.filter(function (t) { return !t.done; }).length + '개 남음</span><span class="sp"></span></div>');
    if (!mine.length) {
      mineBox.push('<div class="empty">아직 적어 둔 할 일이 없어요.<br>위에 한 줄 적으면 바로 저장됩니다.</div>');
    }
    mine.forEach(function (t) {
      if (editingId === t.id) {
        mineBox.push(
          '<div class="task" data-id="' + esc(t.id) + '"><div class="body">' +
            '<div class="task-edit">' +
              '<input type="text" id="editInput" value="' + esc(t.text) + '">' +
              '<button class="ok" data-act="edit-ok" data-id="' + esc(t.id) + '">확인</button>' +
              '<button class="no" data-act="edit-no">취소</button>' +
            '</div></div></div>');
        return;
      }
      mineBox.push(
        '<div class="task' + (t.done ? ' done' : '') + '" data-id="' + esc(t.id) + '">' +
          '<button class="ck" data-act="tgl" data-id="' + esc(t.id) + '" aria-label="체크">' +
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg></button>' +
          '<div class="body"><div class="tx">' + esc(t.text) + '</div>' +
            taskExtraHtml(t) +
            '<div class="meta"><span class="tagx">' + esc(t.done ? '완료' : (t.tag || '메모 저장')) + '</span></div></div>' +
          '<div class="acts">' +
            '<button data-act="edit" data-id="' + esc(t.id) + '" aria-label="수정"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/></svg></button>' +
            '<button data-act="del" data-id="' + esc(t.id) + '" aria-label="삭제"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M5 7h14M9.5 7V4.6h5V7M7 7l.8 12.4h8.4L17 7"/></svg></button>' +
          '</div>' +
        '</div>');
    });

    $('#taskList').innerHTML = mineBox.concat(autoBox).join('');
    var memo = $('#memo');
    if (memo && !memoEditing && !memoDirty) memo.value = store.memo || '';
    renderMemos();                                   // '메모 적기' 칸 바로 위 '내 메모' 목록(입력 중 줄 포함)
    $('#tasksSub').textContent = '자동 저장 · 노트 형식';
    var d = new Date();
    $('#memoState').textContent = store.updatedAt ? '방금 전 저장' : '자동 저장';
    if (editingId) {
      var inp = $('#editInput');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    }
  }

  /* ── 안드로이드 뒤로가기 → 홈 복귀 (2026-12-01 전 카테고리 통합) ─────────────
     2026-11-30 사용자 요청: "피클 비서실 뒤로가기 버튼 누르면 홈으로 가게해줘. 어플을 빠져나와버리네"
     2026-12-01 사용자 요청: "팝업창 x안누르고 뒤로가기 눌러도 홈으로 가게. 모든 카테고리 적용"
     · 규칙 ①: '홈 탭 + 아무것도 열리지 않은 상태'가 아니면(모든 시트·서랍·비홈 탭)
       히스토리 엔트리를 쌓는다. 여러 개를 열어도 UI 단 수만큼만 쌓는다.
     · 규칙 ②: 뒤로가기(popstate)가 오면 **한 단만** 닫는다 — 열려 있던 시트·서랍을 전부 닫고
       홈 탭으로 복귀한다. 단, 지면 확대 뷰어가 열려 있으면 뷰어만 닫고 경제신문에 머문다
       (2026-12-09 사용자 요청 "뒤로가기 하면 홈이 아닌 경제뉴스로 가게하고").
     · 규칙 ③: ✕버튼·배경 탭·ESC로 직접 닫아 단 수가 줄면, 쌓아 둔 엔트리를 history.back()으로
       되돌려 히스토리를 UI와 맞춘다(안 맞추면 다음 뒤로가기가 두 번 필요하거나 앱이 튕긴다). */
  var guardDepth = 0;               // 우리가 쌓아 둔 히스토리 엔트리 수(홈 위로 몇 단)
  var guardRewinding = false;       // 우리가 직접 부른 back()의 popstate를 사용자 뒤로가기와 구분
  var guardTimer = null;
  var guardRewindT = null;

  function uiOpen() { return currentView !== 'home' || !!document.querySelector('.ov.open'); }

  /* UI 단 수 — 비홈 탭·시트 하나가 1단, 그 위에 지면 확대 뷰어가 한 단 더(2026-12-09).
     뒤로가기는 한 단씩만 닫으므로 지면 뷰어에서 뒤로가기를 누르면 홈이 아니라 경제신문에 남는다. */
  function uiLevels() {
    var n = uiOpen() ? 1 : 0;
    /* 지역 시세 구 상세는 한 단 더: 뒤로가기를 누르면 홈이 아니라 서울 전체 지도로 간다 (2026-12-11) */
    if (typeof RG !== 'undefined' && RG && RG.level === 'gu' && currentView === 'apts') n++;
    if (PPV && PPV.on) n++;
    return n;
  }

  function forceHome() {
    closeAll();                     // 열린 시트·서랍 전부 닫기(메모·받아쓰기 저장 포함)
    editingId = null;
    if (currentView !== 'home') go('home', { skipGuard: true });
  }

  function syncBackGuard() {
    if (guardRewinding) return;     // 우리가 부른 back()의 popstate를 기다린다
    var want = uiLevels();
    if (want > guardDepth) {
      for (var i = guardDepth; i < want; i++) {
        try { history.pushState({ pickleUi: 1 }, '', location.href); guardDepth++; } catch (e) { break; }
      }
      return;
    }
    if (want < guardDepth) rewindGuard();
  }

  function rewindGuard() {
    if (guardDepth <= 0) { guardRewinding = false; return; }
    guardRewinding = true;
    guardDepth--;
    clearTimeout(guardRewindT);
    /* 뒤로 갈 엔트리가 없어 popstate가 오지 않는 경우에도 가드가 멈추지 않게 */
    guardRewindT = setTimeout(function () {
      if (!guardRewinding) return;
      guardRewinding = false;
      guardDepth = uiLevels();
      syncBackGuard();
    }, 900);
    try { history.back(); } catch (e) { clearTimeout(guardRewindT); guardRewinding = false; guardDepth = 0; }
  }

  /* 한 번의 클릭 안에서 '닫기 → 열기'(서랍→시트 등)가 이어져도 마지막 상태로 한 번만 맞춘다 */
  function scheduleBackGuard() {
    clearTimeout(guardTimer);
    guardTimer = setTimeout(syncBackGuard, 0);
  }

  function onBackPop() {
    if (guardRewinding) {           // 우리가 되돌린 엔트리 — UI는 이미 바뀐 상태
      guardRewinding = false;
      clearTimeout(guardRewindT);
      if (guardDepth > uiLevels()) { rewindGuard(); return; }   // 아직 되돌릴 단이 남았다
      syncBackGuard();              // 그사이 새로 열린 화면이 있으면 다시 한 장 세운다
      return;
    }
    /* 사용자 뒤로가기 → 한 단만 닫는다 */
    guardDepth = Math.max(0, guardDepth - 1);
    if (PPV && PPV.on) {            // 지면 확대 뷰어만 닫고 경제신문 화면에 머문다
      ppvClose();
      syncBackGuard();
      return;
    }
    /* 지역 시세 구 상세에서는 한 단만 뒤로: 서울 전체 지도로 간다 (2026-12-11 사용자 요청 "뒤로가기 누르면 뒤로. 홈으로 가지말고").
       시트·서랍이 열려 있으면 기존대로 전부 닫고 홈으로 간다. */
    if (currentView === 'apts' && typeof RG !== 'undefined' && RG && RG.level === 'gu' && !document.querySelector('.ov.open')) {
      regionBack();
      syncBackGuard();
      return;
    }
    if (uiOpen()) forceHome();
  }
  window.addEventListener('popstate', onBackPop);
  // 앱을 새로 열었을 때 남아 있는 가드 흔적을 정리(리로드 후 중복 엔트리 방지)
  try { if (history.state && history.state.pickleUi) history.replaceState(null, '', location.href); } catch (e) {}


  /* ── 시트/드로어/뷰 ─────────────────────────── */
  function openSheet(id) {
    var el = $('#' + id);
    if (!el) return;
    el.classList.add('open');
    document.body.style.overflow = 'hidden';
    if (id === 'brief') {
      /* 2026-12-03 사용자 요청(#26979): 브리핑을 열 때마다 실시간 시세·날씨·주요뉴스를 다시 받아 온다.
         먼저 data.json(아침 6시)로 한 장을 그리고, 실시간 값은 도착하는 대로 덮어 그린다. */
      renderBrief();
      newsRefresh();
      refreshMarketLive(true);
      try { fetchWeather().catch(function () {}); } catch (e) {}
    }
    if (id === 'news') { renderNewsSheet(); newsRefresh(); }
    if (id === 'tasks') renderTasks();
    if (id === 'edu') renderEdu();
    if (id === 'settings') fillSettings();
    if (id === 'refresh') markPrefs();
    if (id === 'tr') trRender();                       // 🗣️ 통역기 — 언어 칩·최근 통역·버튼 상태
    if (id === 'drawer') renderDrawer();               // 🧭 서랍 — 사용자가 정한 순서로 새로 그린다 (2026-12-02)
    if (id === 'shiftEdit') renderShiftEdit();         // 날짜별 근무 수정
    if (id === 'aptSet') aptSetRender();               // ⚙️ 관심 아파트 설정
    if (id === 'overview') { renderOverview(); maybeFetchKbs(90000); }
    scheduleBackGuard();
  }
  function closeSheet(id) {
    var el = $('#' + id);
    if (!el) return;
    if (id === 'tasks') flushMemo();                // 닫기 전에 지금 칸의 글을 바로 저장
    if (id === 'tasks' && VOICE.on) vStop(false);   // 받아쓰기 중에 시트를 닫으면 멈추고 저장
    if (id === 'tr') { trCancelRec(); trSpeakStop(); }   // 통역 시트를 닫으면 듣기·읽기 모두 멈춤
    if (id === 'shiftEdit') { CAL.sel = null; renderMonth(); }   // 달력 선택 표시를 지운다
    if (id === 'drawer' && DR.edit) { DR.edit = false; DR.pick = ''; renderDrawer(); }   // 서랍을 닫으면 순서 바꾸기도 끝 (바뀐 순서는 이미 저장됨)
    el.classList.remove('open');
    if (!$('.ov.open')) document.body.style.overflow = '';
    if (id === 'tasks' && data) renderHome();
    scheduleBackGuard();
  }
  function closeAll() {
    flushMemo();
    if (VOICE.on) vStop(false);
    if (TR.recOn) trCancelRec();
    trSpeakStop();
    if (RNV && RNV.on) rnvClose();          // 📰 뉴스 그림 확대도 함께 닫는다 (2026-12-08)
    var hadShiftEdit = $('#shiftEdit') && $('#shiftEdit').classList.contains('open');
    $$('.ov.open').forEach(function (o) { o.classList.remove('open'); });
    if (hadShiftEdit) { CAL.sel = null; renderMonth(); }   // 달력 선택 표시도 같이 지운다
    document.body.style.overflow = '';
    scheduleBackGuard();
  }

  var currentView = 'home';
  function go(view, opts) {
    opts = opts || {};
    currentView = view;
    $$('.view').forEach(function (v) { v.classList.toggle('on', v.dataset.view === view); });
    $$('.nav-item').forEach(function (b) { b.classList.toggle('on', b.dataset.go === view); });
    $('#brandText').textContent = VIEW_TITLE[view] || '피클 비서실';
    if (!opts.keepSheet) closeAll();
    if (view === 'apts') { aptEnsure(); aptLiveAudit(); aptIdxPrefetch(); }   // 🏠 관심 아파트는 처음 열 때 데이터를 받아 온다
    if (view !== 'paper' && PPV.on) ppvClose();                               // 📰 지면 뷰어는 경제신문을 벗어나면 닫는다
    if (view === 'paper') renderPaper();                                      // 📰 경제신문
    if (view === 'gh') renderGitHub();                                        // 🔥 깃허브 인기템
    if (view === 'diet') renderDiet();                                        // ⚖️ 다이어트 (2026-12-10)
    if (view !== 'diet') dtTipHide();                                         // 다른 화면으로 가면 그래프 툴팁을 닫는다
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (view === 'calendar' && opts.focus === 'alarm') {
      setTimeout(function () {
        var el = $('#alarmSec');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }
    scheduleBackGuard();          // 홈이 아닌 탭이면 한 장 쌓고, 홈으로 돌아오면 한 장 되돌린다
  }

  /* ── 삼성 노트(새 노트) 열기 ───────────────────
     2026-11-30 사용자 요청: "비서실에서 노트 열기 하면 새 페이지로 뜨게"
     INSERT 인텐트로 새 메모(새 페이지)를 띄우고, 받을 앱이 없으면 browser_fallback_url로
     이 앱의 메모 시트(?note=1)가 새 입력창에 커서를 두고 열립니다. */
  function openNotesSheet() {
    openSheet('tasks');
    var el = $('#memo');
    if (el) { try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} } }
    setTimeout(function () {
      var m = $('#memo');
      if (!m) return;
      try { m.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
      try { m.focus({ preventScroll: true }); } catch (e) {}
      try { var v = m.value || ''; m.setSelectionRange(v.length, v.length); } catch (e) {}
    }, 320);
  }
  function goIntent(url, onFail) {
    var left = false;
    function watch() { if (document.hidden) left = true; }
    document.addEventListener('visibilitychange', watch);
    try {
      var a = document.createElement('a');
      a.href = url;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {}
    setTimeout(function () {
      document.removeEventListener('visibilitychange', watch);
      if (!left && !document.hidden && onFail) onFail();
    }, 1200);
  }
  function openSamsungNotes() {
    if (!/Android/i.test(navigator.userAgent)) { openNotesSheet(); return; }
    var fb = location.origin + location.pathname + '?note=1';
    var insert = 'intent://#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.dir/note;package=com.samsung.android.app.notes;S.browser_fallback_url=' +
      encodeURIComponent(fb) + ';end';
    var main = 'intent://#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=com.samsung.android.app.notes;S.browser_fallback_url=' +
      encodeURIComponent(fb) + ';end';
    goIntent(insert, function () { goIntent(main, openNotesSheet); });
  }

  /* ── 음성 노트(마이크) ─────────────────────────
     2026-11-30 사용자 요청: "마이크 기능 넣어서 음성으로 노트필기 가능하게."
       + "맨 아래 피클 이모티콘 누르면 바로 음성을 글씨로 받아쓰는 모드 실행되게."
     · 안드로이드 크롬/PWA의 Web Speech API(webkitSpeechRecognition)로 한국어(ko-KR) 인식
     · 말하는 대로 메모(#memo)·할 일 입력칸(#taskInput)에 실시간으로 적고, 메모는 자동 저장
     · 크롬은 침묵이 길면 인식을 끊으므로, 듣는 중이면 스스로 다시 켠다 */
  var VOICE = {
    rec: null, on: false, target: 'memo', base: '', fixed: '', sess: '', live: '',
    restart: false, silentTries: 0, stopTimer: null, retryTimer: null, startedAt: 0, added: false, active: false
  };
  var VOICE_SILENCE_MS = 15000;   // 말이 끝난 뒤 이만큼 조용하면 스스로 멈춰 저장
  var VOICE_MAX_SILENT = 8;       // 말이 없어 끊길 때 다시 켜 보는 횟수 한도
  var VOICE_MAX_MS = 30 * 60000;  // 한 번 누르고 최대 30분

  function srCtor() { return window.SpeechRecognition || window.webkitSpeechRecognition || null; }
  function voiceField(t) { return t === 'task' ? $('#taskInput') : $('#memo'); }

  function vJoin(a, b) {
    a = String(a == null ? '' : a).replace(/\s+$/, '');
    b = String(b == null ? '' : b).replace(/^\s+/, '');
    if (!a) return b;
    if (!b) return a;
    return a + ' ' + b;
  }
  // 지금까지 받아쓴 전체 글 (이미 적혀 있던 글 + 지난 세션 확정분 + 이번 세션 확정분 + 듣는 중인 말)
  function vText(live) {
    var body = vJoin(VOICE.fixed, VOICE.sess);
    if (live !== false) body = vJoin(body, VOICE.live);
    return vJoin(VOICE.base, body);
  }

  function vPaint() {
    var on = VOICE.on;
    var map = { memoMic: VOICE.target === 'memo', taskMic: VOICE.target === 'task', notesMicBtn: VOICE.target === 'memo' };
    Object.keys(map).forEach(function (id) {
      var b = document.getElementById(id);
      if (!b) return;
      b.classList.toggle('rec', on && map[id]);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var bar = $('#voiceBar');
    if (bar) bar.hidden = !on;
    var t = $('#voiceTitle'), s = $('#voiceSub');
    if (on) {
      document.body.classList.add('voice-on');
      var said = VOICE.live || VOICE.sess;
      if (t) t.textContent = said ? said.slice(-28) : '듣고 있어요…';
      if (s) s.textContent = VOICE.target === 'task' ? '말씀하시면 할 일 칸에 적어요' : '말씀하시면 메모에 적어요';
      var st = $('#memoState');
      if (st && VOICE.target !== 'task') st.textContent = '듣는 중…';
    } else {
      document.body.classList.remove('voice-on');
    }
  }

  var vSaveTimer = null;
  function vPut(live) {
    var el = voiceField(VOICE.target);
    if (!el) return;
    var text = vText(live);
    if (el.value !== text) el.value = text;
    try { el.setSelectionRange(text.length, text.length); } catch (e) {}
    VOICE.added = vText(false).trim() !== VOICE.base.trim();
    if (VOICE.target === 'memo') {
      var store = loadTasks();
      store.memo = text;
      clearTimeout(vSaveTimer);
      vSaveTimer = setTimeout(function () { saveTasks(store, true); }, 400);
    }
  }

  function vArmSilence() {
    clearTimeout(VOICE.stopTimer);
    if (!VOICE.on) return;
    VOICE.stopTimer = setTimeout(function () {
      if (!VOICE.on) return;
      vStop(false);
      toast('말씀이 끝난 것 같아 적어 두었어요', 2600);
    }, VOICE_SILENCE_MS);
  }

  function vStartRec() {
    var C = srCtor();
    if (!C || !VOICE.on || VOICE.active) return;
    var rec = new C();
    rec.lang = 'ko-KR';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = function () {
      VOICE.sess = ''; VOICE.live = ''; VOICE.active = true;
      vPaint();
    };
    rec.onresult = function (e) {
      var fin = '', itr = '';
      for (var i = 0; i < e.results.length; i++) {
        var r = e.results[i];
        var txt = (r && r[0] && r[0].transcript) ? r[0].transcript : '';
        if (r.isFinal) fin = vJoin(fin, txt);
        else itr = vJoin(itr, txt);
      }
      VOICE.sess = fin;
      VOICE.live = itr;
      VOICE.silentTries = 0;
      vPut(true);
      vPaint();
      if (fin) vArmSilence();
    };
    rec.onerror = function (e) {
      var err = (e && e.error) || '';
      if (err === 'aborted') return;
      if (err === 'no-speech') {
        VOICE.silentTries++;
        if (VOICE.silentTries > VOICE_MAX_SILENT) {
          vStop(false);
          toast('조용해서 받아쓰기를 멈췄어요. 마이크를 다시 눌러 주세요', 3000);
        }
        return;
      }
      VOICE.restart = false;
      var msg = '음성 인식을 시작하지 못했어요';
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        msg = '마이크 권한이 꺼져 있어요. 크롬 주소창 옆 자물쇠 → 마이크 “허용”으로 바꿔 주세요';
      } else if (err === 'audio-capture') {
        msg = '마이크를 찾을 수 없어요. 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요';
      } else if (err === 'network') {
        msg = '음성 인식 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요';
      }
      vStop(false);
      toast(msg, 4600);
    };
    rec.onend = function () {
      VOICE.active = false;
      VOICE.fixed = vJoin(VOICE.fixed, vJoin(VOICE.sess, VOICE.live));
      VOICE.sess = ''; VOICE.live = '';
      if (!VOICE.on) return;
      if (!VOICE.restart) return;
      if (Date.now() - VOICE.startedAt > VOICE_MAX_MS) {
        vStop(false);
        toast('받아쓰기를 마쳤어요', 2200);
        return;
      }
      if (document.hidden) return;   // 화면이 꺼졌거나 앱을 벗어나면 돌아왔을 때 다시 켠다
      clearTimeout(VOICE.retryTimer);
      VOICE.retryTimer = setTimeout(vStartRec, 260);
    };

    VOICE.rec = rec;
    try { rec.start(); } catch (err) {
      clearTimeout(VOICE.retryTimer);
      VOICE.retryTimer = setTimeout(vStartRec, 400);
    }
  }

  function vStart(target) {
    target = target === 'task' ? 'task' : 'memo';
    var C = srCtor();
    if (!C) {
      toast('이 브라우저는 음성 인식을 지원하지 않아요. 크롬 앱에서 열어 주세요', 3600);
      var e0 = voiceField(target);
      if (e0) { try { e0.focus(); } catch (e) {} }
      return;
    }
    if (VOICE.on) {
      if (VOICE.target === target) { vStop(true); return; }   // 같은 칸이면 한 번 더 눌러 멈춤
      vStop(false);
    }
    var el = voiceField(target);
    VOICE.target = target;
    VOICE.base = el ? String(el.value || '').replace(/\s+$/, '') : '';
    VOICE.fixed = ''; VOICE.sess = ''; VOICE.live = '';
    VOICE.on = true; VOICE.restart = true; VOICE.silentTries = 0;
    VOICE.added = false; VOICE.startedAt = Date.now();
    clearTimeout(VOICE.stopTimer);
    vPaint();
    vStartRec();
    if (target === 'memo') {
      // 받아쓰기 중에는 메모 칸이 상태 바 위에 보이도록 시트를 맨 아래까지 내린다
      setTimeout(function () {
        var p = $('#tasks.open .sheet-panel');
        if (p) { try { p.scrollTop = p.scrollHeight; } catch (e) {} }
      }, 90);
    }
  }

  function vStop(userTap, quiet) {
    var wasOn = VOICE.on;
    VOICE.on = false;
    VOICE.restart = false;
    clearTimeout(VOICE.stopTimer);
    clearTimeout(VOICE.retryTimer);
    if (VOICE.rec) {
      try { VOICE.rec.stop(); } catch (e) { try { VOICE.rec.abort(); } catch (e2) {} }
    }
    VOICE.fixed = vJoin(VOICE.fixed, vJoin(VOICE.sess, VOICE.live));
    VOICE.sess = ''; VOICE.live = '';
    VOICE.rec = null;
    VOICE.active = false;
    if (wasOn) vPut(false);
    vPaint();
    var el = voiceField(VOICE.target);
    if (VOICE.target === 'memo') {
      var store = loadTasks();
      store.memo = el ? String(el.value || '') : '';
      clearTimeout(vSaveTimer);
      saveTasks(store, true);
      if (el && String(el.value || '').trim()) commitMemo(true);   // 말한 메모는 위 '내 메모' 한 줄로 확정
      else renderMemos();
      var st = $('#memoState');
      if (st) st.textContent = VOICE.added ? '방금 저장' : '자동 저장';
    }
    if (userTap && el) {
      try { el.focus({ preventScroll: true }); } catch (e) {}
      try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) {}
    }
    if (wasOn && VOICE.added && !quiet) {
      toast(VOICE.target === 'task' ? '적었어요. ＋ 를 누르면 할 일로 저장돼요' : '말씀하신 내용을 메모에 저장했어요', 2400);
    }
  }

  // 홈 연보라 카드·하단 중앙 피클 버튼 → 메모 시트를 열고 바로 받아쓰기 시작
  function openVoiceNote() {
    openSheet('tasks');
    vStart('memo');
  }

  /* ── 🗣️ 통역기 — 메모 통역·스피커 재생 + 양방향 실시간 통역 ──────────
     2026-12-01 사용자 요청: "내가 메모적기로 말을 하고 저장한 것을 내가 선택한 언어로 통역해서
     스피커로 들려줄 수 있게 해줘. 급할 때 이 기능을 쓰고싶어. 상대방도 말을 하면 그 내용이 나타나고
     한글로 즉시 번역되었으면 좋겠어. 네가 적당한 통역어플을 초이스해서 지금 쓰는 이 포맷에 맞게."
     · 번역: Google 무료 엔드포인트(client=gtx) 1순위 → clients5 → MyMemory 폴백. 키 없이 HTTPS에서 동작.
     · 음성: SpeechRecognition(내 말 ko-KR / 상대 말 선택 언어) · speechSynthesis(선택 언어·한국어).
     · 마지막 상대 언어·재생 속도·최근 통역 12줄은 이 기기에만 저장(localStorage). */
  var TR_KEY = 'pickleOffice.tr.v1';
  /* 칩으로 바로 보이는 기본 12개 언어 (2026-12-01 이탈리아어·러시아어·몽골어 추가) */
  var TR_LANGS = [
    { c: 'ja',    ko: '일본어',       flag: '🇯🇵', bcp: 'ja-JP' },
    { c: 'en',    ko: '영어',         flag: '🇺🇸', bcp: 'en-US' },
    { c: 'zh-CN', ko: '중국어',       flag: '🇨🇳', bcp: 'zh-CN' },
    { c: 'vi',    ko: '베트남어',     flag: '🇻🇳', bcp: 'vi-VN' },
    { c: 'th',    ko: '태국어',       flag: '🇹🇭', bcp: 'th-TH' },
    { c: 'es',    ko: '스페인어',     flag: '🇪🇸', bcp: 'es-ES' },
    { c: 'fr',    ko: '프랑스어',     flag: '🇫🇷', bcp: 'fr-FR' },
    { c: 'de',    ko: '독일어',       flag: '🇩🇪', bcp: 'de-DE' },
    { c: 'id',    ko: '인도네시아어', flag: '🇮🇩', bcp: 'id-ID' },
    { c: 'it',    ko: '이탈리아어',   flag: '🇮🇹', bcp: 'it-IT' },
    { c: 'ru',    ko: '러시아어',     flag: '🇷🇺', bcp: 'ru-RU' },
    { c: 'mn',    ko: '몽골어',       flag: '🇲🇳', bcp: 'mn-MN' }
  ];
  /* 칩에 없는 언어는 '🌍 다른 언어 직접 선택'에서 고른다 (2026-12-01 사용자 요청).
     고르면 그 언어가 칩 뒤에 붙어 바로 통역·음성 인식·스피커로 쓰인다. */
  var TR_MORE = [
    { c: 'pt',    ko: '포르투갈어',     flag: '🇵🇹', bcp: 'pt-PT' },
    { c: 'ar',    ko: '아랍어',         flag: '🇸🇦', bcp: 'ar-SA' },
    { c: 'hi',    ko: '힌디어',         flag: '🇮🇳', bcp: 'hi-IN' },
    { c: 'tr',    ko: '터키어',         flag: '🇹🇷', bcp: 'tr-TR' },
    { c: 'nl',    ko: '네덜란드어',     flag: '🇳🇱', bcp: 'nl-NL' },
    { c: 'pl',    ko: '폴란드어',       flag: '🇵🇱', bcp: 'pl-PL' },
    { c: 'sv',    ko: '스웨덴어',       flag: '🇸🇪', bcp: 'sv-SE' },
    { c: 'el',    ko: '그리스어',       flag: '🇬🇷', bcp: 'el-GR' },
    { c: 'he',    ko: '히브리어',       flag: '🇮🇱', bcp: 'he-IL' },
    { c: 'ms',    ko: '말레이어',       flag: '🇲🇾', bcp: 'ms-MY' },
    { c: 'tl',    ko: '필리핀어',       flag: '🇵🇭', bcp: 'fil-PH' },
    { c: 'uk',    ko: '우크라이나어',   flag: '🇺🇦', bcp: 'uk-UA' },
    { c: 'cs',    ko: '체코어',         flag: '🇨🇿', bcp: 'cs-CZ' },
    { c: 'hu',    ko: '헝가리어',       flag: '🇭🇺', bcp: 'hu-HU' },
    { c: 'da',    ko: '덴마크어',       flag: '🇩🇰', bcp: 'da-DK' },
    { c: 'nb',    ko: '노르웨이어',     flag: '🇳🇴', bcp: 'nb-NO' },
    { c: 'fi',    ko: '핀란드어',       flag: '🇫🇮', bcp: 'fi-FI' },
    { c: 'zh-TW', ko: '대만어(번체)',   flag: '🇹🇼', bcp: 'zh-TW' },
    { c: 'km',    ko: '크메르어',       flag: '🇰🇭', bcp: 'km-KH' },
    { c: 'my',    ko: '미얀마어',       flag: '🇲🇲', bcp: 'my-MM' },
    { c: 'fa',    ko: '페르시아어',     flag: '🇮🇷', bcp: 'fa-IR' },
    { c: 'ro',    ko: '루마니아어',     flag: '🇷🇴', bcp: 'ro-RO' },
    { c: 'bg',    ko: '불가리아어',     flag: '🇧🇬', bcp: 'bg-BG' },
    { c: 'sr',    ko: '세르비아어',     flag: '🇷🇸', bcp: 'sr-RS' },
    { c: 'hr',    ko: '크로아티아어',   flag: '🇭🇷', bcp: 'hr-HR' },
    { c: 'sk',    ko: '슬로바키아어',   flag: '🇸🇰', bcp: 'sk-SK' },
    { c: 'lt',    ko: '리투아니아어',   flag: '🇱🇹', bcp: 'lt-LT' },
    { c: 'lv',    ko: '라트비아어',     flag: '🇱🇻', bcp: 'lv-LV' },
    { c: 'et',    ko: '에스토니아어',   flag: '🇪🇪', bcp: 'et-EE' },
    { c: 'sl',    ko: '슬로베니아어',   flag: '🇸🇮', bcp: 'sl-SI' },
    { c: 'ca',    ko: '카탈루냐어',     flag: '🏴', bcp: 'ca-ES' },
    { c: 'az',    ko: '아제르바이잔어', flag: '🇦🇿', bcp: 'az-AZ' },
    { c: 'ka',    ko: '조지아어',       flag: '🇬🇪', bcp: 'ka-GE' },
    { c: 'kk',    ko: '카자흐어',       flag: '🇰🇿', bcp: 'kk-KZ' },
    { c: 'uz',    ko: '우즈베크어',     flag: '🇺🇿', bcp: 'uz-UZ' },
    { c: 'ne',    ko: '네팔어',         flag: '🇳🇵', bcp: 'ne-NP' },
    { c: 'si',    ko: '신할라어',       flag: '🇱🇰', bcp: 'si-LK' },
    { c: 'bn',    ko: '벵골어',         flag: '🇧🇩', bcp: 'bn-BD' },
    { c: 'ur',    ko: '우르두어',       flag: '🇵🇰', bcp: 'ur-PK' },
    { c: 'ta',    ko: '타밀어',         flag: '🇮🇳', bcp: 'ta-IN' },
    { c: 'te',    ko: '텔루구어',       flag: '🇮🇳', bcp: 'te-IN' },
    { c: 'ml',    ko: '말라얄람어',     flag: '🇮🇳', bcp: 'ml-IN' },
    { c: 'sw',    ko: '스와힐리어',     flag: '🇰🇪', bcp: 'sw-KE' },
    { c: 'am',    ko: '암하라어',       flag: '🇪🇹', bcp: 'am-ET' },
    { c: 'af',    ko: '아프리칸스어',   flag: '🇿🇦', bcp: 'af-ZA' }
  ];
  function trAllLangs() { return TR_LANGS.concat(TR_MORE); }
  var TR = {
    partner: 'ja', speed: 1, recOn: false, mode: '', rec: null, said: '', dragAt: 0,
    swap: false, swapPick: '',
    order: TR_LANGS.map(function (l) { return l.c; }),   // 지금 칩에 보이는 언어 — 밀어서 지우면 여기서 빠진다
    mine: { src: '', out: '', busy: false },
    theirs: { src: '', out: '', busy: false, lang: 'ja' },
    hist: [], cache: {}
  };
  TR.MAX = 16;
  (function () {
    try {
      var j = JSON.parse(localStorage.getItem(TR_KEY) || '{}');
      if (!j || typeof j !== 'object') return;
      if (typeof j.partner === 'string' && trLang(j.partner).c === j.partner) TR.partner = j.partner;
      TR.theirs.lang = TR.partner;                      // '상대 말' 카드 방향 표시를 지난 번 상대 언어로
      if (Number(j.speed) === 0.8) TR.speed = 0.8;
      if (Array.isArray(j.order)) {                     // 내가 남긴 칩 목록 — 옆으로 밀어 지운 언어는 빠진 채로 유지된다
        var ord = j.order.filter(function (c, i) {
          return trIsLang(c) && j.order.indexOf(c) === i;
        });
        if (ord.length) TR.order = ord;
        if (TR.order.indexOf(TR.partner) < 0) TR.order.unshift(TR.partner);   // 고른 상대 언어는 칩에 꼭 보이게
      }
      if (Array.isArray(j.hist)) {
        TR.hist = j.hist.filter(function (x) {
          return x && x.out && (x.dir === 'out' || x.dir === 'in');
        }).slice(0, 12);
      }
    } catch (e) {}
  })();
  function trSave() {
    try {
      localStorage.setItem(TR_KEY, JSON.stringify({ partner: TR.partner, speed: TR.speed, order: TR.order, hist: TR.hist.slice(0, 12) }));
    } catch (e) {}
  }
  function trLang(code) {
    var c = String(code == null ? TR.partner : code);
    var all = trAllLangs();
    for (var i = 0; i < all.length; i++) if (all[i].c === c) return all[i];
    return TR_LANGS[0];
  }
  function trIsLang(code) {
    var all = trAllLangs();
    for (var i = 0; i < all.length; i++) if (all[i].c === code) return true;
    return false;
  }

  /* 번역 — 키 없는 무료 엔드포인트만 쓴다. 같은 글은 다시 부르지 않는다(캐시). */
  function trJson(url, ms) {
    return withTimeout(fetch(url, { cache: 'no-store' }), ms || 8000).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }
  function trApiGtx(text, from, to) {
    var u = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=' + encodeURIComponent(from) +
      '&tl=' + encodeURIComponent(to) + '&dt=t&q=' + encodeURIComponent(text);
    return trJson(u).then(function (j) {
      if (!j || !Array.isArray(j[0])) throw new Error('gtx shape');
      var out = j[0].map(function (seg) { return (seg && seg[0]) ? seg[0] : ''; }).join('');
      if (!String(out).trim()) throw new Error('gtx empty');
      return out;
    });
  }
  function trApiClients(text, from, to) {
    var u = 'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=' + encodeURIComponent(from) +
      '&tl=' + encodeURIComponent(to) + '&q=' + encodeURIComponent(text);
    return trJson(u).then(function (j) {
      var out = '';
      if (Array.isArray(j) && typeof j[0] === 'string') out = j[0];
      else if (Array.isArray(j) && Array.isArray(j[0])) out = j[0].join(' ');
      else if (j && typeof j.sentences === 'object' && j.sentences) out = j.sentences.map(function (s) { return s.trans || ''; }).join('');
      if (!String(out).trim()) throw new Error('clients empty');
      return out;
    });
  }
  function trApiMyMemory(text, from, to) {
    var u = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) +
      '&langpair=' + encodeURIComponent(from + '|' + to);
    return trJson(u).then(function (j) {
      var out = j && j.responseData && j.responseData.translatedText;
      if (!out || !String(out).trim()) throw new Error('mm empty');
      if (/MYMEMORY WARNING/i.test(String(out))) throw new Error('mm quota');
      return out;
    });
  }
  function trTranslate(text, from, to) {
    var key = from + '>' + to + '>' + text;
    if (TR.cache[key]) return Promise.resolve(TR.cache[key]);
    var chain = [trApiGtx, trApiClients, trApiMyMemory];
    function attempt(i) {
      if (i >= chain.length) return Promise.reject(new Error('translate failed'));
      return chain[i](text, from, to).catch(function () { return attempt(i + 1); });
    }
    return attempt(0).then(function (out) {
      out = String(out).trim();
      TR.cache[key] = out;
      return out;
    });
  }

  /* 스피커 — 기기 음성 엔진(speechSynthesis). 상대 언어 음성 → 없으면 기본 음성. */
  var TR_VOICES = [];
  function trVoices() {
    try {
      var vs = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
      if (vs && vs.length) {
        TR_VOICES = vs;
        if ($('#trVoiceHint')) trVoiceHint();   // 음성 목록이 늦게 와도 안내를 바로 맞춘다
      }
    } catch (e) {}
  }
  /* 기기에 그 언어 음성이 없으면 발음이 어색해진다 — 조용히 실패하느니 한 줄로 알려 준다 */
  function trVoiceHint() {
    var el = $('#trVoiceHint');
    if (!el) return;
    var L = trLang();
    var none = TR_VOICES.length > 0 && !trVoiceFor(L.bcp);
    el.hidden = !none;
    if (none) el.textContent = '이 기기에는 ' + L.ko + ' 음성이 설치되어 있지 않아 발음이 어색할 수 있어요. (기기 설정 → 언어 및 입력 → 텍스트 음성 변환)';
  }
  if (window.speechSynthesis) {
    trVoices();
    try { window.speechSynthesis.addEventListener('voiceschanged', trVoices); }
    catch (e) { window.speechSynthesis.onvoiceschanged = trVoices; }
  }  function trVoiceFor(tag) {
    var want = String(tag || '').toLowerCase().replace('_', '-');
    var pre = want.split('-')[0], loose = null;
    TR_VOICES.forEach(function (v) {
      var l = String(v.lang || '').toLowerCase().replace('_', '-');
      if (l === want) { if (!loose || loose.lang !== want) loose = v; }
      else if (!loose && l.indexOf(pre) === 0) loose = v;
    });
    return !loose ? null : loose;
  }
  function trSpeak(text, tag) {
    text = String(text || '').trim();
    if (!text) return;
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      toast('이 브라우저는 음성 재생을 지원하지 않아요. 크롬에서 열어 주세요', 3200);
      return;
    }
    try { window.speechSynthesis.cancel(); } catch (e) {}
    var u = new SpeechSynthesisUtterance(text);
    u.lang = tag;
    u.rate = TR.speed === 0.8 ? 0.8 : 1;
    u.pitch = 1;
    var v = trVoiceFor(tag);
    if (v) { try { u.voice = v; } catch (e) {} }
    u.onerror = function (ev) {
      var err = (ev && ev.error) || '';
      if (err && err !== 'interrupted' && err !== 'canceled') toast('음성 재생이 막혔어요. 기기 음성 설정을 확인해 주세요', 3000);
    };
    try { window.speechSynthesis.speak(u); } catch (e) {}
  }
  function trSpeakStop() { try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {} }

  /* 화면 그리기 */
  function trChipsPaint() {
    var box = $('#trChips');
    if (!box) return;
    box.classList.toggle('swap', !!TR.swap);
    box.innerHTML = TR.order.map(function (code) {
      var l = trLang(code);
      return '<button type="button" class="tr-chip' + (l.c === TR.partner ? ' on' : '') +
        (TR.swap && TR.swapPick === l.c ? ' pick' : '') + '" data-trlang="' + l.c + '">' +
        '<span>' + l.flag + '</span>' + esc(l.ko) + '</button>';
    }).join('');
    trSwapPaint();
    trMorePaint();
    trResetPaint();
  }
  /* ⇄ 순서 바꾸기 — 2026-12-01 사용자 요청: "언어 순서 내맘대로 배치하게 눌러서 옮길 수 있게"
     모바일에서 끌기는 잘 안 먹히므로, 바꿀 두 언어를 차례로 누르면 자리가 맞바뀌고 바로 저장된다. */
  function trSwapPaint() {
    var btn = $('#trSwapBtn'), tip = $('#trSwapHint');
    if (btn) {
      btn.classList.toggle('on', !!TR.swap);
      btn.textContent = TR.swap ? '✓ 완료' : '⇄ 순서 바꾸기';
      btn.setAttribute('aria-pressed', TR.swap ? 'true' : 'false');
    }
    if (tip) {
      tip.textContent = TR.swap
        ? (TR.swapPick ? trLang(TR.swapPick).flag + ' ' + trLang(TR.swapPick).ko + ' — 바꿀 짝을 누르세요' : '바꿀 언어 두 개를 차례로 누르세요')
        : '언어를 옆으로 밀면 지워져요';
      tip.classList.toggle('on', !!TR.swap);
    }
  }
  function trSwapToggle() {
    TR.swap = !TR.swap;
    TR.swapPick = '';
    trChipsPaint();
    if (TR.swap) toast('바꿀 언어 두 개를 차례로 누르세요', 2400);
  }
  function trChipTap(code) {
    if (!trIsLang(code)) return;
    if (!TR.swap) { trPick(code); return; }
    if (!TR.swapPick) {
      TR.swapPick = code;
      trChipsPaint();
      return;
    }
    if (TR.swapPick === code) {           // 같은 것을 다시 누르면 선택 해제
      TR.swapPick = '';
      trChipsPaint();
      return;
    }
    var a = TR.order.indexOf(TR.swapPick), b = TR.order.indexOf(code);
    if (a < 0 || b < 0) { TR.swapPick = ''; trChipsPaint(); return; }
    var tmp = TR.order[a]; TR.order[a] = TR.order[b]; TR.order[b] = tmp;
    TR.swapPick = '';
    trSave();
    trChipsPaint();
    toast('언어 순서를 바꿨어요 · ✓ 완료를 누르면 끝', 2000);
  }
  /* 🌍 다른 언어 직접 선택 — 칩에 없는 전세계 언어를 고르면 칩 뒤에 붙어 바로 쓰인다.
     옆으로 밀어 지운 언어도 여기 남아 있어 눌러서 바로 되살린다 (2026-12-01 사용자 요청). */
  function trMorePaint() {
    var sel = $('#trMore');
    if (!sel) return;
    var rest = trAllLangs().filter(function (l) { return TR.order.indexOf(l.c) < 0; });
    var h = ['<option value="">🌍 다른 언어 직접 선택</option>'];
    function group(label, list) {
      if (!list.length) return;
      h.push('<optgroup label="' + label + '">');
      list.forEach(function (l) {
        h.push('<option value="' + l.c + '">' + l.flag + ' ' + esc(l.ko) + '</option>');
      });
      h.push('</optgroup>');
    }
    group('지운 언어 · 다시 넣기', rest.filter(function (l) { return TR_LANGS.indexOf(l) >= 0; }));
    group('그 외 언어', rest.filter(function (l) { return TR_LANGS.indexOf(l) < 0; }));
    if (!rest.length) h.push('<option value="" disabled>지금 모든 언어가 칩에 있어요</option>');
    sel.innerHTML = h.join('');
    sel.value = '';
  }
  function trPickMore(code) {
    if (!code) { trMorePaint(); return; }
    if (!trIsLang(code)) { trMorePaint(); return; }
    if (TR.order.indexOf(code) < 0) {
      if (TR.order.length >= TR.MAX) {
        toast('칩은 ' + TR.MAX + '개까지예요. 안 쓰는 언어를 옆으로 밀어 지워 주세요', 3000);
        trMorePaint();
        return;
      }
      TR.order.push(code);      // 고른 언어는 칩 뒤에 붙여 계속 쓸 수 있게
    }
    TR.partner = code;
    TR.theirs.lang = code;
    trSave();
    trChipsPaint(); trLabels(); trPaintMic();
    toast('🌍 ' + trLang(code).ko + '(으)로 통역해요', 1800);
    if (TR.mine.src) trSayMine(TR.mine.src);
    else trPaintMine();
  }
  /* 기본 12개 복원 — 밀어서 지운 기본 언어를 한 번에 되살린다. 직접 더한 언어는 뒤에 그대로 둔다. */
  function trResetPaint() {
    var btn = $('#trReset');
    if (!btn) return;
    var missing = false;
    TR_LANGS.forEach(function (l) { if (TR.order.indexOf(l.c) < 0) missing = true; });
    btn.hidden = !missing;
  }
  function trResetBase() {
    var base = TR_LANGS.map(function (l) { return l.c; });
    var extra = TR.order.filter(function (c) { return base.indexOf(c) < 0; });
    TR.order = base.concat(extra).slice(0, Math.max(TR.MAX, base.length));
    if (TR.order.indexOf(TR.partner) < 0) { TR.partner = TR.order[0]; TR.theirs.lang = TR.partner; }
    TR.swapPick = '';
    trSave();
    trChipsPaint(); trLabels(); trPaintMic();
    toast('기본 12개 언어 칩을 되살렸어요', 2000);
  }
  /* 칩 하나를 목록에서 지운다 — 지금 고른 언어였으면 남은 첫 언어로 바꾼다. */
  function trChipDelete(code) {
    var i = TR.order.indexOf(code);
    if (i < 0) return;
    if (TR.order.length <= 1) { toast('언어 칩은 최소 한 개는 남겨 둬요', 2200); trChipsPaint(); return; }
    var L = trLang(code);
    TR.order.splice(i, 1);
    var switched = false;
    if (TR.partner === code) { TR.partner = TR.order[0]; TR.theirs.lang = TR.partner; switched = true; }
    if (TR.swapPick === code) TR.swapPick = '';
    trSave();
    trChipsPaint(); trLabels(); trPaintMic();
    toast('🗑 ' + L.flag + ' ' + L.ko + ' 칩을 지웠어요' +
      (switched ? ' · ' + trLang().flag + ' ' + trLang().ko + '(으)로 바꿨어요' : ' · 🌍 다른 언어에서 다시 넣을 수 있어요'), 2600);
    if (switched) {
      if (TR.mine.src) trSayMine(TR.mine.src); else trPaintMine();
    }
  }
  /* 칩을 옆으로 밀어 지우기 (2026-12-01 사용자 요청: "눌러서 옆으로 밀어내면 지워지게 해줘").
     · 일반 상태: 가로로 뚜렷하게(48px 이상, 세로 이동의 1.4배 이상) 밀었을 때만 지운다 — 세로 스크롤·단순 탭과 헷갈리지 않게.
     · ⇄ 순서 바꾸기 모드: 두 언어를 눌러 자리를 바꾸는 탭만 받는다(밀기는 무시).
     · 칩 끌어서 순서 바꾸기는 ⇄ 버튼 몫으로 넘기고, 끌기는 '밀어서 지우기'에 내줬다. */
  (function trSwipeSetup() {
    var box = $('#trChips');
    if (!box) return;
    var TH = 48;                                   // 지우기로 보는 가로 이동 거리
    var S = { on: false, el: null, code: '', x: 0, y: 0, dx: 0, dy: 0, pid: null, decided: false };
    function clearInline(el) {
      if (!el) return;
      el.style.transform = '';
      el.classList.remove('swiping', 'will-del');
    }
    function settle(commit) {
      var el = S.el, code = S.code, dx = S.dx || 0, moved = S.decided;
      S.on = false; S.el = null; S.code = ''; S.decided = false; S.pid = null;
      box.classList.remove('swiping');
      if (!el) return;
      if (!moved || !commit) { clearInline(el); return; }
      TR.dragAt = Date.now();                      // 놓은 뒤 따라오는 tap이 언어 선택으로 처리되지 않게
      el.classList.remove('swiping', 'will-del');
      el.classList.add('gone');
      el.style.transform = 'translateX(' + (dx < 0 ? -1 : 1) * Math.max(140, Math.abs(dx) + 40) + 'px)';
      setTimeout(function () { trChipDelete(code); }, 160);
    }
    box.addEventListener('pointerdown', function (e) {
      if (TR.swap) return;                         // 순서 바꾸기 모드에서는 누르기만
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      var chip = e.target && e.target.closest ? e.target.closest('.tr-chip') : null;
      if (!chip) return;
      var code = chip.getAttribute('data-trlang') || '';
      if (!code) return;
      S.on = true; S.el = chip; S.code = code; S.x = e.clientX; S.y = e.clientY;
      S.dx = 0; S.dy = 0; S.pid = e.pointerId; S.decided = false;
    });
    box.addEventListener('pointermove', function (e) {
      if (!S.on || !S.el || e.pointerId !== S.pid) return;
      var dx = e.clientX - S.x, dy = e.clientY - S.y;
      if (!S.decided) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;         // 탭인지 밀기인지 아직 모를 만큼 작다
        if (Math.abs(dy) >= Math.abs(dx)) {                       // 세로로 움직였으면 스크롤에 맡긴다
          clearInline(S.el);
          S.on = false; S.el = null; S.code = ''; S.pid = null;
          return;
        }
        S.decided = true;
        try { box.setPointerCapture(e.pointerId); } catch (x) {}
        S.el.classList.add('swiping');
        box.classList.add('swiping');
      }
      S.dx = dx; S.dy = dy;
      S.el.style.transform = 'translateX(' + dx + 'px)';
      var ok = Math.abs(dx) >= TH && Math.abs(dx) > Math.abs(dy) * 1.4 && TR.order.length > 1;
      S.el.classList.toggle('will-del', ok);
    });
    box.addEventListener('pointerup', function (e) {
      if (!S.on || e.pointerId !== S.pid) return;
      var pass = Math.abs(S.dx) >= TH && Math.abs(S.dx) > Math.abs(S.dy) * 1.4;
      if (pass && TR.order.length <= 1) {
        settle(false);
        toast('언어 칩은 최소 한 개는 남겨 둬요', 2200);
        return;
      }
      settle(!!pass);
    });
    box.addEventListener('pointercancel', function () { if (S.on) settle(false); });
    window.addEventListener('blur', function () { if (S.on) settle(false); });
  })();
  function trLabels() {
    var L = trLang(), F = trLang(TR.theirs.lang);
    var sub = $('#trSub'); if (sub) sub.textContent = '한국어 ↔ ' + L.ko;
    var to = $('#trToLabel'); if (to) to.textContent = '→ ' + L.flag + ' ' + L.ko;
    var from = $('#trFromLabel'); if (from) from.textContent = F.flag + ' → 🇰🇷';
    var sp = $('#trSpeed');
    if (sp) Array.prototype.forEach.call(sp.querySelectorAll('button'), function (b) {
      b.classList.toggle('on', Number(b.getAttribute('data-trspeed')) === (TR.speed === 0.8 ? 0.8 : 1));
    });
    trVoiceHint();
  }
  function trPaintMine() {
    var s = $('#trMineSrc'), o = $('#trMineOut');
    if (s) s.textContent = TR.mine.src || '';
    if (o) {
      o.textContent = TR.mine.out || (TR.mine.busy ? '번역 중…' : '말하거나 적으면 여기에 번역돼요');
      o.classList.toggle('ph', !TR.mine.out);
    }
    var again = $('#trMineAgain'); if (again) again.disabled = !TR.mine.out;
    var card = $('#trMineCard'); if (card) card.classList.toggle('busy', !!TR.mine.busy);
  }
  function trPaintTheirs() {
    var s = $('#trTheirsSrc'), o = $('#trTheirsOut');
    if (s) s.textContent = TR.theirs.src || '';
    if (o) {
      o.textContent = TR.theirs.out || (TR.theirs.busy ? '번역 중…' : '상대가 말하면 원문과 한국어 번역이 여기에 나와요');
      o.classList.toggle('ph', !TR.theirs.out);
    }
    var again = $('#trTheirsAgain'); if (again) again.disabled = !TR.theirs.out;
    var card = $('#trTheirsCard'); if (card) card.classList.toggle('busy', !!TR.theirs.busy);
  }
  function trPaintMic() {
    var m = $('#trMineMic'), t = $('#trTheirsMic'), L = trLang();
    if (m) {
      var on1 = TR.recOn && TR.mode === 'mine';
      m.classList.toggle('rec', on1);
      m.textContent = on1 ? '● 듣는 중 · 탭하면 멈춤' : '🎤 한국어로 말하기';
    }
    if (t) {
      var on2 = TR.recOn && TR.mode === 'theirs';
      t.classList.toggle('rec', on2);
      t.textContent = on2 ? '● 듣는 중 · 탭하면 멈춤' : '🎤 ' + L.ko + '로 말하기';
    }
  }
  function trPaintHist() {
    var box = $('#trHist');
    if (!box) return;
    if (!TR.hist.length) {
      box.innerHTML = '<div class="empty">아직 주고받은 통역이 없어요.<br>위에서 말하면 여기에 하나씩 쌓여요.</div>';
      return;
    }
    box.innerHTML = TR.hist.map(function (h, i) {
      var p = trLang(h.lang || TR.partner);
      var fl = h.dir === 'out' ? '🇰🇷→' + p.flag : p.flag + '→🇰🇷';
      return '<div class="tr-hi">' +
        '<span class="fl">' + fl + '</span>' +
        '<div class="b"><b>' + esc(h.out) + '</b><span class="s">' + esc(h.src) + '</span></div>' +
        '<button class="rb" type="button" data-trplay="' + i + '" aria-label="다시 듣기">🔊</button>' +
      '</div>';
    }).join('');
  }
  function trRender() {
    trChipsPaint(); trLabels(); trPaintMic();
    trPaintMine(); trPaintTheirs(); trPaintHist();
    var mn = $('#trMemos'); if (mn) { mn.hidden = true; mn.innerHTML = ''; }
  }

  /* 내 말 → 상대 언어 번역 + 자동 스피커 */
  function trSayMine(text) {
    text = String(text || '').replace(/\s+/g, ' ').trim();
    if (!text) { toast('먼저 말하거나 적어 주세요', 2000); return; }
    var L = trLang();
    TR.mine.src = text;
    TR.mine.out = '';
    TR.mine.busy = true;
    trPaintMine();
    trTranslate(text, 'ko', L.c).then(function (out) {
      if (TR.mine.src !== text) return;                // 그사이 다른 말을 했으면 버린다
      TR.mine.busy = false;
      TR.mine.out = out;
      trPaintMine();
      trPush('out', text, out, L.c);
      trSpeak(out, L.bcp);                             // 자동으로 스피커 출력
    }).catch(function () {
      if (TR.mine.src !== text) return;
      TR.mine.busy = false;
      trPaintMine();
      toast('번역에 연결하지 못했어요. 잠시 뒤 다시 해 주세요', 3600);
    });
  }
  /* 상대 말 → 원문 표시 + 한국어 즉시 번역 (한국어는 버튼으로 듣기) */
  function trSayTheirs(text) {
    text = String(text || '').replace(/\s+/g, ' ').trim();
    if (!text) { toast('먼저 상대방 말을 들어 주세요', 2000); return; }
    var L = trLang();
    TR.theirs.src = text;
    TR.theirs.out = '';
    TR.theirs.busy = true;
    TR.theirs.lang = L.c;
    trPaintTheirs(); trLabels();
    trTranslate(text, L.c, 'ko').then(function (out) {
      if (TR.theirs.src !== text) return;
      TR.theirs.busy = false;
      TR.theirs.out = out;
      trPaintTheirs();
      trPush('in', text, out, L.c);
    }).catch(function () {
      if (TR.theirs.src !== text) return;
      TR.theirs.busy = false;
      trPaintTheirs();
      toast('번역에 연결하지 못했어요. 잠시 뒤 다시 해 주세요', 3600);
    });
  }
  function trPush(dir, src, out, lang) {
    if (!out) return;
    TR.hist.unshift({ dir: dir, src: src, out: out, lang: lang || TR.partner, at: Date.now() });
    if (TR.hist.length > 12) TR.hist.length = 12;
    trSave(); trPaintHist();
  }
  function trReplay(i) {
    var h = TR.hist[i];
    if (!h) return;
    if (h.dir === 'out') trSpeak(h.out, trLang(h.lang).bcp);
    else trSpeak(h.out, 'ko-KR');
  }

  /* 음성 인식 — 한 번 누르고 한 턴씩. 말이 끝나면 저절로 멈춰 번역한다. */
  function trFinishRec(manual) {
    var said = String(TR.said || '').trim();
    var mode = TR.mode;
    TR.recOn = false;
    if (TR.rec) {
      try { TR.rec.onend = null; TR.rec.onerror = null; TR.rec.onresult = null; TR.rec.stop(); }
      catch (e) { try { TR.rec.abort(); } catch (e2) {} }
    }
    TR.rec = null;
    trPaintMic();
    if (said) { if (mode === 'mine') trSayMine(said); else trSayTheirs(said); }
    else if (manual) toast('아직 들은 말이 없어요. 다시 눌러 말해 주세요', 2400);
  }
  function trCancelRec() {
    TR.recOn = false; TR.said = '';
    if (TR.rec) {
      try { TR.rec.onend = null; TR.rec.onerror = null; TR.rec.onresult = null; TR.rec.stop(); }
      catch (e) { try { TR.rec.abort(); } catch (e2) {} }
    }
    TR.rec = null;
    trPaintMic();
  }
  function trRec(mode) {
    if (TR.recOn && TR.mode === mode) { trFinishRec(true); return; }   // 같은 버튼을 다시 누르면 지금까지 들은 말로 마무리
    var C = srCtor();
    if (!C) { toast('이 브라우저는 음성 인식을 지원하지 않아요. 크롬 앱에서 열어 주세요', 3600); return; }
    if (VOICE.on) vStop(true);        // 메모 받아쓰기와 마이크를 동시에 쓰지 않는다
    trCancelRec();
    var L = trLang();
    var rec = new C();
    rec.lang = mode === 'mine' ? 'ko-KR' : L.bcp;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    TR.rec = rec; TR.recOn = true; TR.mode = mode; TR.said = '';
    if (mode === 'mine') { TR.mine.src = ''; TR.mine.out = ''; trPaintMine(); }
    else { TR.theirs.src = ''; TR.theirs.out = ''; trPaintTheirs(); }
    trPaintMic();
    rec.onresult = function (e) {
      var fin = '', itr = '';
      for (var i = 0; i < e.results.length; i++) {
        var r = e.results[i];
        var txt = (r && r[0] && r[0].transcript) ? r[0].transcript : '';
        if (r.isFinal) fin = vJoin(fin, txt); else itr = vJoin(itr, txt);
      }
      TR.said = vJoin(fin, itr);
      if (mode === 'mine') { TR.mine.src = TR.said; trPaintMine(); }
      else { TR.theirs.src = TR.said; TR.theirs.lang = L.c; trPaintTheirs(); }
    };
    rec.onerror = function (e) {
      var err = (e && e.error) || '';
      if (err === 'aborted') return;
      var msg = '음성 인식을 시작하지 못했어요';
      if (err === 'no-speech') {
        TR.recOn = false; TR.rec = null; trPaintMic();
        toast('목소리가 안 들렸어요. 마이크를 다시 눌러 주세요', 2600);
        return;
      }
      if (err === 'not-allowed' || err === 'service-not-allowed') msg = '마이크 권한이 꺼져 있어요. 크롬 주소창 옆 자물쇠 → 마이크 “허용”으로 바꿔 주세요';
      else if (err === 'audio-capture') msg = '마이크를 찾을 수 없어요. 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요';
      else if (err === 'network') msg = '음성 인식 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요';
      trCancelRec();
      toast(msg, 4400);
    };
    rec.onend = function () {
      if (!TR.recOn) return;
      trFinishRec(false);
    };
    try { rec.start(); } catch (e) {
      trCancelRec();
      toast('음성 인식을 시작하지 못했어요', 3000);
    }
  }

  /* 열기 · 메모 연동 */
  function openTr(text) {
    openSheet('tr');                 // 안에서 trRender()가 그린다
    if (text && String(text).trim()) {
      setTimeout(function () { trSayMine(String(text).trim()); }, 80);   // 열자마자 번역 + 스피커
    }
  }
  function trTextGo() {
    var el = $('#trText');
    var v = el ? String(el.value || '').trim() : '';
    if (!v) {
      toast('번역할 말을 먼저 적어 주세요', 2000);
      if (el) { try { el.focus(); } catch (e) {} }
      return;
    }
    if (el) el.value = '';
    trSayMine(v);
  }
  function trMemoList() {
    var box = $('#trMemos');
    if (!box) return;
    if (!box.hidden) { box.hidden = true; box.innerHTML = ''; return; }
    var store = loadTasks();
    var memos = (store.memos || []).filter(function (m) { return String(m.text || '').trim(); }).slice(0, 8);
    var draftEl = $('#memo');
    var draft = draftEl ? String(draftEl.value || '').trim() : '';
    var h = [];
    if (draft) h.push('<button type="button" class="tr-memo" data-trmemo="' + esc(draft) + '">' + esc(draft) + '</button>');
    memos.forEach(function (m) {
      h.push('<button type="button" class="tr-memo" data-trmemo="' + esc(m.text) + '">' + esc(m.text) + '</button>');
    });
    box.innerHTML = h.length ? h.join('') : '<div class="empty">저장된 메모가 없어요.<br>메모를 적어 두면 여기서 골라 통역해요.</div>';
    box.hidden = false;
  }
  function trPick(code) {
    if (!code || trLang(code).c !== code || TR.partner === code) return;
    TR.partner = code;
    TR.theirs.lang = code;          // '상대 말' 카드의 방향 표시(🇵🇹 → 🇰🇷)도 같이 바뀐다
    trSave();
    trChipsPaint(); trLabels(); trPaintMic();
    if (TR.mine.src) trSayMine(TR.mine.src);   // 이미 옮긴 말은 새 언어로 다시 옮겨 바로 들려준다
    else trPaintMine();
  }
  function trSpeedSet(v) {
    TR.speed = Number(v) === 0.8 ? 0.8 : 1;
    trSave(); trLabels();
    toast(TR.speed === 0.8 ? '천천히(0.8배)로 읽어요' : '보통 속도로 읽어요', 1600);
  }

  /* ── 🔥 깃허브 인기템 (2026-12-09 사용자 요청) ─────────────────
     "금주의 깃허브 1~10위 · 내 피클에 바로 적용" — 크림 바탕 위에 딥네이비+골드 히어로, 카드는 크림.
     · 자료는 data.json 의 githubTrending 하나만 본다 → 매주 월요일 10선을 갈아 끼우면 화면도 그대로 바뀐다
     · [✨ 내 피클에 적용하기] → 복붙 프롬프트를 클립보드에 넣고(최신 API → execCommand 폴백) 토스트를 띄운 뒤
       pickle:// 로 피클 앱 채팅창을 연다. 프롬프트 상자를 눌러도 같은 복사가 된다. */
  function ghData() {
    var g = data && data.githubTrending;
    return (g && g.items && g.items.length) ? g : null;
  }
  function ghStars(n) {
    var v = Number(n);
    if (!isFinite(v) || v <= 0) return '—';
    return v.toLocaleString('en-US');
  }
  /* 히어로 통계 — 10곳 실측 스타 합계를 '147.9만'처럼 짧게 */
  function ghTotalStars(g) {
    var t = 0, n = 0;
    (g.items || []).forEach(function (it) {
      var v = Number(it.stars);
      if (isFinite(v) && v > 0) { t += v; n++; }
    });
    if (!n) return '—';
    if (t >= 10000) return (Math.round(t / 1000) / 10).toFixed(1).replace(/\.0$/, '') + '만';
    return t.toLocaleString('en-US');
  }
  function ghWeekText(g) {
    var m = /W(\d{1,2})/.exec(String(g.week || ''));
    return m ? 'WEEK ' + m[1] : 'WEEKLY';
  }
  function ghShortDate(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    return m ? (m[2] + '.' + m[3]) : '';
  }
  /* 탭하면 '복사됨 ✓'로 잠깐 바뀌고 금빛 테두리가 켜진다 (2026-12-09 사용자 요청: 복사 피드백) */
  function ghCopyFeedback(i, ok) {
    if (!ok) return;
    var b = document.querySelector('.gh-prompt[data-gh-copy="' + i + '"]');
    if (!b || b.getAttribute('data-copied') === '1') return;
    b.setAttribute('data-copied', '1');
    b.classList.add('copied');
    var pk = b.querySelector('.gh-pk');
    if (pk) { pk.setAttribute('data-t', pk.textContent); pk.textContent = '복사됨 ✓'; }
    setTimeout(function () {
      b.classList.remove('copied');
      b.removeAttribute('data-copied');
      var p2 = b.querySelector('.gh-pk');
      if (p2 && p2.getAttribute('data-t')) p2.textContent = p2.getAttribute('data-t');
    }, 1800);
  }
  function ghItem(i) {
    var g = ghData();
    if (!g) return null;
    var k = Number(i);
    if (!isFinite(k) || k < 0 || k >= g.items.length) k = 0;
    return g.items[k];
  }
  function renderGitHub() {
    var box = $('#ghBody');
    if (!box) return;
    var g = ghData();
    if (!g) {
      box.innerHTML = '<div class="gh-empty"><b>금주의 깃허브 10선을 아직 받지 못했어요</b>' +
        '<span>data.json 의 githubTrending 값이 비어 있어요. 잠시 뒤 새로고침하면 들어옵니다.</span></div>';
      return;
    }
    var h = '<div class="gh">';
    /* 상단 히어로 — 크림 화면 위에서 딥네이비 + 골드로 고급스럽게 (2026-12-09 사용자 지시) */
    var stamp = ghShortDate(g.collectedAt);
    h += '<div class="gh-hero">' +
      '<span class="gh-glow" aria-hidden="true"></span>' +
      '<span class="gh-spark" aria-hidden="true">✦</span>' +
      '<div class="gh-eyebrow"><span class="gh-chip">🔥 금주의 깃허브</span>' +
        '<span class="gh-week">' + esc(ghWeekText(g)) + '</span></div>' +
      '<h1 class="gh-title">내 피클에<br><b>바로 적용</b></h1>' +
      '<p class="gh-sub">' + esc(g.sub || '스타 급상승 AI·자동화 10선 · 복붙 프롬프트') + '</p>' +
      '<div class="gh-stats">' +
        '<div><b>1~' + g.items.length + '위</b><span>이번 주 10선</span></div>' +
        '<div><b>★ ' + ghTotalStars(g) + '</b><span>실측 스타 합계</span></div>' +
        '<div><b>매주 월요일</b><span>아침 자동 갱신</span></div>' +
      '</div>' +
      '<div class="gh-foot"><span>GITHUB TRENDING · ' + esc(g.weekLabel || '') + (stamp ? ' · ' + stamp + ' 실측' : '') + '</span>' +
        '<span>남들 아직 모를 때 내 비서 업그레이드</span></div>' +
    '</div>';
    h += '<p class="gh-crit">' + esc(g.criteria || '선정 기준 · 종철님 일에 바로 붙는 순서') + '</p>';
    h += '<div class="gh-list">';
    g.items.forEach(function (it, i) {
      var r = Number(it.rank) || (i + 1);
      var id = String(i);
      h += '<article class="gh-card r' + r + '">' +
        '<span class="gh-rk">' + r + '<small>위</small></span>' +
        '<div class="gh-main">' +
          '<div class="gh-name">' +
            '<b class="gh-repo">' + esc(String(it.repo).split('/')[0]) + '/<wbr>' + esc(String(it.repo).split('/')[1] || '') + '</b>' +
          '</div>' +
          '<p class="gh-desc">' + esc(it.desc) + '</p>' +
          '<div class="gh-tags">' +
            '<span class="gh-star"><i>★</i>' + ghStars(it.stars) + '<em>실측</em></span>' +
            '<span class="gh-ok">' + esc(it.badge || '✓ 내 피클 적용 가능') + '</span>' +
            ((it.lang || it.license) ? '<span class="gh-tag">' + esc([it.lang, it.license].filter(Boolean).join(' · ')) + '</span>' : '') +
          '</div>' +
          (it.why ? '<p class="gh-why"><i>종철님 용도</i>' + esc(it.why) + '</p>' : '') +
          '<button class="gh-prompt" type="button" data-gh-copy="' + id + '" aria-label="' + esc(it.repo) + ' 적용 프롬프트 복사">' +
            '<span class="gh-pk">📋 복붙</span><span class="gh-pt">' + esc(it.preview || '') + '</span>' +
          '</button>' +
          '<div class="gh-act">' +
            '<button class="gh-apply" type="button" data-gh-apply="' + id + '" aria-label="' + esc(it.repo) + ' 내 피클에 적용하기">✨ 내 피클에 적용하기</button>' +
            '<a class="gh-src" href="' + esc(it.url) + '" target="_blank" rel="noopener">GitHub 원문 보기 ↗</a>' +
          '</div>' +
        '</div>' +
      '</article>';
    });
    h += '</div>';
    h += '<p class="gh-note">' + esc(g.note || '') + '</p>';
    h += '</div>';
    box.innerHTML = h;
  }
  function ghCopy(i) {
    var it = ghItem(i);
    if (!it || !it.prompt) { toast('복사할 프롬프트가 없어요', 1800); return; }
    memoCopy(it.prompt, function (ok) {
      ghCopyFeedback(i, ok);
      toast(ok
        ? '적용 프롬프트가 복사됐어요! 피클 채팅창에 붙여넣고 원하는 입맛대로 수정해 보세요'
        : '복사가 막혔어요 · 프롬프트 상자를 길게 눌러 직접 복사해 주세요', 3200);
    });
  }
  function ghApply(i) {
    var it = ghItem(i);
    if (!it) return;
    if (!it.prompt) { openPickleApp(); return; }
    memoCopy(it.prompt, function (ok) {
      ghCopyFeedback(i, ok);
      toast(ok
        ? '적용 프롬프트가 복사됐어요! 피클 채팅창에 붙여넣고 원하는 입맛대로 수정해 보세요'
        : '프롬프트 복사는 막혔어요 · 피클 채팅창을 열게요', 3000);
      setTimeout(openPickleApp, 1200);   // 토스트를 한 번 보고 피클 채팅창으로 넘어가게
    });
  }

  /* 환경설정 맨 아래 버전 표기 — sw.js 의 VERSION(pickle-office-v165)을 그대로 읽어 화면에 쓴다.
     (2026-12-09 사용자 요청: "오래된 '피클 비서실 v55' 표기를 현재 버전에 맞게") 이제 배포할 때
     sw.js 버전만 올리면 이 줄도 저절로 따라간다. 못 읽으면 index.html 에 적힌 값을 그대로 둔다. */
  function syncAppVersion() {
    var el = $('#appVer');
    if (!el) return;
    fetch('sw.js', { cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (t) {
      var m = /pickle-office-v(\d+)/.exec(t || '');
      if (m) el.textContent = '피클 비서실 v' + m[1] + ' · 할 일과 메모는 이 기기에만 저장됩니다.';
    }).catch(function () {});
  }

  // 'pickle://' 스킴으로 피클 앱을 바로 연다. 열리지 않으면 가벼운 안내만 남긴다.  var PICKLE_SCHEME = 'pickle://';
  var pickleTimer = null;

  function openPickleApp() {
    try {
      var a = document.createElement('a');
      a.href = PICKLE_SCHEME;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {}
  }

  /* ── 실시간 시황 자동 갱신 타이머 ───────────── */
  var liveTimer = null;
  function startLiveTimer() {
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
    if (PREFS.live === 'manual') return;
    var ms = PREFS.live === '10s' ? 10000 : PREFS.live === '30s' ? 30000 : 60000;
    liveTimer = setInterval(function () {
      if (!document.hidden) refreshMarketLive(true);
    }, ms);
  }

  /* ── 환경설정 ─────────────────────────────── */
  var deferredInstall = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredInstall = e;
  });

  function fillSettings() {
    var label = (data && data.updatedLabel) || '—';
    var lbl = $('#settingsAsOfLabel'), det = $('#settingsAsOfDetail');
    if (lbl) lbl.textContent = label;
    var detail = '';
    var at = data && data.updatedAt ? new Date(data.updatedAt) : null;
    var now = new Date();
    if (at && !isNaN(at.getTime())) {
      detail = '기록 ' + at.toLocaleString('ko-KR', { hour12: false }) +
        ' · 화면 ' + now.toLocaleTimeString('ko-KR', { hour12: false });
    }
    if (det) det.textContent = detail;
    markPrefs();
  }

  function refreshData(keepSheet) {
    toast('새로고침 중…', 1200);
    loadData().then(function (j) {
      data = j;
      renderAll();
      if (keepSheet) fillSettings(); else closeAll();
      /* 2026-12-11: 저장본(data.json)을 다시 받아도 화면이 아침 값으로 돌아가지 않게
         이미 받아 둔 실시간 시세를 곧바로 다시 반영한다. 없으면 지금 받아 온다. */
      if (!marketLivePaint()) refreshMarketLive(true);
      toast('최신 정보로 새로고침했어요');
    }).catch(function () { toast('새로고침하지 못했어요'); });
  }

  function checkUpdate() {
    toast('업데이트 확인 중…', 1400);
    function reloadSoon(ms) { setTimeout(function () { location.reload(); }, ms); }
    if (!('serviceWorker' in navigator)) { reloadSoon(700); return; }
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) { reloadSoon(700); return; }
      return reg.update().then(function () {
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        reloadSoon(900);
      });
    }).catch(function () { reloadSoon(700); });
  }

  function clearAppCache() {
    toast('캐시를 비우고 새로 불러오는 중…', 1800);
    var jobs = [];
    if (window.caches && caches.keys) {
      jobs.push(caches.keys().then(function (ks) {
        return Promise.all(ks.map(function (k) { return caches.delete(k); }));
      }));
    }
    if ('serviceWorker' in navigator) {
      jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) {
        return Promise.all(rs.map(function (r) { return r.unregister(); }));
      }));
    }
    Promise.all(jobs).catch(function () {}).then(function () {
      setTimeout(function () { location.reload(); }, 600);
    });
  }

  function installApp() {
    if (deferredInstall) {
      deferredInstall.prompt();
      deferredInstall.userChoice.then(function () { deferredInstall = null; })
        .catch(function () { deferredInstall = null; });
      return;
    }
    toast('크롬 오른쪽 위 메뉴 → "앱 설치"를 눌러 주세요', 3800);
  }

  /* ── 근무표(4조 3교대) 열기 ──────────────────── */
  // 2026-12-01 사용자 지시: 설치형 앱(com.kbs.shiftwork) 대신 4조 3교대 스마트 근무표
  // 웹(kbs-4shift-5855.surge.sh)을 새 창으로 연다. 앱 인텐트는 더 쓰지 않는다.
  var SHIFT_URL = 'https://kbs-4shift-5855.surge.sh/';

  function shiftFallback() {
    go('calendar', { focus: 'alarm' });
  }
  function openShiftAlarm() {
    // 'noopener'를 기능 인자로 넘기면 window.open이 null을 돌려주므로(스펙), 인자 없이 열고 opener만 끊는다.
    var w = window.open(SHIFT_URL, '_blank');
    if (w) { try { w.opener = null; } catch (e) {} return; }
    location.href = SHIFT_URL;                      // 새 창이 막히면 이 탭에서 연다
  }

  /* ── 🤖 AI 자동매매 성과판 ─────────────────────
     2026-12-01 사용자 요청: "피클 비서실 3선 메뉴에 AI 자동매매 넣자. 수익률 가끔 확인하게."
     autostock 성과판(공개 대시보드)을 새 탭으로 열고 피클비서실 탭은 그대로 둔다.
     2026-12-10 사용자 요청: "비서실에서 AI 자동매매 숨겨줘" → HIDE_AUTO = true.
       서랍 메뉴와 종목 리서치 시트의 '자동매매 성과판 열기' 버튼이 함께 숨는다.
       코드는 그대로 두었으니 다시 보이게 하려면 이 값을 false 로 바꾸면 된다. */
  var HIDE_AUTO = true;
  var AUTOSTOCK_URL = 'https://jongringer.github.io/autostock/';
  function openAutoStock() {
    var w = window.open(AUTOSTOCK_URL, '_blank');
    if (w) { try { w.opener = null; } catch (e) {} return; }
    location.href = AUTOSTOCK_URL;                  // 새 탭이 막히면 이 탭에서 연다
  }

  /* ── 🤖 종목 리서치 (2026-12-09) ─────────────────
     TradingAgents 스타일 — 시장·뉴스 분석 → 강세 vs 약세 토론 → 리스크 점검.
     값은 data.json 의 tradingAgentsReview (autostock 이 하루 한 번 생성) 하나만 쓴다.
     화면은 읽기 전용이다: 여기서 주문·설정을 바꾸지 않는다. */
  var RES = { market: '' };
  function resRaw() { return (data && data.tradingAgentsReview) || null; }
  function resMarkets() {
    var r = resRaw();
    return (r && r.markets) ? Object.keys(r.markets) : [];
  }
  function resView() {
    var r = resRaw();
    if (!r) return null;
    var keys = resMarkets();
    if (keys.length) return r.markets[RES.market] || r.markets[keys[0]] || null;
    return r;
  }
  function resPctClass(txt) {
    var s = String(txt == null ? '' : txt);
    return s.charAt(0) === '-' ? 'down' : (s.charAt(0) === '+' ? 'up' : 'flat');
  }
  function resCard(c) {
    var tone = c.score > 20 ? 'bull' : (c.score < -20 ? 'bear' : 'flat');
    var li = function (list) {
      return (list || []).slice(0, 3).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('');
    };
    var f = c.facts || {};
    var h = '<div class="res-card">';
    h += '<div class="res-top">' +
      '<div class="res-name"><b>' + esc(c.name || c.symbol) + '</b>' +
      (String(c.name || '').indexOf(String(c.symbol || '')) >= 0
        ? '' : '<span class="res-sym">· ' + esc(c.symbol) + '</span>') + '</div>' +
      '<div class="res-px"><b>' + esc(c.price) + '</b><i class="' + resPctClass(c.changePct) + '">' + esc(c.changePct) + '</i></div>' +
      '</div>';
    h += '<div class="res-tag ' + tone + '">' + esc(c.verdict) + ' ' + (c.score > 0 ? '+' : '') + esc(c.score) +
      '<span>신뢰 ' + esc(c.confidence) + '%</span></div>';
    h += '<div class="res-facts">' +
      '<span>RSI(2) <b>' + esc(f.rsi2 || '—') + '</b></span>' +
      '<span>200일선 <b>' + esc(f.sma200GapPct || '—') + '</b></span>' +
      '<span>고점대비 <b>' + esc(f.drawdown60dPct || '—') + '</b></span>' +
      '<span>변동성 <b>' + esc((f.vol20dPct || '—') + '%') + '</b></span>' +
      '</div>';
    if (c.bull && c.bull.length) h += '<div class="res-line"><span class="res-l b">강세</span><ul>' + li(c.bull) + '</ul></div>';
    if (c.bear && c.bear.length) h += '<div class="res-line"><span class="res-l s">약세</span><ul>' + li(c.bear) + '</ul></div>';
    h += '<div class="res-foot"><span class="res-k">계획</span>' + esc(c.plan) + '</div>';
    h += '<div class="res-foot risk ' + (c.riskLevel === '높음' ? 'hi' : (c.riskLevel === '낮음' ? 'lo' : '')) + '">' +
      '<span class="res-k">리스크</span>' + esc(c.risk) + '</div>';
    h += '</div>';
    return h;
  }
  function renderRes() {
    var box = $('#resBody');
    if (!box) return;
    var r = resRaw();
    var tabs = $('#resTabs');
    if (!r) {
      if (tabs) tabs.innerHTML = '';
      box.innerHTML = '<div class="res-empty"><b>오늘의 리서치 카드를 아직 받지 못했어요</b>' +
        '<span>autostock 이 하루 한 번 만들어 data.json 에 넣습니다. 잠시 뒤 새로고침해 보세요.</span></div>';
      return;
    }
    var keys = resMarkets();
    if (tabs) {
      tabs.innerHTML = keys.length > 1 ? keys.map(function (k) {
        var v = r.markets[k] || {};
        var label = k === 'kr' ? '코스피' : '미국장';   // 국기 이모지는 윈도우 크롬에서 'US' 글자로 보인다
        var on = (RES.market || keys[0]) === k ? ' on' : '';
        return '<button type="button" class="res-tab' + on + '" data-res-mkt="' + esc(k) + '">' + label +
          ' <b>' + esc((v.cards || []).length) + '</b></button>';
      }).join('') : '';
    }
    var v = resView();
    if (!v) { box.innerHTML = ''; return; }
    var h = '<div class="res-head">' +
      '<p class="res-sum">' + esc(v.headline || '') + '</p>' +
      '<p class="res-meta">' + esc(v.asOfLabel || '') +
      (v.cards ? ' · ' + esc((v.cards || []).length) + '종목' : '') +
      '</p></div>';
    h += '<div class="res-list">' + (v.cards || []).map(resCard).join('') + '</div>';
    if (!HIDE_AUTO) h += '<button type="button" class="res-open" id="resOpenBoard">자동매매 성과판 열기 →</button>';
    h += '<p class="res-note">' + esc(v.method || '') + '<br>' + esc(v.disclaimer || '') + '</p>';
    box.innerHTML = h;
  }

  /* ── 데이터 로드 ────────────────────────────── */
  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error('timeout')); }, ms); })]);
  }
  function loadData() {
    return withTimeout(fetch(DATA_URL + '?t=' + Date.now(), { cache: 'no-store' }), 8000)
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); });
  }
  /* data.json에 근무표 사본(shifts.master)이 실려 있으면 — 06:00 갱신 루틴이 surge 원본을 받아 넣을 수 있다.
     네트워크로 받은 값(SHIFT_MASTER)과 비교해 더 새것만 쓴다. */
  function shiftApplyDataMaster(j) {
    var m = j && j.shifts && j.shifts.master;
    if (!m || !m.overrides) return;
    if (SHIFT_MASTER.updatedAt && m.updatedAt && String(m.updatedAt) < String(SHIFT_MASTER.updatedAt)) return;
    shiftMasterApply(m);
  }

  function renderAll() {
    renderStatus();
    renderTicker();
    renderHome();
    renderMarket();
    renderCalendar();
    renderInsights();
    if (currentView === 'paper') renderPaper();               // 📰 경제신문 — data.json 이 도착하면 다시 그린다
    if (currentView === 'gh') renderGitHub();                 // 🔥 깃허브 인기템 — data.json 이 도착하면 다시 그린다
    var resEl = $('#res');                                   // 🔬 종목 리서치 시트도 열려 있으면 지금 값으로
    if (resEl && resEl.classList.contains('open')) renderRes();
    $('#drawerUpdated').textContent = data.updatedLabel || '';
    renderSession();
    var ovEl = $('#overview');
    if (ovEl && ovEl.classList.contains('open')) renderOverview();
    var brEl = $('#brief');                                  // 브리핑 시트가 열려 있으면 실시간 값으로 다시 그린다
    if (brEl && brEl.classList.contains('open')) renderBrief();
    var nwEl = $('#news');                                   // 주요뉴스 시트도 열려 있으면 지금 값으로
    if (nwEl && nwEl.classList.contains('open')) renderNewsSheet();
    renderDrawer();                                          // 서랍 = 사용자가 정한 차례로 그린다 (2026-12-02 순서 바꾸기)
  }
  /* 서랍 메뉴 표기 (2026-11-30 사용자 지시: world_live→세계뉴스, asset-monitor→경제지수, 스레드@choiringer→스레드)
     (2026-12-03 사용자 지시: 세계뉴스→세계뉴스영상)
     data.json이 매일 06:00 새로 갱신돼도 표기가 되돌아가지 않도록 화면에서 이름을 맞춘다. */
  var SERVICE_LABEL = [
    { re: /world[_\s-]?live|세계\s*뉴스/i, to: '세계뉴스영상' },
    { re: /asset[_\s-]?monitor|자산\s*모니터|경제\s*지수/i, to: '경제지수' },
    { re: /threads|스레드/i, to: '스레드' },
    { re: /^rosette21/i, to: '블로그' }
  ];
  function serviceLabel(name) {
    var s = String(name == null ? '' : name).trim();
    for (var i = 0; i < SERVICE_LABEL.length; i++) {
      if (SERVICE_LABEL[i].re.test(s)) return SERVICE_LABEL[i].to;
    }
    return s;
  }

  /* 서랍 아이콘 배지 톤 (2026-12-01 사용자 요청: 전부 은은한 칼라) — styles.css의 .c-* 클래스와 짝 */
  var ICON_TONE = {
    tv: 'blue', chart: 'sage', pen: 'terra', thread: 'plum', alarm: 'mustard',
    spark: 'rose', bot: 'indigo', cap: 'sage', home: 'apricot', globe: 'teal'
  };
  function iconTone(k) { return ICON_TONE[k] ? ' c-' + ICON_TONE[k] : ''; }

  function iconFor(k) {
    var s = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">';
    switch (k) {
      case 'tv': return s + '<rect x="3" y="5" width="18" height="12.4" rx="2.4"/><path d="M8 21h8M12 17.4V21"/></svg>';
      case 'chart': return s + '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/></svg>';
      case 'bot': return s + '<rect x="4" y="8" width="16" height="11" rx="3.4"/><circle cx="9.2" cy="13.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="14.8" cy="13.4" r="1.1" fill="currentColor" stroke="none"/><path d="M12 4.4V8"/></svg>';
      case 'pen': return s + '<path d="M4 20h4L19.5 8.5a2.8 2.8 0 0 0-4-4L4 16z"/></svg>';
      case 'thread': return s + '<path d="M12 21c4.6 0 8-3.2 8-8 0-4.2-3.1-7.2-7.6-7.2S4.4 8.6 4.4 12.7"/><path d="M8 12.6c0-2.4 1.7-4 4-4s4 1.6 4 3.9-1.5 3.6-3.4 3.6c-1.2 0-2-.6-2-1.4"/></svg>';
      case 'alarm': return s + '<circle cx="12" cy="13.4" r="7.2"/><path d="M12 10v3.6l2.3 1.4M5.4 5.2 3.2 7.4M18.6 5.2l2.2 2.2"/></svg>';
      default: return s + '<path d="M12 3.2c.5 4 2.8 6.3 6.8 6.8-4 .5-6.3 2.8-6.8 6.8-.5-4-2.8-6.3-6.8-6.8 4-.5 6.3-2.8 6.8-6.8Z"/></svg>';
    }
  }

  /* ── 서랍 순서 바꾸기 (2026-12-02 사용자 요청: "비서실 카테고리 순서 눌러서 내가바꿀 수 있게 해줘") ──
     서랍의 모든 바로가기를 한 줄 목록으로 그리고, 순서 바꾸기 모드에서
       · 바꿀 항목 두 개를 차례로 누르면 자리가 맞바뀐다 (통역기 언어 칩과 같은 방식)
       · ▲▼ 버튼으로 한 칸씩 옮길 수도 있다
     바뀐 순서는 이 기기(localStorage)에 바로 저장돼 새로고침·앱 재실행에도 그대로 남는다. */
  var DR_ORDER_KEY = 'pickleOffice.drawerOrder.v1';
  var DR = { edit: false, pick: '', order: [], dragAt: 0 };
  var DR_GO = '<span class="go"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></span>';
  var DR_ICO = {
    note: '<rect x="5" y="4" width="14" height="17" rx="2.4"/><path d="M9 4V2.8h6V4"/><path d="M8.6 10.4l1.3 1.3 2.4-2.4M8.6 15.4l1.3 1.3 2.4-2.4"/><path d="M14.6 11h1.6M14.6 16h1.6"/>',
    bars: '<path d="M4 19V10M10 19V5M16 19v-7M22 19H2"/>',
    lines: '<path d="M5 6h14M5 11h14M5 16h9"/>',
    phone: '<rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M11 18.5h2"/>'
  };
  /* data.json이 매일 갱신돼도 서랍 항목 이름·설명이 흔들리지 않게 여기서 고정한다 */
  var DR_FIXED = [
    { k: 'paper', id: 'drPaper', tone: 'c-sand', emoji: '📰', b: '경제신문', s: '한국경제·매일경제 지면 · 확대 뷰어 · 실시간 경제뉴스' },
    /* 2026-12-10: 상하이 가족여행 3박 4일(2027.1.12–15) — shanghai.html 별도 페이지를 같은 탭에서 연다.
       same:true → 새 탭이 아니라 지금 화면에서 열리고, 페이지 안 '비서실' 버튼·뒤로가기로 홈에 돌아온다. */
    { k: 'shanghai', id: 'drSh', tone: 'c-blue', emoji: '✈️', b: '상하이 여행', s: '1.12–15 가족여행 3박 4일 · 일정·주소복사·준비물', href: 'shanghai.html', same: true },
    /* 2026-12-09 사용자 요청: "피클비서실 '깃허브 인기템' 코너 추가" — 매주 월요일 갈아 끼우는 오픈소스 1~10선 */
    { k: 'gh', id: 'drGh', tone: 'c-terra', emoji: '🔥', b: '깃허브 인기템', s: '금주의 오픈소스 1~10위 · 내 피클에 바로 적용' },
    /* 2026-12-10 사용자 요청: "비서실에서 AI 자동매매 숨겨줘" → hidden: HIDE_AUTO (메뉴는 남겨 두고 화면에서만 뺀다) */
    { k: 'auto', id: 'drAuto', tone: 'c-indigo', ico: 'bot', b: 'AI 자동매매', s: '자동매매 성과판 · 수익률 확인', hidden: HIDE_AUTO },
    /* 2026-12-09 사용자 요청(깃허브 인기템 TradingAgents) — 강세/약세 쟁점 카드 */
    { k: 'res', id: 'drRes', tone: 'c-indigo', emoji: '🔬', b: '종목 리서치', s: '강세 vs 약세 쟁점 · 리스크 점검' },
    /* 2026-12-12 사용자 요청: "이건 피클 비서실에 3선 카테고리에 주식테마맵 이란 이름으로 넣어줘"
       muse.ai '주식 테마맵'을 thememap.html로 옮겨 붙였다 — 맵은 그대로, 글씨·색감만 비서실 테마.
       same:true → 같은 탭에서 열리고, 페이지 안 '비서실' 버튼·뒤로가기로 홈에 돌아온다. */
    { k: 'thememap', id: 'drThememap', tone: 'c-mustard', emoji: '🗺️', b: '주식테마맵', s: '국장·미장 테마 22개 시가총액 트리맵 · 구성 종목', href: 'thememap.html', same: true },
    { k: 'tr', id: 'drTr', tone: 'c-teal', emoji: '🗣️', b: '통역기', s: '한국어 ↔ 내가 남긴 언어 칩 · 밀면 지워져요' },
    /* 2026-12-10 사용자 요청: "피클비서실 다이어트 코너 추가" — 몸무게·배둘레 기록과 추이 그래프(이 기기에만 저장) */
    { k: 'diet', id: 'drDiet', tone: 'c-sage', emoji: '⚖️', b: '다이어트', s: '몸무게·배둘레 기록 · 추이 그래프 · 이 기기 저장' },
    /* 2026-12-11 사용자 요청: "피클비서실 옷장·코디(Outfit) 코너" — outfit.html 별도 페이지(같은 탭에서 열림)
       AI 모델 피팅 3벌 · 내 치수·실측 비교 · 상하 색상·핏 시뮬레이터 */
    { k: 'outfit', id: 'drOutfit', tone: 'c-sand', emoji: '👔', b: '옷장 · 코디', s: 'AI 피팅 3벌 · 내 치수 · 상하 색상 시뮬레이터', href: 'outfit.html', same: true },
    { k: 'apts', id: 'drApts', tone: 'c-apricot', emoji: '🏠', b: '관심 아파트', s: '관심 단지 매매 호가 · 실거래가 · 급매 추정' },
    { k: 'tasks', id: 'drTasks', tone: 'c-slate', ico: 'note', b: '할 일 · 내 메모', s: '체크리스트 · 메모 · 음성 받아쓰기' },
    { k: 'refresh', id: 'drRefresh', tone: 'c-olive', ico: 'bars', b: '시황 새로고침', s: '실시간 시세·data.json을 다시 불러옵니다' },
    { k: 'brief', id: 'drBrief', tone: 'c-sand', ico: 'lines', b: '오늘의 브리핑', s: '한 장으로 보기' },
    { k: 'install', id: 'drInstall', tone: 'c-blue', ico: 'phone', b: '홈 화면에 설치', s: '크롬 → 메뉴 → 앱 설치' }
  ];

  /* 기본 차례: (서비스 바로가기 data.json 순서) → 통역기 → 관심 아파트 → 할 일 → 시황 → 브리핑 → 설치
     (2026-12-10 AI 자동매매는 hidden — 자리만 남기고 화면에는 나오지 않는다) */
  function drAllItems() {
    var svc = ((data && data.services) || []).filter(function (s) { return !isBlocked(s); }).map(function (s) {
      var isShift = s.icon === 'alarm' || /근무|알람/.test(s.name);
      return {
        k: 'svc:' + String(s.url || serviceLabel(s.name)),
        href: isShift ? SHIFT_URL : s.url,
        tone: iconTone(s.icon), icoKey: s.icon,
        b: serviceLabel(s.name), s: s.desc || ''
      };
    });
    var out = [];
    DR_FIXED.forEach(function (it) {
      if (!it.hidden) out.push(it);                                        // hidden 메뉴는 화면에서 뺀다
      if (it.k === 'auto') svc.forEach(function (x) { out.push(x); });     // 서비스는 자동매매 자리(지금은 숨김) 바로 뒤에
    });
    return out;
  }
  function drLoadOrder() {
    try {
      var a = JSON.parse(localStorage.getItem(DR_ORDER_KEY) || '[]');
      return Object.prototype.toString.call(a) === '[object Array]' ? a : [];
    } catch (e) { return []; }
  }
  function drSaveOrder(keys) {
    try { localStorage.setItem(DR_ORDER_KEY, JSON.stringify(keys)); } catch (e) {}
  }
  /* 저장된 차례 + (저장본에 없는 새 항목은 기본 차례의 앞 항목 바로 뒤에 끼워 넣기) */
  function drOrderKeys() {
    var all = drAllItems(), byKey = {}, keys = [];
    all.forEach(function (it) { byKey[it.k] = it; keys.push(it.k); });
    var saved = drLoadOrder().filter(function (k) { return !!byKey[k] && keys.indexOf(k) >= 0; });
    var out = saved.slice();
    keys.forEach(function (k, i) {
      if (out.indexOf(k) >= 0) return;
      var at = 0;
      for (var j = i - 1; j >= 0; j--) {
        var pos = out.indexOf(keys[j]);
        if (pos >= 0) { at = pos + 1; break; }
      }
      out.splice(at, 0, k);
    });
    return out;
  }
  function drSorted() {
    var all = drAllItems(), byKey = {};
    all.forEach(function (it) { byKey[it.k] = it; });
    return drOrderKeys().map(function (k) { return byKey[k]; });
  }
  function drItemByKey(k) {
    var all = drAllItems();
    for (var i = 0; i < all.length; i++) { if (all[i].k === k) return all[i]; }
    return null;
  }

  function renderDrawer() {
    var box = $('#drList');
    if (!box) return;
    var items = drSorted(), last = items.length - 1;
    box.classList.toggle('editing', !!DR.edit);
    box.innerHTML = items.map(function (it, i) {
      var icon = it.emoji
        ? it.emoji
        : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
          (it.icoKey ? iconFor(it.icoKey).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '') : DR_ICO[it.ico]) + '</svg>';
      var inner =
        '<span class="di' + (it.tone ? ' ' + it.tone : '') + '"' + (it.emoji ? ' style="font-size:17px"' : '') + '>' + icon + '</span>' +
        '<div><b>' + esc(it.b) + '</b><span>' + esc(it.s) + '</span></div>' +
        (DR.edit
          ? '<span class="dr-arrows">' +
            '<button class="dr-arrow' + (i === 0 ? ' off' : '') + '" type="button" data-dr-up="' + esc(it.k) + '" aria-label="' + esc(it.b) + ' 위로 옮기기">▲</button>' +
            '<button class="dr-arrow' + (i === last ? ' off' : '') + '" type="button" data-dr-down="' + esc(it.k) + '" aria-label="' + esc(it.b) + ' 아래로 옮기기">▼</button>' +
            '</span>'
          : DR_GO);
      var attrs = 'class="dr-link' + (DR.edit && DR.pick === it.k ? ' pick' : '') + '" data-dr="' + esc(it.k) + '"' +
        (it.id ? ' id="' + it.id + '"' : '');
      /* 편집 중에는 모두 div로 그린다 — 화살표 버튼이 링크 안에 들어가 누르는 순간 열려 버리는 일을 막는다 */
      if (it.href && !DR.edit) return '<a ' + attrs + ' href="' + esc(it.href) + '"' + (it.same ? '' : ' target="_blank" rel="noopener"') + ' draggable="false">' + inner + '</a>';
      return '<div ' + attrs + ' role="button"' + (it.href ? ' data-dr-href="' + esc(it.href) + '"' : '') + '>' + inner + '</div>';
    }).join('');
    drPaintHead();
  }
  function drPaintHead() {
    /* 2026-12-02(#26534): ⇅ 순서 바꾸기 버튼을 없애고 '꾹 눌러 옮기기'로 바꿨다.
       안내 한 줄은 늘 보이고, 저장해 둔 순서가 있을 때만 '기본 순서' 되돌리기가 은은하게 나온다. */
    var reset = $('#drOrderReset'), hint = $('#drOrderHint');
    if (hint) hint.hidden = false;
    if (reset) reset.hidden = drLoadOrder().length === 0;
    var btn = $('#drOrderBtn');
    if (btn) btn.hidden = true;
  }
  function drToggle() {
    DR.edit = !DR.edit;
    DR.pick = '';
    renderDrawer();
    toast(DR.edit ? '항목을 눌러 자리를 바꾸거나 ▲▼로 한 칸씩 옮기세요' : '서랍 순서를 저장했어요', 2400);
  }
  /* 편집 중 항목을 누르면: 처음 누른 것이 기준, 다음에 누른 것과 자리를 맞바꾼다. 같은 것을 다시 누르면 선택 해제 */
  function drRowTap(k) {
    if (!DR.edit || !k) return;
    if (!DR.pick) { DR.pick = k; renderDrawer(); return; }
    if (DR.pick === k) { DR.pick = ''; renderDrawer(); return; }
    var order = drOrderKeys(), a = order.indexOf(DR.pick), b = order.indexOf(k);
    DR.pick = '';
    if (a < 0 || b < 0) { renderDrawer(); return; }
    var tmp = order[a]; order[a] = order[b]; order[b] = tmp;
    drSaveOrder(order);
    renderDrawer();
    toast('순서를 바꿨어요 · ✓ 완료를 누르면 끝', 1800);
  }
  function drMove(k, d) {
    var order = drOrderKeys(), i = order.indexOf(k), j = i + d;
    if (i < 0 || j < 0 || j >= order.length) return;
    var tmp = order[i]; order[i] = order[j]; order[j] = tmp;
    DR.pick = '';
    drSaveOrder(order);
    renderDrawer();
  }
  function drReset() {
    try { localStorage.removeItem(DR_ORDER_KEY); } catch (e) {}
    DR.pick = '';
    renderDrawer();
    toast('서랍 순서를 기본으로 되돌렸어요', 2000);
  }

  /* ── 서랍 항목 꾹 눌러 위아래로 옮기기 (2026-12-02 사용자 요청 #26534:
     "순서바꾸기 버튼보다 꾹 눌러서 아래위로 옮기게 비서실 카테고리") ──
     · 0.38초 동안 손가락(마우스)이 거의 안 움직이면 드래그 모드: 진동 + 살짝 떠오름
     · 그 전에 위아래로 8px 넘게 움직이면 스크롤로 보고 그냥 넘긴다(짧은 탭은 지금처럼 바로 열림)
     · 옮기는 동안 항목이 손가락을 따라 실시간으로 자리를 바꾸고, 손을 떼면 바로 저장한다
     · 화면 위·아래 끝에 닿으면 서랍이 저절로 스크롤된다 */
  (function drDragSetup() {
    var box = $('#drList');
    if (!box) return;
    var panel = box.closest('.drawer-panel');
    var HOLD = 380, CANCEL = 8, EDGE = 54, SPEED = 13;
    var S = { on: false, armed: false, el: null, pid: null, x0: 0, y0: 0, y: 0, tm: 0, raf: 0 };

    function buzz(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} }
    function clearTimer() { clearTimeout(S.tm); S.tm = 0; }
    function stopAuto() { if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; } }
    /* 화면 끝에 닿으면 서랍을 저절로 밀어 준다 */
    function autoScroll() {
      S.raf = 0;
      if (!S.armed || !panel) return;
      var r = panel.getBoundingClientRect(), d = 0;
      if (S.y < r.top + EDGE) d = -SPEED * Math.min(1, (r.top + EDGE - S.y) / EDGE);
      else if (S.y > r.bottom - EDGE) d = SPEED * Math.min(1, (S.y - (r.bottom - EDGE)) / EDGE);
      if (d) panel.scrollTop += d;
      S.raf = requestAnimationFrame(autoScroll);
    }
    /* 지금 손가락 높이가 어느 항목의 위/아래 절반에 걸쳤는지 보고 그 자리로 옮긴다 */
    function place(y) {
      var el = S.el;
      if (!el) return;
      var rows = Array.prototype.slice.call(box.querySelectorAll('[data-dr]'));
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (r === el) continue;
        var b = r.getBoundingClientRect();
        if (y < b.top + b.height / 2) {
          if (r.previousElementSibling !== el) box.insertBefore(el, r);
          return;
        }
      }
      if (box.lastElementChild !== el) box.appendChild(el);
    }
    function finish(ok) {
      var el = S.el, armed = S.armed;
      clearTimer(); stopAuto();
      box.classList.remove('dragging');
      if (el) el.classList.remove('dragging');
      S.on = false; S.armed = false; S.el = null; S.pid = null;
      if (!armed) return;
      DR.dragAt = Date.now();                       // 놓은 뒤 따라오는 탭이 링크를 열지 않게
      var keys = Array.prototype.slice.call(box.querySelectorAll('[data-dr]'))
        .map(function (r) { return r.getAttribute('data-dr'); }).filter(Boolean);
      if (ok === false) { renderDrawer(); return; }
      drSaveOrder(keys);
      renderDrawer();
      toast('순서를 바꿨어요 · 이 기기에 저장했어요', 2000);
    }

    box.addEventListener('pointerdown', function (e) {
      if (DR.edit) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      var row = e.target && e.target.closest ? e.target.closest('[data-dr]') : null;
      if (!row || !box.contains(row)) return;
      S.on = true; S.armed = false; S.el = row; S.pid = e.pointerId;
      S.x0 = e.clientX; S.y0 = e.clientY; S.y = e.clientY;
      clearTimer();
      S.tm = setTimeout(function () {
        if (!S.on || S.armed || !S.el) return;
        S.armed = true;
        try { box.setPointerCapture(S.pid); } catch (e2) {}
        S.el.classList.add('dragging');
        box.classList.add('dragging');
        buzz(14);
        toast('옮길 자리까지 끌어 주세요 · 손을 떼면 저장돼요', 1800);
        stopAuto(); S.raf = requestAnimationFrame(autoScroll);
      }, HOLD);
    }, { passive: true });

    box.addEventListener('pointermove', function (e) {
      if (!S.on || e.pointerId !== S.pid) return;
      if (!S.armed) {
        if (Math.abs(e.clientY - S.y0) > CANCEL || Math.abs(e.clientX - S.x0) > CANCEL) {
          clearTimer(); S.on = false; S.el = null;      // 스크롤·탭 — 그냥 넘긴다
        }
        return;
      }
      S.y = e.clientY;
      if (e.cancelable) e.preventDefault();
      place(S.y);
    }, { passive: false });

    /* 드래그 중에는 화면이 따라 스크롤되지 않게 막는다 */
    box.addEventListener('touchmove', function (e) {
      if (S.armed && e.cancelable) e.preventDefault();
    }, { passive: false });

    box.addEventListener('pointerup', function (e) { if (S.on && e.pointerId === S.pid) finish(true); });
    box.addEventListener('pointercancel', function (e) { if (S.on && e.pointerId === S.pid) finish(false); });
    window.addEventListener('blur', function () { if (S.on) finish(false); });
    box.addEventListener('contextmenu', function (e) { if (S.on || S.armed) e.preventDefault(); });
    box.addEventListener('dragstart', function (e) { e.preventDefault(); });
  })();

  /* ── ⚖️ 다이어트 기록 (2026-12-10 사용자 요청 — 좌석 3선 메뉴 '다이어트' 코너) ───────────
     · 몸무게·배둘레는 개인 신체 수치라 공개 저장소 data.json 에 싣지 않는다.
       이 기기 브라우저 localStorage(pickle_diet_v1)에만 저장하고, 기기 변경에 대비해
       하단에 JSON 내보내기/가져오기를 둔다.
     · 저장 형식 { v:1, unit:'cm'|'inch', goal:{ w:kg|null, wa:cm|null },
                   recs:[{ d:'YYYY-MM-DD', w:kg|null, wa:cm|null, m:'' }] }  ← recs 는 날짜 오름차순
     · 같은 날짜를 다시 저장하면 그 날 기록을 덮어쓴다(행을 늘리지 않는다).
     · 배둘레는 화면에서 cm/inch 로 적을 수 있지만 저장은 늘 cm 로 통일한다. */
  var DIET_KEY = 'pickle_diet_v1';
  var DT_INCH = 2.54;
  var COL_W = '#0F2942';      // 몸무게 — 딥네이비
  var COL_A = '#C68B2C';      // 배둘레 — 램골드
  var DIET = { range: 30, metric: 'both', sel: null, editDate: null, unit: 'cm',
               confirmDel: '', confirmT: null, confirmAll: false, confirmAllT: null, pos: {}, resizeT: null };

  function dtNum(v) {
    if (v == null) return null;
    var s = String(v).replace(/[\s,]/g, '');
    if (!s) return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }
  function dtRound(n, p) { var m = Math.pow(10, p == null ? 1 : p); return Math.round(n * m) / m; }
  function dtF1(n) { return (Math.round(n * 10) / 10).toFixed(1); }
  function dtDate(s) {
    var p = String(s || '').split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function dtToday() { return iso(new Date()); }
  function dtMD(s) { var p = String(s || '').split('-'); return Number(p[1]) + '/' + Number(p[2]); }
  function dtWD(s) { return ['일', '월', '화', '수', '목', '금', '토'][dtDate(s).getDay()] || ''; }
  function dtSort(a) { a.sort(function (x, y) { return x.d < y.d ? -1 : (x.d > y.d ? 1 : 0); }); return a; }

  /* 저장본 읽기 — 형식이 깨졌거나 범위를 벗은 값은 버리고, 날짜 차례로 정리해 돌려준다 */
  function dtLoad() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(DIET_KEY) || 'null'); } catch (e) { raw = null; }
    var st = { v: 1, unit: 'cm', goal: { w: null, wa: null }, recs: [] };
    if (!raw || typeof raw !== 'object') return st;
    if (raw.unit === 'inch') st.unit = 'inch';
    if (raw.goal && typeof raw.goal === 'object') {
      var gw = dtNum(raw.goal.w), ga = dtNum(raw.goal.wa);
      st.goal.w = (gw != null && gw >= 20 && gw <= 300) ? dtRound(gw, 1) : null;
      st.goal.wa = (ga != null && ga >= 30 && ga <= 200) ? dtRound(ga, 1) : null;
    }
    var arr = Object.prototype.toString.call(raw.recs) === '[object Array]' ? raw.recs : [];
    var seen = {};
    arr.forEach(function (r) {
      var c = dtCleanRec(r);
      if (!c || seen[c.d]) return;
      seen[c.d] = 1;
      st.recs.push(c);
    });
    dtSort(st.recs);
    return st;
  }
  function dtCleanRec(r) {
    if (!r || typeof r !== 'object') return null;
    var d = String(r.d || r.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(dtDate(d).getTime())) return null;
    var w = dtNum(r.w != null ? r.w : r.weight);
    var wa = dtNum(r.wa != null ? r.wa : r.waist);
    if (w != null && (w < 10 || w > 400)) w = null;
    if (wa != null && (wa < 10 || wa > 300)) wa = null;
    if (w == null && wa == null) return null;
    return { d: d, w: w == null ? null : dtRound(w, 1), wa: wa == null ? null : dtRound(wa, 1),
             m: String(r.m || r.memo || '').slice(0, 60) };
  }
  function dtStore(st) {
    try { localStorage.setItem(DIET_KEY, JSON.stringify(st)); return true; } catch (e) { return false; }
  }
  /* 같은 날짜는 한 줄 — replace 가 참이면 그 날 기록을 지금 입력한 값 그대로 바꾸고,
     아니면 엄지 않은 몸무게·배둘레는 이전 값을 그대로 살린다(몸무게만 바꿔 저장해도 배둘레가 사라지지 않게) */
  function dtUpsert(st, rec, replace) {
    for (var i = 0; i < st.recs.length; i++) {
      if (st.recs[i].d !== rec.d) continue;
      var old = st.recs[i];
      st.recs[i] = replace ? rec : {
        d: rec.d,
        w: rec.w != null ? rec.w : old.w,
        wa: rec.wa != null ? rec.wa : old.wa,
        m: rec.m || old.m || ''
      };
      return 'update';
    }
    st.recs.push(rec);
    dtSort(st.recs);
    return 'new';
  }
  function dtRemove(st, d) {
    st.recs = st.recs.filter(function (r) { return r.d !== d; });
  }
  function dtHasGoal(st) { return st.goal.w != null || st.goal.wa != null; }
  function dtGoalText(v, unit) { return dtF1(v) + unit; }

  /* 그래프에 보일 구간 — 기간 필터는 오늘(마지막 기록이 미래면 그 날)에서 거슬러 센다 */
  function dtWin(st) {
    var recs = st.recs;
    if (!recs.length) return { recs: [], t0: null, t1: null };
    var today = dtToday();
    var last = recs[recs.length - 1].d;
    var end = last > today ? last : today;
    var t0 = recs[0].d, t1;
    if (DIET.range > 0) {
      var f = dtDate(end);
      f.setDate(f.getDate() - (DIET.range - 1));
      var fs = iso(f);
      if (fs > t0) t0 = fs;      // 기간 안에 기록이 다 들어오면 빈 왼쪽을 만들지 않는다
      t1 = end;
    } else {
      t1 = last;                 // 전체 — 기록이 있는 구간만
    }
    var vis = recs.filter(function (r) { return r.d >= t0 && r.d <= t1; });
    return { recs: vis, t0: t0, t1: t1 };
  }

  function renderDiet() {
    dtPaintForm();
    dtPaintAll();
  }
  function dtPaintAll() {
    dtPaintSummary();
    dtPaintChart();
    dtPaintList();
    dtPaintForm();
  }

  function dtSegPaint() {
    $$('#dtRange [data-dt-range]').forEach(function (b) {
      b.classList.toggle('on', Number(b.getAttribute('data-dt-range')) === DIET.range);
    });
    $$('#dtMetric [data-dt-metric]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-dt-metric') === DIET.metric);
    });
    $$('#dtUnitSeg [data-dt-unit]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-dt-unit') === (DIET.unit === 'inch' ? 'inch' : 'cm'));
    });
  }

  function dtPaintForm() {
    var dEl = $('#dtDate');
    if (dEl) {
      if (!dEl.value) dEl.value = dtToday();
      dEl.max = dtToday();
    }
    var mode = $('#dtFormMode');
    if (mode) mode.textContent = DIET.editDate ? ('수정 중 · ' + dtMD(DIET.editDate)) : '새 기록';
    var save = $('#dtSave');
    if (save) save.textContent = DIET.editDate ? '수정 저장' : '저장하기';
    var cancel = $('#dtCancel');
    if (cancel) cancel.hidden = !DIET.editDate;
    var uLb = $('#dtWaistUnit');
    if (uLb) uLb.textContent = DIET.unit === 'inch' ? 'inch' : 'cm';
    var wa = $('#dtWaist');
    if (wa) {
      wa.placeholder = DIET.unit === 'inch' ? '예: 36.4' : '예: 92.5';
      wa.min = DIET.unit === 'inch' ? '10' : '30';
      wa.max = DIET.unit === 'inch' ? '80' : '200';
    }
    dtSegPaint();
  }

  function dtChgHTML(diff, unit, ref) {
    if (diff == null) return '';
    var cls = diff < 0 ? 'good' : (diff > 0 ? 'bad' : 'flat');
    var arw = diff < 0 ? '▼' : (diff > 0 ? '▲' : '·');
    return '<span class="dt-chg ' + cls + '">' + arw + ' ' + dtF1(Math.abs(diff)) + unit +
      (ref ? ' <i>' + esc(ref) + '</i>' : '') + '</span>';
  }
  function dtRemain(latest, goal, unit) {
    if (latest == null || goal == null) return '기록을 기다리는 중';
    var d = dtRound(latest - goal, 1);
    if (Math.abs(d) < 0.05) return '목표 달성 ✓';
    if (d > 0) return dtF1(d) + unit + ' 남음';
    return '목표보다 ' + dtF1(-d) + unit + ' 아래 ✓';
  }

  /* 상단 요약 — 최근 몸무게·배둘레, 직전/시작 대비 증감, 총 기록 일수, 목표 */
  function dtPaintSummary() {
    var box = $('#dtSummary');
    if (!box) return;
    var st = dtLoad();
    var recs = st.recs;
    var hasGoal = dtHasGoal(st);
    var goalBtn = '<button class="dt-goal-btn" type="button" id="dtGoalBtn">' +
      (hasGoal ? '목표 고치기' : '목표 설정') + '</button>';

    if (!recs.length) {
      box.innerHTML = '<div class="dt-card dt-sum empty">' +
        '<div class="dt-sum-h"><span class="dt-sum-date">아직 기록이 없어요</span>' + goalBtn + '</div>' +
        '<p class="dt-empty-t">아래 <b>측정 입력</b>에서 오늘 몸무게와 배둘레를 남기면<br>최근 값과 증감이 여기에 나타납니다.</p>' +
        (hasGoal ? '<div class="dt-sum-foot">' + dtGoalFootHTML(st, null, null) + '</div>' : '') +
        '</div>';
      return;
    }

    var wRecs = recs.filter(function (r) { return r.w != null; });
    var aRecs = recs.filter(function (r) { return r.wa != null; });
    var lw = wRecs.length ? wRecs[wRecs.length - 1] : null;
    var pw = wRecs.length > 1 ? wRecs[wRecs.length - 2] : null;
    var fw = wRecs.length ? wRecs[0] : null;
    var la = aRecs.length ? aRecs[aRecs.length - 1] : null;
    var pa = aRecs.length > 1 ? aRecs[aRecs.length - 2] : null;
    var latestD = la && (!lw || la.d > lw.d) ? la.d : (lw ? lw.d : recs[recs.length - 1].d);

    var h = '<div class="dt-card dt-sum">' +
      '<div class="dt-sum-h"><span class="dt-sum-date">최근 기록 · <b>' + dtMD(latestD) + '</b> (' + dtWD(latestD) + ')</span>' + goalBtn + '</div>' +
      '<div class="dt-nums">';

    /* 몸무게 */
    h += '<div class="dt-num w"><span class="dt-num-lb">몸무게</span>';
    if (lw) {
      var dw = pw ? dtRound(lw.w - pw.w, 1) : null;
      var sw = fw && fw.d !== lw.d ? dtRound(lw.w - fw.w, 1) : null;
      h += '<b>' + dtF1(lw.w) + '<em>kg</em></b>' +
        (dw != null ? dtChgHTML(dw, 'kg', '직전 ' + dtMD(pw.d)) : '<span class="dt-chg flat">첫 기록</span>') +
        (sw != null
          ? '<span class="dt-since">시작 ' + dtF1(fw.w) + ' → <b class="' + (sw < 0 ? 'good' : (sw > 0 ? 'bad' : '')) + '">' +
            (sw > 0 ? '+' : (sw < 0 ? '−' : '')) + dtF1(Math.abs(sw)) + 'kg</b></span>'
          : '');
    } else {
      h += '<b class="none">—</b><span class="dt-since">몸무게를 남기면 표시돼요</span>';
    }
    h += '</div>';

    /* 배둘레 */
    h += '<div class="dt-num a"><span class="dt-num-lb">배둘레</span>';
    if (la) {
      var da = pa ? dtRound(la.wa - pa.wa, 1) : null;
      h += '<b>' + dtF1(la.wa) + '<em>cm</em></b>' +
        (da != null ? dtChgHTML(da, 'cm', '직전 ' + dtMD(pa.d)) : '<span class="dt-chg flat">첫 기록</span>') +
        '<span class="dt-since">' + dtF1(la.wa / DT_INCH) + ' inch</span>';
    } else {
      h += '<b class="none">—</b><span class="dt-since">배둘레를 남기면 표시돼요</span>';
    }
    h += '</div></div>';

    h += '<div class="dt-sum-foot"><span>기록 <b>' + recs.length + '</b>일</span>' +
      dtGoalFootHTML(st, lw ? lw.w : null, la ? la.wa : null) + '</div>';
    h += '</div>';
    box.innerHTML = h;
  }
  function dtGoalFootHTML(st, w, wa) {
    var out = '';
    if (st.goal.w != null) {
      out += '<span>목표 몸무게 <b>' + dtGoalText(st.goal.w, 'kg') + '</b><i>' + dtRemain(w, st.goal.w, 'kg') + '</i></span>';
    }
    if (st.goal.wa != null) {
      out += '<span>목표 배둘레 <b>' + dtGoalText(st.goal.wa, 'cm') + '</b><i>' + dtRemain(wa, st.goal.wa, 'cm') + '</i></span>';
    }
    return out;
  }

  /* 추이 그래프 — SVG 로 직접 그린다(선명하게). 몸무게=딥네이비 · 배둘레=램골드 · 목표는 점선 */
  function dtPaintChart() {
    var box = $('#dtChart');
    if (!box) return;
    dtTipHide();
    DIET.pos = {};
    dtSegPaint();
    var st = dtLoad();
    var sub = $('#dtChartSub');
    var legend = $('#dtLegend');

    if (!st.recs.length) {
      box.innerHTML = '<div class="dt-empty"><b>아직 기록이 없어요</b>' +
        '<span>위 <b>측정 입력</b>에서 오늘 몸무게를 남기면<br>여기에 추이 그래프가 그려집니다.</span></div>';
      if (sub) sub.textContent = '기록 0건';
      if (legend) legend.innerHTML = '';
      return;
    }

    var win = dtWin(st);
    var recs = win.recs;
    if (!recs.length) {
      box.innerHTML = '<div class="dt-empty"><b>이 기간에는 기록이 없어요</b>' +
        '<span>가장 최근 기록은 ' + dtMD(st.recs[st.recs.length - 1].d) + ' 이에요.</span>' +
        '<button class="dt-btn slim" type="button" data-dt-range="0">전체 보기</button></div>';
      if (sub) sub.textContent = '기간 안 기록 0건';
      if (legend) legend.innerHTML = '';
      return;
    }

    var wantW = DIET.metric !== 'wa', wantA = DIET.metric !== 'w';
    var wPts = wantW ? recs.filter(function (r) { return r.w != null; }) : [];
    var aPts = wantA ? recs.filter(function (r) { return r.wa != null; }) : [];
    var showW = wPts.length > 0, showA = aPts.length > 0;

    if (!showW && !showA) {
      box.innerHTML = '<div class="dt-empty"><b>' +
        (DIET.metric === 'w' ? '이 기간에 몸무게 기록이 없어요' : '이 기간에 배둘레 기록이 없어요') + '</b>' +
        '<span>다른 지표나 기간으로 바꾸면 볼 수 있어요.</span></div>';
      if (sub) sub.textContent = '기록 0건';
      if (legend) legend.innerHTML = '';
      return;
    }

    /* 눈금 범위 — 기록값이 기준이다. 목표는 가까울 때만 축에 넣는다.
       먼 목표(예: 몸무게 4kg 아래)까지 억지로 담으면 매일의 변화가 납작해져서 안 보이기 때문이다. */
    function scaleOf(pts, key, step) {
      var vals = pts.map(function (r) { return r[key]; });
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
      if (!isFinite(lo) || !isFinite(hi)) return null;
      if (hi - lo < 0.001) { lo -= step; hi += step; }
      var p = Math.max((hi - lo) * 0.16, step * 0.5);
      var d0 = lo - p, d1 = hi + p;
      var g = key === 'w' ? st.goal.w : st.goal.wa;
      if (g != null) {
        var room = (hi - lo) * 1.2 + step;
        if (g >= d0 - room && g <= d1 + room) {
          d0 = Math.min(d0, g - p * 0.7);
          d1 = Math.max(d1, g + p * 0.7);
        }
      }
      return [d0, d1];
    }
    var scW = showW ? scaleOf(wPts, 'w', 0.4) : null;
    var scA = showA ? scaleOf(aPts, 'wa', 0.8) : null;
    var leftKey = showW ? 'w' : 'wa';
    var scL = leftKey === 'w' ? scW : scA;
    var scR = (showW && showA) ? scA : null;

    var W = Math.max(260, Math.round(box.clientWidth || 330));
    var H = 220;
    var PL = 38, PR = (showW && showA) ? 42 : 16, PT = 20, PB = 30;
    var plotW = W - PL - PR, plotH = H - PT - PB;
    var spanMs = dtDate(win.t1) - dtDate(win.t0);

    function X(ds) {
      if (!spanMs || spanMs < 86400000) return PL + plotW / 2;
      var k = (dtDate(ds) - dtDate(win.t0)) / spanMs;
      return PL + Math.max(0, Math.min(1, k)) * plotW;
    }
    function Y(v, sc) { return PT + (1 - (v - sc[0]) / (sc[1] - sc[0])) * plotH; }
    function axisFmt(v, key, span) {
      if (key === 'w') return v.toFixed(span < 6 ? 1 : 0);
      return v.toFixed(span < 10 ? 1 : 0);
    }

    var svg = '<svg class="dt-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="몸무게와 배둘레 추이 그래프">';
    var N = 4, i, yy;
    for (i = 0; i <= N; i++) {
      yy = PT + plotH * i / N;
      svg += '<line class="dt-grid" x1="' + PL + '" y1="' + yy.toFixed(1) + '" x2="' + (PL + plotW) + '" y2="' + yy.toFixed(1) + '"/>';
      var lv = scL[1] - (scL[1] - scL[0]) * i / N;
      svg += '<text class="dt-ax" x="' + (PL - 6) + '" y="' + (yy + 3.4).toFixed(1) + '" text-anchor="end" fill="' +
        (leftKey === 'w' ? COL_W : COL_A) + '">' + axisFmt(lv, leftKey, scL[1] - scL[0]) + '</text>';
      if (scR) {
        var rv = scR[1] - (scR[1] - scR[0]) * i / N;
        svg += '<text class="dt-ax" x="' + (PL + plotW + 6) + '" y="' + (yy + 3.4).toFixed(1) + '" text-anchor="start" fill="' + COL_A + '">' +
          axisFmt(rv, 'wa', scR[1] - scR[0]) + '</text>';
      }
    }

    /* 목표가 눈금 안에 들어왔는지 — 범위를 벗어나면 선을 그리지 않고 범례에 알린다 */
    var goalWIn = showW && st.goal.w != null && Y(st.goal.w, scW) > PT - 2 && Y(st.goal.w, scW) < PT + plotH + 2;
    var goalAIn = showA && st.goal.wa != null && Y(st.goal.wa, scA) > PT - 2 && Y(st.goal.wa, scA) < PT + plotH + 2;
    if (showW && st.goal.w != null) {
      var gw1 = Y(st.goal.w, scW);
      if (gw1 > PT - 2 && gw1 < PT + plotH + 2) {
        svg += '<line class="dt-goal w" x1="' + PL + '" y1="' + gw1.toFixed(1) + '" x2="' + (PL + plotW) + '" y2="' + gw1.toFixed(1) + '"/>' +
          '<text class="dt-goaltx" x="' + (PL + 4) + '" y="' + (gw1 - 5).toFixed(1) + '" text-anchor="start" fill="' + COL_W + '">목표 ' + dtF1(st.goal.w) + 'kg</text>';
      }
    }
    if (showA && st.goal.wa != null) {
      var ga1 = Y(st.goal.wa, scA);
      if (ga1 > PT - 2 && ga1 < PT + plotH + 2) {
        svg += '<line class="dt-goal a" x1="' + PL + '" y1="' + ga1.toFixed(1) + '" x2="' + (PL + plotW) + '" y2="' + ga1.toFixed(1) + '"/>' +
          '<text class="dt-goaltx" x="' + (PL + plotW - 4) + '" y="' + (ga1 - 5).toFixed(1) + '" text-anchor="end" fill="' + COL_A + '">목표 ' + dtF1(st.goal.wa) + 'cm</text>';
      }
    }

    function pathFor(pts, key, sc) {
      if (pts.length < 2) return '';
      return pts.map(function (r, k) {
        return (k ? 'L' : 'M') + X(r.d).toFixed(1) + ' ' + Y(r[key], sc).toFixed(1);
      }).join(' ');
    }
    var dW = showW ? pathFor(wPts, 'w', scW) : '';
    var dA = showA ? pathFor(aPts, 'wa', scA) : '';
    if (dW) svg += '<path class="dt-line w" d="' + dW + '"/>';
    if (dA) svg += '<path class="dt-line a" d="' + dA + '"/>';

    var rad = recs.length > 40 ? 3.2 : (recs.length > 20 ? 3.8 : 4.6);
    recs.forEach(function (r) {
      var x = X(r.d);
      var yw = (showW && r.w != null) ? Y(r.w, scW) : null;
      var ya = (showA && r.wa != null) ? Y(r.wa, scA) : null;
      DIET.pos[r.d] = { x: x, yw: yw, ya: ya };
      var on = DIET.sel === r.d ? ' on' : '';
      if (yw != null) {
        svg += '<circle class="dt-pt w' + on + '" cx="' + x.toFixed(1) + '" cy="' + yw.toFixed(1) + '" r="' + rad +
          '" data-dt-pt="' + r.d + '" data-dt-kind="w"/>';
      }
      if (ya != null) {
        svg += '<circle class="dt-pt a' + on + '" cx="' + x.toFixed(1) + '" cy="' + ya.toFixed(1) + '" r="' + rad +
          '" data-dt-pt="' + r.d + '" data-dt-kind="a"/>';
      }
    });

    /* 가로 축 날짜 */
    var first = recs[0].d, lastD = recs[recs.length - 1].d;
    svg += '<text class="dt-xlb" x="' + PL + '" y="' + (H - 8) + '" text-anchor="start">' + dtMD(first) + '</text>';
    if (lastD !== first) {
      svg += '<text class="dt-xlb" x="' + (PL + plotW) + '" y="' + (H - 8) + '" text-anchor="end">' + dtMD(lastD) + '</text>';
      if (spanMs / 86400000 >= 14) {
        var mid = new Date((dtDate(first).getTime() + dtDate(lastD).getTime()) / 2);
        svg += '<text class="dt-xlb" x="' + (PL + plotW / 2) + '" y="' + (H - 8) + '" text-anchor="middle">' + dtMD(iso(mid)) + '</text>';
      }
    }
    svg += '</svg>';
    box.innerHTML = svg;

    if (sub) sub.textContent = (DIET.range > 0 ? DIET.range + '일' : '전체') + ' · ' + recs.length + '건';
    if (legend) {
      var lg = '';
      if (showW) lg += '<span class="dt-lg w"><i></i>몸무게 <em>kg</em></span>';
      if (showA) lg += '<span class="dt-lg a"><i></i>배둘레 <em>cm</em></span>';
      if (goalWIn || goalAIn) lg += '<span class="dt-lg g"><i></i>목표</span>';
      if (!goalWIn && !goalAIn) {
        var far = [];
        if (showW && st.goal.w != null) far.push('몸무게 ' + dtF1(st.goal.w) + 'kg');
        if (showA && st.goal.wa != null) far.push('배둘레 ' + dtF1(st.goal.wa) + 'cm');
        if (far.length) lg += '<span class="dt-lg off">목표 ' + far.join(' · ') + ' 는 그래프 범위 밖</span>';
      }
      lg += '<span class="dt-lg tip">점을 누르면 그날 기록</span>';
      if (recs.length === 1) lg += '<span class="dt-lg note">점이 하나예요 · 다음 기록부터 선으로 이어져요</span>';
      legend.innerHTML = lg;
    }
  }

  function dtTipHide() {
    var tip = $('#dtTip');
    if (tip) tip.hidden = true;
    DIET.sel = null;
    $$('#dtChart [data-dt-pt]').forEach(function (c) { c.classList.remove('on'); });
  }
  function dtTipShow(d, kind) {
    var st = dtLoad(), r = null;
    st.recs.forEach(function (x) { if (x.d === d) r = x; });
    var tip = $('#dtTip'), wrap = $('#dtChartWrap');
    if (!r || !tip || !wrap) { dtTipHide(); return; }
    var h = '<b>' + dtMD(d) + '<em>' + dtWD(d) + '</em></b>';
    if (r.w != null) h += '<span class="w"><i></i>몸무게 <b>' + dtF1(r.w) + '</b> kg</span>';
    if (r.wa != null) h += '<span class="a"><i></i>배둘레 <b>' + dtF1(r.wa) + '</b> cm <em>' + dtF1(r.wa / DT_INCH) + ' in</em></span>';
    if (r.m) h += '<p>' + esc(r.m) + '</p>';
    tip.innerHTML = h;
    tip.hidden = false;
    DIET.sel = d;
    var p = DIET.pos[d] || { x: 0, yw: null, ya: null };
    var y = kind === 'a' ? (p.ya != null ? p.ya : p.yw) : (p.yw != null ? p.yw : p.ya);
    if (y == null) y = 70;
    var ww = wrap.clientWidth || 330;
    var tw = tip.offsetWidth, th = tip.offsetHeight;
    var left = Math.max(4, Math.min(ww - tw - 4, p.x - tw / 2));
    var top = y - th - 14;
    if (top < 2) top = Math.min(y + 16, 216 - th);
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(Math.max(2, top)) + 'px';
    $$('#dtChart [data-dt-pt]').forEach(function (c) {
      c.classList.toggle('on', c.getAttribute('data-dt-pt') === d);
    });
  }
  /* 점을 정확히 맞히기 어려운 손가락을 위해, 그래프 빈 곳을 눌러도 가장 가까운 기록을 보여 준다 */
  function dtTipNearest(e) {
    var box = $('#dtChart');
    if (!box) return;
    var rect = box.getBoundingClientRect();
    var x = (e.clientX || 0) - rect.left;
    var best = null, bd = 1e9;
    Object.keys(DIET.pos).forEach(function (d) {
      var p = DIET.pos[d];
      var dd = Math.abs(p.x - x);
      if (dd < bd) { bd = dd; best = d; }
    });
    if (best && bd < 46) dtTipShow(best, ''); else dtTipHide();
  }

  /* 기록 내역 — 최신순, 행마다 직전 기록 대비 증감·메모·수정·삭제 */
  function dtPaintList() {
    var box = $('#dtList');
    if (!box) return;
    var st = dtLoad();
    var recs = st.recs;
    var sub = $('#dtListSub');
    if (sub) sub.textContent = recs.length ? recs.length + '일 기록' : '';
    if (!recs.length) {
      box.innerHTML = '<div class="dt-empty slim"><b>아직 기록이 없어요</b><span>측정 입력에서 첫 기록을 남겨 보세요.</span></div>';
      return;
    }
    var idx = {};
    recs.forEach(function (r, i) { idx[r.d] = i; });
    var out = recs.slice().reverse().map(function (r) {
      var i = idx[r.d], prev = i > 0 ? recs[i - 1] : null;
      var dw = (r.w != null && prev && prev.w != null) ? dtRound(r.w - prev.w, 1) : null;
      var da = (r.wa != null && prev && prev.wa != null) ? dtRound(r.wa - prev.wa, 1) : null;
      var confirming = DIET.confirmDel === r.d;
      return '<div class="dt-row">' +
        '<div class="dt-row-d"><b>' + dtMD(r.d) + '</b><em>' + dtWD(r.d) + '</em></div>' +
        '<div class="dt-row-v">' +
          (r.w != null
            ? '<span><i>몸무게</i><b>' + dtF1(r.w) + '</b><u>kg</u>' + dtChgHTML(dw, '') + '</span>'
            : '') +
          (r.wa != null
            ? '<span><i>배둘레</i><b>' + dtF1(r.wa) + '</b><u>cm</u>' + dtChgHTML(da, '') + '</span>'
            : '') +
          (r.m ? '<p class="dt-row-memo">' + esc(r.m) + '</p>' : '') +
        '</div>' +
        '<div class="dt-row-btns">' +
          '<button type="button" data-dt-edit="' + r.d + '" aria-label="' + dtMD(r.d) + ' 기록 수정">수정</button>' +
          '<button type="button" data-dt-del="' + r.d + '" class="del' + (confirming ? ' on' : '') + '" aria-label="' + dtMD(r.d) + ' 기록 삭제">' +
            (confirming ? '정말 삭제' : '삭제') + '</button>' +
        '</div>' +
      '</div>';
    }).join('');
    box.innerHTML = out;
  }

  function dtResetForm() {
    DIET.editDate = null;
    DIET.confirmDel = '';
    var dEl = $('#dtDate'); if (dEl) dEl.value = dtToday();
    var wEl = $('#dtWeight'); if (wEl) wEl.value = '';
    var aEl = $('#dtWaist'); if (aEl) aEl.value = '';
    var mEl = $('#dtMemo'); if (mEl) mEl.value = '';
    dtPaintForm();
  }
  function dtSaveRecord() {
    var dEl = $('#dtDate');
    var d = String((dEl && dEl.value) || dtToday()).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { toast('날짜를 골라 주세요', 1800); return; }
    if (d > dtToday()) { toast('오늘 이후 날짜는 기록할 수 없어요', 2200); return; }
    var wEl = $('#dtWeight'), aEl = $('#dtWaist'), mEl = $('#dtMemo');
    var w = dtNum(wEl ? wEl.value : '');
    var raw = dtNum(aEl ? aEl.value : '');
    if (w == null && raw == null) { toast('몸무게나 배둘레 중 하나는 적어 주세요', 2200); return; }
    if (w != null && (w < 20 || w > 300)) { toast('몸무게는 20~300kg 사이로 적어 주세요', 2600); return; }
    var wa = raw == null ? null : (DIET.unit === 'inch' ? raw * DT_INCH : raw);
    if (wa != null && (wa < 30 || wa > 200)) {
      toast(DIET.unit === 'inch' ? '배둘레를 확인해 주세요 (inch 12~79)' : '배둘레를 확인해 주세요 (cm 30~200)', 2800);
      return;
    }
    var rec = { d: d, w: w == null ? null : dtRound(w, 1), wa: wa == null ? null : dtRound(wa, 1),
                m: String(mEl ? mEl.value : '').trim().slice(0, 60) };
    var editing = DIET.editDate;
    var st = dtLoad();
    if (editing && editing !== d) dtRemove(st, editing);      // 수정 중 날짜를 바꿨으면 예전 날짜 행을 지우고 옮긴다
    var how = dtUpsert(st, rec, !!editing);
    if (!dtStore(st)) { toast('저장하지 못했어요 · 브라우저 저장 공간을 확인해 주세요', 3000); return; }
    dtResetForm();
    dtPaintAll();
    var bits = [];
    if (rec.w != null) bits.push(dtF1(rec.w) + 'kg');
    if (rec.wa != null) bits.push(dtF1(rec.wa) + 'cm');
    toast(((how === 'update' || editing) ? dtMD(d) + ' 기록을 바꿨어요' : dtMD(d) + ' 저장했어요') +
      (bits.length ? ' · ' + bits.join(' · ') : ''), 2400);
  }
  function dtEdit(d) {
    var st = dtLoad(), r = null;
    st.recs.forEach(function (x) { if (x.d === d) r = x; });
    if (!r) return;
    var dEl = $('#dtDate'); if (dEl) dEl.value = r.d;
    var wEl = $('#dtWeight'); if (wEl) wEl.value = r.w != null ? dtF1(r.w) : '';
    var aEl = $('#dtWaist');
    if (aEl) aEl.value = r.wa != null ? dtF1(DIET.unit === 'inch' ? r.wa / DT_INCH : r.wa) : '';
    var mEl = $('#dtMemo'); if (mEl) mEl.value = r.m || '';
    DIET.editDate = r.d;
    dtPaintForm();
    if (dEl) { try { dEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} }
    toast(dtMD(d) + ' 기록을 불러왔어요 · 고친 뒤 저장하세요', 2400);
  }
  /* 삭제는 두 번 눌러 확인한다(앱에 다른 확인창이 없어 같은 방식으로) */
  function dtDelete(d) {
    if (DIET.confirmDel !== d) {
      DIET.confirmDel = d;
      dtPaintList();
      clearTimeout(DIET.confirmT);
      DIET.confirmT = setTimeout(function () { DIET.confirmDel = ''; dtPaintList(); }, 5000);
      toast('한 번 더 누르면 ' + dtMD(d) + ' 기록이 지워져요', 2600);
      return;
    }
    clearTimeout(DIET.confirmT);
    DIET.confirmDel = '';
    var st = dtLoad();
    dtRemove(st, d);
    dtStore(st);
    if (DIET.editDate === d) dtResetForm();
    dtPaintAll();
    toast(dtMD(d) + ' 기록을 지웠어요', 2000);
  }
  function dtClearAllReset() {
    DIET.confirmAll = false;
    clearTimeout(DIET.confirmAllT);
    var b = $('#dtClearAll');
    if (b) { b.textContent = '모든 기록 지우기'; b.classList.remove('on'); }
  }
  function dtClearAll() {
    var st = dtLoad();
    if (!st.recs.length && !dtHasGoal(st)) { toast('지울 기록이 없어요', 1600); return; }
    if (!DIET.confirmAll) {
      DIET.confirmAll = true;
      var b = $('#dtClearAll');
      if (b) { b.textContent = '한 번 더 누르면 모두 지워요'; b.classList.add('on'); }
      clearTimeout(DIET.confirmAllT);
      DIET.confirmAllT = setTimeout(dtClearAllReset, 6000);
      return;
    }
    dtClearAllReset();
    try { localStorage.removeItem(DIET_KEY); } catch (e) {}
    DIET.sel = null;
    dtResetForm();
    dtPaintAll();
    toast('다이어트 기록과 목표를 모두 지웠어요', 2400);
  }

  function dtSetUnit(u) {
    u = u === 'inch' ? 'inch' : 'cm';
    if (u === DIET.unit) return;
    var aEl = $('#dtWaist');
    var v = aEl ? dtNum(aEl.value) : null;
    if (v != null && aEl) aEl.value = dtF1(u === 'inch' ? v / DT_INCH : v * DT_INCH);
    DIET.unit = u;
    var st = dtLoad();
    st.unit = u;
    dtStore(st);
    dtPaintForm();
    toast(u === 'inch' ? '배둘레를 inch 로 적어요 · 저장은 cm 로 통일됩니다' : '배둘레를 cm 로 적어요', 2200);
  }

  function dtToggleGoal() {
    var box = $('#dtGoalBox');
    if (!box) return;
    var open = box.hidden;
    box.hidden = !open;
    if (open) {
      var st = dtLoad();
      var w = $('#dtGoalW'), a = $('#dtGoalWa');
      if (w) w.value = st.goal.w != null ? dtF1(st.goal.w) : '';
      if (a) a.value = st.goal.wa != null ? dtF1(st.goal.wa) : '';
      try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    }
  }
  function dtGoalSave() {
    var w = dtNum(($('#dtGoalW') || {}).value);
    var a = dtNum(($('#dtGoalWa') || {}).value);
    if (w != null && (w < 20 || w > 300)) { toast('목표 몸무게는 20~300kg 사이로 적어 주세요', 2600); return; }
    if (a != null && (a < 30 || a > 200)) { toast('목표 배둘레는 30~200cm 사이로 적어 주세요', 2600); return; }
    var st = dtLoad();
    st.goal = { w: w == null ? null : dtRound(w, 1), wa: a == null ? null : dtRound(a, 1) };
    dtStore(st);
    var box = $('#dtGoalBox'); if (box) box.hidden = true;
    dtPaintAll();
    toast(dtHasGoal(st) ? '목표를 저장했어요 · 그래프에 점선으로 보여요' : '목표를 비웠어요', 2400);
  }
  function dtGoalClear() {
    var st = dtLoad();
    st.goal = { w: null, wa: null };
    dtStore(st);
    var w = $('#dtGoalW'), a = $('#dtGoalWa');
    if (w) w.value = '';
    if (a) a.value = '';
    var box = $('#dtGoalBox'); if (box) box.hidden = true;
    dtPaintAll();
    toast('목표를 지웠어요', 2000);
  }

  function dtExport() {
    var st = dtLoad();
    if (!st.recs.length) { toast('내보낼 기록이 없어요', 1800); return; }
    var out = { app: '피클 비서실 다이어트', v: 1, exportedAt: new Date().toISOString(), unit: st.unit, goal: st.goal, recs: st.recs };
    try {
      var blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'diet-records-' + dtToday().replace(/-/g, '') + '.json';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      toast('JSON 파일로 내보냈어요 · 다운로드 폴더를 확인해 주세요', 2800);
    } catch (e) {
      toast('내보내지 못했어요 · 잠시 뒤 다시 해 주세요', 2600);
    }
  }
  function dtImportFile() {
    var inp = $('#dtFile');
    var f = inp && inp.files && inp.files[0];
    if (!f) return;
    var fr = new FileReader();
    fr.onload = function () {
      var n = 0;
      try {
        var j = JSON.parse(String(fr.result || ''));
        var arr = Object.prototype.toString.call(j) === '[object Array]' ? j : (j && j.recs);
        if (Object.prototype.toString.call(arr) !== '[object Array]') throw new Error('recs 없음');
        var st = dtLoad();
        arr.forEach(function (x) {
          var r = dtCleanRec(x);
          if (!r) return;
          dtUpsert(st, r, false);
          n++;
        });
        if (j && j.goal) {
          var gw = dtNum(j.goal.w), ga = dtNum(j.goal.wa);
          if (gw != null && gw >= 20 && gw <= 300) st.goal.w = dtRound(gw, 1);
          if (ga != null && ga >= 30 && ga <= 200) st.goal.wa = dtRound(ga, 1);
        }
        dtStore(st);
        dtPaintAll();
        toast(n ? (n + '건 가져왔어요 · 같은 날짜는 파일 값으로 덮어썼어요') : '가져올 기록을 찾지 못했어요', 3000);
      } catch (e) {
        toast('JSON 파일을 읽지 못했어요 · 내보낸 파일인지 확인해 주세요', 3000);
      }
      if (inp) inp.value = '';
    };
    fr.readAsText(f);
  }

  /* 다이어트 화면의 누름·입력 처리 */
  (function dtSetup() {
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (!t.closest('#dtChartWrap')) dtTipHide();

      if (t.closest('#dtGoalBtn')) { e.preventDefault(); dtToggleGoal(); return; }
      if (t.closest('#dtGoalSave')) { e.preventDefault(); dtGoalSave(); return; }
      if (t.closest('#dtGoalClear')) { e.preventDefault(); dtGoalClear(); return; }
      if (t.closest('#dtSave')) { e.preventDefault(); dtSaveRecord(); return; }
      if (t.closest('#dtCancel')) { e.preventDefault(); dtResetForm(); toast('수정을 그만뒀어요', 1600); return; }
      if (t.closest('#dtExport')) { e.preventDefault(); dtExport(); return; }
      if (t.closest('#dtImport')) { e.preventDefault(); var f = $('#dtFile'); if (f) f.click(); return; }
      if (t.closest('#dtClearAll')) { e.preventDefault(); dtClearAll(); return; }

      var u = t.closest('[data-dt-unit]');
      if (u) { e.preventDefault(); dtSetUnit(u.getAttribute('data-dt-unit')); return; }
      var rg = t.closest('[data-dt-range]');
      if (rg) {
        e.preventDefault();
        DIET.range = Number(rg.getAttribute('data-dt-range')) || 0;
        dtPaintChart();
        return;
      }
      var mt = t.closest('[data-dt-metric]');
      if (mt) {
        e.preventDefault();
        DIET.metric = mt.getAttribute('data-dt-metric') || 'both';
        dtPaintChart();
        return;
      }
      var pt = t.closest('[data-dt-pt]');
      if (pt) { e.preventDefault(); dtTipShow(pt.getAttribute('data-dt-pt'), pt.getAttribute('data-dt-kind')); return; }
      if (t.closest('#dtChart')) { e.preventDefault(); dtTipNearest(e); return; }

      var ed = t.closest('[data-dt-edit]');
      if (ed) { e.preventDefault(); dtEdit(ed.getAttribute('data-dt-edit')); return; }
      var dl = t.closest('[data-dt-del]');
      if (dl) { e.preventDefault(); dtDelete(dl.getAttribute('data-dt-del')); return; }
    });

    var fileEl = $('#dtFile');
    if (fileEl) fileEl.addEventListener('change', dtImportFile);

    /* 입력칸에서 Enter → 저장 (휴대폰 엔터키로 바로 끝내기) */
    ['dtWeight', 'dtWaist', 'dtMemo'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); dtSaveRecord(); }
      });
    });
    ['dtGoalW', 'dtGoalWa'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); dtGoalSave(); }
      });
    });

    /* 화면 폭이 바뀌면(회전·글자 크기) 그래프 폭을 다시 맞춘다 */
    window.addEventListener('resize', function () {
      if (currentView !== 'diet') return;
      clearTimeout(DIET.resizeT);
      DIET.resizeT = setTimeout(dtPaintChart, 180);
    });
  })();

  function boot() {
    /* 2026-12-11 사용자 요청("열자마자 시황"): 앱을 열면 실시간 시세 요청이 가장 먼저 나간다.
       data.json·주요뉴스·날씨는 그 뒤에 이어 받는다. */
    var liveP = marketLiveFirst();
    /* 2026-12-03: 주요뉴스는 이 기기의 마지막 성공본 → data.json 저장본 순으로 먼저 그려 두고,
       네트워크에서 실시간 목록을 받아 오면 덮어 쓴다(화면이 비지 않게). */
    if (newsLoadCache()) newsPaint();
    loadData().then(function (j) {
      data = j;
      lnRestore();                       // 🗞️ 실시간 뉴스 — 이 기기의 마지막 성공본이 data.json 보다 새로우면 그것부터
      shiftApplyDataMaster(j);           // data.json에 실린 근무표 사본이 더 새로우면 그 값을 쓴다
      syncPresetTasks(j);                // data.json presetTasks(설치·실행 안내)를 '내 할 일'에 한 번 넣는다
      if (newsLoadSnapshot()) newsPaint();
      renderAll();
      /* 부팅과 동시에 보낸 시세가 먼저 도착해 있으면 여기서 곧바로 덮어 그린다 (기다리지 않는다) */
      liveP.then(function () { marketLivePaint(); });
      newsRefresh();                    // 앱을 열 때마다 주요뉴스 Top 10을 실시간으로
      shiftMasterSync();                 // 근무표 열기(master-shifts.json)의 최신 변경 내역을 받아 대조
    }).catch(function () {
      // 네트워크 없이 처음 열린 경우 캐시된 사본 시도
      fetch(DATA_URL).then(function (r) { return r.json(); }).then(function (j) {
        data = j; renderAll();
        lnRestore();
        liveP.then(function () { marketLivePaint(); });   // 2026-12-08: 사본으로 열렸을 때도 실시간 시세는 그대로 반영
        toast('저장된 최신 사본으로 열었어요');
      }).catch(function () {
        $('#grid').innerHTML = '<div class="panel" style="grid-column:1/-1">데이터를 불러오지 못했어요.<br><span class="tiny muted">data.json을 찾을 수 없습니다. 잠시 후 새로고침해 주세요.</span></div>';
        toast('데이터를 불러오지 못했어요');
      });
    });
  }

  /* ── 이벤트 ─────────────────────────────────── */
  document.addEventListener('click', function (e) {
    var t = e.target;

    // 꾹 눌러 옮긴 직후에 따라오는 탭은 무시한다 — 서랍 링크가 같이 열려 버리지 않게 (2026-12-02)
    if (DR.dragAt && Date.now() - DR.dragAt < 600 && t.closest && t.closest('#drList')) {
      e.preventDefault(); e.stopPropagation(); return;
    }

    // 닫기
    var closer = t.closest('[data-close]');
    if (closer) { closeSheet(closer.dataset.close); return; }

    // 달력(월) 이동·오늘·근무표 새로 받기 (2026-12-01)
    if (t.closest('#calPrev')) { calMove(-1); return; }
    if (t.closest('#calNext')) { calMove(1); return; }
    if (t.closest('#calToday')) {
      var td0 = new Date();
      CAL.y = td0.getFullYear(); CAL.m = td0.getMonth(); CAL.sel = null;
      renderMonth();
      return;
    }
    if (t.closest('#shiftMasterSync')) { shiftMasterSync(); toast('근무표를 확인하는 중…', 1600); return; }

    // 날짜 칸 → 그날 근무 수정 시트
    var calEl = t.closest('[data-cal]');
    if (calEl) { openShiftEdit(calEl.getAttribute('data-cal')); return; }
    // 근무 수정 시트: 한 번에 고르기 · 조합 만들기 · 직접 입력 · 되돌리기
    var seSet = t.closest('[data-se-set]');
    if (seSet) { seSave(SE.date, seSet.getAttribute('data-se-set')); return; }
    var seBase = t.closest('[data-se-base]');
    if (seBase) { SE.base = seBase.getAttribute('data-se-base'); renderShiftEdit(); return; }
    var seExtra = t.closest('[data-se-extra]');
    if (seExtra) {
      var ex = seExtra.getAttribute('data-se-extra');
      var ix = SE.extras.indexOf(ex);
      if (ix >= 0) SE.extras.splice(ix, 1); else SE.extras.push(ex);
      renderShiftEdit();
      return;
    }
    if (t.closest('#seSaveCombo')) { seSave(SE.date, seComboValue()); return; }
    if (t.closest('#seTextSave')) { var seIn = $('#seText'); seSave(SE.date, seIn ? seIn.value : ''); return; }
    if (t.closest('#seReset')) { seSave(SE.date, '', '근무표 기본값으로 되돌렸어요'); return; }

    // 메뉴
    if (t.closest('#menuBtn')) { openSheet('drawer'); return; }

    // 환경설정 · 설정 항목(근무·글자 크기·글씨체·갱신 주기)
    var segBtn = t.closest('.seg button');
    if (segBtn) {
      var segId = segBtn.parentNode.id;
      if (segId === 'segShift') {
        var sv = segBtn.getAttribute('data-shiftpick');
        PREFS.shift = (sv === 'auto') ? null : { date: kstIso(new Date()), value: sv };
      } else if (segId === 'segSize') PREFS.size = segBtn.getAttribute('data-size');
      else if (segId === 'segFont') PREFS.font = segBtn.getAttribute('data-font');
      else if (segId === 'segLive' || segId === 'segLive2') PREFS.live = segBtn.getAttribute('data-live');
      savePrefs();
      applyPrefs();
      markPrefs();
      if (segId === 'segLive' || segId === 'segLive2') startLiveTimer();
      if (data) renderAll();
      toast(segId === 'segShift'
        ? (PREFS.shift ? '오늘 근무를 ' + PREFS.shift.value + '으로 바꿨어요' : '근무를 자동 계산으로 되돌렸어요')
        : '설정을 저장했어요', 2000);
      return;
    }

    // 갱신 주기 시트
    if (t.closest('#refreshNow')) { closeAll(); refreshMarketLive(false); return; }

    // 환경설정
    if (t.closest('#settingsBtn')) { openSheet(currentView === 'apts' ? 'aptSet' : 'settings'); return; }
    if (t.closest('#setRefresh')) { closeAll(); refreshMarketLive(false); return; }
    if (t.closest('#setUpdate')) { checkUpdate(); return; }
    if (t.closest('#setCache')) { clearAppCache(); return; }
    if (t.closest('#setInstall')) { installApp(); return; }

    // 상태 뱃지: Main · 근무 · 브리핑
    var stEl = t.closest('[data-st]');
    if (stEl) {
      var stKind = stEl.getAttribute('data-st');
      if (stKind === 'market') {
        openSheet('overview');
      } else if (stKind === 'refresh') {
        markPrefs();
        openSheet('refresh');
      } else if (stKind === 'shift') {
        openShiftAlarm();
      } else if (stKind === 'weather') {
        // 뱃지는 <a href>라 브라우저가 누른 순간(0ms) 바로 엽니다. 여기서는 위치만 뒤에서 새로 잡습니다.
        if (stEl.tagName === 'A') gpsRefreshQuiet({ ask: true });
        else openWeather();
      } else if (stKind === 'brief') {
        openSheet('brief');
      }
      return;
    }

    // 가운데 피클 → 바로 음성 받아쓰기(메모 시트 + 마이크 시작). 브리핑은 서랍·종합 뱃지에서
    if (t.closest('#centerBtn')) { openVoiceNote(); return; }

    // 서랍 순서 바꾸기 (2026-12-02 사용자 요청: "비서실 카테고리 순서 눌러서 내가바꿀 수 있게")
    if (t.closest('#drOrderBtn')) { drToggle(); return; }
    if (t.closest('#drOrderReset')) { drReset(); return; }
    var drUp = t.closest('[data-dr-up]'), drDown = t.closest('[data-dr-down]');
    if (drUp || drDown) {
      e.preventDefault();
      drMove((drUp || drDown).getAttribute(drUp ? 'data-dr-up' : 'data-dr-down'), drUp ? -1 : 1);
      return;
    }
    var drRow = t.closest('#drList [data-dr]');
    if (drRow && DR.edit) {
      e.preventDefault();
      drRowTap(drRow.getAttribute('data-dr'));
      return;
    }

    // 서랍의 '할 일 · 메모' → 기존 할 일/메모/음성 받아쓰기 시트
    if (t.closest('#drTasks')) { closeSheet('drawer'); openSheet('tasks'); return; }

    // 🔥 깃허브 인기템 (2026-12-09) — 서랍에서 화면을 열고, 카드 버튼은 프롬프트 복사 → 피클 채팅창
    if (t.closest('#drGh')) { e.preventDefault(); closeSheet('drawer'); go('gh'); return; }
    // ⚖️ 다이어트 (2026-12-10) — 서랍에서 전용 화면을 연다
    if (t.closest('#drDiet')) { e.preventDefault(); closeSheet('drawer'); go('diet'); return; }
    var ghApplyBtn = t.closest('[data-gh-apply]');
    if (ghApplyBtn) { e.preventDefault(); ghApply(ghApplyBtn.getAttribute('data-gh-apply')); return; }
    var ghCopyBtn = t.closest('[data-gh-copy]');
    if (ghCopyBtn) { e.preventDefault(); ghCopy(ghCopyBtn.getAttribute('data-gh-copy')); return; }

    if (t.closest('#memoClear')) { clearMemo(); return; }

    // 2026-12-02: AI 명령 실행 배너 · AI 자동실행 토글
    if (t.closest('#memoCmdGo')) {
      var mb = MEMO_AI.bar;
      memoBarHide();
      if (mb) memoRun(mb.kind, mb.text, mb.q);
      return;
    }
    if (t.closest('#memoCmdX')) { memoBarHide(); return; }
    if (t.closest('#aiAuto')) { memoAiToggle(); return; }

    // 2026-12-01: 메모 적기 칸의 글을 통역해 들려주기 (칸이 비어 있으면 통역기만 연다)
    if (t.closest('#memoTrBtn')) {
      var mtx = $('#memo') ? String($('#memo').value || '') : '';
      closeSheet('tasks');
      openTr(mtx);
      return;
    }

    // 음성 받아쓰기(마이크)
    if (t.closest('#voiceStop')) { vStop(true); return; }
    if (t.closest('#memoMic')) { vStart('memo'); return; }
    if (t.closest('#taskMic')) { vStart('task'); return; }
    if (t.closest('#notesMicBtn')) { openVoiceNote(); return; }

    // 시트 열기 버튼
    var sheetBtn = t.closest('[data-sheet]');
    if (sheetBtn) { openSheet(sheetBtn.dataset.sheet); return; }

    // 뷰 이동
    var goBtn = t.closest('[data-go]');
    if (goBtn) { go(goBtn.dataset.go, { focus: goBtn.dataset.focus }); return; }

    // 내비
    var navBtn = t.closest('.nav-item');
    if (navBtn) { go(navBtn.dataset.go); return; }

    // 삼성 노트
    if (t.closest('#notesBtn')) { openSamsungNotes(); return; }

    // 피클 앱
    if (t.closest('#pickleBtn')) { openPickleApp(); return; }

    // 근무 알람 앱
    if (t.closest('#shiftBtn') || t.closest('#shiftAppBtn') || t.closest('#shiftAppBtn2') || t.closest('[data-shift]')) {
      e.preventDefault();
      closeSheet('drawer');
      openShiftAlarm();
      return;
    }

    // 제미나이
    if (t.closest('#geminiBtn')) { window.open(data.links.gemini, '_blank', 'noopener'); return; }

    // 🤖 AI 자동매매 성과판 (2026-12-01 사용자 요청 — 새 탭으로 열고 서랍만 닫는다)
    if (t.closest('#drAuto')) {
      e.preventDefault();
      closeSheet('drawer');
      openAutoStock();
      return;
    }

    // 🔬 종목 리서치 (2026-12-09) — 강세 vs 약세 쟁점 카드 시트
    if (t.closest('#drRes')) { e.preventDefault(); closeSheet('drawer'); openSheet('res'); renderRes(); return; }
    var resTab = t.closest('[data-res-mkt]');
    if (resTab) { RES.market = resTab.getAttribute('data-res-mkt'); renderRes(); return; }
    if (t.closest('#resOpenBoard')) { e.preventDefault(); openAutoStock(); return; }

    // 📰 주요뉴스 시트: 네이버/다음 탭 · 새로고침
    var newsTab = t.closest('[data-news]');
    if (newsTab) { NEWS.tab = newsTab.getAttribute('data-news'); renderNewsSheet(); return; }
    if (t.closest('#newsReload')) {
      toast('주요뉴스를 새로 받아 오는 중…', 1200);
      newsRefresh();
      return;
    }

    // 브리핑 sheet 안의 시황 이동
    if (t.closest('[data-close-sheet]')) { closeSheet('brief'); go('market'); return; }
    // 브리핑 sheet 안의 근무·알람 → 앱 안 캘린더(알람 자리)로 (2026-12-04)
    var bgo = t.closest('[data-brief-go]');
    if (bgo) { var bv = bgo.getAttribute('data-brief-go'); closeSheet('brief'); go(bv || 'calendar', { focus: 'alarm' }); return; }

    // 새로고침
    if (t.closest('#briefRefresh') || t.closest('#drRefresh')) {
      if (t.closest('#briefRefresh')) { newsRefresh(); refreshMarketLive(true); toast('실시간 시세·주요뉴스 새로고침 중…', 1400); return; }
      closeAll();
      refreshMarketLive(false);
      return;
    }
    if (t.closest('#drBrief')) { closeSheet('drawer'); openSheet('brief'); return; }
    if (t.closest('#drInstall')) {
      closeSheet('drawer');
      toast('크롬 우측 상단 메뉴 → "앱 설치"를 눌러 주세요', 3600);
      return;
    }

    // 말풍선 순환
    if (t.closest('#bubble')) {
      var lines = (data && data.bubbleLines) || [];
      if (!lines.length) return;
      bubbleIdx = (bubbleIdx + 1) % lines.length;
      $('#bubble').textContent = lines[bubbleIdx];
      return;
    }

    // 티커 칸(지수)은 인베스팅닷컴 직통 링크 — 새 탭으로만 열고 여기서는 손대지 않는다
    if (t.closest('#ticker a')) return;
    // 티커 → 시황
    if (t.closest('#ticker')) { go('market'); return; }

    // ── 할 일 조작 ──
    var act = t.closest('[data-act]');
    if (act) {
      var store = loadTasks();
      var id = act.dataset.id;
      var a = act.dataset.act;
      if (a === 'tgl') {
        store.items.forEach(function (it) {
          if (it.id !== id) return;
          it.done = !it.done;
          if (it.presetId && it.done) markPresetHandled(it.presetId);   // data.json 안내를 완료한 기록
        });
        saveTasks(store, true); renderTasks(); renderHome();
      } else if (a === 'tgl-auto') {
        var ad = loadAutoDone(); ad[id] = !ad[id]; saveAutoDone(ad); renderTasks(); renderHome(); saveTasks(store, true);
      } else if (a === 'del-auto') {
        // 저장된 일정(오늘·다가오는 일정) 하나를 지운다 — 키를 이 기기에 남겨 새로고침·data.json 갱신 뒤에도 다시 뜨지 않게 한다
        hideAutoTask(id);
        var ad2 = loadAutoDone(); if (ad2[id]) { delete ad2[id]; saveAutoDone(ad2); }
        saveTasks(store, true); renderTasks(); renderHome(); toast('일정을 지웠어요');
      } else if (a === 'restore-auto') {
        restoreAutoTasks(); saveTasks(store, true); renderTasks(); renderHome(); toast('지운 일정을 되살렸어요');
      } else if (a === 'del') {
        var goneOne = store.items.filter(function (it) { return it.id === id; })[0];
        if (goneOne && goneOne.presetId) markPresetHandled(goneOne.presetId);   // 지운 안내는 다시 살아나지 않게
        store.items = store.items.filter(function (it) { return it.id !== id; });
        saveTasks(store); renderTasks(); renderHome(); toast('지웠어요');
      } else if (a === 'edit') {
        editingId = id; renderTasks();
      } else if (a === 'edit-ok') {
        var v = ($('#editInput') || {}).value || '';
        v = v.trim();
        if (v) store.items.forEach(function (it) { if (it.id === id) it.text = v; });
        editingId = null; saveTasks(store); renderTasks(); renderHome();
      } else if (a === 'edit-no') {
        editingId = null; renderTasks();
      } else if (a === 'memo-del') {
        if (id === 'draft') {                        // 아직 저장 전인 칸의 글 지우기
          var me = $('#memo');
          if (me) me.value = '';
          store.memo = ''; memoDirty = false;
          saveTasks(store, true); renderMemos();
        } else {
          store.memos = (store.memos || []).filter(function (m) { return m.id !== id; });
          saveTasks(store); renderMemos(); toast('메모를 지웠어요');
        }
      } else if (a === 'memo-open') {
        // blur 저장으로 목록이 새로 그려졌을 수 있으니 id로 다시 찾아 토글한다
        var row = document.querySelector('#memoList .memo-item[data-mid="' + (act.dataset.mid || '') + '"]') || act;
        if (document.body.contains(row)) row.classList.toggle('open');   // 한 줄 → 전체 펼치기
      } else if (a === 'memo-yt' || a === 'memo-ai') {
        // 2026-12-02: 메모 한 줄의 ▶ 유튜브 / ✦ 제미나이 — 누르는 이 자리(손짓)에서 바로 실행한다
        var mzz = id === 'draft'
          ? ($('#memo') ? String($('#memo').value || '') : '')
          : String(((store.memos || []).filter(function (m) { return m.id === id; })[0] || {}).text || '');
        if (!mzz.trim()) { toast('실행할 메모가 비어 있어요', 1800); return; }
        memoRun(a === 'memo-yt' ? 'youtube' : 'gemini', mzz);
      } else if (a === 'memo-tr') {
        // 2026-12-01: 메모 한 줄의 🗣️ — 선택한 상대 언어로 번역해 스피커로 바로 읽어 준다
        var mtext = '';
        if (id === 'draft') {
          var mf = $('#memo');
          mtext = mf ? String(mf.value || '') : '';
          if (!mtext.trim()) {                       // 칸이 이미 '내 메모'로 확정된 직후라면 방금 저장된 첫 줄을 쓴다
            var mt = (store.memos || [])[0];
            mtext = mt ? String(mt.text || '') : '';
          }
        } else {
          var mm = (store.memos || []).filter(function (m) { return m.id === id; })[0];
          mtext = mm ? String(mm.text || '') : '';
        }
        if (!String(mtext).trim()) { toast('통역할 메모가 비어 있어요', 2000); return; }
        closeSheet('tasks');
        openTr(mtext);
      }
      return;
    }
  });

  /* 🗣️ 통역기 조작 (2026-12-01) — 위 기본 클릭 처리와 겹치지 않는 요소만 받는다 */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t.closest('#drTr')) { closeSheet('drawer'); openTr(''); return; }
    var chip = t.closest('[data-trlang]');
    if (chip) {
      if (Date.now() - (TR.dragAt || 0) < 500) return;   // 방금 끌어서 옮긴 것이면 선택하지 않는다
      trChipTap(chip.getAttribute('data-trlang'));
      return;
    }
    if (t.closest('#trSwapBtn')) { trSwapToggle(); return; }
    if (t.closest('#trReset')) { trResetBase(); return; }
    var spd = t.closest('[data-trspeed]');
    if (spd) { trSpeedSet(spd.getAttribute('data-trspeed')); return; }
    if (t.closest('#trMineMic')) { trRec('mine'); return; }
    if (t.closest('#trTheirsMic')) { trRec('theirs'); return; }
    if (t.closest('#trMineAgain')) { trSpeak(TR.mine.out, trLang(TR.partner).bcp); return; }
    if (t.closest('#trTheirsAgain')) { trSpeak(TR.theirs.out, 'ko-KR'); return; }
    if (t.closest('#trGo')) { trTextGo(); return; }
    if (t.closest('#trMemoPick')) { trMemoList(); return; }
    var mi = t.closest('[data-trmemo]');
    if (mi) {
      var mv = mi.getAttribute('data-trmemo') || '';
      var mb = $('#trMemos');
      if (mb) { mb.hidden = true; mb.innerHTML = ''; }
      var tx = $('#trText'); if (tx) tx.value = '';
      trSayMine(mv);
      return;
    }
    if (t.closest('#trHistClear')) {
      if (!TR.hist.length) { toast('지울 통역 기록이 없어요', 1600); return; }
      TR.hist = []; trSave(); trPaintHist(); toast('통역 기록을 지웠어요');
      return;
    }
    var rb = t.closest('[data-trplay]');
    if (rb) { trReplay(Number(rb.getAttribute('data-trplay'))); return; }
  });
  /* 🌍 통역기 '다른 언어 직접 선택' — 고르는 즉시 그 언어로 통역한다 */
  document.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'trMore') trPickMore(String(e.target.value || ''));
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeAll(); editingId = null; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('[data-st]')) {
      e.preventDefault(); e.target.closest('[data-st]').click(); return;
    }
    if (e.key === 'Enter') {
      if (e.target.id === 'taskInput') {
        // 2026-11-30: 입력칸이 2줄 textarea가 됨 — 한글 조합 중 Enter는 조합 확정이라 그대로 두고,
        // Shift+Enter는 줄바꿈, 그냥 Enter는 바로 할 일 추가.
        if (e.isComposing || e.keyCode === 229) return;
        if (e.shiftKey) return;
        e.preventDefault(); addTask();
      }
      if (e.target.id === 'editInput') { e.preventDefault(); var b = $('[data-act="edit-ok"]'); if (b) b.click(); }
      else if (e.target.id === 'seText') {
        if (e.isComposing || e.keyCode === 229) return;      // 한글 조합 중 Enter는 글자 확정
        e.preventDefault(); seSave(SE.date, e.target.value);
      }
      else if (e.target.id === 'trText') {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault(); trTextGo();
      }
    }
  });

  function addTask() {
    var inp = $('#taskInput');
    // 여러 줄로 적었어도 할 일 한 건으로 저장 — 줄바꿈은 공백으로 합친다
    var v = (inp.value || '').replace(/\s+/g, ' ').trim();
    if (!v) { inp.focus(); return; }
    var store = loadTasks();
    store.items.unshift({ id: 't' + Date.now().toString(36), text: v, done: false, createdAt: new Date().toISOString() });
    inp.value = '';
    saveTasks(store);
    renderTasks();
    renderHome();
    inp.focus();
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('#taskAdd')) addTask();
  });
  document.addEventListener('input', function (e) {
    if (e.target.id === 'memo') {
      memoDirty = true;
      var store = loadTasks();
      store.memo = e.target.value;
      queueSave(store);
      renderMemos();                              // 위 '내 메모'에 '입력 중' 줄로 바로 비친다
      var s = $('#memoState');
      /* 2026-12-02: 적는 동안에도 이 글이 무슨 명령인지 바로 보여 준다 */
      var cmdNow = memoCmdOf(e.target.value);
      clearTimeout(memoStateT);
      if (s) s.textContent = cmdNow
        ? (cmdNow.kind === 'youtube' ? '🎬 유튜브 명령' : '✦ 제미나이 명령')
        : (e.target.value.trim() ? '입력 중…' : '자동 저장');
      if (!cmdNow) memoStateT = setTimeout(function () {
        var s2 = $('#memoState');
        if (s2) s2.textContent = '자동 저장';
      }, 1200);
    }
  });

  /* 메모 칸을 벗어나면(다른 곳을 누르거나 키보드를 내리면) 그 글을 '내 메모' 한 줄로 확정 저장합니다. */
  var memoDiscard = false;
  var memoTapAction = false;   // 입력 중 줄의 🗣️/✕을 누른 순간 — 저장은 하되 목록을 다시 그리지 않아 이번 탭이 사라지지 않게 한다
  var memoSkipRender = false;
  var memoSkipRun = false;     // 목록의 실행 버튼을 누른 탭 — 저장만 하고 그 줄의 버튼이 명령을 실행한다
  document.addEventListener('pointerdown', function (e) {
    var t0 = e.target;
    if (!t0 || !t0.closest) return;
    memoTapAction = false;
    if (t0.closest('#memoClear')) { memoDiscard = true; return; }   // 휴지통은 저장 않고 버림
    var rowBtn = t0.closest('#memoList .memo-item [data-act]');
    if (!rowBtn) return;
    if (rowBtn.getAttribute('data-act') === 'memo-del' && rowBtn.getAttribute('data-id') === 'draft') {
      memoDiscard = true;                     // '입력 중' 줄의 ✕는 저장하지 않고 버림
      return;
    }
    memoTapAction = true;
  }, true);
  document.addEventListener('focusout', function (e) {
    if (!e.target || e.target.id !== 'memo') return;
    if (VOICE.on && VOICE.target === 'memo') return;   // 받아쓰기 중에는 말이 끝날 때 한 번에 저장
    if (memoDiscard) { memoDiscard = false; return; }
    if (memoTapAction) {                     // 목록의 버튼을 누른 탭: 저장하고도 다시 그리지 않는다
      memoTapAction = false;
      memoSkipRender = true;
      memoSkipRun = true;                    // 버튼이 실행할 차례 — 저장하면서 또 실행하지 않는다
      commitMemo(true);
      memoSkipRender = false;
      memoSkipRun = false;
      return;
    }
    commitMemo(true);
  });

  /* 서비스워커 */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }

  /* ══ 🏠 관심 아파트 (2026-12-01 사용자 요청) ═══════════════════════════════
     · data/apartments.json (매일 06:00 갱신) — 관심 86단지 · 평형별 최저 호가/2위 호가/실거래가
     · 전일 대비·첫 조회 대비는 파일에 담긴 prev/first 스냅샷으로 계산한다
     · 숨김·직접 추가는 이 기기 localStorage에 저장 (새로고침해도 유지)
     · 뒤로가기는 기존 통합 규칙(모든 화면 → 홈 복귀)을 그대로 따른다 */
  var APT_HIDE_KEY = 'pickleOffice.aptHidden.v1';
  var APT_MY_KEY = 'pickleOffice.aptMine.v1';
  var APT = {
    data: null, loaded: false, loading: false,
    q: '', gu: '', dealOnly: false,
    hidden: [], mine: [],
    openId: null, openPyeong: null
  };
  (function () {
    try { var h = JSON.parse(localStorage.getItem(APT_HIDE_KEY) || '[]'); if (Array.isArray(h)) APT.hidden = h; } catch (e) {}
    try { var m = JSON.parse(localStorage.getItem(APT_MY_KEY) || '[]'); if (Array.isArray(m)) APT.mine = m; } catch (e) {}
    /* 앱을 닫아 불러오던 중이 끝나 버린 표시(live=1)는 초기화하고, 상세가 빈 단지는 열 때 aptLiveAudit이 다시 채운다 */
    APT.mine.forEach(function (a) { if (a.live) a.live = 0; });
  })();
  function aptSaveLocal() {
    try { localStorage.setItem(APT_HIDE_KEY, JSON.stringify(APT.hidden)); } catch (e) {}
    try { localStorage.setItem(APT_MY_KEY, JSON.stringify(APT.mine)); } catch (e) {}
  }
  function aptEok(v) { return v == null ? null : v / 10000; }
  function aptYo(v) { return v == null ? '-' : (v / 10000).toFixed(2) + '억'; }
  function aptEokTxt(v, d) { return v == null ? '-' : v.toFixed(d == null ? 2 : d) + '억'; }

  function aptAll() {
    var base = (APT.data && APT.data.apts) ? APT.data.apts.slice() : [];
    return base.concat(APT.mine);
  }
  function aptVisible() {
    var q = (APT.q || '').trim();
    return aptAll().filter(function (a) {
      if (APT.hidden.indexOf(a.id) >= 0) return false;
      if (APT.gu && (a.gu || '') !== APT.gu) return false;
      if (q) {
        if (!aptHitMatch(a, aptNorm(q))) return false;
      }
      if (APT.dealOnly) {
        return (a.types || []).some(function (t) { return t.gapPct != null && t.gapPct >= 5; });
      }
      return true;
    });
  }
  /* 관심(대표) 평형 — 리치고 공개 데이터에 평형 단위 즐겨찾기가 없어
     isFavPyeong 이 있으면 그것을, 없으면 세대수 최다(types[0]) 평형을 표시한다 */
  function aptFavPyeong(a, t) {
    if (!t) return false;
    if (t.isFavPyeong) return true;
    var ts = (a.types || []);
    return ts.length > 1 && ts[0] === t && !ts.some(function (x) { return x.isFavPyeong; });
  }
  function aptHasPrev() {
    /* 값이 하나라도 움직였을 때만 '전일 대비' 모드. 첫 수집·보합만 있으면 3개월 호가증감률을 보여 준다 */
    var all = aptAll();
    for (var i = 0; i < all.length; i++) {
      var ts = all[i].types || [];
      for (var j = 0; j < ts.length; j++) {
        if (ts[j].prev != null && ts[j].low != null && ts[j].low !== ts[j].prev) return true;
      }
    }
    return false;
  }
  function aptPctNum(s) {
    if (s == null) return null;
    var m = String(s).replace(/[^0-9.\-]/g, '');
    if (m === '' || m === '-') return null;
    var n = parseFloat(m);
    return isNaN(n) ? null : n;
  }

  function aptEnsure() {
    if (APT.loaded || APT.loading) { if (APT.loaded) aptRender(); return; }
    APT.loading = true;
    $('#aptTable').innerHTML = '<div class="apt-empty">불러오는 중…</div>';
    fetch('data/apartments.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        APT.data = j; APT.loaded = true; APT.loading = false;
        aptRender();
        if (APT.readyCbs) { APT.readyCbs.splice(0).forEach(function (f) { f(true); }); }
        aptLiveAudit();          // 내가 추가한 단지 중 상세 내역이 비어 있으면 바로 채운다
      })
      .catch(function () {
        APT.loading = false;
        if (APT.readyCbs) { APT.readyCbs.splice(0).forEach(function (f) { f(false); }); }
        $('#aptTable').innerHTML = '<div class="apt-empty">관심 아파트 데이터를 불러오지 못했어요.<br>잠시 후 새로고침해 주세요.</div>';
        $('#aptBaseDate').textContent = '데이터 없음';
      });
  }

  function aptRender() {
    if (!APT.data && !APT.mine.length) { aptEnsure(); return; }
    var d = APT.data || {};
    var vis = aptVisible();
    var all = aptAll();
    $('#aptCount').textContent = String(all.length);
    var sub = (d.baseDateLabel || '') + (d.source ? ' · ' + d.source : '');
    $('#aptBaseDate').textContent = sub || '기준일 없음';
    $('#aptNote').textContent = '1층·탑층·저/고층 제외 · 단위 억원 · 전일 대비는 매일 06:00 갱신';
    aptRenderKpi(vis);
    aptRenderMoves(vis);
    aptRenderDeals(vis);
    aptRenderGuChips();
    aptRenderHits();
    aptRenderTable(vis);
    var ha = all.filter(function (x) { return x.home; })[0];
    if (ha) {
      var hp = (ha.types || []).filter(function (t) { return t.low != null; })[0];
      $('#aptNote').textContent = '🏠 ' + ha.name + (hp ? ' · ' + hp.p + '평 최저 ' + aptYo(hp.low) : '') +
        ' 기준 구·시별 거리순 · 1층·탑층·저/고층 제외 · 단위 억원';
    }
    $('#aptFoot').innerHTML = '기준일 <b>' + esc(d.baseDateLabel || '-') + '</b> · 출처 <b>' + esc(d.source || '리치고') +
      '</b><br>최저가·2위 호가는 매매 매물 호가(리치고), 실거래가는 국토교통부 신고 기준이에요. 급매 추정은 최저 호가가 2위 호가보다 5% 이상 싼 경우예요. 단지·평형별 매물 사정에 따라 실제와 다를 수 있습니다.' +
      (d.firstSeenAt ? '<br>첫 조회 ' + esc(d.firstSeenAt) + ' · 첫 조회 대비는 그날 값과 비교한 값이에요.' : '');
  }

  function aptRenderKpi(vis) {
    var prevMode = aptHasPrev();
    var up = 0, down = 0, same = 0, deal = 0;
    vis.forEach(function (a) {
      var t = (a.types || [])[0];
      var v = null;
      if (prevMode && t) v = (t.prev != null && t.low != null) ? t.low - t.prev : 0;
      else v = aptPctNum(a.pct3m);
      if (v == null) same++; else if (v > 0) up++; else if (v < 0) down++; else same++;
      deal += (a.types || []).filter(function (x) { return x.gapPct != null && x.gapPct >= 5; }).length;
    });
    var lbl = prevMode ? ['상승', '하락', '보합'] : ['3개월↑', '3개월↓', '보합'];
    $('#aptKpi').innerHTML =
      '<div class="k up"><span class="lb">' + lbl[0] + '</span><span class="vl">' + up + '곳</span></div>' +
      '<div class="k down"><span class="lb">' + lbl[1] + '</span><span class="vl">' + down + '곳</span></div>' +
      '<div class="k same"><span class="lb">' + lbl[2] + '</span><span class="vl">' + same + '곳</span></div>' +
      '<div class="k deal"><span class="lb">급매 추정</span><span class="vl">' + deal + '건</span></div>';
  }

  function aptRenderMoves(vis) {
    var prevMode = aptHasPrev();
    var rows = [];
    vis.forEach(function (a) {
      if (prevMode) {
        (a.types || []).forEach(function (t) {
          if (t.prev == null || t.low == null) return;
          var diff = t.low - t.prev;
          if (!diff) return;
          rows.push({ a: a, t: t, v: diff, p: t.prev ? diff / t.prev * 100 : 0 });
        });
      } else {
        var p = aptPctNum(a.pct3m);
        if (p == null || p === 0) return;
        rows.push({ a: a, t: (a.types || [])[0], v: p, p: p, onlyPct: true });
      }
    });
    rows.sort(function (x, y) { return Math.abs(y.p) - Math.abs(x.p); });
    var ups = rows.filter(function (r) { return r.p > 0; }).slice(0, 3);
    var dns = rows.filter(function (r) { return r.p < 0; }).slice(0, 3);
    var upTitle = prevMode ? '많이 오른 곳' : '최근 3개월 많이 오른 곳';
    var dnTitle = prevMode ? '많이 내린 곳' : '최근 3개월 많이 내린 곳';
    var asTxt = prevMode ? '전일 대비' : '3개월 호가증감률';

    function line(r) {
      var sign = r.p > 0 ? '+' : '';
      var val = r.onlyPct ? sign + r.p.toFixed(1) + '%' : (r.v > 0 ? '▲' : '▼') + Math.abs(r.v / 10000).toFixed(2) + '억';
      var pct = r.onlyPct ? '' : '<span class="vv">' + (r.p > 0 ? '+' : '') + r.p.toFixed(1) + '%</span>';
      return '<div class="apt-move" data-apt-open="' + esc(r.a.id) + '" data-apt-p="' + (r.t ? r.t.p : '') + '">' +
        '<span class="nm">' + esc(r.a.name) + (r.t ? '<i>' + r.t.p + '평</i>' : '') + '</span>' +
        '<span class="vv ' + (r.p > 0 ? 'up' : 'down') + '">' + val + '</span>' + pct + '</div>';
    }
    $('#aptUpSec').innerHTML = '<div class="apt-sec-h up"><span class="tri">▲</span>' + upTitle +
      '<span class="sp"></span><span class="as">' + asTxt + '</span></div>' +
      (ups.length ? ups.map(line).join('') : '<div class="apt-empty">오른 곳 없음</div>');
    $('#aptDownSec').innerHTML = '<div class="apt-sec-h down"><span class="tri">▼</span>' + dnTitle +
      '<span class="sp"></span><span class="as">' + asTxt + '</span></div>' +
      (dns.length ? dns.map(line).join('') : '<div class="apt-empty">내린 곳 없음</div>');
  }

  function aptRenderDeals(vis) {
    var rows = [];
    vis.forEach(function (a) {
      (a.types || []).forEach(function (t) {
        if (t.gapPct != null && t.gapPct >= 5) rows.push({ a: a, t: t });
      });
    });
    rows.sort(function (x, y) { return y.t.gapPct - x.t.gapPct; });
    var box = $('#aptDealBox');
    if (!rows.length) {
      box.innerHTML = '<h4><span class="dot"></span>급매 추정 · 2위보다 5% 이상 싼 단독 저가</h4><div class="empty">해당 단지가 없어요</div>';
      return;
    }
    var show = rows.slice(0, 3);
    box.innerHTML = '<h4><span class="dot"></span>급매 추정 · 2위보다 5% 이상 싼 단독 저가</h4>' +
      show.map(function (r) {
        /* 2026-12-01 사용자 지적: 좁은 화면에서 '평'·'억'·'낮음'이 줄바꿈으로 밀리지 않게
           윗줄(단지명+평형 | 가격)과 아랫줄(2위 대비)로 나눠 그린다 */
        return '<div class="row" data-apt-open="' + esc(r.a.id) + '" data-apt-p="' + r.t.p + '">' +
          '<span class="r1"><b class="nm">' + esc(r.a.name) + ' <i>' + r.t.p + '평</i></b>' +
          '<span class="p">' + aptYo(r.t.low) + '</span></span>' +
          '<span class="r2">2위 ' + aptYo(r.t.second) + '보다 ' + r.t.gapPct.toFixed(1) + '% 낮음</span></div>';
      }).join('') +
      (rows.length > show.length
        ? '<button class="more" id="aptDealMore">' + (APT.dealOnly ? '전체 보기' : '급매 ' + rows.length + '건 모두 보기 →') + '</button>'
        : '<button class="more" id="aptDealMore">' + (APT.dealOnly ? '전체 보기' : '') + '</button>');
  }

  function aptRenderGuChips() {
    var cnt = {}, rep = {};
    var vis = aptAll().filter(function (a) { return APT.hidden.indexOf(a.id) < 0; });
    vis.forEach(function (a) {
      var g = a.gu || '기타';
      cnt[g] = (cnt[g] || 0) + 1;
      if (!rep[g]) rep[g] = a;
    });
    /* 칩도 목록과 같은 구·시 거리순으로 늘어놓는다 (2026-12-03) */
    var zRank = {};
    aptZoneGroups(vis).forEach(function (z, i) { zRank[z.key] = i; });
    var gus = Object.keys(cnt).sort(function (x, y) {
      var rx = zRank[aptZoneOf(rep[x])], ry = zRank[aptZoneOf(rep[y])];
      if (rx == null) rx = 999;
      if (ry == null) ry = 999;
      if (rx !== ry) return rx - ry;
      return cnt[y] - cnt[x];
    }).slice(0, 12);
    var html = '<button class="apt-chip' + (APT.gu === '' ? ' on' : '') + '" data-apt-gu="">전체</button>';
    html += gus.map(function (g) {
      return '<button class="apt-chip' + (APT.gu === g ? ' on' : '') + '" data-apt-gu="' + esc(g) + '">' + esc(g) + ' ' + cnt[g] + '</button>';
    }).join('');
    $('#aptGuChips').innerHTML = html;
  }

  /* ══ 📍 거주지(목동6단지) 중심 구별·시별 거리순 (2026-12-03 사용자 요청)
     · 기준점: data/apartments.json 의 home 단지(목동신시가지6단지) 좌표 — 없으면 37.5349,126.8768
     · Haversine 직선거리(km)로 재어, 같은 구/시 안은 거리가 가까운 순(거주 단지가 맨 위)
     · 구/시 묶음 이름: 특별·광역시는 '시 + 구'(서울 양천구), 도 지역은 '도 + 시/군'(경기 부천시)
     · 묶음 순서: 거주 구 먼저 → 사용자가 지정한 생활권 양천구 → 강서구 → 영등포구 → 나머지는 가까운 순 */
  var APT_HOME_FALLBACK = { lat: 37.5349, lng: 126.8768 };
  var APT_METRO = { '서울': 1, '부산': 1, '대구': 1, '인천': 1, '광주': 1, '대전': 1, '울산': 1, '세종': 1 };
  var APT_ZONE_FIRST = ['서울 양천구', '서울 강서구', '서울 영등포구'];

  function aptHome() {
    var all = aptAll();
    for (var i = 0; i < all.length; i++) {
      if (all[i].home && all[i].lat != null && all[i].lng != null) return all[i];
    }
    return null;
  }
  function aptKm(la1, ln1, la2, ln2) {
    var R = 6371.0088, rad = Math.PI / 180;
    var dLa = (la2 - la1) * rad, dLn = (ln2 - ln1) * rad;
    var h = Math.sin(dLa / 2) * Math.sin(dLa / 2) +
            Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin(dLn / 2) * Math.sin(dLn / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  /* 구/시 묶음 키 — 인천·부산 등 광역시는 구까지, 경기·충남 등 도 지역은 시/군까지 묶는다 */
  function aptZoneOf(a) {
    var sd = String(a.sd || '').trim(), gu = String(a.gu || '').trim();
    if (!sd && !gu) return '지역 미상';
    if (APT_METRO[sd]) return (sd + ' ' + gu).trim();
    if (gu) return (sd + ' ' + gu.split(/\s+/)[0]).trim();
    return sd;
  }
  function aptDistTxt(km) {
    if (km == null) return '';
    if (km <= 0.05) return '거주지';
    return km.toFixed(1) + 'km';
  }
  /* 관심 단지를 구/시 묶음으로 나눠, 묶음끼리·묶음 안쪽 모두 거리순으로 정렬해 돌려준다 */
  function aptZoneGroups(vis) {
    var home = aptHome();
    var hla = home ? home.lat : APT_HOME_FALLBACK.lat;
    var hln = home ? home.lng : APT_HOME_FALLBACK.lng;
    var homeZone = home ? aptZoneOf(home) : '';
    var map = {}, order = [];
    vis.forEach(function (a) {
      var z = aptZoneOf(a);
      var km = null;
      if (a.home) km = 0;
      else if (a.lat != null && a.lng != null) km = aptKm(hla, hln, a.lat, a.lng);
      if (!map[z]) { map[z] = { key: z, km: null, list: [] }; order.push(z); }
      var g = map[z];
      g.list.push({ a: a, km: km });
      if (km != null && (g.km == null || km < g.km)) g.km = km;
    });
    var gs = order.map(function (z) { return map[z]; });
    gs.forEach(function (g) {
      g.list.sort(function (x, y) {
        if (!!x.a.home !== !!y.a.home) return x.a.home ? -1 : 1;   // 거주 단지가 무조건 맨 위
        var xk = x.km == null ? Infinity : x.km, yk = y.km == null ? Infinity : y.km;
        if (xk !== yk) return xk - yk;
        return String(x.a.name).localeCompare(String(y.a.name), 'ko');
      });
      g.home = g.list.some(function (x) { return x.a.home; });
    });
    var first = APT_ZONE_FIRST.filter(function (z) { return z !== homeZone; });
    var rank = {};
    if (homeZone) rank[homeZone] = 0;
    first.forEach(function (z, i) { if (rank[z] == null) rank[z] = i + 1; });
    gs.sort(function (x, y) {
      var xr = rank[x.key], yr = rank[y.key];
      if (xr != null || yr != null) {
        if (xr == null) return 1;
        if (yr == null) return -1;
        return xr - yr;
      }
      var xk = x.km == null ? Infinity : x.km, yk = y.km == null ? Infinity : y.km;
      if (xk !== yk) return xk - yk;
      return String(x.key).localeCompare(String(y.key), 'ko');
    });
    return gs;
  }

  function aptRenderTable(vis) {
    if (!vis.length) {
      $('#aptTable').innerHTML = '<div class="apt-empty">' + ((APT.q || '').trim()
        ? '관심 단지 중에는 없어요.<br><span class="tiny">위 검색 결과에서 ＋를 눌러 관심 아파트에 담아 보세요.</span>'
        : '조건에 맞는 단지가 없어요.<br><span class="tiny">검색어를 지우거나 숨긴 단지를 복원해 보세요.</span>') + '</div>';
      return;
    }
    var hasPrev = aptHasPrev();
    var gs = aptZoneGroups(vis);

    function card(item) {
      var a = item.a;
      var rows = (a.types || []).map(function (t) {
        var dealCls = (t.gapPct != null && t.gapPct >= 5) ? ' deal' : '';
        var tr = '<div class="c trade' + (t.trade ? '' : ' none') + '" data-apt-trade="' + esc(a.id) + '" data-apt-p="' + t.p + '">' +
          '<span class="pr">' + (t.trade ? aptYo(t.trade) : '실거래 없음') + '</span>' +
          (t.tradeDate ? '<span class="dt">' + esc(t.tradeDate.slice(5)) + '</span>' : '') + '</div>';
        var d1 = '<span class="c d zero">-</span>';
        if (hasPrev && t.prev != null && t.low != null) {
          var df = t.low - t.prev;
          var pc = t.prev ? df / t.prev * 100 : 0;
          d1 = df === 0
            ? '<span class="c d zero">-</span>'
            : '<span class="c d ' + (df > 0 ? 'up' : 'down') + '">' +
              '<span class="v">' + (df > 0 ? '▲' : '▼') + Math.abs(df / 10000).toFixed(2) + '</span>' +
              '<span class="p">' + (pc > 0 ? '+' : '') + pc.toFixed(1) + '%</span></span>';
        }
        var d2 = '<span class="c d zero">-</span>';
        if (t.first != null && t.low != null) {
          var df2 = t.low - t.first;
          var pc2 = t.first ? df2 / t.first * 100 : 0;
          d2 = df2 === 0
            ? '<span class="c d zero">-</span>'
            : '<span class="c d ' + (df2 > 0 ? 'up' : 'down') + '">' +
              '<span class="v">' + (df2 > 0 ? '▲' : '▼') + Math.abs(df2 / 10000).toFixed(2) + '</span>' +
              '<span class="p">' + (pc2 > 0 ? '+' : '') + pc2.toFixed(1) + '%</span></span>';
        }
        var fav = aptFavPyeong(a, t);
        return '<div class="apt-r' + (fav ? ' fav' : '') + '">' +
          '<span class="c t">' + (fav ? '<i class="fv">★</i>' : '') + t.p + '평</span>' +
          '<span class="c low' + dealCls + '" title="' + (t.a ? '전용 ' + esc(t.a) + '㎡ · ' : '') + '매물 ' + (t.n || 0) + '개">' + aptYo(t.low) + '</span>' +
          tr + d1 + d2 + '</div>';
      }).join('');
      var mine = a.mine ? '<span class="mineb">직접 추가</span>' : '';
      var homeB = a.home ? '<span class="apt-homeb">거주</span>' : '';
      var liveB = '';
      if (a.mine && a.live === 1) liveB = '<span class="apt-live on">⚡ 불러오는 중</span>';
      else if (a.mine && a.live === -1) liveB = '<button class="apt-live fail" type="button" data-apt-live="' + esc(a.id) + '">시세 조회 실패 · 다시</button>';
      var kmTxt = a.home ? '' : aptDistTxt(item.km);   // 거주 단지는 '거주' 배지가 이미 있어 거리표를 겹치지 않는다
      return '<div class="apt-group' + (a.home ? ' home' : '') + '">' +
        '<div class="apt-gname"><b data-apt-map="' + esc(a.id) + '" title="지도에서 보기">' + esc(a.name) + '</b>' + homeB + mine + liveB +
        (kmTxt ? '<span class="dist' + (a.home ? ' home' : '') + '">' + esc(kmTxt) + '</span>' : '') +
        '<button class="mapb" data-apt-map="' + esc(a.id) + '" aria-label="' + esc(a.name) + ' 지도에서 보기">📍</button>' +
        '<button class="hide" data-apt-hide="' + esc(a.id) + '" aria-label="' + esc(a.name) + ' 숨기기">✕</button></div>' +
        rows + '</div>';
    }
    var html = gs.map(function (g) {
      return '<div class="apt-zone' + (g.home ? ' home' : '') + '">' +
        '<div class="apt-zone-h' + (g.home ? ' home' : '') + '"><span class="zn">' + esc(g.key) + '</span>' +
        '<span class="ln"></span><span class="zc">' + g.list.length + '개</span></div>' +
        g.list.map(card).join('') + '</div>';
    }).join('');
    $('#aptTable').innerHTML = html;
  }

  /* 실거래가 상세 팝업 */
  function aptOpenTrades(id, p) {
    var a = aptAll().filter(function (x) { return x.id === id; })[0];
    if (!a) return;
    var t = (a.types || []).filter(function (x) { return String(x.p) === String(p); })[0] || (a.types || [])[0];
    if (!t) return;
    APT.openId = id; APT.openPyeong = t.p;
    var trs = t.trades || [];
    $('#aptTTitle').textContent = a.name + ' ' + t.p + '평 실거래';
    $('#aptTSub').textContent = (a.gu || '') + ' · ' + (t.a ? '전용 ' + t.a + '㎡ · ' : '') + trs.length + '건';
    var body =
      '<div class="apt-t-sum">' +
      '<div><span class="lb">최저 호가</span><span class="vl">' + aptYo(t.low) + '<small> ' + (t.lowN || 0) + '건</small></span></div>' +
      '<div><span class="lb">2위 호가</span><span class="vl">' + aptYo(t.second) + '</span></div>' +
      '<div><span class="lb">최근 실거래</span><span class="vl">' + aptYo(t.trade) + '<small> ' + (t.tradeDate ? t.tradeDate.slice(5) : '') + '</small></span></div>' +
      '</div>';
    if (t.gapPct != null && t.gapPct >= 5) {
      body += '<div class="apt-deal" style="margin:0 0 12px"><h4><span class="dot"></span>급매 추정</h4><div class="row"><b>2위 호가보다 ' +
        t.gapPct.toFixed(1) + '% 낮은 매물</b><span class="p">' + aptYo(t.low) + '</span></div></div>';
    }
    if (!trs.length) {
      body += '<div class="apt-empty">' + (a.live === 1
        ? '⚡ 실거래·호가를 리치고에서 바로 불러오는 중이에요…'
        : '최근 실거래 내역이 없어요.') + '</div>';
    } else {
      body += '<div class="apt-t-row h"><span>계약일</span><span class="pr">가격</span><span class="fl">층</span><span class="ar">전용면적</span></div>' +
        trs.map(function (x) {
          return '<div class="apt-t-row"><span>' + esc(x.d || '-') + '</span>' +
            '<span class="pr">' + aptYo(x.p) + '</span>' +
            '<span class="fl">' + (x.f == null ? '-' : x.f + '층') + '</span>' +
            '<span class="ar">' + (x.a ? esc(x.a) + '㎡' : '-') + '</span></div>';
        }).join('');
    }
    body += '<p class="apt-t-note">국토교통부 실거래 신고 기준(최근 3년 중 최근 ' + trs.length + '건)이에요. 직거래·해제 거래가 섞여 있을 수 있어요.' +
      (t.sise ? '<br>리치고 시세 ' + aptYo(t.sise) + (t.siseDate ? ' (' + esc(t.siseDate) + ')' : '') : '') +
      (t.jr ? ' · 전세가율 ' + t.jr.toFixed(0) + '%' : '') + '</p>';
    $('#aptTBody').innerHTML = body;
    openSheet('aptT');
  }

  /* ══ 🔍 전국 단지 검색 (2026-12-01 사용자 요청 #24868) ═══════════════════════════
     · data/apt_search_index.json — 전국 27,000여 단지(단지명 · 시도/구/동 · 좌표 · 세대수 · 대표평형 · 최저호가 · 실거래)
     · 이름 정확/앞글자/포함 → 지역(구·동) → 줄임말('마래푸') 순으로 점수를 매겨 정렬한다
     · 여기서 담은 단지는 localStorage 에 남아 표·지도에 바로 뜨고, 지도 핀도 금색 강조로 바뀐다 */
  var APT_IDX = { rows: null, byId: {}, loading: null, err: false };
  var APT_IDX_URL = 'data/apt_search_index.json';
  function aptNorm(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ''); }
  function aptIdxLoad() {
    if (APT_IDX.rows) return Promise.resolve(APT_IDX.rows);
    if (APT_IDX.loading) return APT_IDX.loading;
    APT_IDX.loading = fetch(APT_IDX_URL, { cache: 'force-cache' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        var rows = (j && j.apts ? j.apts : []).map(function (a) {
          return { id: a[0], name: a[1] || '', sd: a[2] || '', sgg: a[3] || '', emd: a[4] || '',
                   lat: a[5], lng: a[6], hh: a[7], p: a[8], hq: a[9], trade: a[10] };
        });
        rows.forEach(function (r) {
          r.norm = aptNorm(r.name);
          r.area = aptNorm((r.sd || '') + (r.sgg || '') + (r.emd || ''));
          r.cho = aptCho(r.name);
          APT_IDX.byId[r.id] = r;
        });
        APT_IDX.rows = rows; APT_IDX.loading = null; APT_IDX.err = false;
        return rows;
      })
      .catch(function () { APT_IDX.loading = null; APT_IDX.err = true; throw new Error('idx'); });
    return APT_IDX.loading;
  }
  /* 전국 인덱스는 관심 아파트 화면을 열 때 미리 받아 둔다 → 첫 글자부터 바로 결과가 뜬다 */
  var APT_IDX_PRE = false;
  function aptIdxPrefetch() {
    if (APT_IDX_PRE || APT_IDX.rows || APT_IDX.err) return;
    APT_IDX_PRE = true;
    var run = function () { aptIdxLoad().catch(function () { APT_IDX_PRE = false; }); };
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 2500 });
    else setTimeout(run, 600);
  }
  /* 'ㄹㅁㅇ' → 래미안 처럼 초성만 쳐도 집어낸다 */
  var APT_CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  function aptCho(s) {
    var out = '';
    s = String(s || '');
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xAC00 && c <= 0xD7A3) out += APT_CHO.charAt(Math.floor((c - 0xAC00) / 588));
      else if (s.charAt(i) !== ' ') out += s.charAt(i);
    }
    return out;
  }
  function aptIsJamo(s) { return /^[ㄱ-ㅎ]+$/.test(s); }
  /* '마래푸' → 마포래미안푸르지오 처럼 음절을 건너뛰어 줄인 이름도 집어낸다 */
  function aptLoose(q, name) {
    var i = 0;
    for (var j = 0; j < name.length && i < q.length; j++) {
      if (name.charAt(j) === q.charAt(i)) i++;
    }
    return i === q.length;
  }
  /* 이름 정확/앞글자/포함 → 초성 → 지역(구·동) → 줄임말 순으로 점수를 매겨 정렬한다 */
  function aptIdxRank(q) {
    var rows = APT_IDX.rows || [];
    var s = aptNorm(q);
    if (!s) return { list: [], n: 0 };
    var jamo = aptIsJamo(s);
    var hits = [], loose = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], nm = r.norm, sc = 0;
      if (nm === s) sc = 100;
      else if (nm.indexOf(s) === 0) sc = 88;
      else if (nm.indexOf(s) >= 0) sc = 74;
      else if (jamo && r.cho && r.cho.indexOf(s) === 0) sc = 72;
      else if (jamo && r.cho && r.cho.indexOf(s) >= 0) sc = 62;
      else if (r.area.indexOf(s) >= 0) sc = 52;
      else {
        if (!jamo && s.length >= 2 && s.length <= 14 && nm.length <= 24 && aptLoose(s, nm)) loose.push(r);
        continue;
      }
      hits.push({ r: r, sc: sc + Math.min(8, (r.hh || 0) / 900) - Math.min(6, nm.length / 9) });
    }
    hits.sort(function (a, b) { return b.sc - a.sc || (b.r.hh || 0) - (a.r.hh || 0); });
    var out = hits.map(function (x) { return x.r; });
    if (out.length < 4 && loose.length) {
      loose.sort(function (a, b) { return (b.hh || 0) - (a.hh || 0); });
      out = out.concat(loose.slice(0, 12));
    }
    return { list: out, n: out.length };
  }
  function aptIdxSearch(q, limit) {
    return aptIdxRank(q).list.slice(0, limit || 30);
  }
  function aptIsFav(id) {
    var all = aptAll();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return true;
    return false;
  }
  /* 목록·지도에 실제로 보이는 관심 단지인지 (숨김 제외) */
  function aptIsShown(id) { return aptIsFav(id) && APT.hidden.indexOf(id) < 0; }
  function aptFavType(row) {
    var today = (function () { var d = new Date(); return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate()); })();
    return {
      p: row.p || 0, a: null,
      low: row.hq || null, lowN: null, second: null, secondN: null, gapPct: null, n: null,
      trade: row.trade || null, tradeDate: null, tradeFloor: null,
      sise: null, siseDate: null, jeonse: null, jr: null,
      prev: null, prevDate: null,
      first: row.hq || null, firstDate: today,
      date: today, trades: [], ob: []
    };
  }
  /* ══ ⚡ 관심 단지 실시간 시세 (2026-12-01 사용자 요청 #25092) ═════════════════
     · 리치고 공개 API는 CORS를 열지 않는다(m.richgo.ai 오리진만 허용) → 브라우저에서 직접 못 부른다
       그래서 검증된 HTTPS 릴레이(cors.dev 우선, allorigins·codetabs·cors.lol 폴백)를
       병렬 경쟁(hedged race)으로 통과시켜 받아 온다
     · 1단계 onepage(JSON 23KB)  = 평형 목록 · 시세 · 최저 호가 · 전세 · 좌표 (약 0.5초)
     · 2단계 단지 페이지(HTML) = 그 평형의 최근 실거래 내역 30건 + 매물 통계(최저·중간·최대·건수)
       → 평형 수(최대 4)만큼 병렬로 받아 약 1~2초
     · 1단계만 오면 숫자(호가·시세·전세)가 먼저 뜨고, 2단계가 오는 대로 실거래 내역·팝업이 채워진다
     · 2위 호가·급매 판정은 매물 낱개 호가가 있어야 하는데 공개 데이터에는 없어서 넣지 않는다(숫자를 지어내지 않는다) */
  var APT_LIVE = { busy: {}, auditAt: 0, maxPyeong: 4 };
  var APT_LIVE_RELAYS = [
    { id: 'cors.dev', build: function (u) { return 'https://proxy.cors.dev/' + u; } },
    { id: 'allorigins', build: function (u) { return 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u); } },
    { id: 'codetabs', build: function (u) { return 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u); } },
    { id: 'cors.lol', build: function (u) { return 'https://api.cors.lol/?url=' + encodeURIComponent(u); } }
  ];
  function aptLiveBust(u) {
    return u + (u.indexOf('?') >= 0 ? '&' : '?') + '_rt=' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function aptLiveToday() {
    var d = new Date();
    return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate());
  }
  /* 릴레이 병렬 경쟁 — 1순위를 먼저 보내고 응답이 늦으면 1.6·3.4·5.2초 간격으로 예비 투입,
     한 개라도 쓸 수 있는 응답이 오면 나머지는 중단한다. parse()가 null이면 실패로 본다. */
  function aptLiveRace(target, parse, timeout) {
    return new Promise(function (resolve, reject) {
      var settled = false, started = 0, failed = 0, acs = [], stagger = [0, 1600, 3400, 5200];
      function done(v) {
        if (settled) return;
        settled = true;
        acs.forEach(function (a) { try { a.abort(); } catch (e) {} });
        if (v == null) reject(new Error('relay')); else resolve(v);
      }
      APT_LIVE_RELAYS.forEach(function (r, i) {
        var delay = stagger[i] == null ? 5200 : stagger[i];      // stagger[0]=0 → 즉시(0 || 5200 은 5200이라 쓰면 안 된다)
        setTimeout(function () {
          if (settled) return;
          started++;
          var ac = new AbortController();
          acs.push(ac);
          var killer = setTimeout(function () { try { ac.abort(); } catch (e) {} }, timeout);
          fetch(r.build(aptLiveBust(target)), { cache: 'no-store', signal: ac.signal, redirect: 'follow' })
            .then(function (res) { if (!res.ok) throw new Error('http ' + res.status); return res.text(); })
            .then(function (txt) {
              var v = parse(txt);
              if (v == null) throw new Error('shape');
              clearTimeout(killer);
              done(v);
            })
            .catch(function () {
              clearTimeout(killer);
              failed++;
              if (started === APT_LIVE_RELAYS.length && failed >= started && !settled) done(null);
            });
        }, delay);
      });
    });
  }
  function aptLiveOnepage(id) {
    var u = 'https://api-m.richgo.ai/api/data/danji/onepage?danjiId=' + encodeURIComponent(id);
    return aptLiveRace(u, function (t) {
      try { var j = JSON.parse(t); return (j && j.result) ? j.result : null; } catch (e) { return null; }
    }, 11000);
  }
  /* 단지 페이지 안의 __NEXT_DATA__ — 그 평형의 실거래 내역·매물 통계가 서버에서 미리 그려져 있다 */
  function aptLivePage(id, pyeong) {
    var u = 'https://m.richgo.ai/realty/danji/' + encodeURIComponent(id) + '?pyeongType=' + pyeong;
    return aptLiveRace(u, function (t) {
      var i = t.indexOf('__NEXT_DATA__');
      if (i < 0) return null;
      var s = t.indexOf('>', i) + 1, e = t.indexOf('</script>', s);
      if (s <= 0 || e < 0) return null;
      try {
        var j = JSON.parse(t.slice(s, e));
        var pp = j && j.props && j.props.pageProps;
        return (pp && (pp.tradeFacts || pp.priceSnapshot)) ? pp : null;
      } catch (err) { return null; }
    }, 13000);
  }
  function aptLiveDate(s) {
    return s ? String(s).slice(0, 10).replace(/-/g, '.') : null;
  }
  /* onepage → 앱이 쓰는 평형별 타입 (세대수 많은 순, 매물 있는 평형 먼저 — 매일 06:00 수집과 같은 규칙) */
  function aptLiveTypes(op, oldTypes) {
    var pi = op.pyeongInfos || {};
    var rows = (op.pyeongList || []).map(function (p) {
      var i = pi[String(p.pyeongType)] || p;
      var mpd = ((i.danjiPriceInfo || {}).memePriceDict) || {};
      return { p: p.pyeongType, i: i, hh: i.households || 0, offer: !!((mpd.OFFER || {}).minPrice != null) };
    });
    rows.sort(function (a, b) { return (b.hh - a.hh) || (a.p - b.p); });
    rows = rows.filter(function (r) { return r.offer; }).concat(rows.filter(function (r) { return !r.offer; }))
      .slice(0, APT_LIVE.maxPyeong);
    rows.sort(function (a, b) { return (b.hh - a.hh) || (a.p - b.p); });
    var today = aptLiveToday();
    var old = {};
    (oldTypes || []).forEach(function (t) { old[t.p] = t; });
    return rows.map(function (r) {
      var i = r.i, d = i.danjiPriceInfo || {}, mpd = d.memePriceDict || {}, jpd = d.jeonsePriceDict || {};
      var off = mpd.OFFER || {}, joff = jpd.OFFER || {}, mol = mpd.MOLIT || {}, jmol = jpd.MOLIT || {};
      var low = off.minPrice != null ? off.minPrice : null;
      var p0 = old[r.p] || {};
      return {
        p: r.p, a: i.minPrivateArea != null ? String(i.minPrivateArea) : null,
        low: low, lowN: i.memeOfferCount != null ? i.memeOfferCount : null,
        second: p0.second != null ? p0.second : null, secondN: p0.secondN != null ? p0.secondN : null,
        gapPct: p0.gapPct != null ? p0.gapPct : null,
        n: i.memeOfferCount != null ? i.memeOfferCount : (p0.n != null ? p0.n : null),
        trade: mol.price != null ? mol.price : (p0.trade != null ? p0.trade : null),
        tradeDate: mol.price != null ? aptLiveDate(mol.yyyymmdd) : (p0.tradeDate || null),
        tradeFloor: p0.tradeFloor != null ? p0.tradeFloor : null,
        sise: (mpd.RICHGO_SISE || {}).price != null ? mpd.RICHGO_SISE.price : null,
        siseDate: aptLiveDate((mpd.RICHGO_SISE || {}).yyyymmdd),
        jeonse: (jpd.RICHGO_SISE || {}).price != null ? jpd.RICHGO_SISE.price : null,
        jr: d.jeonseRate != null ? d.jeonseRate : null,
        prev: p0.prev != null ? p0.prev : null, prevDate: p0.prevDate || null,
        first: p0.first != null ? p0.first : low, firstDate: p0.firstDate || today,
        date: today,
        trades: p0.trades || [], ob: p0.ob || [],
        jLow: joff.minPrice != null ? joff.minPrice : (p0.jLow != null ? p0.jLow : null),
        jLowN: i.jeonseMonthlyOfferCount != null ? i.jeonseMonthlyOfferCount : (p0.jLowN != null ? p0.jLowN : null),
        jSecond: p0.jSecond != null ? p0.jSecond : null,
        jTrade: jmol.price != null ? jmol.price : (p0.jTrade != null ? p0.jTrade : null),
        jTradeDate: jmol.price != null ? aptLiveDate(jmol.yyyymmdd) : (p0.jTradeDate || null),
        jTrades: p0.jTrades || []
      };
    });
  }
  /* 단지 페이지 → 그 평형의 실거래 내역·매물 통계를 타입에 합친다 */
  function aptLiveMerge(t, pp) {
    var tf = pp.tradeFacts || {}, ps = pp.priceSnapshot || {}, hf = pp.hogaFact || {};
    var trs = (tf.recent || []).map(function (x) {
      return { d: aptLiveDate(x.date), p: x.price, f: x.floor, a: t.a };
    }).filter(function (x) { return x.p && x.d; });
    if (trs.length) {
      t.trades = trs.slice(0, 16);
      t.trade = trs[0].p; t.tradeDate = trs[0].d; t.tradeFloor = trs[0].f;
    } else if (ps.trade && ps.trade.price != null) {
      t.trade = ps.trade.price; t.tradeDate = aptLiveDate(ps.trade.date); t.tradeFloor = ps.trade.floor;
    }
    var lst = tf.listing || {};
    if (lst.min != null) t.low = lst.min;
    if (lst.count != null) t.n = lst.count;
    if (ps.minOffer && ps.minOffer.price != null) t.low = ps.minOffer.price;
    if (t.n == null && hf.listingCount != null) t.n = hf.listingCount;
    if (t.first == null) t.first = t.low;
    return t;
  }
  /* 지도·표를 실시간 값으로 다시 그린다 */
  function aptLiveRepaint(id) {
    aptRender();
    if (MAP.map) {
      var keepSolo = MAP.focusId;
      MAP.plainKey = '';
      aptMapBuild();
      aptMapTier();
      if (MAP.card === id) aptMapCard(id);
      if (keepSolo && MAP.all[keepSolo]) { aptMapSolo(keepSolo); }
    }
    if ($('#aptAdd') && $('#aptAdd').classList.contains('open')) aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
  }
  /* 한 단지 실시간 채우기 — 1) onepage 2) 평형별 실거래 내역(병렬) */
  function aptLiveFill(id, opts) {
    opts = opts || {};
    if (APT_LIVE.busy[id]) return APT_LIVE.busy[id];
    var a = aptAll().filter(function (x) { return x.id === id; })[0];
    if (!a) return Promise.resolve(false);
    if (!a.mine) return Promise.resolve(false);   // 관심 단지는 매일 06:00 파일을 쓴다
    if (String(a.id).indexOf('mine_') === 0) return Promise.resolve(false);   // 직접 입력한 단지는 리치고 id가 없다
    a.live = 1;
    aptLiveRepaint(id);
    /* 대표 평형은 onepage와 동시에 출발 — 첫 줄이 가장 먼저 채워진다 */
    var guess = (a.types && a.types[0] && a.types[0].p) ? a.types[0].p : 0;
    var early = guess
      ? aptLivePage(id, guess).catch(function () { return null; })
      : Promise.resolve(null);
    var task = aptLiveOnepage(id).then(function (op) {
      var types = aptLiveTypes(op, a.types);
      if (!types.length) throw new Error('no-types');
      var bjd = op.bjdInfo || {}, loc = op.location || {}, ci = op.constructInfo || {};
      a.name = op.name || a.name;
      a.sd = bjd.sd || a.sd || '';
      a.gu = bjd.sgg || a.gu || '';
      a.dong = bjd.emd || a.dong || '';
      a.hh = ci.totalHouseholds || a.hh || null;
      a.score = op.score != null ? op.score : a.score;
      if (loc.y != null && loc.x != null) { a.lat = loc.y; a.lng = loc.x; }
      a.types = types;
      var rep = op.pyeongInfos && op.pyeongInfos[String(types[0].p)];
      var hs = (rep && rep.historySummaryInfoDto) || {};
      var r3 = hs.openGoodMemeMinPrice3mAgoRate;
      if (r3 != null) a.pct3m = Number(r3).toFixed(1) + '%';
      aptLiveRepaint(id);
      var byP = {};
      types.forEach(function (t) { byP[t.p] = t; });
      var jobs = [early.then(function (pp) {
        var tp = pp ? ((pp.tradeFacts || {}).pyeong || (pp.priceSnapshot || {}).pyeong) : null;
        var t = tp != null ? byP[tp] : null;
        if (t) { aptLiveMerge(t, pp); return true; }
        var g = byP[guess];            // 대표 평형 페이지가 실패했으면 그 평형만 다시 시도한다
        if (!g) return false;
        return aptLivePage(id, guess).then(function (pp2) { aptLiveMerge(g, pp2); return true; }).catch(function () { return false; });
      })];
      types.forEach(function (t) {
        if (t.p === guess) return;
        jobs.push(aptLivePage(id, t.p).then(function (pp) { aptLiveMerge(t, pp); return true; }).catch(function () { return false; }));
      });
      return Promise.all(jobs);
    }).then(function (okList) {
      var ok = okList.filter(Boolean).length;
      a.liveAt = Date.now();
      a.live = ok > 0 ? 0 : 2;
      APT_LIVE.busy[id] = null;
      aptSaveLocal();
      aptLiveRepaint(id);
      if (opts.toast) {
        toast(ok > 0 ? '⚡ ' + a.name + ' 실거래·호가 바로 반영했어요' : '⚡ ' + a.name + ' 호가·시세는 반영 · 실거래 내역은 잠시 후 다시');
      }
      return a.live === 0;
    }).catch(function () {
      a.live = -1;
      APT_LIVE.busy[id] = null;
      aptSaveLocal();
      aptLiveRepaint(id);
      if (opts.toast) toast('시세를 불러오지 못했어요 · 잠시 후 다시 시도해 주세요');
      return false;
    });
    APT_LIVE.busy[id] = task;
    return task;
  }
  /* 관심 아파트를 열 때 — 실거래 내역이 비어 있는 내가 추가한 단지를 백그라운드에서 채운다 */
  function aptLiveAudit() {
    var now = Date.now();
    if (now - APT_LIVE.auditAt < 60000) return;
    APT_LIVE.auditAt = now;
    var list = APT.mine.filter(function (a) {
      if (a.live === 1 || APT_LIVE.busy[a.id]) return false;
      if (String(a.id).indexOf('mine_') === 0) return false;   // 직접 입력한 단지(리치고 id 없음)는 제외
      if (!a.liveAt) return true;
      var has = (a.types || []).some(function (t) { return (t.trades || []).length > 0; });
      if (!has) return (now - a.liveAt) > 3600 * 1000;      // 실거래가 아예 없는 단지는 1시간에 한 번만 다시 본다
      return (now - a.liveAt) > 6 * 3600 * 1000 && a.live !== 2;   // 6시간 지나면 한 번 더
    });
    if (!list.length) return;
    var i = 0;
    function next() {
      if (i >= list.length) return;
      var a = list[i++];
      aptLiveFill(a.id).then(next, next);
    }
    next();
    setTimeout(next, 1200);      // 동시 2개까지만
  }

  /* 검색 결과·지도에서 ⭐ 관심 아파트 추가 */
  function aptFavAdd(row) {
    if (!row || !row.id) return;
    if (aptIsFav(row.id)) {
      if (APT.hidden.indexOf(row.id) < 0) { toast('이미 관심 아파트에 있어요'); return; }
      /* 숨겨 둔 관심 단지는 이 자리에서 그대로 되살린다 */
      APT.hidden = APT.hidden.filter(function (x) { return x !== row.id; });
      aptSaveLocal();
      aptRender();
      if (MAP.map) { MAP.plainKey = ''; aptMapBuild(); aptMapTier(); }
      toast('⭐ ' + row.name + ' 다시 담았어요');
      return;
    }
    APT.mine.push({
      id: row.id, name: row.name, sd: row.sd || '', gu: row.sgg || '', dong: row.emd || '',
      hh: row.hh || null, lat: row.lat, lng: row.lng, mine: true, pct3m: null,
      types: [aptFavType(row)], live: 1
    });
    APT.hidden = APT.hidden.filter(function (x) { return x !== row.id; });
    aptSaveLocal();
    aptRender();
    if ($('#aptAdd') && $('#aptAdd').classList.contains('open')) aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
    if (MAP.map) { MAP.plainKey = ''; aptMapBuild(); aptMapTier(); aptMapSolo(row.id); aptMapCard(row.id); }
    toast('⭐ ' + row.name + ' 추가 — 시세 불러오는 중…');
    aptLiveFill(row.id, { toast: true });
    /* 전국 단지 인덱스 시세 시트가 떠 있으면 '담김' 으로 바로 바꿔 준다 */
    if ($('#aptT') && $('#aptT').classList.contains('open') && APT_IDX.byId[row.id]) aptIndexInfo(APT_IDX.byId[row.id]);
  }
  /* 지도 카드·목록에서 ★ 관심 아파트 해제 (관심 단지는 숨김으로 보관 → 복원 가능) */
  function aptFavRemove(id) {
    var a = aptAll().filter(function (x) { return x.id === id; })[0];
    if (!a) return;
    if (a.mine) {
      APT.mine = APT.mine.filter(function (x) { return x.id !== id; });
      toast(a.name + ' 관심 아파트에서 지웠어요');
    } else {
      if (APT.hidden.indexOf(id) < 0) APT.hidden.push(id);
      toast(a.name + ' 관심 아파트에서 숨겼어요 · + 단지 추가에서 복원');
    }
    aptSaveLocal();
    if (MAP.map) { MAP.plainKey = ''; aptMapUnsolo(); aptMapBuild(); aptMapTier(); }
    aptRender();
    PLAIN_CARD.ctl++; PLAIN_CARD.p = null;      // 일반 단지 카드가 떠 있었다면 실시간 수신을 중단한다
    if ($('#mapCard')) { $('#mapCard').classList.remove('on'); $('#mapCard').innerHTML = ''; }
    MAP.card = null;
    if ($('#aptAdd') && $('#aptAdd').classList.contains('open')) aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
  }
  function aptMineLine(row) {
    var bits = [row.sd || '', row.sgg || row.gu || '', row.emd || row.dong || ''].filter(Boolean).join(' ');
    if (row.hh) bits += (bits ? ' · ' : '') + Number(row.hh).toLocaleString() + '세대';
    if (row.p && row.hq) bits += ' · ' + row.p + '평 ' + (row.hq / 10000).toFixed(1) + '억';
    else if (row.p) bits += ' · ' + row.p + '평';
    return bits;
  }

  /* ══ 🔍 메인 검색창 — 1글자부터 관심 + 전국 단지 실시간 (2026-12-02 사용자 요청) ═════════
     · 입력하는 즉시 관심 단지 → 전국 27,661단지(apt_search_index.json) 순으로 결과를 그린다
     · 처음 40건만 DOM에 올리고, 아래로 밀면 40건씩 이어 그린다(도중에 끊기는 일 없이 부드럽게)
     · 각 줄: 이름 누르면 실거래가 · 🗺️ 지도 · ＋ 관심 추가 */
  var APT_HIT = { q: '', list: [], shown: 0, step: 40 };
  function aptHitHas(a, s) {
    return aptNorm([a.name, a.gu, a.dong, a.sd].join(' ')).indexOf(s) >= 0;
  }
  /* 관심 단지도 전국 검색과 같은 규칙(포함·초성·줄임말)으로 걸러 낸다 */
  function aptHitMatch(a, s) {
    if (aptHitHas(a, s)) return true;
    var nm = aptNorm(a.name);
    if (aptIsJamo(s)) return aptCho(a.name).indexOf(s) === 0;
    return s.length >= 2 && s.length <= 14 && nm.length <= 24 && aptLoose(s, nm);
  }
  function aptHitMeta(o) {
    var t = (o.types && o.types[0]) || null;
    var p = o.p != null ? o.p : (t && t.p ? t.p : 0);
    var low = o.hq != null ? o.hq : (t ? t.low : null);
    var bits = [o.sd || '', o.sgg || o.gu || '', o.emd || o.dong || ''].filter(Boolean).join(' ');
    var tail = [];
    if (o.hh) tail.push(Number(o.hh).toLocaleString() + '세대');
    if (p) tail.push(p + '평');
    if (low) tail.push('최저 ' + (low / 10000).toFixed(1) + '억');
    if (tail.length) bits += (bits ? ' · ' : '') + tail.join(' · ');
    return bits;
  }
  function aptHitRowHtml(it) {
    var o = it.o;
    return '<div class="apt-hit-row">' +
      '<span class="grow" role="button" data-apt-hitopen="' + esc(o.id) + '">' +
        '<span class="nm">' + esc(o.name) + (it.fav ? '<em>관심</em>' : '') + '</span>' +
        '<span class="meta">' + esc(aptHitMeta(o)) + '</span>' +
      '</span>' +
      '<button class="map" type="button" data-apt-hitmap="' + esc(o.id) + '" aria-label="' + esc(o.name) + ' 지도 보기">🗺️</button>' +
      (it.fav ? '' : '<button class="add" type="button" data-apt-favrow="' + esc(o.id) + '" aria-label="' + esc(o.name) + ' 관심 추가">＋</button>') +
      '</div>';
  }
  function aptHitRowsHtml(list) { return list.map(aptHitRowHtml).join(''); }
  function aptRenderHits() {
    var box = $('#aptHits');
    if (!box) return;
    var q = (APT.q || '').trim();
    if (!q) {
      box.hidden = true; box.innerHTML = '';
      APT_HIT.q = ''; APT_HIT.list = []; APT_HIT.shown = 0;
      return;
    }
    var s = aptNorm(q);
    box.hidden = false;
    if (APT_HIT.q !== q) { APT_HIT.q = q; APT_HIT.shown = APT_HIT.step; }
    var favs = aptAll().filter(function (a) {
      return APT.hidden.indexOf(a.id) < 0 && aptHitMatch(a, s);
    }).sort(function (a, b) {
      var an = aptNorm(a.name).indexOf(s) === 0 ? 0 : 1, bn = aptNorm(b.name).indexOf(s) === 0 ? 0 : 1;
      return an - bn || String(a.name).localeCompare(String(b.name), 'ko');
    });
    /* 이미 관심(또는 숨김)에 있는 단지는 전국 목록에서 빼고 위 관심 줄에서만 보여 준다 */
    var mineIds = {};
    aptAll().forEach(function (a) { mineIds[a.id] = 1; });
    if (!APT_IDX.rows && !APT_IDX.err) {
      box.innerHTML = '<div class="hit-head"><b>‘' + esc(q) + '’</b><i>관심 ' + favs.length + '곳</i><span class="sp"></span>' +
        '<button type="button" id="aptHitClose" aria-label="검색 결과 닫기">닫기 ✕</button></div>' +
        '<div class="hit-empty">전국 단지 목록을 불러오는 중…</div>';
      aptIdxLoad().then(function () { aptRenderHits(); }).catch(function () { aptRenderHits(); });
      return;
    }
    var idx = APT_IDX.rows ? aptIdxRank(q) : { list: [], n: 0 };
    var rest = idx.list.filter(function (r) { return !mineIds[r.id]; });
    var list = favs.map(function (a) { return { o: a, fav: true }; })
      .concat(rest.map(function (r) { return { o: r, fav: false }; }));
    APT_HIT.list = list;
    if (!APT_HIT.shown) APT_HIT.shown = APT_HIT.step;
    var show = list.slice(0, APT_HIT.shown);
    var html = '<div class="hit-head"><b>‘' + esc(q) + '’</b><i>관심 ' + favs.length + '곳 · 전국 ' + idx.n.toLocaleString() + '곳</i>' +
      '<span class="sp"></span><button type="button" id="aptHitClose" aria-label="검색 결과 닫기">닫기 ✕</button></div>';
    if (APT_IDX.err && !list.length) {
      html += '<div class="hit-empty">전국 단지 목록을 불러오지 못했어요.<br>인터넷 연결을 확인한 뒤 다시 입력해 주세요.</div>';
    } else if (!list.length) {
      html += '<div class="hit-empty">‘' + esc(q) + '’ 로는 찾지 못했어요.<br>단지명·구·동 이름을 조금 더 적어 보세요. <b>+ 단지 추가</b>에서 직접 적어 담을 수도 있어요.</div>';
    } else {
      html += '<div class="hit-body" id="aptHitBody">' + aptHitRowsHtml(show) +
        (list.length > show.length
          ? '<button type="button" class="hit-more" id="aptHitMore">' + (list.length - show.length).toLocaleString() + '곳 더 보기</button>'
          : '') +
        '</div>';
    }
    box.innerHTML = html;
  }
  function aptHitMore() {
    var body = $('#aptHitBody');
    if (!body || APT_HIT.shown >= APT_HIT.list.length) return;
    var from = APT_HIT.shown, to = Math.min(APT_HIT.list.length, from + APT_HIT.step);
    APT_HIT.shown = to;
    var more = $('#aptHitMore');
    var add = aptHitRowsHtml(APT_HIT.list.slice(from, to));
    if (more) more.insertAdjacentHTML('beforebegin', add); else body.insertAdjacentHTML('beforeend', add);
    if (to >= APT_HIT.list.length) { if (more) more.parentNode.removeChild(more); }
    else if (more) more.textContent = (APT_HIT.list.length - to).toLocaleString() + '곳 더 보기';
  }
  function aptHitOpen(id) {
    var a = aptAll().filter(function (x) { return x.id === id; })[0];
    var t0 = a ? (a.types || [])[0] : null;
    if (a && t0) { aptOpenTrades(id, t0.p); return; }
    var r = APT_IDX.byId[id];
    if (r) aptIndexInfo(r);
  }
  function aptIndexInfo(r) {
    if (!r) return;
    var m = (r.types && r.types[0]) || null;
    var p = r.p != null ? r.p : (m ? m.p : 0);
    var low = r.hq != null ? r.hq : (m ? m.low : null);
    var trade = r.trade != null ? r.trade : (m ? m.trade : null);
    var fav = aptIsShown(r.id);
    $('#aptTTitle').textContent = r.name + ' 시세';
    $('#aptTSub').textContent = [r.sd, r.sgg, r.emd].filter(Boolean).join(' ') + ' · 전국 단지 인덱스';
    var body = '<div class="apt-t-sum">' +
      '<div><span class="lb">최저 호가</span><span class="vl">' + aptYo(low) + '</span></div>' +
      '<div><span class="lb">대표 평형</span><span class="vl">' + (p ? p + '평' : '-') + '</span></div>' +
      '<div><span class="lb">최근 실거래</span><span class="vl">' + aptYo(trade) + '</span></div>' +
      '</div>' +
      (r.hh ? '<p class="apt-t-note" style="margin-top:0">' + Number(r.hh).toLocaleString() + '세대 · 전국 27,000여 단지 인덱스 기준이에요.</p>' : '') +
      '<div class="apt-t-acts">' +
        (fav
          ? '<button type="button" disabled>★ 관심 아파트에 담김</button>'
          : '<button type="button" data-apt-favrow="' + esc(r.id) + '">⭐ 관심 아파트에 담기</button>') +
        '<button type="button" class="map" data-apt-hitmap="' + esc(r.id) + '">🗺️ 지도에서 보기</button>' +
      '</div>' +
      '<p class="apt-t-note">관심 아파트에 담으면 리치고에서 평형별 최저 호가·2위 호가·실거래 내역을 바로 불러와요.</p>';
    $('#aptTBody').innerHTML = body;
    openSheet('aptT');
  }

  /* 단지 추가 팝업 — ① 전국 검색 ② 내가 추가·숨긴 단지 */
  function aptRenderAdd(q) {
    q = (q || '').trim();
    if (!APT_IDX.rows && !APT_IDX.err) {
      aptIdxLoad().then(function () {
        if ($('#aptAdd') && $('#aptAdd').classList.contains('open')) aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
      }).catch(function () {
        if ($('#aptAdd') && $('#aptAdd').classList.contains('open')) aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
      });
    }
    var all = aptAll();
    var mineById = {};
    all.forEach(function (a) { if (a.mine) mineById[a.id] = a; });
    var html = '';

    /* ── 전국 단지 검색 ── */
    if (q) {
      var res = APT_IDX.rows ? aptIdxSearch(q, 30) : [];
      html += '<div class="apt-add-sec"><h4>전국 단지 <i>' + (APT_IDX.rows ? '전국 ' + APT_IDX.rows.length.toLocaleString() + '곳' : '') + '</i></h4>';
      if (APT_IDX.err) {
        html += '<div class="apt-empty">전국 단지 목록을 불러오지 못했어요.<br><span class="tiny">인터넷 연결을 확인하고 다시 열어 주세요.</span></div>';
      } else if (!APT_IDX.rows) {
        html += '<div class="apt-empty">전국 단지 목록을 불러오는 중…</div>';
      } else if (!res.length) {
        html += '<div class="apt-empty">‘' + esc(q) + '’ 로는 못 찾았어요.<br><span class="tiny">아래에 직접 적어 추가할 수 있어요.</span></div>';
      } else {
        html += res.map(function (r) {
          var fav = aptIsFav(r.id);
          var mine = mineById[r.id];
          return '<div class="apt-add-row found">' +
            '<span class="grow"><span class="nm">' + esc(r.name) + '</span>' +
            '<span class="gu">' + esc(aptMineLine(r)) + '</span></span>' +
            (fav
              ? '<button class="on done" data-apt-unfav="' + esc(r.id) + '">★ 추가됨</button>' +
                (mine && mine.live === 1 ? '<span class="apt-live on sm">⚡ 불러오는 중…</span>' : '')
              : '<button class="add" data-apt-favrow="' + esc(r.id) + '">＋ 추가</button>') +
            '</div>';
        }).join('');
      }
      html += '</div>';
    }

    /* ── 내가 추가한 단지 · 숨긴 단지 ── */
    var mineRows = all.filter(function (a) { return a.mine; });
    var hidRows = all.filter(function (a) { return !a.mine && APT.hidden.indexOf(a.id) >= 0; });
    if (mineRows.length || hidRows.length) {
      html += '<div class="apt-add-sec"><h4>내가 추가한 단지 <i>' + mineRows.length + '</i></h4>';
      if (!mineRows.length) html += '<div class="apt-empty small">아직 없어요. 위에서 검색해 담아 보세요.</div>';
      html += mineRows.map(function (a) {
        var manual = String(a.id).indexOf('mine_') === 0;
        return '<div class="apt-add-row"><span class="grow"><span class="nm">' + esc(a.name) + '</span>' +
          '<span class="gu">' + esc(aptMineLine(a)) + '</span></span>' +
          (manual ? '' : '<button data-apt-live="' + esc(a.id) + '"' + (a.live === 1 ? ' disabled' : '') + '>' +
            (a.live === 1 ? '불러오는 중' : '시세 ↻') + '</button>') +
          '<button data-apt-hide="' + esc(a.id) + '">삭제</button></div>';
      }).join('');
      if (hidRows.length) {
        html += '<h4 class="sub">숨긴 단지 <i>' + hidRows.length + '</i></h4>' +
          hidRows.map(function (a) {
            return '<div class="apt-add-row"><span class="grow"><span class="nm">' + esc(a.name) + '</span>' +
              '<span class="gu">' + esc(a.gu || a.sd || '') + '</span></span>' +
              '<button data-apt-restore="' + esc(a.id) + '">복원</button></div>';
          }).join('');
      }
      html += '</div>';
    } else if (!q) {
      html += '<div class="apt-empty">단지명·구·동을 검색하면 <b>전국 아파트</b>에서 바로 담을 수 있어요.<br>' +
        '<span class="tiny">예: 은마 · 래미안 · 목동5단지 · 마래푸</span></div>';
    }
    $('#aptAddList').innerHTML = html;
  }

  function aptHide(id) {
    var a = aptAll().filter(function (x) { return x.id === id; })[0];
    if (a && a.mine) {
      APT.mine = APT.mine.filter(function (x) { return x.id !== id; });
      toast('직접 추가한 단지를 지웠어요');
    } else {
      if (APT.hidden.indexOf(id) < 0) APT.hidden.push(id);
      toast((a ? a.name : '단지') + ' 숨김 · 서랍 → 관심 아파트 → + 단지 추가에서 복원');
    }
    aptSaveLocal();
    aptRender();
    if ($('#aptAdd') && $('#aptAdd').classList.contains('open')) aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
  }
  function aptRestore(id) {
    APT.hidden = APT.hidden.filter(function (x) { return x !== id; });
    aptSaveLocal();
    aptRender();
    aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
    toast('다시 표에 넣었어요');
  }

  function aptAddMine() {
    var nm = ($('#acName') || {}).value ? $('#acName').value.trim() : '';
    if (!nm) { toast('단지명을 적어 주세요'); return; }
    var gu = ($('#acGu') && $('#acGu').value || '').trim();
    var p = parseInt(($('#acPyeong') && $('#acPyeong').value) || '', 10);
    var low = parseFloat(($('#acLow') && $('#acLow').value) || '');
    var today = (function () { var d = new Date(); return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate()); })();
    var type = {
      p: isNaN(p) ? 0 : p, a: null,
      low: isNaN(low) ? null : Math.round(low * 10000),
      lowN: null, second: null, secondN: null, gapPct: null, n: null,
      trade: null, tradeDate: null, tradeFloor: null,
      sise: null, siseDate: null, jeonse: null, jr: null,
      prev: null, prevDate: null,
      first: isNaN(low) ? null : Math.round(low * 10000), firstDate: today,
      date: today, trades: [], ob: []
    };
    APT.mine.push({
      id: 'mine_' + Date.now(), name: nm, gu: gu, dong: '', sd: '',
      mine: true, pct3m: null, types: [type]
    });
    aptSaveLocal();
    ['acName', 'acGu', 'acPyeong', 'acLow'].forEach(function (k) { var el = $('#' + k); if (el) el.value = ''; });
    aptRender();
    aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : '');
    toast(nm + ' 추가했어요');
  }

  /* 이벤트 */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#drApts')) { closeSheet('drawer'); go('apts'); return; }
    var liveB = t.closest('[data-apt-live]');
    if (liveB) { aptLiveFill(liveB.getAttribute('data-apt-live'), { toast: true }); return; }
    if (t.closest('#aptAddBtn')) { aptRenderAdd($('#aptAddSearch') ? $('#aptAddSearch').value : ''); openSheet('aptAdd'); return; }
    if (t.closest('#acAdd')) { aptAddMine(); return; }
    if (t.closest('#aptHitMore')) { aptHitMore(); return; }
    if (t.closest('#aptHitClose')) { var hsi = $('#aptSearch'); if (hsi) hsi.value = ''; APT.q = ''; aptRender(); return; }
    var hmap = t.closest('[data-apt-hitmap]');
    if (hmap) {
      var hid = hmap.getAttribute('data-apt-hitmap');
      var hrow = aptAll().filter(function (x) { return x.id === hid; })[0] || APT_IDX.byId[hid];
      if (hrow) { if (aptIsShown(hid)) aptMapOpen(hid); else aptMapOpen(null, hrow); }
      return;
    }
    var hopen = t.closest('[data-apt-hitopen]');
    if (hopen) { aptHitOpen(hopen.getAttribute('data-apt-hitopen')); return; }
    var favB = t.closest('[data-apt-fav]');
    if (favB) {
      var fid = favB.getAttribute('data-apt-fav');
      aptFavAdd(PLAIN.byId[fid] || APT_IDX.byId[fid] || null);
      return;
    }
    var unfB = t.closest('[data-apt-unfav]');
    if (unfB) { aptFavRemove(unfB.getAttribute('data-apt-unfav')); return; }
    var rowB = t.closest('[data-apt-favrow]');
    if (rowB) { aptFavAdd(APT_IDX.byId[rowB.getAttribute('data-apt-favrow')]); return; }
    var hideB = t.closest('[data-apt-hide]');
    if (hideB) { aptHide(hideB.getAttribute('data-apt-hide')); return; }
    var resB = t.closest('[data-apt-restore]');
    if (resB) { aptRestore(resB.getAttribute('data-apt-restore')); return; }
    var guB = t.closest('[data-apt-gu]');
    if (guB) { APT.gu = guB.getAttribute('data-apt-gu') || ''; aptRender(); return; }
    if (t.closest('#aptDealMore')) {
      APT.dealOnly = !APT.dealOnly; aptRender();
      if (APT.dealOnly) { var tb = $('.apt-tablehead'); if (tb) tb.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      return;
    }
    var tradeB = t.closest('[data-apt-trade]');
    if (tradeB) { aptOpenTrades(tradeB.getAttribute('data-apt-trade'), tradeB.getAttribute('data-apt-p')); return; }
    var openB = t.closest('[data-apt-open]');
    if (openB) { aptOpenTrades(openB.getAttribute('data-apt-open'), openB.getAttribute('data-apt-p')); return; }
  });
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.id) return;
    if (t.id === 'aptSearch') { APT.q = t.value || ''; aptRender(); }
    if (t.id === 'aptAddSearch') aptRenderAdd(t.value || '');
  });
  /* 검색 결과 — 아래로 밀면 40건씩 이어서 그린다 */
  (function () {
    var box = $('#aptHits');
    if (!box) return;
    box.addEventListener('scroll', function (e) {
      var body = e.target;
      if (!body || body.id !== 'aptHitBody') return;
      if (body.scrollTop + body.clientHeight < body.scrollHeight - 70) return;
      aptHitMore();
    }, true);
  })();

  /* ══ 🗺️ 관심 아파트 지도 — 리치고·카카오 스타일 (2026-12-02 사용자 요청 #25705·#25731·#25746)
     · 바탕: OpenFreeMap 벡터 타일 + 자체 밝은 스타일(data/geo/basemap.json)
       → 건물·상가·골목 라벨을 모두 꺼서 아이보리 바탕 · 흰 도로 · 파스텔 하천/녹지만 남긴다
     · 지하철: 노선색 선 + 흰 원·역명 (data/geo/subway_lines.json · subway_stations.json)
     · 학교: 파란 학사모 아이콘 + 학교명 (data/geo/schools.json)
     · 관심 단지: 흰 말풍선 카드(평형 헤더 · 호가 · 실거래가) / 일반 단지: 작은 점 + 이름
     · 줌 단계: 전국·시도 버블 → 구·시 버블 → 단지 핀 */
  var MAP_LIB = 'https://cdn.jsdelivr.net/npm/';
  var MAP_CSS = [MAP_LIB + 'maplibre-gl@4.7.1/dist/maplibre-gl.css'];
  var MAP_STYLE_URL = 'data/geo/basemap.json';
  var MAP_GEO_DIR = 'data/geo/';
  var KR_BOUNDS = [[33.0, 124.4], [38.65, 131.95]];

  /* ⚙️ 관심 아파트 설정 (2026-12-01 사용자 요청) — 이 기기 localStorage */
  var APT_PREF_KEY = 'pickleOffice.aptPrefs.v1';
  var APT_PREF = { trade: 'meme', plain: true, favFirst: true, level: 'apt' };
  (function () {
    try {
      var o = JSON.parse(localStorage.getItem(APT_PREF_KEY) || '{}');
      if (o && typeof o === 'object') {
        if (o.trade === 'jeonse' || o.trade === 'meme') APT_PREF.trade = o.trade;
        if (typeof o.plain === 'boolean') APT_PREF.plain = o.plain;
        if (typeof o.favFirst === 'boolean') APT_PREF.favFirst = o.favFirst;
        if (o.level === 'gu' || o.level === 'apt') APT_PREF.level = o.level;
      }
    } catch (e) {}
  })();
  function aptPrefSave() {
    try { localStorage.setItem(APT_PREF_KEY, JSON.stringify(APT_PREF)); } catch (e) {}
  }
  function aptSetRender() {
    var s1 = $('#asetTrade'), s2 = $('#asetLevel');
    if (s1) $$('#asetTrade button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-aset-trade') === APT_PREF.trade); });
    if (s2) $$('#asetLevel button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-aset-level') === APT_PREF.level); });
    var p1 = $('#asetPlain'); if (p1) p1.classList.toggle('on', !!APT_PREF.plain);
    var p2 = $('#asetFav'); if (p2) p2.classList.toggle('on', !!APT_PREF.favFirst);
  }

  var MAP = {
    map: null, loading: null, ready: false, styleReady: false, readyCbs: [],
    all: {}, solo: null, focusId: null, card: null, mode: '',
    bubbles: null, plain: null, pinTimer: null, hintN: 0,
    trade: APT_PREF.trade
  };
  var MAP_TITLE = { meme: '', jeonse: '전세' };

  /* ── 라이브러리 지연 로드 (처음 지도를 열 때만 CDN에서 받는다) ── */
  function mapAddCss(href) {
    if (document.querySelector('link[data-mapsheet="1"][data-href="' + href + '"]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = href;
    l.setAttribute('data-mapsheet', '1'); l.setAttribute('data-href', href);
    document.head.appendChild(l);
  }
  function mapAddJs(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.async = true;
      var done = false;
      var to = setTimeout(function () { if (!done) { done = true; rej(new Error('timeout')); } }, 15000);
      s.onload = function () { if (!done) { done = true; clearTimeout(to); res(); } };
      s.onerror = function () { if (!done) { done = true; rej(new Error('load')); } };
      document.head.appendChild(s);
    });
  }
  function mapLoadLibs() {
    if (MAP.ready) return Promise.resolve();
    if (MAP.loading) return MAP.loading;
    MAP_CSS.forEach(mapAddCss);
    MAP.loading = mapAddJs(MAP_LIB + 'maplibre-gl@4.7.1/dist/maplibre-gl.js')
      .then(function () { MAP.ready = true; MAP.loading = null; })
      .catch(function (e) { MAP.loading = null; throw e; });
    return MAP.loading;
  }
  /* 단지 데이터가 준비될 때까지 기다린다(이미 받아 뒀으면 바로) */
  function aptWhenReady() {
    return new Promise(function (res, rej) {
      if (APT.loaded) return res();
      if (!APT.readyCbs) APT.readyCbs = [];
      APT.readyCbs.push(function (ok) { ok ? res() : rej(new Error('data')); });
      aptEnsure();
    });
  }

  /* ── 핀에 쓸 값 고르기 ── */
  function aptRep(a) {                       // 대표 평형 = 관심 평형 → 세대수 최다(types[0]) 중 호가 있는 것
    var ts = (a.types || []);
    if (APT_PREF.favFirst) {
      var fav = ts.filter(function (t) { return t.isFavPyeong; });
      if (fav.length) return fav[0];
    }
    var wl = ts.filter(function (t) { return t.low != null; });
    return wl[0] || ts[0] || null;
  }
  function aptLatestTrade(a) {
    var best = null;
    (a.types || []).forEach(function (t) {
      if (t.trade == null) return;
      if (!best || String(t.tradeDate || '') > String(best.tradeDate || '')) best = t;
    });
    return best;
  }
  function aptIsDeal(a) {
    return (a.types || []).some(function (t) { return t.gapPct != null && t.gapPct >= 5; });
  }
  function aptPinYo(v) {                     // 리치고식 표기: 13억 / 11.1억
    if (v == null) return '-';
    var eok = v / 10000;
    return (Math.abs(eok - Math.round(eok)) < 0.05 ? String(Math.round(eok)) : eok.toFixed(1)) + '억';
  }
  function aptHasGeo(a) { return !!(a && a.lat && a.lng); }
  function aptPctOf(a) {
    if (a.pct3m != null) return aptPctNum(a.pct3m);
    return null;
  }

  /* 거래유형(매매/전월세)에 따라 핀·카드에 쓸 값 고르기 */
  function aptTradeVals(t) {
    if (!t) return { low: null, trade: null, date: null };
    if (MAP.trade === 'jeonse') {
      var jl = t.jLow != null ? t.jLow : (t.jeonse != null ? t.jeonse : null);
      return { low: jl, trade: (t.jTrade != null ? t.jTrade : null), date: t.jTradeDate || null };
    }
    return { low: t.low, trade: t.trade, date: t.tradeDate };
  }
  function aptRepTrade(a, rep) {
    if (MAP.trade !== 'jeonse') return (rep && rep.trade != null) ? rep : aptLatestTrade(a);
    if (rep && rep.jTrade != null) return rep;
    var best = null;
    (a.types || []).forEach(function (t) {
      if (t.jTrade == null) return;
      if (!best || String(t.jTradeDate || '') > String(best.jTradeDate || '')) best = t;
    });
    return best;
  }

  /* ── 리치고식 말풍선 카드 (평형 헤더 · 호가 · 실거래가) ── */
  function aptPinHtml(a) {
    var rep = aptRep(a);
    var tr = aptRepTrade(a, rep);
    var v = aptTradeVals(rep || tr || null);
    var low = v.low;
    var jm = MAP.trade === 'jeonse';
    var pyeong = rep ? rep.p : (tr ? (tr.p || tr.pyeong) : '');
    if (low == null) {
      var l = (a.types || []).filter(function (t) { return aptTradeVals(t).low != null; })[0];
      if (l) { low = aptTradeVals(l).low; if (!pyeong) pyeong = l.p; }
    }
    var tv = tr ? aptTradeVals(tr).trade : null;
    var wait = a.live === 1;
    var hh = a.hh ? Number(a.hh).toLocaleString() + '세대' : '';
    /* 2026-12-02 요청 #26143 — 세대수는 위쪽 이름 배지의 둘째 줄로(일반 단지 라벨처럼), 카드 헤더는 평형 한 줄만 */
    return '<div class="rl-name"><span class="rl-nm">' + (a.home ? '★ ' : '') + esc(a.name) + '</span>' +
        (hh ? '<span class="rl-hh">' + hh + '</span>' : '') + '</div>' +
      '<div class="rl-card">' +
        '<div class="rl-top"><span class="rl-p">' + (jm ? '전세 ' : '') + (pyeong ? pyeong + '평' : '평형') + '</span></div>' +
        '<div class="rl-row hq"><em>호가</em><b>' + (low != null ? aptPinYo(low) : (wait ? '…' : '-')) + '</b></div>' +
        '<div class="rl-row tr"><em>실</em><b>' + (tv != null ? aptPinYo(tv) : (wait ? '…' : '-')) + '</b></div>' +
      '</div><i class="rl-tail"></i>';
  }
  function aptPinEl(a, focus) {
    var d = document.createElement('div');
    d.className = 'rl-mk' + (a.home ? ' home' : '') + (focus ? ' focus' : '');
    /* 지도 확대에 맞춰 핀 전체를 키우기 위한 안쪽 래퍼(#26174)
       · Marker가 .rl-mk의 transform을 직접 쓰므로(위치 이동) 배율은 안쪽에서만 준다 */
    var w = document.createElement('div');
    w.className = 'rl-in';
    w.innerHTML = aptPinHtml(a);
    d.appendChild(w);
    return d;
  }

  /* ── 줌–글씨 연동 배율 (2026-12-02 요청 #26174) ─────────────────
     노안으로 작은 글씨가 안 보인다는 요청 → 확대할수록 핀이 시원하게 커진다
       14.5 이하 1.00 · 15.5 1.15 · 16.5 이상 1.32 (그 사이는 부드럽게 보간) */
  function aptMapPinScaleAt(z) {
    if (z == null) z = MAP.map ? MAP.map.getZoom() : 0;
    if (z <= 14.5) return 1;
    if (z >= 16.5) return 1.32;
    if (z <= 15.5) return 1 + (z - 14.5) * 0.15;
    return 1.15 + (z - 15.5) * 0.17;
  }
  function aptMapPinScale() {
    var el = $('#aptMapEl');
    if (!el) return;
    var s = aptMapPinScaleAt();
    el.style.setProperty('--mk-s', s.toFixed(3));
  }

  /* ── 학교 아이콘 (파란 원 + 흰 학사모) ── */
  function mapSchoolImage() {
    var S = 64, c = document.createElement('canvas');
    c.width = S; c.height = S;
    var g = c.getContext('2d');
    g.clearRect(0, 0, S, S);
    g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 1, 0, Math.PI * 2);
    g.fillStyle = '#3D7CD6'; g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.55)'; g.stroke();
    /* 학사모 */
    g.fillStyle = '#FFFFFF';
    g.beginPath();
    g.moveTo(32, 17); g.lineTo(51, 26); g.lineTo(32, 35); g.lineTo(13, 26);
    g.closePath(); g.fill();
    g.beginPath();
    g.moveTo(23, 30.5); g.lineTo(41, 30.5);
    g.lineTo(41, 38.5); g.quadraticCurveTo(32, 45, 23, 38.5);
    g.closePath(); g.fill();
    g.strokeStyle = '#FFFFFF'; g.lineWidth = 2.6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(51, 26.5); g.lineTo(51, 37); g.stroke();
    g.beginPath(); g.arc(51, 39.5, 2.6, 0, Math.PI * 2); g.fillStyle = '#FFFFFF'; g.fill();
    return g.getImageData(0, 0, S, S);
  }

  /* 일반 아파트 — 카카오맵 스타일의 작은 원형 주택 아이콘 (부드러운 골드·브라운 원 + 흰 집) */
  function mapAptHomeImage() {
    var S = 64, c = document.createElement('canvas');
    c.width = S; c.height = S;
    var g = c.getContext('2d');
    g.clearRect(0, 0, S, S);
    g.beginPath(); g.arc(32, 32, 29.5, 0, Math.PI * 2);
    g.fillStyle = '#B08C63'; g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.75)'; g.stroke();
    /* 집 — 지붕 + 몸체 */
    g.fillStyle = '#FFFFFF';
    g.beginPath();
    g.moveTo(32, 17.5); g.lineTo(48.5, 32.5); g.lineTo(45.4, 36.2);
    g.lineTo(32, 24.6); g.lineTo(18.6, 36.2); g.lineTo(15.5, 32.5);
    g.closePath(); g.fill();
    g.beginPath();
    g.moveTo(20.5, 33.5); g.lineTo(43.5, 33.5); g.lineTo(43.5, 46.5);
    g.lineTo(37.6, 46.5); g.lineTo(37.6, 39.4); g.lineTo(26.4, 39.4);
    g.lineTo(26.4, 46.5); g.lineTo(20.5, 46.5);
    g.closePath(); g.fill();
    return g.getImageData(0, 0, S, S);
  }

  /* ── 지도 초기화 (한 번만) ── */
  function aptMapInit() {
    if (MAP.map) return true;
    if (!window.maplibregl) return false;
    var el = $('#aptMapEl');
    if (!el) return false;
    var map = new maplibregl.Map({
      container: el,
      style: MAP_STYLE_URL,
      center: [126.98, 37.55],
      zoom: 10,
      minZoom: 5, maxZoom: 18,
      attributionControl: false,
      dragRotate: false, pitchWithRotate: false, touchPitch: false,
      fadeDuration: 0,
      maxPitch: 0,
      renderWorldCopies: false
    });
    MAP.map = map;
    try {
      map.addControl(new maplibregl.AttributionControl({
        compact: true, customAttribution: '지도 © OpenFreeMap · OpenStreetMap | 단지·호가·실거래 리치고'
      }));
    } catch (e) {}
    try { map.touchZoomRotate.disableRotation(); } catch (e) {}
    map.on('load', function () {
      try { mapSetupLayers(map); } catch (e) {}
      MAP.styleReady = true;
      (MAP.readyCbs || []).forEach(function (f) { try { f(); } catch (e) {} });
      MAP.readyCbs = [];
    });
    map.on('zoom', aptMapPinScale);
    map.on('moveend', aptMapTierSoon);
    map.on('zoomend', aptMapTierSoon);
    map.on('click', aptMapClick);
    return true;
  }
  function mapWhenStyle() {
    return new Promise(function (res) {
      if (MAP.styleReady) return res();
      MAP.readyCbs.push(res);
    });
  }

  /* ══ 🛣️ 교통 거점 (2026-12-02 사용자 요청 #26459 · #26637)
     · 철도(기찻길): 바탕선 위 흰 대시선 = 레일 모양 (data/geo/railways.json)
     · 고속도로: 은은한 주황 실선 + 이름 (data/geo/highways.json · highway_labels.json)
     · IC/JC : 주황 점(IC=채움, JC=테두리) + 이름 (data/geo/ic.json)
     · 고속·시외버스터미널: 청록 버스 아이콘 + 이름 (terminals.json)
     · 기차역: 남회색 기차 아이콘 + 역명('충주역'처럼 ~역), KTX역은 빨간 KTX 배지 (rail.json) */
  function mapBusImage() {
    var S = 64, c = document.createElement('canvas');
    c.width = S; c.height = S;
    var g = c.getContext('2d');
    g.beginPath(); g.arc(32, 32, 29.5, 0, Math.PI * 2);
    g.fillStyle = '#2F8F7E'; g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.8)'; g.stroke();
    /* 버스 앞면 */
    g.fillStyle = '#FFFFFF';
    g.beginPath();
    g.moveTo(20, 19); g.lineTo(44, 19); g.quadraticCurveTo(47, 19, 47, 22); g.lineTo(47, 40);
    g.lineTo(17, 40); g.lineTo(17, 22); g.quadraticCurveTo(17, 19, 20, 19);
    g.closePath(); g.fill();
    g.fillStyle = '#2F8F7E';
    g.fillRect(21, 23, 22, 9);            /* 앞유리 */
    g.fillStyle = '#FFFFFF';
    g.beginPath(); g.arc(23.5, 42.5, 3.4, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(40.5, 42.5, 3.4, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#2F8F7E';
    g.beginPath(); g.arc(23.5, 42.5, 1.3, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(40.5, 42.5, 1.3, 0, Math.PI * 2); g.fill();
    return g.getImageData(0, 0, S, S);
  }
  function mapTrainImage() {
    var S = 64, c = document.createElement('canvas');
    c.width = S; c.height = S;
    var g = c.getContext('2d');
    g.beginPath(); g.arc(32, 32, 29.5, 0, Math.PI * 2);
    g.fillStyle = '#3B4A63'; g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.8)'; g.stroke();
    g.fillStyle = '#FFFFFF';
    g.beginPath();
    g.moveTo(25, 15.5); g.lineTo(39, 15.5); g.quadraticCurveTo(44, 15.5, 44, 21); g.lineTo(44, 37);
    g.quadraticCurveTo(44, 41, 40, 41); g.lineTo(24, 41); g.quadraticCurveTo(20, 41, 20, 37);
    g.lineTo(20, 21); g.quadraticCurveTo(20, 15.5, 25, 15.5);
    g.closePath(); g.fill();
    g.fillStyle = '#3B4A63';
    g.fillRect(24, 20, 16, 9);            /* 창 */
    g.fillStyle = '#FFFFFF';
    g.fillRect(29, 32, 6, 9);             /* 문 */
    g.strokeStyle = '#FFFFFF'; g.lineWidth = 2.6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(22, 45); g.lineTo(26, 41.5); g.stroke();
    g.beginPath(); g.moveTo(42, 45); g.lineTo(38, 41.5); g.stroke();
    return g.getImageData(0, 0, S, S);
  }
  function mapBadgeImage(txt, bg) {
    var W = 84, H = 40, c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d');
    function rr(x, y, w, h, r) {
      g.beginPath();
      g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
      g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
      g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
    }
    rr(2, 2, W - 4, H - 4, 9);
    g.fillStyle = bg; g.fill();
    g.lineWidth = 3; g.strokeStyle = '#FFFFFF'; g.stroke();
    g.fillStyle = '#FFFFFF';
    g.font = '800 23px system-ui, -apple-system, "Noto Sans KR", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(txt, W / 2, H / 2 + 1);
    return g.getImageData(0, 0, W, H);
  }

  function mapSetupTransit(map) {
    try { map.addImage('tx-bus', mapBusImage(), { pixelRatio: 2 }); } catch (e) {}
    try { map.addImage('tx-train', mapTrainImage(), { pixelRatio: 2 }); } catch (e) {}
    try { map.addImage('tx-ktx', mapBadgeImage('KTX', '#C0392B'), { pixelRatio: 2 }); } catch (e) {}
    try { map.addImage('tx-srt', mapBadgeImage('SRT', '#1F4E8C'), { pixelRatio: 2 }); } catch (e) {}

    map.addSource('hw', { type: 'geojson', data: MAP_GEO_DIR + 'highways.json' });
    map.addSource('hw-name', { type: 'geojson', data: MAP_GEO_DIR + 'highway_labels.json' });
    map.addSource('ic', { type: 'geojson', data: MAP_GEO_DIR + 'ic.json' });
    map.addSource('term', { type: 'geojson', data: MAP_GEO_DIR + 'terminals.json' });
    map.addSource('rail', { type: 'geojson', data: MAP_GEO_DIR + 'rail.json' });
    map.addSource('rwy', { type: 'geojson', data: MAP_GEO_DIR + 'railways.json' });

    /* 철도(기찻길) — 바깥 바탕선(고속선 남청색 · 일반선 회색) 위에 흰 대시선을 겹쳐
       침목이 있는 기차 레일처럼 보이게 한다. 도로보다 아래에 깔아 교차부가 자연스럽게. */
    function rwyLayers(hs, minz) {
      var f = ['==', ['get', 'h'], hs];
      map.addLayer({
        id: 'rwy-bed' + (hs ? '-hs' : ''), type: 'line', source: 'rwy', minzoom: minz, filter: f,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': hs ? '#5477A8' : '#7E8794',
          'line-opacity': hs ? 0.95 : 0.88,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6.2, 1.6, 9, 2.1, 12, 3.2, 15, 4.6, 17, 6.0]
        }
      });
      map.addLayer({
        id: 'rwy-dash' + (hs ? '-hs' : ''), type: 'line', source: 'rwy', minzoom: minz, filter: f,
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': '#FFFFFF',
          'line-opacity': hs ? 0.95 : 0.9,
          'line-dasharray': [1, 2],
          'line-width': ['interpolate', ['linear'], ['zoom'], 6.2, 0.7, 9, 0.95, 12, 1.5, 15, 2.1, 17, 2.8]
        }
      });
    }
    rwyLayers(1, 6.2);   /* KTX·SRT 고속선은 전국 뷰부터 */
    rwyLayers(0, 8.8);   /* 일반 철도는 광역 뷰부터 */

    /* 고속도로 — 흰 테두리 위 은은한 주황(수도권순환 등 중복선이 겹쳐도 지저분하지 않게) */
    map.addLayer({
      id: 'hw-casing', type: 'line', source: 'hw', minzoom: 6.2,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF', 'line-opacity': 0.85,
        'line-width': ['interpolate', ['linear'], ['zoom'], 6.2, 1.8, 10, 3.0, 13, 5.2, 16, 8.0]
      }
    });
    map.addLayer({
      id: 'hw-line', type: 'line', source: 'hw', minzoom: 6.2,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#EFAF5E', 'line-opacity': 0.92,
        'line-width': ['interpolate', ['linear'], ['zoom'], 6.2, 1.0, 10, 1.9, 13, 3.4, 16, 5.4]
      }
    });
    /* 고속도로 이름 — 긴 노선 중간에 한두 개씩만 */
    map.addLayer({
      id: 'hw-name', type: 'symbol', source: 'hw-name', minzoom: 6.5,
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 6.5, 8.4, 9, 10, 11, 11, 14, 12.4],
        'text-max-width': 7, 'text-padding': 4, 'symbol-sort-key': 9
      },
      paint: { 'text-color': '#B07526', 'text-halo-color': '#FBF8F2', 'text-halo-width': 2.6 }
    });
    /* 확대했을 때는 고속도로 이름을 선을 따라 붙인다(멀리서는 위의 점 라벨이 담당) */
    map.addLayer({
      id: 'hw-name-line', type: 'symbol', source: 'hw', minzoom: 11.2,
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11.2, 10, 14, 11.4, 17, 12.6],
        'symbol-placement': 'line', 'symbol-spacing': 340,
        'text-rotation-alignment': 'map', 'text-pitch-alignment': 'map',
        'text-max-angle': 32, 'text-padding': 12, 'text-keep-upright': true
      },
      paint: { 'text-color': '#B07526', 'text-halo-color': '#FBF8F2', 'text-halo-width': 2.4 }
    });
    /* IC / JC — IC는 주황 채움, JC는 흰 바탕 + 주황 테두리 */
    function icLayers(majorOnly, minz) {
      var f = majorOnly ? ['==', ['get', 'm'], 1] : null;
      var dot = {
        id: 'ic-dot' + (majorOnly ? '-mj' : ''), type: 'circle', source: 'ic', minzoom: minz,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 3.0, 14, 4.1, 17, 5.4],
          'circle-color': ['case', ['==', ['get', 't'], 'JC'], '#FFFFFF', '#CE7F2E'],
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1.5, 16, 2.0],
          'circle-stroke-color': ['case', ['==', ['get', 't'], 'JC'], '#CE7F2E', '#FFFFFF']
        }
      };
      if (f) dot.filter = f;
      map.addLayer(dot);
      var lb = {
        id: 'ic-name' + (majorOnly ? '-mj' : ''), type: 'symbol', source: 'ic', minzoom: majorOnly ? minz : 12.6,
        layout: {
          'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 11, 9.6, 14, 11, 17, 12.6],
          'text-offset': [0, 0.95], 'text-anchor': 'top', 'text-max-width': 6, 'text-padding': 3,
          'symbol-sort-key': ['case', ['==', ['get', 'm'], 1], 0, 5]
        },
        paint: { 'text-color': '#9A6420', 'text-halo-color': '#FBF8F2', 'text-halo-width': 2.4 }
      };
      if (f) lb.filter = f;
      map.addLayer(lb);
    }
    icLayers(true, 10.4);
    icLayers(false, 12.0);

    /* 버스터미널 — 청록 버스 아이콘 + 이름 (기차역과 균형이 맞게 함께 키움) */
    map.addLayer({
      id: 'term-ico-mj', type: 'symbol', source: 'term', minzoom: 9.6, filter: ['==', ['get', 'm'], 1],
      layout: {
        'icon-image': 'tx-bus', 'icon-anchor': 'center',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 9.6, 0.46, 13, 0.58, 17, 0.76],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 1
      }
    });
    map.addLayer({
      id: 'term-name-mj', type: 'symbol', source: 'term', minzoom: 9.6, filter: ['==', ['get', 'm'], 1],
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 9.6, 10.4, 13, 12.2, 17, 13.6],
        'text-offset': [0, 1.0], 'text-anchor': 'top', 'text-max-width': 6, 'text-padding': 3
      },
      paint: { 'text-color': '#20705F', 'text-halo-color': '#FBF8F2', 'text-halo-width': 2.6 }
    });
    map.addLayer({
      id: 'term-ico', type: 'symbol', source: 'term', minzoom: 12.4, filter: ['!=', ['get', 'm'], 1],
      layout: {
        'icon-image': 'tx-bus', 'icon-anchor': 'center',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 12.4, 0.39, 17, 0.64],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 1
      }
    });
    map.addLayer({
      id: 'term-name', type: 'symbol', source: 'term', minzoom: 12.4, filter: ['!=', ['get', 'm'], 1],
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12.4, 10, 16, 11.4, 18, 12.6],
        'text-offset': [0, 1.0], 'text-anchor': 'top', 'text-max-width': 6, 'text-padding': 3
      },
      paint: { 'text-color': '#20705F', 'text-halo-color': '#FBF8F2', 'text-halo-width': 2.4 }
    });

    /* 기차역 — 남회색 기차 아이콘 + 역명, KTX역은 빨간 KTX 배지
       (노안 가독성: 아이콘은 기존의 약 1.4배, 역명은 2~4px 크게) */
    map.addLayer({
      id: 'rail-ico-mj', type: 'symbol', source: 'rail', minzoom: 9.2, filter: ['==', ['get', 'm'], 1],
      layout: {
        'icon-image': 'tx-train', 'icon-anchor': 'center',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 9.2, 0.56, 13, 0.70, 17, 0.92],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 1
      }
    });
    /* 전국·광역 뷰(줌 7~9.2)에서는 KTX 배지만 작게 — 지방에서 KTX가 어디 있는지 한눈에 */
    map.addLayer({
      id: 'rail-ktx-lo', type: 'symbol', source: 'rail', minzoom: 6.8, maxzoom: 9.2,
      filter: ['==', ['get', 'k'], 1],
      layout: {
        'icon-image': 'tx-ktx', 'icon-anchor': 'center',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 6.8, 0.40, 9.2, 0.54],
        'icon-allow-overlap': false, 'icon-padding': 3
      }
    });
    map.addLayer({
      id: 'rail-ktx', type: 'symbol', source: 'rail', minzoom: 9.2, filter: ['==', ['get', 'k'], 1],
      layout: {
        'icon-image': 'tx-ktx', 'icon-anchor': 'bottom-left', 'icon-offset': [11, -12],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 9.2, 0.46, 13, 0.57, 17, 0.70],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 1
      }
    });
    /* SRT만 서는 역(수서·동탄·평택지제)은 파란 SRT 배지 */
    map.addLayer({
      id: 'rail-srt', type: 'symbol', source: 'rail', minzoom: 9.2,
      filter: ['all', ['==', ['get', 's'], 1], ['!=', ['get', 'k'], 1]],
      layout: {
        'icon-image': 'tx-srt', 'icon-anchor': 'bottom-left', 'icon-offset': [11, -12],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 9.2, 0.46, 13, 0.57, 17, 0.70],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 1
      }
    });
    map.addLayer({
      id: 'rail-name-mj', type: 'symbol', source: 'rail', minzoom: 9.2, filter: ['==', ['get', 'm'], 1],
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 9.2, 10.2, 13, 14.0, 17, 16.2],
        'text-offset': [0, 1.0], 'text-anchor': 'top', 'text-max-width': 6, 'text-padding': 3
      },
      paint: { 'text-color': '#2B3A52', 'text-halo-color': '#FBF8F2', 'text-halo-width': 3.0 }
    });
    map.addLayer({
      id: 'rail-ico', type: 'symbol', source: 'rail', minzoom: 12.6, filter: ['!=', ['get', 'm'], 1],
      layout: {
        'icon-image': 'tx-train', 'icon-anchor': 'center',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 12.6, 0.46, 17, 0.76],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 1
      }
    });
    map.addLayer({
      id: 'rail-name', type: 'symbol', source: 'rail', minzoom: 12.6, filter: ['!=', ['get', 'm'], 1],
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12.6, 12.0, 16, 13.8, 18, 15.2],
        'text-offset': [0, 1.0], 'text-anchor': 'top', 'text-max-width': 6, 'text-padding': 3
      },
      paint: { 'text-color': '#2B3A52', 'text-halo-color': '#FBF8F2', 'text-halo-width': 3.0 }
    });
  }

  function mapSetupLayers(map) {
    try { mapSetupTransit(map); } catch (e) {}
    try { map.addImage('sch-cap', mapSchoolImage(), { pixelRatio: 2 }); } catch (e) {}
    try { map.addImage('apt-home', mapAptHomeImage(), { pixelRatio: 2 }); } catch (e) {}
    map.addSource('sw-lines', { type: 'geojson', data: MAP_GEO_DIR + 'subway_lines.json' });
    map.addSource('sw-st', { type: 'geojson', data: MAP_GEO_DIR + 'subway_stations.json' });
    map.addSource('schools', { type: 'geojson', data: MAP_GEO_DIR + 'schools.json' });
    map.addSource('plain', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

    /* 지하철 노선 — 흰 테두리 + 노선색 */
    map.addLayer({
      id: 'sw-casing', type: 'line', source: 'sw-lines', minzoom: 12.2,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF', 'line-opacity': 0.92,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11.2, 2.6, 14, 5.4, 17, 8.4]
      }
    });
    map.addLayer({
      id: 'sw-line', type: 'line', source: 'sw-lines', minzoom: 12.2,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 11.2, 1.4, 14, 3.4, 17, 5.6]
      }
    });
    /* 역 — 흰 원 + 노선색 테두리 */
    map.addLayer({
      id: 'sw-dot', type: 'circle', source: 'sw-st', minzoom: 13.0,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.4, 2.6, 15, 4.0, 18, 6.0],
        'circle-color': '#FFFFFF',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12.4, 1.6, 15, 2.6, 18, 3.2],
        'circle-stroke-color': ['get', 'c']
      }
    });
    map.addLayer({
      id: 'sw-name', type: 'symbol', source: 'sw-st', minzoom: 13.6,
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 13.4, 10.5, 16, 13.4, 17, 14.4, 18, 15.4],
        'text-offset': [0, 0.75], 'text-anchor': 'top',
        'text-max-width': 5, 'text-padding': 3
      },
      paint: { 'text-color': '#2B3546', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2.4 }
    });
    /* 학교 — 파란 학사모 + 학교명 */
    map.addLayer({
      id: 'sch-ico', type: 'symbol', source: 'schools', minzoom: 14.0,
      layout: {
        'icon-image': 'sch-cap', 'icon-anchor': 'bottom', 'icon-offset': [0, -1],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 13.6, 0.44, 16, 0.60, 17, 0.66, 18, 0.72],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 2
      }
    });
    map.addLayer({
      id: 'sch-name', type: 'symbol', source: 'schools', minzoom: 14.0,
      layout: {
        'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 13.6, 9.5, 16, 11.6, 17, 12.6, 18, 13.4],
        'text-offset': [0, 0.15], 'text-anchor': 'top', 'text-max-width': 7, 'text-padding': 3,
        'text-allow-overlap': false
      },
      paint: { 'text-color': '#2E63B8', 'text-halo-color': '#FBF8F2', 'text-halo-width': 2.2 }
    });
    /* 일반 아파트 — 작은 원형 주택 아이콘(카카오맵 스타일) + 이름·세대수
       · 2026-12-02 사용자 요청 #25989: 남색 점 대신 작은 주택 아이콘, 이름 아래에 단지 규모(세대수) */
    map.addLayer({
      id: 'plain-icon', type: 'symbol', source: 'plain', minzoom: 12.6,
      layout: {
        'icon-image': 'apt-home',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 12.6, 0.30, 15, 0.46, 16.5, 0.56, 18, 0.64],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 1
      }
    });
    /* 손가락용 투명 히트박스 — 아이콘이 작아 그대로는 잘 안 눌린다(보이지 않게 넓게 받는다) */
    map.addLayer({
      id: 'plain-hit', type: 'circle', source: 'plain', minzoom: 12.6,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.6, 8, 16, 11, 18, 13],
        'circle-color': '#000000', 'circle-opacity': 0
      }
    });
    /* 이름 아래 줄에 세대수 — format 표현식으로 한 라벨 안에서 두 번째 줄을 작고 연하게 */
    var plainLabel = ['format',
      ['get', 'name'], { 'font-scale': 1 },
      ['case', ['>', ['coalesce', ['get', 'hh'], 0], 0], ['concat', '\n', ['get', 'hhs']], ''],
      { 'font-scale': 0.82, 'text-color': '#8C8375' }
    ];
    map.addLayer({
      id: 'plain-name', type: 'symbol', source: 'plain', minzoom: 14.6, maxzoom: 15.5,
      layout: {
        'text-field': plainLabel, 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 14.6, 10.5, 15.5, 12.5],
        'text-offset': [0, 0.8], 'text-anchor': 'top', 'text-max-width': 8, 'text-padding': 4,
        'text-line-height': 1.05
      },
      paint: { 'text-color': '#556072', 'text-halo-color': '#FBF8F2', 'text-halo-width': 1.9 }
    });
    /* 단지를 확대해서 보는 눈금(15.5+) — 겹침을 이유로 이름을 숨기지 않는다(도로명 라벨에도 밀리지 않음) */
    map.addLayer({
      id: 'plain-name-hi', type: 'symbol', source: 'plain', minzoom: 15.5,
      layout: {
        'text-field': plainLabel, 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 15.5, 12.5, 16.5, 14, 17, 15, 18, 16],
        'text-offset': [0, 0.8], 'text-anchor': 'top', 'text-max-width': 8,
        'text-padding': 1, 'text-allow-overlap': true, 'text-line-height': 1.05
      },
      paint: { 'text-color': '#556072', 'text-halo-color': '#FBF8F2', 'text-halo-width': 2.4 }
    });
  }

  /* ── 줌이 멈춘 뒤 한 번만 화면을 다시 구성한다 ── */
  function aptMapTierSoon() {
    clearTimeout(MAP.pinTimer);
    MAP.pinTimer = setTimeout(aptMapTier, 110);
  }

  function aptMapMode(z) {
    if (z >= 13.2) return 'pin';
    if (z >= 9.8) return 'gu';
    return 'sido';
  }

  function aptMapTier() {
    if (!MAP.map || !MAP.styleReady) return;
    var z = MAP.map.getZoom();
    aptMapPinScale();
    var el = $('#aptMapEl');
    if (el) el.classList.toggle('map-detail', z >= 15.6);
    var hint = $('#aptMapHint');
    if (hint) hint.classList.toggle('on', z < 13.2 && z >= 9.8);

    var mode = aptMapMode(z);
    MAP.mode = mode;
    if (mode === 'pin') {
      aptMapBubblesClear();
      aptMapCull();
      aptMapPlain(z >= 13);
    } else {
      aptMapPlain(false);
      aptMapHidePins();
      aptMapBubbles(mode);
    }
    aptMapLegend(mode);
  }

  function aptMapHidePins() {
    Object.keys(MAP.all).forEach(function (id) {
      var o = MAP.all[id];
      if (o.on) { o.el.style.display = 'none'; o.on = false; }
    });
  }

  /* 관심 단지 핀 — 화면에 보이면서 서로 겹치지 않는 것만 올린다(겹침 방지 + 뷰포트 컬링)
     · 거주(★)·급매·세대수 큰 단지를 먼저 놓고, 일정 간격(px) 안에 이미 놓인 핀이 있으면 건너뛴다 */
  function aptMapCull() {
    if (!MAP.map) return;
    var map = MAP.map;
    var zoom = map.getZoom();
    var pinS = aptMapPinScaleAt(zoom);
    var box = map.getContainer().getBoundingClientRect();
    var list = [];
    Object.keys(MAP.all).forEach(function (id) {
      var o = MAP.all[id];
      if (MAP.solo && MAP.solo.id === id) return;
      var pt = map.project([o.a.lng, o.a.lat]);
      if (pt.x < 58 * pinS || pt.y < 92 * pinS || pt.x > box.width - 66 * pinS || pt.y > box.height - 26 * pinS) return;
      o.pt = pt;
      list.push(o);
    });
    list.sort(function (m1, m2) {
      var p1 = m1.a.home ? 0 : aptIsDeal(m1.a) ? 1 : 2;
      var p2 = m2.a.home ? 0 : aptIsDeal(m2.a) ? 1 : 2;
      if (p1 !== p2) return p1 - p2;
      return (m2.a.hh || 0) - (m1.a.hh || 0);
    });
    /* 핀이 커진 만큼 사이 간격도 함께 벌린다 — 커진 카드끼리 겹쳐 글씨를 가리지 않도록 */
    var minGap = (zoom >= 17 ? 78 : zoom >= 16 ? 82 : zoom >= 15 ? 88 : 92) * pinS;
    var cap = zoom >= 17 ? 22 : zoom >= 16 ? 20 : 18;
    var placed = [], show = [], hide = [];
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (show.length < cap) {
        var ok = true;
        for (var j = 0; j < placed.length; j++) {
          var dx = placed[j].x - o.pt.x, dy = placed[j].y - o.pt.y;
          if (Math.sqrt(dx * dx + dy * dy) < minGap) { ok = false; break; }
        }
        if (ok) { placed.push(o.pt); show.push(o); continue; }
      }
      hide.push(o);
    }
    hide.forEach(function (o) { if (o.on) { o.el.style.display = 'none'; o.on = false; } });
    show.forEach(function (o) {
      if (!o.on) { o.el.style.display = ''; o.on = true; }
      o.el.style.zIndex = (o.a.home ? 3 : 2);
    });
  }

  /* ── 지역 버블(구·시 / 시·도) ─────────────────────── */
  function aptMapBubblesClear() {
    if (MAP.bubbles) {
      MAP.bubbles.forEach(function (m) { try { m.remove(); } catch (e) {} });
      MAP.bubbles = null;
    }
  }
  function aptPctText(v) {
    if (v == null) return '—';
    return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
  }
  function aptPctCls(v) { return v == null ? 'flat' : v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat'; }

  function aptMapBubbles(mode) {
    aptMapBubblesClear();
    if (!MAP.map) return;
    MAP.bubbles = [];
    var list = aptAll().filter(function (a) { return aptHasGeo(a); });
    var g = {};
    list.forEach(function (a) {
      var k = mode === 'sido' ? (a.sd || '기타') : (a.gu || a.sd || '기타');
      var o = g[k] || (g[k] = { k: k, n: 0, la: 0, ln: 0, ps: 0, pn: 0, apts: [] });
      o.n++; o.la += a.lat; o.ln += a.lng; o.apts.push(a);
      var p = aptPctOf(a);
      if (p != null) { o.ps += p; o.pn++; }
    });
    var placed = [];
    Object.keys(g).sort(function (x, y) { return g[y].n - g[x].n; }).forEach(function (k) {
      var o = g[k];
      var pct = o.pn ? o.ps / o.pn : null;
      var lat = o.la / o.n, lng = o.ln / o.n;
      var label = mode === 'sido' ? o.k : String(o.k).split(' ').pop();
      var sz = o.n >= 12 ? 62 : o.n >= 6 ? 56 : o.n >= 3 ? 50 : 46;
      var bw = MAP.map.getContainer().clientWidth, bh = MAP.map.getContainer().clientHeight;
      var pt = MAP.map.project([lng, lat]);
      for (var guard = 0; guard < 24; guard++) {
        var hit = null;
        for (var i = 0; i < placed.length; i++) {
          var dx = placed[i].pt.x - pt.x, dy = placed[i].pt.y - pt.y;
          var d = Math.sqrt(dx * dx + dy * dy);
          if (d < (placed[i].r + sz) * 0.60) { hit = { dx: dx, dy: dy, d: d, r: placed[i].r }; break; }
        }
        if (!hit) break;
        var len = hit.d || 1;
        var need = (hit.r + sz) * 0.60 - hit.d + 4;
        pt = { x: pt.x + hit.dx / len * need, y: pt.y + hit.dy / len * need };
        pt.x = Math.max(sz / 2 + 8, Math.min(bw - sz / 2 - 8, pt.x));
        pt.y = Math.max(sz / 2 + 10, Math.min(bh - sz / 2 - 30, pt.y));
      }
      pt.x = Math.max(sz / 2 + 8, Math.min(bw - sz / 2 - 8, pt.x));
      pt.y = Math.max(sz / 2 + 10, Math.min(bh - sz / 2 - 30, pt.y));
      placed.push({ pt: pt, r: sz });
      var ll = MAP.map.unproject([pt.x, pt.y]);
      var cls = aptPctCls(pct);
      var el = document.createElement('div');
      el.className = 'gbub ' + cls;
      el.style.width = sz + 'px'; el.style.height = sz + 'px';
      el.innerHTML = '<b>' + esc(label) + '</b>' +
        '<span class="pc">' + aptPctText(pct) + '</span>' +
        '<span class="n">' + o.n + '단지</span>';
      el.addEventListener('click', function () {
        try {
          if (mode === 'sido') {
            MAP.map.flyTo({ center: [lng, lat], zoom: 11, duration: 600 });
          } else {
            MAP.map.flyTo({ center: [lng, lat], zoom: 14, duration: 420 });
          }
        } catch (e) { MAP.map.jumpTo({ center: [lng, lat], zoom: mode === 'sido' ? 11 : 14 }); }
      });
      var mk = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([ll.lng, ll.lat]).addTo(MAP.map);
      MAP.bubbles.push(mk);
    });
  }

  /* ── 일반 아파트 (정적 청크 · data/map_chunks) ───────────────────────────
     · 리치고 일반 단지 데이터를 0.1° 타일 JSON으로 쪼개 둔 것을 화면에 들어온 타일만 fetch
       → 외부 API CORS·타임아웃 없이 GitHub Pages에서 그대로 동작 */
  var PLAIN_T = 0.1;
  var PLAIN = { idx: null, loadingIdx: null, tiles: {}, busy: {}, n: 0, byId: {}, ctl: 0 };
  var PLAIN_DIR = 'data/map_chunks/';
  function plainIdxLoad() {
    if (PLAIN.idx) return Promise.resolve(PLAIN.idx);
    if (PLAIN.loadingIdx) return PLAIN.loadingIdx;
    PLAIN.loadingIdx = fetch(PLAIN_DIR + 'manifest.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) { PLAIN.idx = j || { tiles: {} }; PLAIN.loadingIdx = null; return PLAIN.idx; })
      .catch(function () { PLAIN.loadingIdx = null; PLAIN.idx = null; throw new Error('plain'); });
    return PLAIN.loadingIdx;
  }
  function plainFetchTile(key) {
    if (PLAIN.tiles[key]) return Promise.resolve(PLAIN.tiles[key]);
    if (PLAIN.busy[key]) return PLAIN.busy[key];
    PLAIN.busy[key] = fetch(PLAIN_DIR + key + '.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (arr) {
        var rows = (arr || []).map(function (a) {
          return { id: a[0], name: a[1], sgg: a[2] || '', emd: a[3] || '',
                   lat: a[4], lng: a[5], p: a[6], hq: a[7], hh: a[8] };
        }).filter(function (p) { return p.id && p.lat && p.lng; });
        rows.forEach(function (p) { PLAIN.byId[p.id] = p; });
        PLAIN.tiles[key] = rows; PLAIN.busy[key] = null;
        return rows;
      })
      .catch(function () { PLAIN.tiles[key] = []; PLAIN.busy[key] = null; return []; });
    return PLAIN.busy[key];
  }
  function aptMapPlainDone() {
    var el = $('#mapPlainNote');
    if (!el) return;
    if (MAP.plainState === 'loading') { el.textContent = '주변 일반 아파트 불러오는 중…'; el.className = 'map-plain on'; return; }
    if (MAP.plainState === 'ok') { el.textContent = '주변 일반 아파트 ' + PLAIN.n + '곳 · 아이콘을 탭하면 ⭐ 관심 추가'; el.className = 'map-plain on'; return; }
    if (MAP.plainState === 'none') { el.textContent = '이 근처는 일반 단지 정보가 아직 없어요'; el.className = 'map-plain on'; return; }
    if (MAP.plainState === 'fail') { el.textContent = '일반 아파트 목록을 불러오지 못했어요'; el.className = 'map-plain on'; return; }
    if (MAP.plainState === 'far') { el.textContent = '확대하면 주변 아파트도 함께 보여요'; el.className = 'map-plain on'; return; }
    el.className = 'map-plain';
  }
  function aptMapPlain(want) {
    if (!MAP.map || !MAP.styleReady) return;
    var src;
    try { src = MAP.map.getSource('plain'); } catch (e) { return; }
    if (!src) return;
    if (!want) {
      PLAIN.ctl++;
      MAP.plainKey = '';
      try { src.setData({ type: 'FeatureCollection', features: [] }); } catch (e) {}
      PLAIN.n = 0;
      if (!$('#mapCard') || !$('#mapCard').classList.contains('on')) aptMapPlainDone();
      return;
    }
    if (!APT_PREF.plain) { MAP.plainState = 'off'; aptMapPlainDone(); return; }
    var z = MAP.map.getZoom();
    if (z < 13) { MAP.plainState = 'far'; aptMapPlainDone(); return; }
    var b = MAP.map.getBounds();
    var key = [b.getSouth().toFixed(3), b.getWest().toFixed(3), b.getNorth().toFixed(3), b.getEast().toFixed(3)].join(',');
    if (key === MAP.plainKey && (MAP.plainState === 'ok' || MAP.plainState === 'none')) return;
    MAP.plainKey = key;
    MAP.plainState = 'loading'; aptMapPlainDone();
    var seq = ++PLAIN.ctl;
    var vb = { s: b.getSouth() - 0.03, w: b.getWest() - 0.03, n: b.getNorth() + 0.03, e: b.getEast() + 0.03 };
    plainIdxLoad().then(function (idx) {
      if (seq !== PLAIN.ctl) return;
      var tiles = idx.tiles || {};
      var keys = [];
      var la0 = Math.floor(vb.s / PLAIN_T), la1 = Math.floor(vb.n / PLAIN_T);
      var ln0 = Math.floor(vb.w / PLAIN_T), ln1 = Math.floor(vb.e / PLAIN_T);
      for (var la = la0; la <= la1 && keys.length < 16; la++) {
        for (var ln = ln0; ln <= ln1 && keys.length < 16; ln++) {
          var k = la + '_' + ln;
          if (tiles[k]) keys.push(k);
        }
      }
      if (!keys.length) { MAP.plainState = 'none'; aptMapPlainDone(); return; }
      return Promise.all(keys.map(plainFetchTile)).then(function (sets) {
        if (seq !== PLAIN.ctl) return;
        var have = {};
        aptAll().forEach(function (a) { if (APT.hidden.indexOf(a.id) < 0) have[a.id] = 1; });
        var seen = {}, list = [];
        sets.forEach(function (rows) {
          (rows || []).forEach(function (p) {
            if (have[p.id] || seen[p.id]) return;
            if (p.lat < vb.s || p.lat > vb.n || p.lng < vb.w || p.lng > vb.e) return;
            seen[p.id] = 1; list.push(p);
          });
        });
        if (list.length > 400) {
          var c0 = MAP.map.getCenter();
          list.sort(function (a, b2) {
            var da = Math.abs(a.lat - c0.lat) + Math.abs(a.lng - c0.lng);
            var db = Math.abs(b2.lat - c0.lat) + Math.abs(b2.lng - c0.lng);
            return da - db;
          });
          list = list.slice(0, 400);
        }
        var placed = [], keep = [], MINP = 26;
        for (var pi = 0; pi < list.length && keep.length < 260; pi++) {
          var ppt = MAP.map.project([list[pi].lng, list[pi].lat]);
          var okp = true;
          for (var pj = 0; pj < placed.length; pj++) {
            if (Math.abs(placed[pj].x - ppt.x) + Math.abs(placed[pj].y - ppt.y) < MINP) { okp = false; break; }
          }
          if (okp) { placed.push(ppt); keep.push(list[pi]); }
        }
        list = keep;
        PLAIN.n = list.length;
        MAP.plainState = list.length ? 'ok' : 'none';
        aptMapPlainDone();
        try {
          src.setData({
            type: 'FeatureCollection',
            features: list.map(function (p) {
              return {
                type: 'Feature',
                properties: { id: p.id, name: p.name, sgg: p.sgg, emd: p.emd,
                              p: p.p == null ? 0 : p.p, hq: p.hq == null ? -1 : p.hq,
                              hh: p.hh > 0 ? p.hh : 0,
                              hhs: p.hh > 0 ? Number(p.hh).toLocaleString() + '세대' : '' },
                geometry: { type: 'Point', coordinates: [p.lng, p.lat] }
              };
            })
          });
        } catch (e) {}
      });
    }).catch(function () {
      if (seq !== PLAIN.ctl) return;
      MAP.plainKey = '';
      MAP.plainState = 'fail'; aptMapPlainDone();
    });
  }

  /* 일반 단지 아이콘·이름표 클릭 → 단지 카드
     · 아이콘(plain-icon)만 받으면 작은 아이콘을 정확히 눌러야 하고 이름표(plain-name)는 아예 반응이 없었다
       → 히트박스(plain-hit)·아이콘·이름표를 모두 받고, 손가락 오차를 위해 bbox도 조금 넓게 한 번 더 본다 */
  var PLAIN_HIT_LAYERS = ['plain-name-hi', 'plain-name', 'plain-hit', 'plain-icon'];
  function aptMapClick(e) {
    if (!MAP.map) return;
    var fs = [];
    try { fs = MAP.map.queryRenderedFeatures(e.point, { layers: PLAIN_HIT_LAYERS }); } catch (er) { fs = []; }
    var f = fs && fs.length ? fs[0] : null;
    if (!f) {
      var pad = 7, pt = e.point;
      try {
        fs = MAP.map.queryRenderedFeatures(
          [[pt.x - pad, pt.y - pad], [pt.x + pad, pt.y + pad]], { layers: PLAIN_HIT_LAYERS });
      } catch (er2) { fs = []; }
      /* 넓게 본 경우에는 누른 자리에서 가장 가까운 단지를 고른다(이름표는 점 아래에 그려진다) */
      var best = null, bd = Infinity;
      (fs || []).forEach(function (cand) {
        var g = cand.geometry, d = 0;
        try {
          if (g && g.coordinates) {
            var s = MAP.map.project(g.coordinates);
            d = Math.abs(s.x - pt.x) + Math.abs(s.y - pt.y);
          }
        } catch (e2) { d = 0; }
        if (d < bd) { bd = d; best = cand; }
      });
      f = best;
    }
    if (!f) return;
    var pr = f.properties || {};
    if (!pr.id) return;
    var p = PLAIN.byId[pr.id] || {
      id: pr.id, name: pr.name, sgg: pr.sgg, emd: pr.emd,
      p: pr.p > 0 ? pr.p : null, hq: pr.hq >= 0 ? pr.hq : null,
      hh: pr.hh > 0 ? pr.hh : null
    };
    var g0 = f.geometry || {};
    if (g0.coordinates) { p.lng = g0.coordinates[0]; p.lat = g0.coordinates[1]; }
    aptMapPlainCard(p);
  }

  /* 선택한 단지를 따로 세운다(어느 줌에서도 맨 위에 보이게) */
  function aptMapSolo(id) {
    var o = MAP.all[id];
    if (!o || !MAP.map) return;
    if (MAP.solo && MAP.solo.id !== id) aptMapUnsolo();
    if (MAP.solo && MAP.solo.id === id) return;
    MAP.solo = o; MAP.focusId = id;
    o.el.classList.add('focus');
    o.el.style.display = '';
    o.el.style.zIndex = 9;
    o.on = true;
  }
  function aptMapUnsolo() {
    if (!MAP.solo) return;
    var o = MAP.solo;
    MAP.solo = null; MAP.focusId = null;
    o.el.classList.remove('focus');
    o.el.style.zIndex = '';
    o.on = false;
    o.el.style.display = 'none';
  }

  /* ── 단지 요약 카드 ── */
  function aptRichgoUrl(id) {
    return 'https://m.richgo.ai/realty/danji/' + encodeURIComponent(id);
  }
  function aptNaverUrl(name) {
    return 'https://search.naver.com/search.naver?query=' + encodeURIComponent(name + ' 아파트 시세');
  }
  function aptKakaoUrl(name) {
    return 'https://map.kakao.com/?q=' + encodeURIComponent(name);
  }
  function aptMapCard(id) {
    var box = $('#mapCard');
    if (!box) return;
    PLAIN_CARD.ctl++;
    PLAIN_CARD.p = null;          // 일반 단지 카드가 떠 있었다면 실시간 수신을 중단한다
    var a = aptAll().filter(function (x) { return x.id === id; })[0];
    if (!a) { box.classList.remove('on'); MAP.card = null; return; }
    MAP.card = id;
    var ts = (a.types || []).slice(0, 3);
    var deals = (a.types || []).filter(function (t) { return t.gapPct != null && t.gapPct >= 5; });
    var jm = MAP.trade === 'jeonse';
    var rows = ts.map(function (t) {
      var v = aptTradeVals(t);
      var dl = t.gapPct != null && t.gapPct >= 5;
      var wait = a.live === 1 && v.low == null && v.trade == null;
      return '<button class="mc-r" data-apt-trade="' + esc(a.id) + '" data-apt-p="' + t.p + '">' +
        '<span class="p">' + t.p + '평</span>' +
        '<span class="hq">' + aptYo(v.low) + '</span>' +
        '<span class="tr">' + (v.trade != null ? aptYo(v.trade) : (wait ? '<i>불러오는 중…</i>' : '<i>실거래 없음</i>')) + '</span>' +
        '<em class="' + (dl ? 'dl' : '') + '">' + (dl ? '급매' : '') + '</em>' +
        '</button>';
    }).join('');
    var extra = (a.types || []).length - ts.length;
    var meta = [a.sd, a.gu, a.dong].filter(Boolean).join(' ');
    box.innerHTML =
      '<div class="mc-h"><b>' + esc(a.name) + '</b>' +
        (a.home ? '<span class="b home">거주</span>' : '') +
        (deals.length ? '<span class="b deal">급매 ' + deals.length + '</span>' : '') +
        '<span class="b star">관심 ★</span>' +
        '<button class="mc-x" id="mcClose" type="button" aria-label="요약 닫기">✕</button></div>' +
      '<div class="mc-s">' + esc(meta) + (a.hh ? ' · ' + Number(a.hh).toLocaleString() + '세대' : '') +
        (a.pct3m ? ' · 3개월 ' + esc(a.pct3m) : '') + '</div>' +
      (a.live === 1 ? '<div class="mc-live on">⚡ 시세 불러오는 중…</div>' : '') +
      '<div class="mc-rh"><span>평형</span><span>' + (jm ? '전세 호가' : '최저 호가') + '</span><span>' + (jm ? '전세 실거래' : '실거래가') + '</span><span></span></div>' +
      rows +
      (extra > 0 ? '<div class="mc-more">외 ' + extra + '개 평형은 아래 목록에서 볼 수 있어요</div>' : '') +
      '<div class="mc-links">' +
        '<a class="mc-b go" href="' + aptRichgoUrl(a.id) + '" target="_blank" rel="noopener">리치고에서 보기</a>' +
        '<a class="mc-b" href="' + aptNaverUrl(a.name) + '" target="_blank" rel="noopener">네이버 시세</a>' +
        '<a class="mc-b" href="' + aptKakaoUrl(a.name) + '" target="_blank" rel="noopener">카카오맵</a>' +
        '<button class="mc-b" type="button" data-apt-trade="' + esc(a.id) + '" data-apt-p="' + (ts[0] ? ts[0].p : '') + '">상세 시세 보기</button>' +
      '</div>' +
      '<button class="mc-fav on" type="button" data-apt-unfav="' + esc(a.id) + '">★ 관심 아파트 해제</button>';
    box.classList.add('on');
    aptMapPlainDone();
  }
  /* 일반 아파트 카드 — 평형별 최저 호가·실거래가 표 + ⭐ 관심 아파트 추가
     · 지도 청크(data/map_chunks)의 대표 평형·호가로 0초에 표를 먼저 띄우고
     · 리치고 onepage → 평형별 단지 페이지로 실거래가·호가를 채워 넣는다 */
  var PLAIN_CARD = { ctl: 0, p: null, types: [], state: '', liveAt: 0 };

  function aptPlainTableRows() {
    var types = (PLAIN_CARD.types || []).slice(0, 4);
    if (!types.length) {
      return '<div class="mc-r"><span class="p">-</span><span class="hq">-</span>' +
             '<span class="tr"><i>불러오는 중…</i></span><em></em></div>';
    }
    var loading = PLAIN_CARD.state === 'loading';
    return types.map(function (t) {
      var v = aptTradeVals(t);
      var wait = v.low == null && v.trade == null;
      var tr = v.trade != null ? aptYo(v.trade)
        : '<i>' + (wait ? (loading ? '불러오는 중…' : (PLAIN_CARD.state === 'fail' ? '—' : '실거래 없음')) : '실거래 없음') + '</i>';
      return '<div class="mc-r">' +
        '<span class="p">' + (t.p ? t.p + '평' : '-') + '</span>' +
        '<span class="hq">' + aptYo(v.low) + '</span>' +
        '<span class="tr">' + tr + '</span>' +
        '<em></em>' +
      '</div>';
    }).join('');
  }

  function aptPlainPaint(ease) {
    var box = $('#mapCard');
    var p = PLAIN_CARD.p;
    if (!box || !p) return;
    var meta = [p.sgg, p.emd].filter(Boolean).join(' ');
    var hh = p.hh ? ' · ' + Number(p.hh).toLocaleString() + '세대' : '';
    var fav = aptIsFav(p.id);
    var jm = MAP.trade === 'jeonse';
    var note = '';
    if (PLAIN_CARD.state === 'loading') {
      note = '<div class="mc-live on">⚡ 실거래·호가 불러오는 중…</div>';
    } else if (PLAIN_CARD.state === 'fail') {
      note = '<div class="mc-live on" style="animation:none;border-color:#EFD9C6;background:#FBEFE3;color:#A4622D">' +
             '⚠ 실시간 시세를 못 받았어요 · 아래 리치고에서 확인</div>';
    }
    box.innerHTML =
      '<div class="mc-h"><b>' + esc(p.name) + '</b><span class="b plain">일반 단지</span>' +
        '<button class="mc-x" id="mcClose" type="button" aria-label="요약 닫기">✕</button></div>' +
      '<div class="mc-s">' + esc(meta) + esc(hh) + '</div>' + note +
      '<div class="mc-rh"><span>평형</span><span>' + (jm ? '전세 호가' : '최저 호가') + '</span><span>' + (jm ? '전세 실거래' : '실거래가') + '</span><span></span></div>' +
      aptPlainTableRows() +
      (fav
        ? '<button class="mc-fav on" type="button" data-apt-unfav="' + esc(p.id) + '">★ 관심 아파트 해제</button>'
        : '<button class="mc-fav" type="button" data-apt-fav="' + esc(p.id) + '">⭐ 관심 아파트 추가</button>') +
      '<div class="mc-links">' +
        '<a class="mc-b go" href="' + aptRichgoUrl(p.id) + '" target="_blank" rel="noopener">리치고에서 보기</a>' +
        '<a class="mc-b" href="' + aptNaverUrl(p.name) + '" target="_blank" rel="noopener">네이버 시세</a>' +
        '<a class="mc-b" href="' + aptKakaoUrl(p.name) + '" target="_blank" rel="noopener">카카오맵</a>' +
      '</div>';
    box.classList.add('on');
    if (ease && p.lat && p.lng && MAP.map) {
      try { MAP.map.easeTo({ center: [p.lng, p.lat], padding: { top: 70, bottom: 250, left: 20, right: 20 }, duration: 320 }); } catch (e) {}
    }
  }

  /* 일반 단지 실시간 시세 — onepage(평형·호가) 먼저, 이어서 평형별 단지 페이지(실거래 내역) */
  function aptPlainLive(p, seq) {
    var early = p.p ? aptLivePage(p.id, p.p).catch(function () { return null; }) : Promise.resolve(null);
    PLAIN_CARD.state = 'loading';
    aptPlainPaint(false);
    aptLiveOnepage(p.id).then(function (op) {
      if (seq !== PLAIN_CARD.ctl) return null;
      var types = [];
      try { types = aptLiveTypes(op, []); } catch (eA) { types = []; }
      if (!types.length) throw new Error('no-types');
      var bjd = op.bjdInfo || {}, ci = op.constructInfo || {};
      if (op.name) p.name = op.name;
      if (bjd.sgg) p.sgg = bjd.sgg;
      if (bjd.emd) p.emd = bjd.emd;
      if (ci.totalHouseholds) p.hh = ci.totalHouseholds;
      PLAIN_CARD.types = types;
      p.liveTypes = types;
      aptPlainPaint(false);
      var byP = {};
      types.forEach(function (t) { byP[t.p] = t; });
      var jobs = types.map(function (t) {
        var page = aptLivePage(p.id, t.p).then(function (pp) { aptLiveMerge(t, pp); return true; }
          ).catch(function () { return false; });
        if (t.p !== p.p || !early) return page;
        /* 대표 평형은 카드를 열 때 이미 출발해 둔 페이지를 먼저 쓴다 */
        return early.then(function (pp) {
          if (!pp) return page;
          var tpf = (pp.tradeFacts || {}).pyeong;
          if (tpf == null) tpf = (pp.priceSnapshot || {}).pyeong;
          aptLiveMerge(tpf != null && byP[tpf] ? byP[tpf] : t, pp);
          return true;
        }).catch(function () { return page; });
      });
      return Promise.all(jobs);
    }).then(function (okList) {
      if (seq !== PLAIN_CARD.ctl) return;
      var ok = okList ? okList.filter(Boolean).length : 0;
      PLAIN_CARD.state = ok > 0 ? 'ok' : 'fail';
      p.liveAt = Date.now();
      PLAIN_CARD.liveAt = p.liveAt;
      aptPlainPaint(false);
    }).catch(function () {
      if (seq !== PLAIN_CARD.ctl) return;
      PLAIN_CARD.state = 'fail';
      aptPlainPaint(false);
    });
  }

  function aptMapPlainCard(p) {
    if (!p || !p.id) return;
    MAP.card = null;
    var seq = ++PLAIN_CARD.ctl;
    PLAIN_CARD.p = p;
    var cached = (p.liveTypes && p.liveTypes.length) ? p.liveTypes : null;
    PLAIN_CARD.types = cached || [{
      p: p.p > 0 ? p.p : 0,
      low: p.hq != null && p.hq >= 0 ? p.hq : null,
      trade: null, jLow: null, jTrade: null
    }];
    var fresh = p.liveAt && (Date.now() - p.liveAt) < 10 * 60 * 1000;
    PLAIN_CARD.state = fresh ? 'ok' : 'loading';
    aptPlainPaint(true);
    if (fresh) return;
    aptPlainLive(p, seq);
  }

  function aptMapPick(id) {
    aptMapCard(id);
    var o = MAP.all[id];
    if (!o || !MAP.map) return;
    aptMapSolo(id);
    try {
      MAP.map.easeTo({ center: [o.a.lng, o.a.lat], padding: { top: 60, bottom: 250, left: 20, right: 20 }, duration: 320 });
    } catch (e) {}
  }

  function aptMapKorea() {
    if (!MAP.map) return;
    try {
      MAP.map.fitBounds(KR_BOUNDS, { padding: 8, duration: 400 });
    } catch (e) { MAP.map.jumpTo({ center: [127.0, 36.2], zoom: 6 }); }
    setTimeout(aptMapTier, 450);
  }

  function aptMapLegend(mode) {
    var el = $('#aptMapSub');
    if (!el) return;
    var n = aptAll().filter(function (a) { return aptHasGeo(a) && APT.hidden.indexOf(a.id) < 0; }).length;
    var tail = mode === 'pin' ? '단지 핀' : (mode === 'gu' ? '구·시 상승률' : '시·도 상승률');
    el.textContent = n + '단지 · ' + ((APT.data && APT.data.baseDateLabel) || '리치고') + ' · ' + tail;
  }

  /* 열 때의 화면 정하기: 단지 지정 → 그 단지 / 구 선택 → 그 구 / 전체 → 수도권 */
  function aptMapShow(id) {
    var map = MAP.map;
    if (!map) return;
    var o = id ? MAP.all[id] : null;
    if (o) {
      map.jumpTo({ center: [o.a.lng, o.a.lat], zoom: APT_PREF.level === 'gu' ? 14.4 : 15.4 });
      aptMapSolo(id);
      aptMapCard(o.a.id);
    } else {
      /* 지도 열면 무조건 양천구 목동(사는 곳)부터 확대해서 보여준다 (2026-12-11 사용자 요청)
         목동신시가지 1~14단지 중심 [126.872, 37.526], 줌 14.5 */
      map.jumpTo({ center: [126.872, 37.526], zoom: 14.5 });
    }
    setTimeout(aptMapTier, 60);
  }
  function lngLatBox(list) {
    var w = 180, s = 90, e = -180, n = -90;
    list.forEach(function (a) {
      if (a.lng < w) w = a.lng; if (a.lng > e) e = a.lng;
      if (a.lat < s) s = a.lat; if (a.lat > n) n = a.lat;
    });
    return [[w, s], [e, n]];
  }

  function aptMapOpen(id, plain) {
    openSheet('aptMap');
    var load = $('#mapLoad'), err = $('#mapErr');
    if (load) load.classList.add('on');
    if (err) err.classList.remove('on');
    var card = $('#mapCard');
    if (card && !id) { card.classList.remove('on'); card.innerHTML = ''; MAP.card = null; }
    mapLoadLibs().then(function () { return aptWhenReady(); }).then(function () {
      if (!aptMapInit()) throw new Error('maplibre');
      return mapWhenStyle();
    }).then(function () {
      setTimeout(function () {
        if (!MAP.map) return;
        MAP.map.resize();
        aptMapBuild();
        if (plain) {
          try { MAP.map.jumpTo({ center: [plain.lng, plain.lat], zoom: APT_PREF.level === 'gu' ? 14.4 : 15.4 }); } catch (e0) {}
          aptMapPlainCard({ id: plain.id, name: plain.name, sgg: plain.sgg, emd: plain.emd,
            p: plain.p, hq: plain.hq || null, hh: plain.hh || null, lat: plain.lat, lng: plain.lng });
          setTimeout(aptMapTier, 80);
        } else aptMapShow(id);
        if (load) load.classList.remove('on');
      }, 60);
    }).catch(function () {
      if (load) load.classList.remove('on');
      if (err) err.classList.add('on');
    });
  }

  function aptMapBuild() {
    if (!MAP.map) return;
    Object.keys(MAP.all).forEach(function (id) {
      try { MAP.all[id].mk.remove(); } catch (e) {}
    });
    MAP.all = {}; MAP.solo = null; MAP.focusId = null;
    var list = aptAll().filter(function (a) { return aptHasGeo(a) && APT.hidden.indexOf(a.id) < 0; });
    list.forEach(function (a) {
      var d = aptPinEl(a);
      var mk = new maplibregl.Marker({ element: d, anchor: 'bottom' })
        .setLngLat([a.lng, a.lat]).addTo(MAP.map);
      d.style.display = 'none';
      d.addEventListener('click', function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        aptMapPick(a.id);
      });
      MAP.all[a.id] = { id: a.id, a: a, mk: mk, el: d, on: false };
    });
  }

  function aptMapFocusFromList(id) {
    var a = aptAll().filter(function (x) { return x.id === id; })[0];
    if (!a || !aptHasGeo(a)) { toast('이 단지의 좌표가 아직 없어요'); return; }
    aptMapOpen(id);
  }

  /* ── 지도 이벤트 ── */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var asb = t.closest('[data-aset-trade]');
    if (asb) {
      APT_PREF.trade = asb.getAttribute('data-aset-trade');
      MAP.trade = APT_PREF.trade; aptPrefSave(); aptSetRender();
      if ($('#mapSeg')) $$('#mapSeg button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-trade') === MAP.trade); });
      if (MAP.map && MAP.mode === 'pin') { var keep0 = MAP.card || MAP.focusId; aptMapBuild(); aptMapTier(); if (keep0 && MAP.all[keep0]) aptMapSolo(keep0); }
      toast(APT_PREF.trade === 'jeonse' ? '기본 거래 유형 · 전월세' : '기본 거래 유형 · 매매');
      return;
    }
    var asl = t.closest('[data-aset-level]');
    if (asl) { APT_PREF.level = asl.getAttribute('data-aset-level'); aptPrefSave(); aptSetRender(); toast(APT_PREF.level === 'gu' ? '지도 기본 보기 · 구 단위' : '지도 기본 보기 · 단지 상세'); return; }
    if (t.closest('#asetPlain')) { APT_PREF.plain = !APT_PREF.plain; aptPrefSave(); aptSetRender(); if (!APT_PREF.plain) { var ps = MAP.map && MAP.map.getSource('plain'); if (ps) ps.setData({ type: 'FeatureCollection', features: [] }); } toast(APT_PREF.plain ? '일반 아파트도 함께 표시' : '관심 단지만 표시'); return; }
    if (t.closest('#asetFav')) { APT_PREF.favFirst = !APT_PREF.favFirst; aptPrefSave(); aptSetRender(); aptRender(); if (MAP.map) { aptMapBuild(); aptMapTier(); } toast(APT_PREF.favFirst ? '관심 평형 우선 표시' : '평형 순서 그대로'); return; }
    if (t.closest('#asetManage')) { closeSheet('aptSet'); go('apts'); aptRenderAdd(''); openSheet('aptAdd'); return; }
    if (t.closest('#asetRefresh')) {
      APT.loaded = false; APT.data = null;
      $('#aptTable').innerHTML = '<div class="apt-empty">새로 불러오는 중…</div>';
      aptEnsure();
      if (MAP.map) { MAP.plainKey = ''; }
      toast('관심 아파트 데이터를 다시 불러왔어요');
      closeSheet('aptSet');
      return;
    }
    if (t.closest('#asetMap')) { closeSheet('aptSet'); aptMapOpen(null); return; }
    if (t.closest('#aptMapBtn')) { aptMapOpen(null); return; }
    var pinB = t.closest('[data-apt-map]');
    if (pinB) { aptMapFocusFromList(pinB.getAttribute('data-apt-map')); return; }
    if (t.closest('#mcClose')) { var c = $('#mapCard'); if (c) { c.classList.remove('on'); c.innerHTML = ''; } MAP.card = null; PLAIN_CARD.ctl++; PLAIN_CARD.p = null; aptMapPlainDone(); return; }
    var segB = t.closest('[data-trade]');
    if (segB) {
      var tr = segB.getAttribute('data-trade');
      if (tr !== MAP.trade) {
        MAP.trade = tr;
        $$('#mapSeg button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-trade') === tr); });
        var keep = MAP.card || MAP.focusId;
        aptMapBuild();
        aptMapTier();
        if (keep && MAP.all[keep]) { aptMapSolo(keep); }
        if (PLAIN_CARD.p && !MAP.card) aptPlainPaint(false);   // 일반 단지 카드도 매매/전월세 표기를 바꿔 준다
        toast(tr === 'jeonse' ? '전월세(전세) 기준으로 보여요' : '매매 기준으로 보여요');
      }
      return;
    }
    if (t.closest('#mapKr')) { aptMapKorea(); return; }
    if (t.closest('#mapZoomIn')) { if (MAP.map) MAP.map.zoomIn({ duration: 220 }); return; }
    if (t.closest('#mapZoomOut')) { if (MAP.map) MAP.map.zoomOut({ duration: 220 }); return; }
    if (t.closest('#mapRetry')) { MAP.loading = null; aptMapOpen(null); return; }
    var zb = t.closest('[data-apt-map-zoom]');
    if (zb && MAP.map) {
      var oo = MAP.all[zb.getAttribute('data-apt-map-zoom')];
      if (oo) { MAP.map.easeTo({ center: [oo.a.lng, oo.a.lat], zoom: Math.max(MAP.map.getZoom(), 16), duration: 320 }); setTimeout(aptMapTier, 360); }
      return;
    }
    if (t.closest('[data-close="aptMap"]')) { setTimeout(aptMapUnsolo, 0); }
  });
  window.addEventListener('popstate', function () {
    if (MAP.map && MAP.solo && !document.querySelector('#aptMap.open')) { try { aptMapUnsolo(); } catch (e) {} }
  });
  applyPrefs();
  markPrefs();
  memoAiPaint();                       // ✦ AI 자동실행 토글 상태 (2026-12-02)
  if (/[?&]blink=1/.test(location.search)) document.body.classList.add('blink-demo');
  boot();
  maybeFetchKbs(0);
  startLiveTimer();
  gpsRefreshQuiet();                                                            // 위치를 허용한 기기면 조용히 현재 위치 반영
  setInterval(function () { fetchWeather().catch(function () {}); gpsRefreshQuiet(); }, 300000);  // 5분마다 기온·위치 자동 갱신
  setInterval(function () {
    if (data) renderStatus();            // 종합(코스피↔나스닥)·근무 뱃지도 30초마다 갱신
    if (data) renderTicker();            // 지수 아래 장전→장중(점멸)→장마감 표기도 30초마다
    if (data) renderSession();           // 🇰🇷/🇺🇸 장 상태·현재 시각도 30초마다 (60초이던 것)
    paintWeatherBadge();
  }, 30000);                                                                  // 현재 시각·근무 경계 갱신
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { flushMemo(); return; }   // 화면이 꺼지거나 앱을 벗어나기 직전에 메모 저장
    refreshMarketLive(true);                        // 2026-12-11: 앱으로 돌아오면 시황(실시간 시세)부터
    gpsRefreshQuiet();
    paintWeatherBadge();
    if (VOICE.on && VOICE.restart && !VOICE.active) { clearTimeout(VOICE.retryTimer); VOICE.retryTimer = setTimeout(vStartRec, 200); }
  });
  /* 뒤로가기·앱 전환으로 bfcache에서 되살아난 경우도 같은 규칙 — 시황 먼저 (2026-12-11) */
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    refreshMarketLive(true);
    paintWeatherBadge();
  });

  // 앱을 닫거나 다른 앱으로 넘어갈 때도 메모를 잃지 않게 마지막 저장
  window.addEventListener('pagehide', function () { flushMemo(); });
  window.addEventListener('beforeunload', function () { flushMemo(); });

  /* ══ 📰 부동산 뉴스 · 관심 아파트 탭 (2026-12-08 사용자 요청) ═════════════
     · data/re-news.json — items 맨 앞에 같은 형식으로 넣으면 카드가 하나 늘어난다
     · 카드를 누르면 그 자리에서 펼쳐지고, 그림을 누르면 전체화면 확대(핀치·두 번 탭·좌우 넘김)
     · 노안 배려: 본문 15~15.5px · 행간 1.85 · 상승 빨강 / 하락 파랑 */
  var RN_URL = 'data/re-news.json';
  var RN = { data: null, loaded: false, loading: false, open: '', readyCbs: [] };

  /* 작은 서식 — **굵게**, +18.3% 빨강, -0.18% 파랑 */
  function rnFmt(s) {
    return esc(s)
      .replace(/([+\-])(\d+(?:\.\d+)?%)/g, function (m, sg, num) {
        return '<i class="' + (sg === '+' ? 'rn-up' : 'rn-dn') + '">' + sg + num + '</i>';
      })
      .replace(/\*\*([\s\S]+?)\*\*/g, '<b>$1</b>');
  }

  /* 상단 탭 — 단지 시세 / 지도 / 부동산 뉴스 (지도는 지금처럼 전체화면 시트) */
  function aptTab(name) {
    if (name === 'map') { aptMapOpen(null); return; }
    var pp = $('#aptPanePrice'), pn = $('#aptPaneNews'), pr = $('#aptPaneRegion');
    if (!pp || !pn) return;
    $$('#aptTabs .apt-tab').forEach(function (b) {
      var on = b.getAttribute('data-apttab') === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    pp.hidden = name !== 'price';
    pn.hidden = name !== 'news';
    if (pr) pr.hidden = name !== 'region';
    var news = name === 'news';
    var region = name === 'region';
    if ($('#aptTitle')) $('#aptTitle').hidden = news || region;
    if ($('#aptTitleNews')) $('#aptTitleNews').hidden = !news;
    if ($('#aptSubPrice')) $('#aptSubPrice').hidden = news || region;
    if ($('#aptSubNews')) $('#aptSubNews').hidden = !news;
    if (news) rnEnsure();
    if (region) regionEnsure();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  /* ══ 🗺️ 지역 시세 지도 (2026-12-11 사용자 요청) ═════════════════════════
     · 1단계: 서울/경기/인천 구·시 코로플레스 (data/geo/regions.json, KOSTAT 2018 경계)
       폴리곤 색 = 구 단지 총액(실거래가 우선) 중앙값 구간, 라벨 숫자 = 평당가 중앙값(만원/평)
     · 2단계: 구를 누르면 그 구로 확대 + 단지별 가격 핀 (같은 8색 밴드)
       필터: 동 · 평형대(대표평형) · 최소 세대수 · 가격 기준(실거래가/최저호가) · 가격대 강조
     · 가격·계약일은 절대 지어내지 않음. 인덱스에 최근 실거래가 1건만 있어
       "최근 3개월 중앙값"은 제공하지 않고, 가격 기준은 실거래가/최저호가만 둔다.
     · 단지 외곽선(폴리곤)은 데이터에 없어 좌표 핀으로 표시한다.
     · 기존 관심 아파트(86단지)·3개 탭·지도 시트는 건드리지 않고, MapLibre 지연 로딩을 재사용한다. */
  var RG_BANDS = [
    { max: 50000, label: '5억 미만', color: '#38BDF8' },
    { max: 100000, label: '5억~10억', color: '#22C55E' },
    { max: 150000, label: '10억~15억', color: '#EAB308' },
    { max: 200000, label: '15억~20억', color: '#F97316' },
    { max: 300000, label: '20억~30억', color: '#EF4444' },
    { max: 500000, label: '30억~50억', color: '#A855F7' },
    { max: null, label: '50억 이상', color: '#1D4ED8' }
  ];
  var RG_NO_COLOR = '#9CA3AF';
  var RG = {
    map: null, loading: null, started: false, styleReady: false,
    sido: '서울', level: 'region', guKey: null,
    price: null, geo: null, rows: null, gusByKey: {},
    markers: [], pyeong: -1, hh: 0, basis: 'trade', dong: '', band: -1,
    wired: false
  };
  function rgBandOf(v) {
    if (v == null) return -1;
    for (var i = 0; i < RG_BANDS.length; i++) {
      if (RG_BANDS[i].max == null || v < RG_BANDS[i].max) return i;
    }
    return RG_BANDS.length - 1;
  }
  function rgBandColor(b) { return b < 0 ? RG_NO_COLOR : RG_BANDS[b].color; }
  function rgFmt(n) { return n == null ? '–' : Number(n).toLocaleString(); }
  /* 대표평형 → 평형대 칩: 10평대(<20평) · 20평대 · 30평대 · 40평대 · 50평대+ */
  function rgPyeongBucket(p) {
    if (p == null) return -2;
    if (p < 20) return 0;
    if (p < 30) return 1;
    if (p < 40) return 2;
    if (p < 50) return 3;
    return 4;
  }
  var RG_PYEONG_LABELS = ['10평대', '20평대', '30평대', '40평대', '50평대+'];
  function rgRowPrice(r) {
    if (RG.basis === 'hq') return r.hq != null ? r.hq : r.trade;
    return r.trade != null ? r.trade : r.hq;
  }
  function rgGuPolys(sido) {
    return (RG.geo ? RG.geo.features : []).filter(function (f) { return f.properties.sido === sido; });
  }
  function rgPolyByKey(key) {
    var fs = RG.geo ? RG.geo.features : [];
    for (var i = 0; i < fs.length; i++) if (fs[i].properties.key === key) return fs[i];
    return null;
  }
  function rgBboxOf(feats) {
    var b = [180, 90, -180, -90];
    function walk(c) {
      if (typeof c[0] === 'number') {
        if (c[0] < b[0]) b[0] = c[0];
        if (c[1] < b[1]) b[1] = c[1];
        if (c[0] > b[2]) b[2] = c[0];
        if (c[1] > b[3]) b[3] = c[1];
        return;
      }
      c.forEach(walk);
    }
    feats.forEach(function (f) { walk(f.geometry.coordinates); });
    if (b[0] > b[2]) return null;
    return [[b[0], b[1]], [b[2], b[3]]];
  }

  function regionEnsure() {
    if (RG.started) {
      if (RG.map) { try { RG.map.resize(); } catch (e) {} }
      return;
    }
    RG.started = true;
    regionWire();
    var load = $('#rgLoad'), err = $('#rgErr');
    if (load) load.classList.add('on');
    if (err) err.classList.remove('on');
    RG.loading = Promise.all([
      fetch('data/region_price.json', { cache: 'force-cache' }).then(function (r) { if (!r.ok) throw new Error('price'); return r.json(); }),
      fetch('data/geo/regions.json', { cache: 'force-cache' }).then(function (r) { if (!r.ok) throw new Error('geo'); return r.json(); }),
      aptIdxLoad(),
      mapLoadLibs()
    ]).then(function (rs) {
      RG.price = rs[0]; RG.geo = rs[1]; RG.rows = rs[2];
      (RG.price.polygons || []).forEach(function (p) { RG.gusByKey[p.key] = p.gus || [p.gu]; });
      if (RG.price && RG.price.generatedAt) {
        var gd = String(RG.price.generatedAt).slice(0, 10);
        $('#rgBaseDate').textContent = '기준일 ' + gd + ' · 리치고 지도 단지 데이터';
      }
      $('#rgNote').innerHTML = '<b>평당가</b>는 가격 ÷ 대표평형(공급면적 기준) 중앙값이며 전용 평당가와 다릅니다. ' +
        '가격은 실거래가 우선, 없으면 최저호가입니다. 인덱스에 최근 실거래가 1건만 있어 3개월 중앙값은 제공하지 않습니다. ' +
        '경계는 KOSTAT 2018 기준이며, 인천은 2026-07-01 개편을 반영했습니다(검단·서해구는 구 서구 경계로 합산 표시, ' +
        '제물포구는 옛 동구+중구 내륙, 영종구는 중구 섬 부분). 단지 외곽선은 제공되지 않아 좌표 핀으로 표시합니다.';
      return regionMapInit();
    }).then(function () {
      if (load) load.classList.remove('on');
      regionShowSido(RG.sido, true);
    }).catch(function () {
      if (load) load.classList.remove('on');
      if (err) err.classList.add('on');
    });
    return RG.loading;
  }
  function regionRetry() {
    RG.started = false; RG.loading = null;
    if (RG.map) { try { RG.map.remove(); } catch (e) {} RG.map = null; RG.styleReady = false; }
    regionEnsure();
  }

  /* ── 지역 지도 초기화 (관심 아파트 지도와 별개 인스턴스, 같은 지연 로딩·바탕지도) ── */
  function regionMapInit() {
    if (RG.map) return Promise.resolve();
    if (!window.maplibregl) return Promise.reject(new Error('lib'));
    var el = $('#rgMapEl');
    if (!el) return Promise.reject(new Error('el'));
    var map = new maplibregl.Map({
      container: el,
      style: MAP_STYLE_URL,
      center: [127.02, 37.55],
      zoom: 9.2,
      minZoom: 7, maxZoom: 17,
      attributionControl: false,
      dragRotate: false, pitchWithRotate: false, touchPitch: false,
      fadeDuration: 0,
      maxPitch: 0,
      renderWorldCopies: false
    });
    RG.map = map;
    try {
      map.addControl(new maplibregl.AttributionControl({
        compact: true, customAttribution: '지도 © OpenFreeMap · OpenStreetMap | 경계 KOSTAT 2018 | 단지·호가·실거래 리치고'
      }));
    } catch (e) {}
    try { map.touchZoomRotate.disableRotation(); } catch (e) {}
    return new Promise(function (res, rej) {
      var done = false;
      var to = setTimeout(function () { if (!done) { done = true; rej(new Error('style-timeout')); } }, 20000);
      map.on('load', function () {
        if (done) return; done = true; clearTimeout(to);
        try { regionMapLayers(map); } catch (e) { rej(e); return; }
        RG.styleReady = true;
        map.on('click', regionMapClick);
        map.on('moveend', regionMapPinsSoon);
        map.on('zoomend', regionMapPinsSoon);
        res();
      });
      map.on('error', function () { if (!done) { done = true; clearTimeout(to); rej(new Error('style')); } });
    });
  }
  function regionMapLayers(map) {
    map.addSource('rg-regions', { type: 'geojson', data: RG.geo });
    var labels = { type: 'FeatureCollection', features: [] };
    RG.geo.features.forEach(function (f) {
      var p = f.properties;
      labels.features.push({
        type: 'Feature',
        properties: { key: p.key, gu: p.gu, sido: p.sido, price: p.medPyeong == null ? '–' : rgFmt(p.medPyeong) },
        geometry: { type: 'Point', coordinates: [p.lx, p.ly] }
      });
    });
    map.addSource('rg-labels', { type: 'geojson', data: labels });
    var fillColor = ['match', ['get', 'band']];
    RG_BANDS.forEach(function (b, i) { fillColor.push(i, b.color); });
    fillColor.push(RG_NO_COLOR);
    map.addLayer({
      id: 'rg-fill', type: 'fill', source: 'rg-regions',
      paint: { 'fill-color': fillColor, 'fill-opacity': 0.72, 'fill-antialias': true }
    });
    map.addLayer({
      id: 'rg-line', type: 'line', source: 'rg-regions',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#FFFFFF', 'line-width': 1.4, 'line-opacity': 0.9 }
    });
    map.addLayer({
      id: 'rg-sel', type: 'line', source: 'rg-regions',
      filter: ['==', ['get', 'key'], ''],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#1D4ED8', 'line-width': 3, 'line-opacity': 0.95 }
    });
    map.addLayer({
      id: 'rg-lab-name', type: 'symbol', source: 'rg-labels', minzoom: 7,
      layout: {
        'text-field': ['get', 'gu'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10, 9.5, 12.5, 12, 14],
        'text-anchor': 'center', 'text-max-width': 6, 'text-padding': 3,
        'text-allow-overlap': true, 'text-ignore-placement': true
      },
      paint: { 'text-color': '#1F2937', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2.2 }
    });
    map.addLayer({
      id: 'rg-lab-price', type: 'symbol', source: 'rg-labels', minzoom: 7,
      layout: {
        'text-field': ['get', 'price'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10, 9.5, 12, 12, 13.5],
        'text-anchor': 'center', 'text-offset': [0, 0.95], 'text-max-width': 8, 'text-padding': 3,
        'text-allow-overlap': true, 'text-ignore-placement': true
      },
      paint: { 'text-color': '#2563EB', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2.2 }
    });
  }

  /* ── 1단계: 지역 전체 ── */
  function regionShowSido(sido, first) {
    RG.sido = sido; RG.level = 'region'; RG.guKey = null;
    regionClearPins();
    regionHidePinCard();
    $$('#rgSidoSeg button').forEach(function (b) {
      var on = b.getAttribute('data-rg-sido') === sido;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    var back = $('#rgBack'), filter = $('#rgFilter'), fbtn = $('#rgFilterBtn');
    if (back) back.hidden = true;
    if (filter) { filter.hidden = true; filter.classList.remove('open'); }
    if (fbtn) fbtn.hidden = true;
    if (!RG.map || !RG.styleReady) return;
    var map = RG.map;
    map.setFilter('rg-fill', ['==', ['get', 'sido'], sido]);
    map.setFilter('rg-line', ['==', ['get', 'sido'], sido]);
    map.setFilter('rg-sel', ['==', ['get', 'key'], '']);
    /* 라벨도 고른 지역만 보여준다 (2026-12-11 사용자 요청: 서울을 보면 경기·인천 숫자가 안 보이게) */
    map.setFilter('rg-lab-name', ['==', ['get', 'sido'], sido]);
    map.setFilter('rg-lab-price', ['==', ['get', 'sido'], sido]);
    map.setLayoutProperty('rg-lab-name', 'visibility', 'visible');
    map.setLayoutProperty('rg-lab-price', 'visibility', 'visible');
    var bb = rgBboxOf(rgGuPolys(sido));
    if (bb) map.fitBounds(bb, { padding: first ? 30 : 40, duration: first ? 0 : 450, maxZoom: 10.2 });
    regionRenderLegend();
    scheduleBackGuard();
  }

  /* ── 지역 시세 필터 패널 열기/닫기 (2026-12-11 사용자 요청: 고른 뒤에는 스와이프나 ✕로 닫고 지도를 보게) ── */
  function regionShowFilter() {
    var f = $('#rgFilter'), b = $('#rgFilterBtn');
    if (f) { f.hidden = false; f.classList.add('open'); }
    if (b) b.hidden = true;
  }
  function regionCloseFilter() {
    var f = $('#rgFilter'), b = $('#rgFilterBtn');
    if (f) { f.hidden = true; f.classList.remove('open'); }
    if (b && RG.level === 'gu') b.hidden = false;
  }
  function regionSwipeCloseFilter(dir) {
    var f = $('#rgFilter');
    if (!f || f.hidden) return;
    f.classList.add(dir === 'right' ? 'rg-gone-right' : 'rg-gone');
    setTimeout(function () { f.classList.remove('rg-gone'); f.classList.remove('rg-gone-right'); regionCloseFilter(); regionRefitGu(); }, 280);
  }
  /* 필터 패널이 닫힌 뒤에는 구 전체가 보이게 지도를 다시 맞춘다 */
  function regionRefitGu() {
    if (!RG.map || RG.level !== 'gu' || !RG.guKey) return;
    var feat = rgPolyByKey(RG.guKey);
    if (!feat) return;
    var bb = rgBboxOf([feat]);
    if (bb) RG.map.fitBounds(bb, { padding: 40, duration: 300, maxZoom: 13.5 });
  }

  /* ── 2단계: 구 상세 ── */
  function regionOpenGu(key) {
    var feat = rgPolyByKey(key);
    if (!feat || !RG.map || !RG.styleReady) return;
    RG.level = 'gu'; RG.guKey = key;
    RG.pyeong = -1; RG.hh = 0; RG.dong = ''; RG.band = -1;
    regionHidePinCard();
    var p = feat.properties;
    var back = $('#rgBack');
    if (back) { back.hidden = false; back.textContent = '← ' + RG.sido + ' 전체 지도'; }
    var filter = $('#rgFilter'), fbtn = $('#rgFilterBtn');
    regionShowFilter();
    var map = RG.map;
    map.setFilter('rg-fill', ['==', ['get', 'key'], key]);
    map.setFilter('rg-line', ['==', ['get', 'key'], key]);
    map.setFilter('rg-sel', ['==', ['get', 'key'], key]);
    map.setLayoutProperty('rg-lab-name', 'visibility', 'none');
    map.setLayoutProperty('rg-lab-price', 'visibility', 'none');
    var bb = rgBboxOf([feat]);
    /* 필터 패널(292px)이 열려 있을 때는 구가 패널에 안 가리게 왼쪽 여백을 넓게 준다. 다만 화면이 좁으면
       여백이 지도를 축소시켜 버리므로(2026-12-11 확인) 지도 너비가 900px을 넘을 때만 적용한다 */
    var cw = map.getContainer().getBoundingClientRect().width;
    var padL = (cw > 900) ? 316 : 40;
    if (bb) map.fitBounds(bb, { padding: { top: 40, bottom: 40, left: padL, right: 40 }, duration: 450, maxZoom: 13.5 });
    regionRenderGuSelect(key);
    regionRenderFilters();
    scheduleBackGuard();
  }
  function regionBack() { regionShowSido(RG.sido); }
  function regionGuRows() {
    if (!RG.rows || !RG.guKey) return [];
    var gus = RG.gusByKey[RG.guKey] || [];
    return RG.rows.filter(function (r) {
      return r.sd === RG.sido && gus.indexOf(r.sgg) >= 0 && r.lat && r.lng;
    });
  }
  function regionFilteredRows(forPyeong) {
    var rows = regionGuRows();
    if (RG.dong) rows = rows.filter(function (r) { return r.emd === RG.dong; });
    if (RG.hh > 0) rows = rows.filter(function (r) { return (r.hh || 0) >= RG.hh; });
    if (!forPyeong && RG.pyeong >= 0) rows = rows.filter(function (r) { return rgPyeongBucket(r.p) === RG.pyeong; });
    return rows;
  }

  /* ── 구 상세 필터 렌더링 ── */
  function regionRenderGuSelect(key) {
    var sel = $('#rgGuSel');
    if (!sel) return;
    var opts = rgGuPolys(RG.sido).slice().sort(function (a, b) {
      return String(a.properties.gu).localeCompare(String(b.properties.gu), 'ko');
    });
    sel.innerHTML = opts.map(function (f) {
      return '<option value="' + esc(f.properties.key) + '"' + (f.properties.key === key ? ' selected' : '') + '>' +
        esc(f.properties.gu) + '</option>';
    }).join('');
    regionRenderDongSelect();
  }
  function regionRenderDongSelect() {
    var sel = $('#rgDongSel');
    if (!sel) return;
    var counts = {};
    regionGuRows().forEach(function (r) { counts[r.emd || ''] = (counts[r.emd || ''] || 0) + 1; });
    var dongs = Object.keys(counts).filter(function (d) { return d; })
      .sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b, 'ko'); });
    sel.innerHTML = '<option value="">전체 동</option>' + dongs.map(function (d) {
      return '<option value="' + esc(d) + '"' + (RG.dong === d ? ' selected' : '') + '>' +
        esc(d) + ' ' + counts[d] + '</option>';
    }).join('');
  }
  function regionRenderFilters() {
    var rows = regionGuRows();
    var empty = $('#rgEmpty');
    if (empty) empty.hidden = rows.length > 0;
    regionRenderDongSelect();
    /* 평형대 칩 개수: 동+세대수 필터 적용, 평형대 필터 적용 전 */
    var base = regionFilteredRows(true);
    var counts = [0, 0, 0, 0, 0];
    base.forEach(function (r) { var b = rgPyeongBucket(r.p); if (b >= 0) counts[b]++; });
    var chips = $('#rgPyeongChips');
    if (chips) {
      var h = '<button type="button" data-rg-pyeong="-1"' + (RG.pyeong < 0 ? ' class="on"' : '') + '>전체 ' + base.length + '</button>';
      RG_PYEONG_LABELS.forEach(function (lb, i) {
        h += '<button type="button" data-rg-pyeong="' + i + '"' + (RG.pyeong === i ? ' class="on"' : '') + '>' +
          lb + ' ' + counts[i] + '곳</button>';
      });
      chips.innerHTML = h;
    }
    $$('#rgHhChips button').forEach(function (b) {
      b.classList.toggle('on', Number(b.getAttribute('data-rg-hh')) === RG.hh);
    });
    $$('#rgBasisChips button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-rg-basis') === RG.basis);
    });
    regionRenderPins();
  }
  function regionRenderLegend() {
    var el = $('#rgLegend');
    if (!el) return;
    var counts = [0, 0, 0, 0, 0, 0, 0, 0];
    var title = '';
    if (RG.level === 'region') {
      title = '숫자 = 평당가 중앙값(만원/평) · 색 = 총액 구간';
      rgGuPolys(RG.sido).forEach(function (f) {
        var b = f.properties.band;
        counts[b == null ? 7 : b]++;
      });
    } else {
      title = '색 = 단지 가격 구간';
      regionFilteredRows(false).forEach(function (r) {
        var b = rgBandOf(rgRowPrice(r));
        counts[b < 0 ? 7 : b]++;
      });
      var shown = RG.markers.filter(function (m) { return m._shown; }).length;
      var total = regionFilteredRows(false).length;
      title += ' · ' + total + '개 단지 중 ' + shown + '개 표시';
      /* 선택한 가격대 강조 상태를 글자로도 밝혀 둔다 (2026-12-11 수정: 눌렀는지 안 눌렀는지 알기 어려웠음) */
      if (RG.band >= 0 && RG.band < RG_BANDS.length) title += ' · ' + RG_BANDS[RG.band].label + ' 강조 중';
      else if (RG.band === 7) title += ' · 가격 없음 강조 중';
    }
    var h = '<span class="lg lg-t">' + esc(title) + '</span>';
    RG_BANDS.forEach(function (b, i) {
      h += '<span class="lg"><i style="background:' + b.color + '"></i>' + b.label + ' <b>' + counts[i] + '</b></span>';
    });
    h += '<span class="lg"><i style="background:' + RG_NO_COLOR + '"></i>가격 없음 <b>' + counts[7] + '</b></span>';
    el.innerHTML = h;
  }
  function regionRenderBands() {
    var el = $('#rgBands');
    if (!el) return;
    var counts = [0, 0, 0, 0, 0, 0, 0, 0];
    regionFilteredRows(false).forEach(function (r) {
      var b = rgBandOf(rgRowPrice(r));
      counts[b < 0 ? 7 : b]++;
    });
    var h = '';
    RG_BANDS.forEach(function (b, i) {
      h += '<button type="button" class="rg-band' + (RG.band === i ? ' sel' : ' off') + '" data-rg-band="' + i + '">' +
        '<i style="background:' + b.color + '"></i>' + b.label + '<b>' + counts[i] + '</b></button>';
    });
    h += '<button type="button" class="rg-band' + (RG.band === 7 ? ' sel' : ' off') + '" data-rg-band="7">' +
      '<i style="background:' + RG_NO_COLOR + '"></i>가격 없음<b>' + counts[7] + '</b></button>';
    el.innerHTML = h;
  }

  /* ── 단지 핀 (뷰포트 컬링 + 개수 제한) ── */
  var rgPinTimer = null;
  function regionMapPinsSoon() {
    if (RG.level !== 'gu') return;
    clearTimeout(rgPinTimer);
    rgPinTimer = setTimeout(regionRenderPins, 120);
  }
  function regionClearPins() {
    RG.markers.forEach(function (m) { try { m.remove(); } catch (e) {} });
    RG.markers = [];
  }
  function regionRenderPins() {
    if (!RG.map || RG.level !== 'gu') return;
    regionClearPins();
    var rows = regionFilteredRows(false).slice().sort(function (a, b) { return (b.hh || 0) - (a.hh || 0); });
    var map = RG.map;
    var box = map.getContainer().getBoundingClientRect();
    var placed = [];
    var shown = 0;
    var CAP = 100, MIN_GAP = 12; /* 빽빽한 단지도 최대한 보여주고, 확대하면 벌어진다 (2026-12-11 수정: 60/30에서는 목동신시가지2단지처럼 가까운 단지가 잘렸음) */
    for (var i = 0; i < rows.length && shown < CAP; i++) {
      var r = rows[i];
      var pt = map.project([r.lng, r.lat]);
      if (pt.x < -20 || pt.y < -10 || pt.x > box.width + 20 || pt.y > box.height + 10) continue;
      var ok = true;
      for (var j = 0; j < placed.length; j++) {
        var dx = placed[j].x - pt.x, dy = placed[j].y - pt.y;
        if (Math.sqrt(dx * dx + dy * dy) < MIN_GAP) { ok = false; break; }
      }
      if (!ok) continue;
      placed.push(pt);
      var v = rgRowPrice(r);
      var band = rgBandOf(v);
      var el = document.createElement('div');
      el.className = 'rg-pin';
      el.style.background = rgBandColor(band);
      var match = RG.band < 0 || (RG.band === 7 ? band < 0 : band === RG.band);
      el.style.opacity = match ? '1' : '0.25';
      if (!match) el.classList.add('dim'); /* 강조 외 핀은 흐리고 채도도 낮춘다 (2026-12-11 수정) */
      el.innerHTML = '<span class="rg-pn">' + esc(r.name) + '</span><b>' +
        (v != null ? aptPinYo(v) : '가격 없음') + '</b>';
      (function (row, val) {
        el.addEventListener('click', function (e) {
          e.stopPropagation();
          regionShowPinCard(row, val);
        });
      })(r, v);
      var mk = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([r.lng, r.lat]).addTo(map);
      mk._shown = true;
      RG.markers.push(mk);
      shown++;
    }
    regionRenderBands();
    regionRenderLegend();
  }
  /* ── 지역 핀 카드: 평형별 시세 (옆 지도 일반 단지 카드와 똑같이 — 2026-12-11 사용자 요청)
       · 리치고 onepage → 평형 목록(최대 4) 먼저, 이어서 평형별 단지 페이지(실거래 내역)
       · 인덱스 id가 리치고 단지 id와 같아(목동신시가지2단지 a2DWSQp 확인) 같은 함수를 그대로 쓴다 */
  var RG_PIN_SEQ = 0;
  function regionPinTableRows(types, state) {
    if (!types || !types.length) {
      var msg = state === 'loading' ? '불러오는 중…' : (state === 'fail' ? '평형별 시세를 불러오지 못했어요' : '평형별 시세 없음');
      return '<div class="pc-pt-r"><span class="p">-</span><span class="hq">-</span><span class="tr"><i>' + msg + '</i></span></div>';
    }
    return types.map(function (t) {
      var v = aptTradeVals(t);
      var tr = v.trade != null ? aptPinYo(v.trade) : '<i>실거래 없음</i>';
      return '<div class="pc-pt-r">' +
        '<span class="p">' + (t.p ? t.p + '평' : '-') + '</span>' +
        '<span class="hq">' + (v.low != null ? aptPinYo(v.low) : '-') + '</span>' +
        '<span class="tr">' + tr + '</span>' +
      '</div>';
    }).join('');
  }
  function regionPinPaint(seq, types, state) {
    if (seq !== RG_PIN_SEQ) return;
    var box = $('#rgPinPyeong');
    if (!box) return;
    box.innerHTML = '<div class="pc-pt-h"><span>평형</span><span>최저호가</span><span>실거래가</span></div>' + regionPinTableRows(types, state);
  }
  function regionPinLive(r, seq) {
    if (!r || !r.id) { regionPinPaint(seq, [], 'fail'); return; }
    aptLiveOnepage(r.id).then(function (op) {
      if (seq !== RG_PIN_SEQ) return null;
      var types = [];
      try { types = aptLiveTypes(op, []); } catch (e) { types = []; }
      if (!types.length) throw new Error('no-types');
      regionPinPaint(seq, types, 'ok');
      var jobs = types.map(function (t) {
        return aptLivePage(r.id, t.p).then(function (pp) { aptLiveMerge(t, pp); return true; }).catch(function () { return false; });
      });
      return Promise.all(jobs).then(function () {
        if (seq !== RG_PIN_SEQ) return;
        regionPinPaint(seq, types, 'ok');
      });
    }).catch(function () {
      regionPinPaint(seq, [], 'fail');
    });
  }
  function regionShowPinCard(r, v) {
    var card = $('#rgPinCard');
    if (!card) return;
    RG_PIN_SEQ++;
    var seq = RG_PIN_SEQ;
    var pp = (v != null && r.p) ? Math.round(v / r.p).toLocaleString() + '만원/평' : '–';
    card.innerHTML = '<button class="pc-x" type="button" aria-label="닫기">✕</button>' +
      '<h4>' + esc(r.name) + '</h4>' +
      '<div class="pc-sub">' + esc(r.sd + ' ' + r.sgg + ' ' + r.emd) + ' · ' + (r.hh ? Number(r.hh).toLocaleString() + '세대' : '세대수 미상') +
      ' · 대표 ' + (r.p ? r.p + '평' : '–') + '</div>' +
      '<div class="pc-rows">' +
      '<span>실거래가 <b>' + (r.trade != null ? aptPinYo(r.trade) : '–') + '</b></span>' +
      '<span>최저호가 <b>' + (r.hq != null ? aptPinYo(r.hq) : '–') + '</b></span>' +
      '<span>평당가 <b>' + pp + '</b></span>' +
      '<span>기준 <b>' + (RG.basis === 'trade' ? '실거래가' : '최저호가') + '</b></span>' +
      '</div>' +
      '<div class="pc-pt" id="rgPinPyeong">' +
        '<div class="pc-pt-h"><span>평형</span><span>최저호가</span><span>실거래가</span></div>' +
        regionPinTableRows([], 'loading') +
      '</div>';
    card.hidden = false;
    var x = card.querySelector('.pc-x');
    if (x) x.addEventListener('click', function () { regionHidePinCard(); });
    regionPinLive(r, seq);
  }
  function regionHidePinCard() { var c = $('#rgPinCard'); if (c) c.hidden = true; }

  function regionMapClick(e) {
    if (!RG.map) return;
    if (RG.level === 'gu') { regionHidePinCard(); return; }
    var feats = RG.map.queryRenderedFeatures(e.point, { layers: ['rg-fill'] });
    if (feats && feats.length) {
      var key = feats[0].properties.key;
      if (key) regionOpenGu(key);
    }
  }

  /* ── 이벤트 연결 (한 번만) ── */
  function regionWire() {
    if (RG.wired) return;
    RG.wired = true;
    document.addEventListener('click', function (e) {
      var t = e.target;
      var sidoBtn = t.closest ? t.closest('[data-rg-sido]') : null;
      if (sidoBtn) {
        var s = sidoBtn.getAttribute('data-rg-sido');
        if (s !== RG.sido || RG.level !== 'region') regionShowSido(s);
        return;
      }
      if (t.closest && t.closest('#rgBack')) { regionBack(); return; }
      if (t.closest && t.closest('#rgRetry')) { regionRetry(); return; }
      if (t.closest && t.closest('#rgFilterBtn')) {
        var f = $('#rgFilter');
        if (f && !f.hidden) { regionCloseFilter(); regionRefitGu(); }
        else regionShowFilter();
        return;
      }
      if (t.closest && t.closest('#rgFilterX')) { regionCloseFilter(); regionRefitGu(); return; }
      var hhBtn = t.closest ? t.closest('[data-rg-hh]') : null;
      if (hhBtn && RG.level === 'gu') { RG.hh = Number(hhBtn.getAttribute('data-rg-hh')); regionRenderFilters(); return; }
      var basisBtn = t.closest ? t.closest('[data-rg-basis]') : null;
      if (basisBtn && RG.level === 'gu') { RG.basis = basisBtn.getAttribute('data-rg-basis'); regionRenderFilters(); return; }
      var pyBtn = t.closest ? t.closest('[data-rg-pyeong]') : null;
      if (pyBtn && RG.level === 'gu') { RG.pyeong = Number(pyBtn.getAttribute('data-rg-pyeong')); regionRenderFilters(); return; }
      var bandBtn = t.closest ? t.closest('[data-rg-band]') : null;
      if (bandBtn && RG.level === 'gu') {
        var b = Number(bandBtn.getAttribute('data-rg-band'));
        RG.band = (RG.band === b) ? -1 : b;
        regionRenderPins();
        return;
      }
    });
    var guSel = $('#rgGuSel');
    if (guSel) guSel.addEventListener('change', function () { if (guSel.value) regionOpenGu(guSel.value); });
    var dongSel = $('#rgDongSel');
    if (dongSel) dongSel.addEventListener('change', function () { RG.dong = dongSel.value; regionRenderFilters(); });
    /* 필터 패널 스와이프로 닫기: 좌우로 밀면 패널이 손가락을 따라가다 사라진다 (2026-12-11 사용자 요청).
       위·아래로 미는 동작은 닫히지 않고 패널 내용 스크롤로 쓴다 */
    var rf = $('#rgFilter');
    if (rf && !RG.swipeWired) {
      RG.swipeWired = true;
      var sw = null;
      rf.addEventListener('touchstart', function (e) {
        if (e.touches.length === 1) sw = { x: e.touches[0].clientX, y: e.touches[0].clientY, dir: null };
      }, { passive: true });
      rf.addEventListener('touchmove', function (e) {
        if (!sw) return;
        var dx = e.touches[0].clientX - sw.x, dy = e.touches[0].clientY - sw.y;
        if (!sw.dir) {
          if (dx < -8 && Math.abs(dx) > Math.abs(dy) * 1.2) sw.dir = 'left';
          else if (dx > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) sw.dir = 'right';
          else return;
        }
        rf.classList.add('rg-swiping');
        if (sw.dir === 'left') rf.style.transform = 'translateX(' + Math.min(0, Math.max(dx, -320)) + 'px)';
        else if (sw.dir === 'right') rf.style.transform = 'translateX(' + Math.max(0, Math.min(dx, 320)) + 'px)';
      }, { passive: true });
      rf.addEventListener('touchend', function (e) {
        if (!sw) return;
        var dx = (e.changedTouches[0] ? e.changedTouches[0].clientX : sw.x) - sw.x;
        rf.classList.remove('rg-swiping');
        rf.style.transform = '';
        if (sw.dir === 'left' && dx < -70) regionSwipeCloseFilter('left');
        else if (sw.dir === 'right' && dx > 70) regionSwipeCloseFilter('right');
        sw = null;
      }, { passive: true });
    }
  }

  function rnEnsure() {
    if (RN.loaded || RN.loading) { if (RN.loaded) rnRender(); return; }
    RN.loading = true;
    var box = $('#rnList');
    if (box) box.innerHTML = '<div class="rn-empty">부동산 뉴스를 불러오는 중…</div>';
    fetch(RN_URL + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        RN.data = j; RN.loaded = true; RN.loading = false;
        rnRender();
        if (RN.readyCbs) { RN.readyCbs.splice(0).forEach(function (f) { f(true); }); }
      })
      .catch(function () {
        RN.loading = false;
        if (box) box.innerHTML = '<div class="rn-empty">부동산 뉴스를 불러오지 못했어요.<br>잠시 뒤 다시 열어 주세요.</div>';
        if (RN.readyCbs) { RN.readyCbs.splice(0).forEach(function (f) { f(false); }); }
      });
  }

  function rnItems() { return (RN.data && RN.data.items) || []; }
  function rnItem(id) { return rnItems().filter(function (x) { return x.id === id; })[0] || null; }
  function rnFigs(it) { return ((it && it.blocks) || []).filter(function (b) { return b.t === 'fig'; }); }

  function rnBlocks(it) {
    var figs = rnFigs(it);
    var h = '';
    (it.blocks || []).forEach(function (b) {
      if (b.t === 'lead' || b.t === 'note') {
        h += '<p class="rn-lead">' + rnFmt(b.text) + '</p>';
      } else if (b.t === 'glance') {
        h += '<div class="rn-glance"><span class="hd">' + esc(b.h || '한눈에 보는 요약') + '</span>';
        if (b.stats && b.stats.length) {
          h += '<div class="stats">' + b.stats.map(function (s) {
            return '<div class="st' + (s.tone ? ' ' + s.tone : '') + '"><span class="v">' + esc(s.v) + '</span><span class="k">' + esc(s.k) + '</span></div>';
          }).join('') + '</div>';
        }
        if (b.lines && b.lines.length) {
          h += '<ul>' + b.lines.map(function (l) { return '<li>' + rnFmt(l) + '</li>'; }).join('') + '</ul>';
        }
        h += '</div>';
      } else if (b.t === 'point') {
        h += '<div class="rn-pt"><span class="tag"><i>' + esc(b.no || '') + '</i>' + esc(b.tag || '') + '</span>' +
          '<h3>' + rnFmt(b.h) + '</h3>';
        if (b.body && b.body.length) {
          h += '<ul>' + b.body.map(function (l) { return '<li>' + rnFmt(l) + '</li>'; }).join('') + '</ul>';
        }
        if (b.foot) h += '<p class="foot">' + rnFmt(b.foot) + '</p>';
        h += '</div>';
      } else if (b.t === 'fig') {
        var fi = figs.indexOf(b);
        h += '<div class="rn-fig">' +
          '<button class="rn-fig-im" type="button" data-rn-fig="' + esc(it.id + ':' + fi) + '" aria-label="' + esc(b.title || '그림') + ' 크게 보기">' +
            '<img src="' + esc(b.src) + '" alt="' + esc(b.alt || b.title || '') + '" loading="lazy" decoding="async">' +
            '<span class="zb">🔍 탭해서 확대</span>' +
          '</button>' +
          (b.title ? '<h4 class="rn-fig-t">' + rnFmt(b.title) + '</h4>' : '') +
          (b.cap ? '<p class="rn-fig-cap">' + rnFmt(b.cap) + '</p>' : '') +
          ((b.how && b.how.length)
            ? '<div class="rn-how"><span class="hd">이렇게 읽으세요</span><ul>' +
              b.how.map(function (l) { return '<li>' + rnFmt(l) + '</li>'; }).join('') + '</ul></div>'
            : '') +
          (b.why ? '<p class="rn-why">→ ' + rnFmt(b.why) + '</p>' : '') +
        '</div>';
      } else if (b.t === 'table') {
        h += '<div class="rn-tb"><div class="hd">' + rnFmt(b.h) + '</div><table><thead><tr>' +
          (b.cols || []).map(function (c) { return '<th>' + rnFmt(c) + '</th>'; }).join('') +
          '</tr></thead><tbody>' +
          (b.rows || []).map(function (r) {
            return '<tr>' + r.map(function (c, i) { return '<td>' + (i === 0 ? esc(c) : rnFmt(c)) + '</td>'; }).join('') + '</tr>';
          }).join('') + '</tbody></table>' +
          (b.note ? '<div class="nt">' + rnFmt(b.note) + '</div>' : '') + '</div>';
      } else if (b.t === 'terms') {
        h += '<div class="rn-terms"><div class="hd">' + esc(b.h || '알아두면 좋은 말') + '</div><dl>' +
          (b.items || []).map(function (x) { return '<dt>' + esc(x.w) + '</dt><dd>' + rnFmt(x.d) + '</dd>'; }).join('') +
          '</dl></div>';
      } else if (b.t === 'end') {
        h += '<div class="rn-end"><span class="hd">' + esc(b.h || '정리') + '</span>' +
          (b.lines || []).map(function (l) { return '<p>' + rnFmt(l) + '</p>'; }).join('') + '</div>';
      } else if (b.t === 'src') {
        h += '<p class="rn-src">' + rnFmt(b.text) + '</p>';
      }
    });
    return h;
  }

  function rnRender() {
    var box = $('#rnList');
    if (!box) return;
    var items = rnItems();
    if (!items.length) { box.innerHTML = '<div class="rn-empty">아직 쌓인 부동산 소식이 없어요.</div>'; return; }
    var h = '<div class="rn-top"><span>월간 모멘텀 · 리치고 · 호갱노노 소식 중 골랐어요</span><span class="sp"></span><span>총 ' + items.length + '건</span></div>';
    h += items.map(function (it) {
      var open = RN.open === it.id;
      return '<article class="rn-card' + (open ? ' open' : '') + '" data-rn-card="' + esc(it.id) + '">' +
        '<button class="rn-head" type="button" data-rn-toggle="' + esc(it.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
          '<span class="rn-thumb"><img src="' + esc(it.thumb) + '" alt="" loading="lazy" decoding="async"></span>' +
          '<span class="rn-ht">' +
            '<span class="rn-meta"><em>' + esc(it.src || '부동산 뉴스') + '</em><i>' + esc(it.dateLabel || it.date || '') + '</i></span>' +
            '<b class="rn-title">' + rnFmt(it.title) + '</b>' +
            '<span class="rn-sub">' + rnFmt(it.sub || '') + '</span>' +
            ((it.tags && it.tags.length)
              ? '<span class="rn-tags">' + it.tags.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</span>'
              : '') +
          '</span>' +
        '</button>' +
        '<button class="rn-more" type="button" data-rn-toggle="' + esc(it.id) + '">' + (open ? '접기 ▴' : '자세히 보기 ▾') + '</button>' +
        '<div class="rn-body"' + (open ? '' : ' hidden') + '>' + rnBlocks(it) + '</div>' +
      '</article>';
    }).join('');
    h += '<p class="rn-foot">새 부동산 소식이 들어오면 이 탭에 카드로 하나씩 쌓입니다. 카드를 누르면 그림과 해설까지 펼쳐져요.</p>';
    box.innerHTML = h;
  }

  function rnToggle(id) {
    var card = document.querySelector('[data-rn-card="' + id + '"]');
    var body = card && card.querySelector('.rn-body');
    if (!card || !body) return;
    var open = body.hasAttribute('hidden');
    if (open) { body.removeAttribute('hidden'); card.classList.add('open'); }
    else { body.setAttribute('hidden', ''); card.classList.remove('open'); }
    RN.open = open ? id : '';
    $$('[data-rn-toggle="' + id + '"]').forEach(function (b) {
      b.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (b.classList.contains('rn-more')) b.textContent = open ? '접기 ▴' : '자세히 보기 ▾';
    });
    if (open) {
      var y = card.getBoundingClientRect().top + window.pageYOffset - 66;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  }

  /* ── 🖼 그림 확대 뷰어 — 전체화면 · 핀치 줌(최대 5배) · 드래그 · 좌우로 다음 그림
     지면 뷰어(PPV)와 같은 조작감이지만 뉴스 그림만 담당하는 별도 상태를 쓴다 */
  var RNV = { on: false, id: '', imgs: [], i: 0, s: 1, x: 0, y: 0, w: 0, h: 0, iw: 1, ih: 1,
    pts: {}, pn: 0, drag: null, pinch: null, tap: null, lastTap: null, hintT: 0 };
  var RNV_MAX = 5;

  function rnv$(id) { return document.getElementById(id); }
  function rnvStageSize() {
    var st = rnv$('rnvStage');
    return st ? { w: st.clientWidth, h: st.clientHeight } : { w: 0, h: 0 };
  }
  function rnvFit() {
    var pf = rnv$('rnvFrame'), st = rnvStageSize();
    if (!pf || !st.w || !st.h) return;
    var k = Math.min(st.w / (RNV.iw || 1), st.h / (RNV.ih || 1));
    RNV.w = Math.round(RNV.iw * k);
    RNV.h = Math.round(RNV.ih * k);
    pf.style.width = RNV.w + 'px';
    pf.style.height = RNV.h + 'px';
    pf.style.left = Math.round((st.w - RNV.w) / 2) + 'px';
    pf.style.top = Math.round((st.h - RNV.h) / 2) + 'px';
  }
  function rnvClamp() {
    var st = rnvStageSize();
    var vw = RNV.w * RNV.s, vh = RNV.h * RNV.s;
    var mx = Math.max(0, (vw - st.w) / 2 + 12), my = Math.max(0, (vh - st.h) / 2 + 12);
    if (RNV.s <= 1.001) { RNV.x = 0; RNV.y = 0; return; }
    if (RNV.x > mx) RNV.x = mx;
    if (RNV.x < -mx) RNV.x = -mx;
    if (RNV.y > my) RNV.y = my;
    if (RNV.y < -my) RNV.y = -my;
  }
  function rnvApply() {
    var pf = rnv$('rnvFrame');
    if (!pf) return;
    pf.style.transform = 'translate3d(' + RNV.x.toFixed(1) + 'px,' + RNV.y.toFixed(1) + 'px,0) scale(' + RNV.s.toFixed(4) + ')';
    var z = rnv$('rnvZoom');
    if (z) z.textContent = '×' + RNV.s.toFixed(1);
    var st = rnv$('rnvStage');
    if (st) st.classList.toggle('zoomed', RNV.s > 1.02);
  }
  function rnvZoomAt(ns, px, py) {
    ns = Math.min(RNV_MAX, Math.max(1, ns));
    var st = rnvStageSize();
    var cx = st.w / 2, cy = st.h / 2;
    var ux = (px - cx - RNV.x) / RNV.s, uy = (py - cy - RNV.y) / RNV.s;
    RNV.s = ns;
    RNV.x = px - cx - ux * ns;
    RNV.y = py - cy - uy * ns;
    rnvClamp();
    rnvApply();
  }
  function rnvReset() { RNV.s = 1; RNV.x = 0; RNV.y = 0; rnvClamp(); rnvApply(); }

  function rnvShow(i) {
    var im = RNV.imgs[i];
    if (!im) return;
    RNV.i = i;
    RNV.s = 1; RNV.x = 0; RNV.y = 0;
    RNV.iw = im.iw || 1600; RNV.ih = im.ih || 1050;
    var it = rnItem(RNV.id);
    var t = rnv$('rnvTitle'), s = rnv$('rnvSub'), img = rnv$('rnvImg'), ld = rnv$('rnvLoad');
    if (t) t.textContent = (it && it.src ? it.src + ' ' + (it.dateLabel || '') : '부동산 뉴스');
    if (s) s.textContent = '그림 ' + (i + 1) + ' / ' + RNV.imgs.length;
    var box = rnv$('rnvPills');
    if (box) {
      box.innerHTML = RNV.imgs.map(function (x, k) {
        return '<button type="button" class="ppv-pill' + (k === i ? ' on' : '') + '" data-rnv-page="' + k + '" aria-pressed="' + (k === i) + '">' + (k + 1) + ' 그림</button>';
      }).join('');
    }
    var pv = rnv$('rnvPrev'), nx = rnv$('rnvNext');
    if (pv) pv.disabled = i <= 0;
    if (nx) nx.disabled = i >= RNV.imgs.length - 1;
    rnvFit();
    rnvApply();
    if (ld) { ld.classList.remove('err'); ld.classList.add('on'); ld.innerHTML = '<i></i>그림 불러오는 중…'; }
    if (img) {
      img.onload = function () {
        if (img.naturalWidth) { RNV.iw = img.naturalWidth; RNV.ih = img.naturalHeight; }
        rnvFit(); rnvClamp(); rnvApply();
        if (ld) ld.classList.remove('on');
      };
      img.onerror = function () {
        if (ld) { ld.classList.remove('on'); ld.classList.add('err'); ld.innerHTML = '<b>그림을 불러오지 못했어요</b><span>잠시 뒤 다시 열어 주세요</span>'; }
      };
      img.alt = im.alt || im.title || '부동산 뉴스 그림';
      img.src = im.src;
      if (img.complete && img.naturalWidth && img.getAttribute('src') === im.src) img.onload();
    }
  }

  function rnvOpen(id, figs, i) {
    var v = rnv$('rnv');
    if (!v || !figs || !figs.length) return;
    RNV.on = true; RNV.id = id; RNV.imgs = figs; RNV.i = 0;
    v.classList.add('open');
    v.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    rnvShow(i || 0);
    var hint = rnv$('rnvHint');
    if (hint) {
      hint.classList.add('on');
      clearTimeout(RNV.hintT);
      RNV.hintT = setTimeout(function () { hint.classList.remove('on'); }, 3800);
    }
  }
  function rnvClose() {
    var v = rnv$('rnv');
    RNV.on = false;
    RNV.pts = {}; RNV.pn = 0; RNV.drag = null; RNV.pinch = null; RNV.tap = null;
    if (v) { v.classList.remove('open'); v.setAttribute('aria-hidden', 'true'); }
    if (!$('.ov.open')) document.body.style.overflow = '';
  }
  function rnvStep(k) {
    var i = RNV.i + k;
    if (i < 0 || i >= RNV.imgs.length) return;
    rnvShow(i);
  }
  function rnOpenFig(key) {
    var parts = String(key).split(':');
    var id = parts.slice(0, -1).join(':');
    var idx = parseInt(parts[parts.length - 1], 10) || 0;
    var it = rnItem(id);
    if (!it) return;
    rnvOpen(id, rnFigs(it), idx);
  }

  /* 그림 제스처 — 포인터 하나로 터치·마우스 모두 */
  (function rnvGestures() {
    document.addEventListener('pointerdown', function (e) {
      var st = e.target && e.target.closest ? e.target.closest('#rnvStage') : null;
      if (!st || !RNV.on) return;
      RNV.pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      RNV.pn = Object.keys(RNV.pts).length;
      var r = st.getBoundingClientRect();
      if (RNV.pn === 1) {
        RNV.drag = { x0: e.clientX, y0: e.clientY, sx: RNV.x, sy: RNV.y, moved: 0, t: Date.now() };
        RNV.tap = { x: e.clientX - r.left, y: e.clientY - r.top, t: Date.now(), moved: 0 };
      } else if (RNV.pn === 2) {
        var ids = Object.keys(RNV.pts), a = RNV.pts[ids[0]], b = RNV.pts[ids[1]];
        RNV.pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: RNV.s, x0: RNV.x, y0: RNV.y,
          mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top };
        RNV.drag = null;
        rnvClamp();
      }
    }, { passive: true });

    document.addEventListener('pointermove', function (e) {
      if (!RNV.on || !RNV.pts[e.pointerId]) return;
      RNV.pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      var st = rnv$('rnvStage');
      if (!st) return;
      var r = st.getBoundingClientRect();
      if (RNV.pinch && RNV.pn >= 2) {
        var ids = Object.keys(RNV.pts), a = RNV.pts[ids[0]], b = RNV.pts[ids[1]];
        var d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        var ns = Math.min(RNV_MAX, Math.max(1, RNV.pinch.s0 * (d / RNV.pinch.d0)));
        var mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
        RNV.s = ns;
        RNV.x = mx - r.width / 2 - ((RNV.pinch.mx - r.width / 2 - RNV.pinch.x0) / RNV.pinch.s0) * ns;
        RNV.y = my - r.height / 2 - ((RNV.pinch.my - r.height / 2 - RNV.pinch.y0) / RNV.pinch.s0) * ns;
        rnvClamp();
        rnvApply();
        if (RNV.tap) RNV.tap.moved = 99;
        return;
      }
      if (RNV.drag) {
        var dx = e.clientX - RNV.drag.x0, dy = e.clientY - RNV.drag.y0;
        RNV.drag.moved = Math.max(RNV.drag.moved, Math.abs(dx) + Math.abs(dy));
        if (RNV.tap) RNV.tap.moved = RNV.drag.moved;
        if (RNV.s > 1.02) {
          RNV.x = RNV.drag.sx + dx;
          RNV.y = RNV.drag.sy + dy;
          rnvClamp();
          rnvApply();
        }
      }
    }, { passive: true });

    function endPointer(e) {
      if (!RNV.on) { RNV.pts = {}; RNV.pn = 0; return; }
      var had = RNV.pts[e.pointerId];
      delete RNV.pts[e.pointerId];
      RNV.pn = Object.keys(RNV.pts).length;
      if (RNV.pn < 2) RNV.pinch = null;
      if (RNV.pn === 1) {
        var left = Object.keys(RNV.pts)[0], lp = RNV.pts[left];
        RNV.drag = { x0: lp.x, y0: lp.y, sx: RNV.x, sy: RNV.y, moved: 99, t: Date.now() };
      }
      if (!had) return;
      if (RNV.drag) {
        var dx = e.clientX - RNV.drag.x0, dy = e.clientY - RNV.drag.y0;
        var quick = Date.now() - RNV.drag.t < 320;
        /* 원래 크기에서 좌우로 밀면 다음·이전 그림 */
        if (RNV.s <= 1.02 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          rnvStep(dx < 0 ? 1 : -1);
          RNV.drag = null; RNV.tap = null;
          return;
        }
        /* 두 번 탭 = 확대/복귀 */
        if (RNV.tap && RNV.tap.moved < 10 && quick) {
          var now = Date.now(), lt = RNV.lastTap;
          if (lt && now - lt.t < 340 && Math.abs(RNV.tap.x - lt.x) < 44 && Math.abs(RNV.tap.y - lt.y) < 44) {
            if (RNV.s > 1.3) rnvReset();
            else rnvZoomAt(2.6, RNV.tap.x, RNV.tap.y);
            RNV.lastTap = null; RNV.tap = null; RNV.drag = null;
            return;
          }
          RNV.lastTap = { t: now, x: RNV.tap.x, y: RNV.tap.y };
        }
      }
      RNV.drag = null;
    }
    document.addEventListener('pointerup', endPointer, { passive: true });
    document.addEventListener('pointercancel', endPointer, { passive: true });

    /* 데스크톱 휠 확대 */
    document.addEventListener('wheel', function (e) {
      if (!RNV.on) return;
      var st = e.target && e.target.closest ? e.target.closest('#rnvStage') : null;
      if (!st) return;
      e.preventDefault();
      var r = st.getBoundingClientRect();
      rnvZoomAt(RNV.s * (e.deltaY < 0 ? 1.14 : 0.88), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    document.addEventListener('gesturestart', function (e) { if (RNV.on) e.preventDefault(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && RNV.on) rnvClose(); });
  })();

  /* 뉴스 탭·카드·그림 클릭 */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var tab = t.closest('[data-apttab]');
    if (tab) { e.preventDefault(); aptTab(tab.getAttribute('data-apttab')); return; }
    var tg = t.closest('[data-rn-toggle]');
    if (tg) { rnToggle(tg.getAttribute('data-rn-toggle')); return; }
    var fg = t.closest('[data-rn-fig]');
    if (fg) { rnOpenFig(fg.getAttribute('data-rn-fig')); return; }
    var pg = t.closest('[data-rnv-page]');
    if (pg) { rnvShow(parseInt(pg.getAttribute('data-rnv-page'), 10) || 0); return; }
    if (t.closest('#rnvClose')) { rnvClose(); return; }
    if (t.closest('#rnvZoom')) {
      var st = rnvStageSize();
      if (RNV.s > 1.3) rnvReset(); else rnvZoomAt(2.4, st.w / 2, st.h / 2);
      return;
    }
    if (t.closest('#rnvPrev')) { rnvStep(-1); return; }
    if (t.closest('#rnvNext')) { rnvStep(1); return; }
  });

  // 점검용 (앱 화면에는 영향 없음): 근무 판정·날씨 동네를 콘솔에서 확인
  window.PO = {
    isOnDutyNow: isOnDutyNow,
    memoCmd: memoCmdOf,                        // 점검용 — 메모가 무슨 명령으로 읽히는지 (2026-12-02)
    drawerOrder: drOrderKeys,                  // 점검용 — 서랍에 저장된 차례
    memoRun: memoRun,
    reNews: {
      /* 점검용 — 부동산 뉴스 탭 열기·상태·그림 뷰어 상태 (2026-12-08) */
      open: function (tab) { go('apts'); aptTab(tab || 'news'); return RN.loaded ? rnItems().length : 'loading'; },
      state: function () {
        var pn = $('#aptPaneNews');
        return { loaded: RN.loaded, items: rnItems().length, open: RN.open,
                 tab: pn && !pn.hidden ? 'news' : 'price', title: $('#aptTitleNews') ? !$('#aptTitleNews').hidden : null };
      },
      items: function () { return rnItems().map(function (i) { return { id: i.id, title: i.title, figs: rnFigs(i).length }; }); },
      toggle: rnToggle,
      fig: rnOpenFig,
      view: function () { return { on: RNV.on, i: RNV.i, s: RNV.s, n: RNV.imgs.length, w: RNV.w, h: RNV.h, src: rnv$('rnvImg') ? rnv$('rnvImg').getAttribute('src') : null }; },
      close: rnvClose
    },
    marketMode: marketModeNow,
    marketDbg: function () {               // 점검용 — 실시간 시세·장 상태 문구
      return {
        liveKeys: Object.keys(LIVE).length, live: LIVE,
        krStatus: LIVE_KR.status || '', krSeenAgo: LIVE_KR.seen ? Math.round((Date.now() - LIVE_KR.seen) / 1000) + 's' : null,
        asOf: (data && data.market && data.market.asOf) || '',
        marketLive: (data && data.marketLive) || null,
        hero: (data && data.market && data.market.hero) || null,
        label: marketHeroLabel(), kr: krStateText(), us: usStateText()
      };
    },
    tickerState: tickerState,                  // 점검용 — 시각을 넣어 장 상태 판정을 시험한다 (2026-12-03)
    tickerNow: function () {
      return ['kr', 'us', 'btc'].map(function (k) {
        var t = k === 'btc' ? null : tzParts(k === 'kr' ? 'Asia/Seoul' : 'America/New_York');
        return { kind: k, parts: t, state: tickerSession(k) };
      });
    },
    weatherPlace: function () { return wxPlaceNow(); },
    weatherInstant: function () { return { place: wxInstantPlace(), url: wxUrl(wxInstantPlace()) }; },
    geoCache: wxCacheRead,
    gpsRefresh: gpsRefreshQuiet,
    weatherState: function () { return { key: WX.key, name: WX.name, temp: WX.temp, src: WX.src, loadKey: WX.loadKey }; },
    weatherUrl: function () { return wxUrl(wxPlaceNow()); },
    refreshWeather: function () { return fetchWeather(); },
    plain: function () {
      var mb = MAP.map ? MAP.map.getBounds() : null;
      return { n: PLAIN.n, state: MAP.plainState,
               mapBox: mb ? [mb.getSouth().toFixed(3), mb.getWest().toFixed(3), mb.getNorth().toFixed(3), mb.getEast().toFixed(3)] : null,
               zoom: MAP.map ? MAP.map.getZoom() : null };
    },
    ml: function () { return MAP.map; },
    mapJump: function (lng, lat, z) { if (MAP.map) { MAP.map.jumpTo({ center: [lng, lat], zoom: z }); setTimeout(aptMapTier, 200); } },
    mapInfo: function () {
      if (!MAP.map) return null;
      var c = MAP.map.getCenter();
      return { lat: +c.lat.toFixed(4), lng: +c.lng.toFixed(4), zoom: +MAP.map.getZoom().toFixed(2),
               mode: MAP.mode, pins: Object.keys(MAP.all).length, plain: PLAIN.n, style: MAP.styleReady };
    },
    /* 점검용 — 화면에 그려진 일반 아파트 아이콘·이름표의 화면 좌표 */
    plainLabels: function () {
      if (!MAP.map || !MAP.styleReady) return [];
      var out = [];
      try {
        MAP.map.queryRenderedFeatures({ layers: ['plain-name-hi', 'plain-name', 'plain-icon'] }).forEach(function (f) {
          var g = f.geometry || {};
          if (!g.coordinates) return;
          var s = MAP.map.project(g.coordinates);
          out.push({ id: f.properties.id, name: f.properties.name, layer: f.layer.id,
                     hhs: f.properties.hhs, x: Math.round(s.x), y: Math.round(s.y) });
        });
      } catch (e) {}
      return out;
    },
    /* 점검용 — 지도 하단 카드의 현재 내용 */
    cardInfo: function () {
      var b = $('#mapCard');
      return { on: !!b && b.classList.contains('on'),
               text: b ? b.innerText.replace(/\n+/g, ' | ').slice(0, 400) : '',
               plainId: PLAIN_CARD.p ? PLAIN_CARD.p.id : null,
               state: PLAIN_CARD.state, rows: PLAIN_CARD.types ? PLAIN_CARD.types.length : 0 };
    },
    tr: {
      translate: trTranslate,
      speak: trSpeak,
      state: function () { return { partner: TR.partner, speed: TR.speed, mine: TR.mine, theirs: TR.theirs, hist: TR.hist.length }; },
      say: trSayMine,
      hear: trSayTheirs,
      pick: trPick
    }
  };
  setInterval(renderSession, 60000);
  syncAppVersion();

  // 근무 알람 앱 실행이 막혀 돌아온 경우(?shift=1) 캘린더 탭으로 안내
  if (/[?&]shift=1/.test(location.search)) {
    try { history.replaceState(null, '', location.origin + location.pathname); } catch (e) {}
    setTimeout(function () { shiftFallback(); }, 400);
  }

  // 삼성 노트 인텐트가 막혀 메모 시트 폴백으로 돌아온 경우(?note=1) 새 입력창으로
  if (/[?&]note=1/.test(location.search)) {
    try { history.replaceState(null, '', location.origin + location.pathname); } catch (e) {}
    setTimeout(function () { openNotesSheet(); }, 350);
  }
})();
