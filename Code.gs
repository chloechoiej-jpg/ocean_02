/*************************************************************
 * 정답 보드판 · 영어 조별 퀴즈   (Google Apps Script 웹앱)
 * ------------------------------------------------------------
 * 선생님 화면 :  <배포 URL>?mode=teacher   (비밀번호 필요)
 * 조별 화면   :  <배포 URL>                (조를 골라서 사용)
 * 조 전용 링크:  <배포 URL>?g=g3           (선생님 화면에서 복사)
 *************************************************************/

/** 선생님 화면 비밀번호 — 반드시 바꿔서 쓰세요. */
var TEACHER_PIN = '1234';

var DEFAULT_POINTS = [30, 20, 10, 5, 5, 5];   // 1등 30, 2등 20, 3등 10, 그 아래 5
var DEFAULT_LIMIT  = 30;                      // 제한 시간(초)
var MAX_GROUPS     = 16;
var MAX_ANSWER_LEN = 300;

/* ─────────────────────── 조별 기기 자리 (1조 1기기) ─────────────────────── */

var CLAIM_TTL = 90 * 1000;    // 90초 동안 소식이 없으면 자리를 비웁니다
var CLAIM_BEAT = 20 * 1000;   // 접속 표시는 20초에 한 번만 갱신

function readClaims_() {
  try { return JSON.parse(props_().getProperty('CLAIMS') || '{}'); }
  catch (e) { return {}; }
}
function writeClaims_(c) {
  props_().setProperty('CLAIMS', JSON.stringify(c || {}));
}

/** 살아 있는 자리만 남기고 돌려줍니다. */
function liveClaims_() {
  var c = readClaims_(), now = Date.now(), out = {}, dropped = false;
  Object.keys(c).forEach(function (k) {
    if (c[k] && (now - (c[k].at || 0)) < CLAIM_TTL) out[k] = c[k];
    else dropped = true;
  });
  if (dropped) writeClaims_(out);
  return out;
}

/** 조 하나를 이 기기가 차지합니다. 이미 다른 기기가 쓰고 있으면 거절합니다. */
function apiClaim(gid, tok) {
  return withLock_(function () {
    var s = readState_();
    var exists = false;
    s.groups.forEach(function (g) { if (g.id === gid) exists = true; });
    if (!exists) return { ok: false, msg: '없는 조예요. 다시 골라 주세요.' };
    if (!tok) return { ok: false, msg: '기기를 확인하지 못했어요.' };

    var c = liveClaims_();
    var cur = c[gid];
    if (cur && cur.tok !== tok) {
      return { ok: false, msg: '이 조는 이미 다른 기기가 쓰고 있어요.' };
    }
    c[gid] = { tok: tok, at: Date.now() };
    writeClaims_(c);
    writeState_(s);          // 선생님 화면에 접속 상태를 바로 보여 주기 위해
    return { ok: true };
  });
}

/* ─────────────────────── 웹앱 진입점 ─────────────────────── */

function doGet(e) {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('정답 보드판')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** 화면이 시작할 때 웹앱 주소를 알려 줍니다. (조별 링크 만들기에 사용) */
function apiBoot() {
  return { webUrl: ScriptApp.getService().getUrl() };
}

/* ─────────────────────── 저장소 ─────────────────────── */

function props_() { return PropertiesService.getScriptProperties(); }

function blankState_() {
  return {
    rev: 0,
    phase: 'setup',          // setup | ready | collect | reveal | result
    groups: [],              // {id, name, total}
    points: DEFAULT_POINTS.slice(),
    mode: 'submit',          // submit(제출 순서) | correct(정답자끼리)
    limit: DEFAULT_LIMIT,
    roundLimit: DEFAULT_LIMIT,
    round: 1,
    question: '',
    answer: '',
    media: null,             // 이번 문제에 딸린 그림/음성 {type,id,mime,name} 또는 {type,url}
    bankIdx: 0,              // 다음에 낼 문제 번호
    startedAt: 0,
    closed: false,           // 전원 제출로 마감됨
    subs: {}                 // gid -> {text, order, ms, correct, pts, manual}
  };
}

function readState_() {
  var raw = props_().getProperty('STATE');
  if (!raw) {
    var s = blankState_();
    props_().setProperty('STATE', JSON.stringify(s));
    return s;
  }
  return JSON.parse(raw);
}

function writeState_(s) {
  s.rev = (s.rev || 0) + 1;
  props_().setProperty('STATE', JSON.stringify(s));
  return s;
}

/** 문제 은행은 용량이 커질 수 있어 상태와 따로, 조각내어 저장합니다. */
function readBank_() {
  var props = props_();
  var n = Number(props.getProperty('BANK_N') || 0);
  if (!n) return [];
  var s = '';
  for (var i = 0; i < n; i++) s += (props.getProperty('BANK_' + i) || '');
  try { return JSON.parse(s) || []; } catch (e) { return []; }
}

function writeBank_(arr) {
  var props = props_();
  var s = JSON.stringify(arr || []);
  var size = 8000;
  var n = Math.max(1, Math.ceil(s.length / size));
  var old = Number(props.getProperty('BANK_N') || 0);
  for (var i = 0; i < n; i++) props.setProperty('BANK_' + i, s.substr(i * size, size));
  for (var j = n; j < old; j++) props.deleteProperty('BANK_' + j);
  props.setProperty('BANK_N', String(n));
}

/** 동시 제출이 섞이지 않도록 잠금 — 제출 순서의 정확도가 여기서 나옵니다. */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function defaultPointFor_(rank) {
  return (DEFAULT_POINTS[rank - 1] != null) ? DEFAULT_POINTS[rank - 1] : 5;
}

function timeLeftMs_(s) {
  if (s.phase !== 'collect') return 0;
  return Math.max(0, s.roundLimit * 1000 - (Date.now() - s.startedAt));
}

/* ─────────────────────── 클라이언트에 넘길 자료 ─────────────────────── */

function teacherView_(s) {
  return {
    role: 'teacher',
    rev: s.rev, phase: s.phase, round: s.round, question: s.question, answer: s.answer,
    media: s.media || null,
    bank: readBank_(), bankIdx: s.bankIdx || 0,
    groups: s.groups, points: s.points, mode: s.mode, limit: s.limit,
    roundLimit: s.roundLimit, startedAt: s.startedAt,
    closed: s.closed || timeLeftMs_(s) <= 0 && s.phase === 'collect',
    subs: s.subs,
    claimed: Object.keys(liveClaims_()),
    hasHistory: s.round > 1
  };
}

/** 조별 화면에는 그 조의 정보만 — 다른 조의 답과 점수는 아예 보내지 않습니다. */
function groupView_(s, gid) {
  var me = null, myRank = null;
  var g = null, i;
  for (i = 0; i < s.groups.length; i++) if (s.groups[i].id === gid) g = s.groups[i];
  if (g) {
    var sorted = s.groups.slice().sort(function (a, b) { return b.total - a.total; });
    for (i = 0; i < sorted.length; i++) if (sorted[i].id === gid) myRank = i + 1;
    me = { id: g.id, name: g.name, total: g.total, sub: s.subs[g.id] || null, rank: myRank };
  }
  var names = s.groups.map(function (x) { return { id: x.id, name: x.name }; });
  return {
    role: 'group',
    rev: s.rev, phase: s.phase, round: s.round, question: s.question,
    answer: (s.phase === 'reveal') ? (s.answer || '') : '',
    media: (s.phase === 'collect' || s.phase === 'reveal') ? (s.media || null) : null,
    roundLimit: s.roundLimit, startedAt: s.startedAt,
    closed: s.closed || (s.phase === 'collect' && timeLeftMs_(s) <= 0),
    groupCount: s.groups.length,
    submittedCount: Object.keys(s.subs).length,
    groupNames: names,
    me: me
  };
}

/** 조별 기기가 스스로 자리를 비웁니다. (자기 자리일 때만) */
function apiRelease(gid, tok) {
  if (!gid || !tok) return { ok: false };
  return withLock_(function () {
    var c = liveClaims_();
    if (c[gid] && c[gid].tok === tok) {
      delete c[gid];
      writeClaims_(c);
      var s = readState_();
      writeState_(s);        // 선생님 화면의 접속 표시를 바로 갱신
    }
    return { ok: true };
  });
}

/* ─────────────────────── 조회 (모든 화면이 1~3초마다 호출) ─────────────────────── */

function apiGetState(clientRev, mode, gid, pin, tok) {
  var s = readState_();
  var now = Date.now();

  if (mode === 'teacher') {
    if (pin !== TEACHER_PIN) return { locked: true, now: now };
    if (String(clientRev) === String(s.rev)) return { changed: false, rev: s.rev, now: now };
    return { changed: true, rev: s.rev, now: now, state: teacherView_(s) };
  }

  // ── 조별 화면: 이 기기가 그 조의 자리를 갖고 있는지 확인 ──
  var claims = liveClaims_();
  if (gid) {
    var cur = claims[gid];
    if (cur && cur.tok !== tok) {
      return { denied: true, now: now, msg: '이 조는 이미 다른 기기가 쓰고 있어요.' };
    }
    if (!cur || (now - cur.at) > CLAIM_BEAT) {   // 접속 표시 갱신 (자주 쓰지 않습니다)
      claims[gid] = { tok: tok, at: now };
      writeClaims_(claims);
    }
  }
  var taken = Object.keys(claims);

  if (String(clientRev) === String(s.rev)) {
    return { changed: false, rev: s.rev, now: now, taken: taken };
  }
  return { changed: true, rev: s.rev, now: now, taken: taken, state: groupView_(s, gid) };
}

/* ─────────────────────── 조별 제출 ─────────────────────── */

function apiSubmit(gid, text, tok) {
  return withLock_(function () {
    var s = readState_();
    if (s.phase !== 'collect') return { ok: false, msg: '지금은 제출할 수 없어요.' };
    if (s.closed)              return { ok: false, msg: '이미 마감됐어요.' };

    var claims = liveClaims_();
    if (claims[gid] && claims[gid].tok !== tok) {
      return { ok: false, msg: '이 조는 다른 기기가 쓰고 있어요.' };
    }

    var elapsed = Date.now() - s.startedAt;
    if (elapsed > s.roundLimit * 1000) return { ok: false, msg: '시간이 끝났어요.' };

    var found = false, i;
    for (i = 0; i < s.groups.length; i++) if (s.groups[i].id === gid) found = true;
    if (!found)     return { ok: false, msg: '조를 다시 골라 주세요.' };
    if (s.subs[gid]) return { ok: false, msg: '이미 제출했어요.', order: s.subs[gid].order };

    var order = Object.keys(s.subs).length + 1;
    s.subs[gid] = {
      text: String(text == null ? '' : text).slice(0, MAX_ANSWER_LEN),
      order: order, ms: elapsed, correct: null, pts: 0, manual: false
    };
    if (Object.keys(s.subs).length === s.groups.length) s.closed = true;
    writeState_(s);
    return { ok: true, order: order };
  });
}

/* ─────────────────────── 선생님 동작 ─────────────────────── */

function apiTeacher(action, payload, pin) {
  if (pin !== TEACHER_PIN) return { ok: false, msg: '비밀번호가 맞지 않아요.' };
  payload = payload || {};

  return withLock_(function () {
    var s = readState_();

    switch (action) {

      case 'setup': {
        var names = (payload.names || []).slice(0, MAX_GROUPS);
        if (names.length < 2) return { ok: false, msg: '조는 2개 이상 필요해요.' };
        s.groups = names.map(function (n, i) {
          return { id: 'g' + (i + 1), name: String(n || ((i + 1) + '조')).slice(0, 20), total: 0 };
        });
        var pts = (payload.points || []).map(Number);
        while (pts.length < s.groups.length) pts.push(defaultPointFor_(pts.length + 1));
        s.points = pts.slice(0, s.groups.length).map(function (v) { return isNaN(v) ? 0 : v; });
        s.mode = (payload.mode === 'correct') ? 'correct' : 'submit';
        s.limit = Math.min(600, Math.max(5, Number(payload.limit) || DEFAULT_LIMIT));
        s.roundLimit = s.limit;
        s.round = 1; s.subs = {}; s.question = ''; s.answer = ''; s.media = null; s.closed = false;
        s.bankIdx = 0;
        s.phase = 'ready';
        writeClaims_({});          // 조가 새로 짜였으니 기기 자리도 비웁니다
        clearHistory_();
        writeState_(s);
        return { ok: true };
      }

      case 'clearClaims': {
        writeClaims_({});
        writeState_(s);
        return { ok: true };
      }

      case 'setBank': {
        var items = (payload.items || []).slice(0, 200);
        var clean = items.map(function (it) {
          var m = it && it.m;
          var media = null;
          if (m && (m.id || m.url)) {
            media = {
              type: (m.type === 'audio') ? 'audio' : 'image',
              id: m.id ? String(m.id) : '',
              url: m.url ? String(m.url).slice(0, 500) : '',
              mime: m.mime ? String(m.mime) : '',
              name: m.name ? String(m.name).slice(0, 120) : ''
            };
          }
          return {
            q: String((it && it.q) || '').slice(0, 300),
            a: String((it && it.a) || '').slice(0, 200),
            m: media
          };
        }).filter(function (it) { return it.q !== '' || it.m; });
        writeBank_(clean);
        if (s.bankIdx > clean.length) s.bankIdx = clean.length;
        writeState_(s);
        return { ok: true, count: clean.length };
      }

      case 'setBankIdx': {
        var n = Number(payload.idx);
        if (isNaN(n)) return { ok: false, msg: '' };
        s.bankIdx = Math.min(Math.max(0, Math.round(n)), readBank_().length);
        writeState_(s);
        return { ok: true };
      }

      case 'startRound': {
        if (s.phase !== 'ready') return { ok: false, msg: '지금은 시작할 수 없어요.' };
        var idx = Number(payload.idx);
        var bank = readBank_();
        if (!isNaN(idx) && bank[idx]) {
          s.question = bank[idx].q;
          s.answer = bank[idx].a || '';
          s.media = bank[idx].m || null;
          s.bankIdx = idx + 1;
        } else {
          s.question = String(payload.question || '').slice(0, 300);
          s.answer = String(payload.answer || '').slice(0, 200);
          s.media = null;
        }
        s.subs = {}; s.closed = false;
        s.roundLimit = s.limit;
        s.startedAt = Date.now();
        s.phase = 'collect';
        writeState_(s);
        return { ok: true };
      }

      case 'autoGrade': {
        if (s.phase !== 'reveal') return { ok: false, msg: '' };
        if (!s.answer) return { ok: false, msg: '이 문제에는 정답이 저장돼 있지 않아요.' };

        // 쉼표로 나눈 답을 모두 인정하고, 쉼표까지 포함한 문장 전체도 정답으로 봅니다.
        var keys = [norm_(s.answer)];
        String(s.answer).split(',').forEach(function (p) {
          var n = norm_(p);
          if (n) keys.push(n);
        });
        keys = keys.filter(function (x) { return x !== ''; });

        Object.keys(s.subs).forEach(function (gid) {
          var sub = s.subs[gid];
          var mine = norm_(sub.text);
          sub.correct = keys.some(function (k) { return k === mine; });
          sub.manual = false;
        });
        computePoints_(s);
        writeState_(s);
        return { ok: true };
      }

      case 'extend': {
        if (s.phase !== 'collect') return { ok: false, msg: '' };
        var add = Math.min(300, Math.max(5, Number(payload.sec) || 15));
        s.roundLimit = Math.ceil((Date.now() - s.startedAt) / 1000) + add;
        s.closed = false;
        writeState_(s);
        return { ok: true };
      }

      case 'closeNow': {
        if (s.phase !== 'collect') return { ok: false, msg: '' };
        s.roundLimit = Math.max(0, Math.floor((Date.now() - s.startedAt) / 1000));
        s.closed = true;
        writeState_(s);
        return { ok: true };
      }

      case 'reveal': {
        if (s.phase !== 'collect') return { ok: false, msg: '' };
        s.closed = true;
        s.phase = 'reveal';
        computePoints_(s);
        writeState_(s);
        return { ok: true };
      }

      case 'grade': {
        var sub = s.subs[payload.gid];
        if (!sub) return { ok: false, msg: '' };
        sub.correct = (payload.correct === null) ? null : !!payload.correct;
        sub.manual = false;
        computePoints_(s);
        writeState_(s);
        return { ok: true };
      }

      case 'allCorrect': {
        Object.keys(s.subs).forEach(function (k) { s.subs[k].correct = true; s.subs[k].manual = false; });
        computePoints_(s);
        writeState_(s);
        return { ok: true };
      }

      case 'setPoints': {
        var sb = s.subs[payload.gid];
        if (!sb) return { ok: false, msg: '' };
        sb.pts = Number(payload.pts) || 0;
        sb.manual = true;
        writeState_(s);
        return { ok: true };
      }

      case 'saveRound': {
        if (s.phase !== 'reveal') return { ok: false, msg: '' };
        var rows = s.groups.map(function (g) {
          var sub = s.subs[g.id];
          return {
            gid: g.id, name: g.name,
            order: sub ? sub.order : null,
            text: sub ? sub.text : '',
            correct: sub ? sub.correct : null,
            pts: sub ? (Number(sub.pts) || 0) : 0
          };
        });
        rows.forEach(function (r) {
          for (var i = 0; i < s.groups.length; i++) {
            if (s.groups[i].id === r.gid) s.groups[i].total += r.pts;
          }
        });
        props_().setProperty('H' + s.round,
          JSON.stringify({
            round: s.round, question: s.question, answer: s.answer || '',
            media: s.media ? s.media.type : '', rows: rows
          }));
        s.round += 1;
        s.subs = {}; s.question = ''; s.answer = ''; s.media = null; s.closed = false;
        s.phase = 'ready';
        writeState_(s);
        return { ok: true };
      }

      case 'skipRound': {
        s.subs = {}; s.question = ''; s.answer = ''; s.media = null; s.closed = false;
        s.phase = 'ready';
        writeState_(s);
        return { ok: true };
      }

      case 'finish': {
        s.phase = 'result';
        writeState_(s);
        return { ok: true };
      }

      case 'resume': {
        s.phase = 'ready';
        s.subs = {}; s.question = ''; s.closed = false;
        writeState_(s);
        return { ok: true };
      }

      case 'reset': {
        writeClaims_({});
        clearHistory_();
        writeState_(blankState_());   // 미리 입력한 문제(BANK)는 따로 저장돼 있어 지워지지 않습니다
        return { ok: true };
      }
    }
    return { ok: false, msg: '알 수 없는 동작이에요.' };
  });
}

/* ─────────────────────── 문제 불러오기 ─────────────────────── */

/** 구글 시트 주소를 받아 첫 번째 시트의 내용을 그대로 넘겨 줍니다. */
function apiImportSheet(url, pin) {
  if (pin !== TEACHER_PIN) return { ok: false, msg: '비밀번호가 맞지 않아요.' };
  var m = String(url || '').match(/[-\w]{25,}/);
  if (!m) return { ok: false, msg: '구글 시트 주소가 아닌 것 같아요.' };
  try {
    var sh = SpreadsheetApp.openById(m[0]).getSheets()[0];
    var values = sh.getDataRange().getValues().slice(0, 300).map(function (row) {
      return row.map(function (c) { return (c == null) ? '' : String(c); });
    });
    return { ok: true, rows: values };
  } catch (e) {
    return { ok: false, msg: '시트를 열지 못했어요. 이 스크립트와 같은 계정의 시트인지 확인해 주세요.' };
  }
}

/** 문제를 적어 넣을 빈 양식 시트를 만들어 줍니다. */
function apiTemplate(pin) {
  if (pin !== TEACHER_PIN) return { ok: false, msg: '비밀번호가 맞지 않아요.' };
  var ss = SpreadsheetApp.create('정답 보드판 문제 양식');
  var sh = ss.getActiveSheet();
  sh.setName('문제');
  sh.getRange(1, 1, 4, 3).setValues([
    ['문제', '정답', '자료 주소(선택)'],
    ["What is the past tense of 'go'?", 'went', ''],
    ['Who wrote Romeo and Juliet?', 'Shakespeare, William Shakespeare', ''],
    ['Listen and write the word you hear.', 'apple', '']
  ]);
  sh.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#f0b429');
  sh.setFrozenRows(1);
  sh.setColumnWidth(1, 400);
  sh.setColumnWidth(2, 260);
  sh.setColumnWidth(3, 240);
  return { ok: true, url: ss.getUrl() };
}

/* ─────────────────────── 그림 · 음성 파일 ─────────────────────── */

/** 자료를 모아 둘 드라이브 폴더 (없으면 만듭니다) */
function mediaFolder_() {
  var id = props_().getProperty('MEDIA_FOLDER');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* 지워졌으면 새로 만듭니다 */ }
  }
  var f = DriveApp.createFolder('정답 보드판 자료');
  props_().setProperty('MEDIA_FOLDER', f.getId());
  return f;
}

/** 선생님이 올린 그림/음성을 드라이브에 저장합니다. */
function apiUpload(name, mime, b64, pin) {
  if (pin !== TEACHER_PIN) return { ok: false, msg: '비밀번호가 맞지 않아요.' };
  try {
    var bytes = Utilities.base64Decode(b64);
    var blob = Utilities.newBlob(bytes, mime || 'application/octet-stream', name || 'file');
    var file = mediaFolder_().createFile(blob);
    return {
      ok: true,
      id: file.getId(),
      mime: mime || '',
      name: String(name || '').slice(0, 120),
      type: (String(mime || '').indexOf('audio') === 0) ? 'audio' : 'image'
    };
  } catch (e) {
    return { ok: false, msg: '파일을 올리지 못했어요: ' + e.message };
  }
}

/**
 * 자료를 각 화면으로 보냅니다.
 * 문제 은행이나 현재 문제에 들어 있는 파일만 내보내므로,
 * 주소를 아는 사람이 다른 드라이브 파일을 꺼내갈 수 없습니다.
 */
function apiMedia(fileId) {
  var id = String(fileId || '');
  if (!id) return { ok: false };

  var allowed = false;
  var s = readState_();
  if (s.media && s.media.id === id) allowed = true;
  if (!allowed) {
    readBank_().forEach(function (it) { if (it.m && it.m.id === id) allowed = true; });
  }
  if (!allowed) return { ok: false };

  try {
    var blob = DriveApp.getFileById(id).getBlob();
    return { ok: true, mime: blob.getContentType(), b64: Utilities.base64Encode(blob.getBytes()) };
  } catch (e) {
    return { ok: false };
  }
}

/* ─────────────────────── 점수 계산 ─────────────────────── */

/** 채점 비교용 — 대소문자·문장부호·공백 차이는 무시합니다. */
function norm_(t) {
  return String(t == null ? '' : t)
    .toLowerCase()
    .replace(/[.,!?;:"'()\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computePoints_(s) {
  var list = Object.keys(s.subs).map(function (gid) { return { gid: gid, sub: s.subs[gid] }; });
  list.sort(function (a, b) { return a.sub.order - b.sub.order; });

  var rank = 0;
  list.forEach(function (item) {
    var sub = item.sub;
    if (sub.manual) return;                       // 선생님이 직접 고친 점수는 그대로 둠
    if (s.mode === 'correct') {
      if (sub.correct === true) { rank += 1; sub.pts = pointFor_(s, rank); }
      else sub.pts = 0;
    } else {
      sub.pts = (sub.correct === false) ? 0 : pointFor_(s, sub.order);
    }
  });
}

function pointFor_(s, rank) {
  if (!s.points.length) return 0;
  var idx = Math.min(rank, s.points.length) - 1;
  return Number(s.points[idx]) || 0;
}

/* ─────────────────────── 기록 ─────────────────────── */

function clearHistory_() {
  var all = props_().getProperties();
  Object.keys(all).forEach(function (k) {
    if (/^H\d+$/.test(k)) props_().deleteProperty(k);
  });
}

function apiHistory(pin) {
  if (pin !== TEACHER_PIN) return { ok: false, msg: '비밀번호가 맞지 않아요.' };
  var s = readState_();
  var out = [];
  for (var r = 1; r < s.round; r++) {
    var raw = props_().getProperty('H' + r);
    if (raw) out.push(JSON.parse(raw));
  }
  return { ok: true, history: out, groups: s.groups };
}

/** 결과를 새 구글 시트로 저장하고 링크를 돌려줍니다. */
function apiExport(pin) {
  if (pin !== TEACHER_PIN) return { ok: false, msg: '비밀번호가 맞지 않아요.' };
  var h = apiHistory(pin);
  if (!h.ok) return h;

  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  var ss = SpreadsheetApp.create('정답 보드판 결과 ' + stamp);
  var sh = ss.getActiveSheet();
  sh.setName('기록');

  var rows = [['라운드', '문제', '정답', '조', '제출 순서', '제출한 답', '채점', '점수']];
  h.history.forEach(function (r) {
    r.rows.slice().sort(function (a, b) { return (a.order || 99) - (b.order || 99); })
      .forEach(function (x) {
        rows.push([
          r.round,
          (r.question || '') + (r.media === 'audio' ? ' [음성]' : r.media === 'image' ? ' [그림]' : ''),
          r.answer || '', x.name,
          x.order ? x.order + '번째' : '미제출',
          x.text,
          x.correct === true ? 'O' : x.correct === false ? 'X' : '-',
          x.pts
        ]);
      });
  });
  sh.getRange(1, 1, rows.length, 8).setValues(rows);
  sh.getRange(1, 1, 1, 8).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, 8);

  var sh2 = ss.insertSheet('총점');
  var tot = [['순위', '조', '총점']];
  h.groups.slice().sort(function (a, b) { return b.total - a.total; })
    .forEach(function (g, i) { tot.push([i + 1, g.name, g.total]); });
  sh2.getRange(1, 1, tot.length, 3).setValues(tot);
  sh2.getRange(1, 1, 1, 3).setFontWeight('bold');
  sh2.autoResizeColumns(1, 3);

  return { ok: true, url: ss.getUrl() };
}
