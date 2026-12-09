/* スマホ期限リマインダー LIFF 画面
 * - 本番：LIFF の中で開き、GAS の API（SPEC.md「LIFF → GAS API」）を呼ぶ。
 * - デモ：LIFF_ID / GAS_URL が空、または LINE の外で開いたとき。API を呼ばず localStorage に保存する。
 * ユーザー入力は innerHTML に入れない（要素生成と textContent だけを使う）。
 */
(function () {
  'use strict';

  var LIFF_SDK_URL = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
  var CONSENT_KEY = 'sumahoKigen.consent';
  var DEMO_KEY = 'sumahoKigen.demoState.v1';
  // 規約・ポリシーを改定したら更新する。保存済みの値と違えば同意を取り直す。
  var CONSENT_VERSION = '2026-12-09';

  /* ------------------------------------------------------------------
   * 期限計算は liff/calc.js（gas/logic.js と同じ規則）
   * ------------------------------------------------------------------ */
  var Calc = window.Calc; // liff/calc.js

  /* ------------------------------------------------------------------
   * .ics（RFC 5545）。終日イベント、CRLF、75オクテットで折り返し。
   * ------------------------------------------------------------------ */
  var Ics = (function () {
    var enc = new TextEncoder();
    function esc(s) {
      return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
    }
    // 1行75オクテット以内。マルチバイト文字の途中では切らない。
    function fold(line) {
      var out = [];
      var cur = '';
      var curLen = 0;
      var limit = 75;
      for (var ch of line) {
        var len = enc.encode(ch).length;
        if (curLen + len > limit) {
          out.push(cur);
          cur = ' ';
          curLen = 1;
          limit = 75;
        }
        cur += ch;
        curLen += len;
      }
      out.push(cur);
      return out.join('\r\n');
    }
    function dateValue(ymd) { return ymd.replace(/-/g, ''); }
    function stamp() { return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }

    function build(items) {
      var now = stamp();
      var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//sumaho-kigen//reminder//JA', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
      items.forEach(function (it) {
        lines.push(
          'BEGIN:VEVENT',
          'UID:' + it.uid,
          'DTSTAMP:' + now,
          'DTSTART;VALUE=DATE:' + dateValue(it.date),
          'DTEND;VALUE=DATE:' + dateValue(Calc.addDays(it.date, 1)),
          'SUMMARY:' + esc(it.summary),
          'DESCRIPTION:' + esc(it.description || ''),
          'TRANSP:TRANSPARENT',
          'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(it.summary), 'TRIGGER:-P3D', 'END:VALARM',
          'END:VEVENT'
        );
      });
      lines.push('END:VCALENDAR');
      return lines.map(fold).join('\r\n') + '\r\n';
    }
    return { build: build, fold: fold, esc: esc };
  })();

  /* ------------------------------------------------------------------
   * 状態
   * ------------------------------------------------------------------ */
  var cfg = window.APP_CONFIG || {};
  var mode = 'demo'; // 'demo' | 'liff'
  var plans = null; // plans.json
  var state = { notifyEnabled: true, contracts: [], reminders: [] };
  var busy = false;

  /* ------------------------------------------------------------------
   * DOM ヘルパー
   * ------------------------------------------------------------------ */
  function $(id) { return document.getElementById(id); }
  // el('a', {href: '...', className: 'x'}, '文字列', 子要素...)。文字列は必ずテキストノードになる。
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'className') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }
  function yen(n) { return Number(n).toLocaleString('ja-JP') + '円'; }
  function jpDate(ymd) {
    var p = ymd.split('-').map(Number);
    var w = '日月火水木金土'[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
    return p[0] + '年' + p[1] + '月' + p[2] + '日（' + w + '）';
  }
  function safeHttpUrl(u) {
    try {
      var url = new URL(u, location.href);
      return (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : null;
    } catch (e) { return null; }
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15);
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }

  var toastTimer = null;
  function toast(msg, isError) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' toast-error' : '');
    t.setAttribute('role', isError ? 'alert' : 'status');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isError ? 6000 : 3000);
  }

  /* ------------------------------------------------------------------
   * plans.json のヘルパー
   * ------------------------------------------------------------------ */
  function programs() { return (plans && plans.programs) || []; }
  function findProgram(code) {
    var ps = programs();
    for (var i = 0; i < ps.length; i++) if (ps[i].code === code) return ps[i];
    return null;
  }
  function findVersionByName(program, name) {
    var vs = (program && program.versions) || [];
    for (var i = 0; i < vs.length; i++) if (vs[i].version === name) return vs[i];
    return null;
  }
  var SHIPPING_TEXT = {
    next_month_end: '郵送で返却する場合は、申込の翌月末までに必着です。',
    next_month_15: '郵送で返却する場合は、申込の翌月15日までに必着です。',
    unknown: '郵送の締め切りは公式サイトで確認してください。'
  };

  /* ------------------------------------------------------------------
   * API（本番は GAS、デモは localStorage）
   * ------------------------------------------------------------------ */
  var ERROR_TEXT = {
    BAD_REQUEST: '入力内容を確認してください。',
    UNKNOWN_ACTION: 'この操作には対応していません。画面を開き直してください。',
    INVALID_TOKEN: 'ログインの有効期限が切れました。画面を読み込み直します。',
    NO_PROGRAM: 'プログラムが見つかりませんでした。画面を開き直してください。',
    NO_VERSION: 'この購入日に当てはまるプログラムの条件が見つかりませんでした。日付を手入力してください。',
    LIMIT_EXCEEDED: '登録できるのは100件までです。',
    NOT_FRIEND: '通知を受け取るには、公式アカウントの友だち追加が必要です。',
    NETWORK: '通信に失敗しました。電波の良い場所でもう一度お試しください。',
    SERVER_ERROR: 'サーバーでエラーが起きました。時間をおいてもう一度お試しください。'
  };
  var LIMIT = 100;

  function callApi(action, payload) {
    if (mode === 'demo') {
      return new Promise(function (resolve) {
        resolve(Demo.handle(action, payload || {}));
      });
    }
    var idToken = window.liff && liff.getIDToken();
    if (!idToken) return Promise.resolve({ ok: false, error: 'INVALID_TOKEN' });
    var body = Object.assign({}, payload || {}, { action: action, idToken: idToken });
    return fetch(cfg.GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(function (res) { return res.json(); })
      .catch(function () { return { ok: false, error: 'NETWORK' }; });
  }

  // 失敗したらメッセージを出して null を返す
  function api(action, payload) {
    if (busy) return Promise.resolve(null);
    busy = true;
    document.body.setAttribute('aria-busy', 'true');
    return callApi(action, payload).then(function (res) {
      if (!res || res.ok !== true) {
        var err = (res && res.error) || 'SERVER_ERROR';
        if (err === 'INVALID_TOKEN' && mode === 'liff') {
          relogin();
          return { error: err };
        }
        if (err === 'NOT_FRIEND') {
          showFriendGate();
          return { error: err };
        }
        if (!(err === 'NO_VERSION' && action === 'addContract')) toast(ERROR_TEXT[err] || 'エラーが発生しました。もう一度お試しください。', true);
        return { error: err };
      }
      return { data: res.data || {} };
    }).finally(function () {
      busy = false;
      document.body.removeAttribute('aria-busy');
    });
  }

  var Demo = {
    load: function () {
      try {
        var s = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
        if (s && Array.isArray(s.contracts) && Array.isArray(s.reminders)) return s;
      } catch (e) { /* 壊れていたら作り直す */ }
      return { notifyEnabled: true, contracts: [], reminders: [] };
    },
    save: function (s) { localStorage.setItem(DEMO_KEY, JSON.stringify(s)); },
    newReminder: function (base, contractId) {
      return {
        reminder_id: uuid(), contract_id: contractId || '', type: base.type, label: base.label,
        due_date: base.due_date, notify_offsets: base.notify_offsets, sent_log: [], status: 'active',
        created_at: new Date().toISOString()
      };
    },
    handle: function (action, p) {
      var s = Demo.load();
      var ok = function (data) { Demo.save(s); return { ok: true, data: data || {} }; };
      var ng = function (msg) { return { ok: false, error: msg }; };
      switch (action) {
        case 'getState':
          return ok({ notifyEnabled: s.notifyEnabled, contracts: s.contracts, reminders: s.reminders });
        case 'addContract': {
          var program = findProgram(p.programCode);
          if (!Calc.isYmd(p.purchaseDate)) return ng('BAD_REQUEST');
          if (!program || program.carrier !== p.carrier) return ng('NO_PROGRAM');
          var v = Calc.findVersion(program, p.purchaseDate);
          if (!v) return ng('NO_VERSION');
          var contract = {
            contract_id: uuid(), carrier: p.carrier, program_code: p.programCode, version: v.version,
            purchase_date: p.purchaseDate, created_at: new Date().toISOString()
          };
          var built = Calc.buildProgramReminders(program, p.purchaseDate);
          if (s.reminders.length + built.length > LIMIT) return ng('LIMIT_EXCEEDED');
          var rs = built.map(function (r) { return Demo.newReminder(r, contract.contract_id); });
          s.contracts.push(contract);
          s.reminders = s.reminders.concat(rs);
          return ok({ contract: contract, reminders: rs });
        }
        case 'addReminder': {
          var base;
          if (p.kind === 'option') {
            if (!p.name || !Calc.isYmd(p.freeUntil)) return ng('BAD_REQUEST');
            base = Calc.buildOptionReminder({ name: p.name, freeUntil: p.freeUntil });
          } else if (p.kind === 'discount') {
            if (!p.name || !Calc.isYm(p.endYm)) return ng('BAD_REQUEST');
            base = Calc.buildDiscountReminder({ name: p.name, endYm: p.endYm });
          } else if (p.kind === 'custom') {
            if (!p.label || !Calc.isYmd(p.dueDate)) return ng('BAD_REQUEST');
            base = Calc.buildCustomReminder({ label: p.label, dueDate: p.dueDate });
          } else {
            return ng('BAD_REQUEST');
          }
          if (s.reminders.length + 1 > LIMIT) return ng('LIMIT_EXCEEDED');
          var r = Demo.newReminder(base, '');
          s.reminders.push(r);
          return ok({ reminder: r });
        }
        case 'deleteContract':
          s.contracts = s.contracts.filter(function (c) { return c.contract_id !== p.contractId; });
          s.reminders = s.reminders.filter(function (r) { return r.contract_id !== p.contractId; });
          return ok({});
        case 'deleteReminder':
          s.reminders = s.reminders.filter(function (r) { return r.reminder_id !== p.reminderId; });
          return ok({});
        case 'setNotify':
          s.notifyEnabled = !!p.enabled;
          return ok({});
        case 'deleteAll':
          localStorage.removeItem(DEMO_KEY);
          return { ok: true, data: {} };
        default:
          return ng('UNKNOWN_ACTION');
      }
    }
  };

  /* ------------------------------------------------------------------
   * 起動
   * ------------------------------------------------------------------ */
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = function () { reject(new Error('script load failed')); };
      document.head.appendChild(s);
    });
  }

  // デモモードは LIFF_ID が空のときだけ。設定済みで初期化に失敗したらエラー表示にする（reject）。
  function forcedDemo() {
    try { return new URLSearchParams(location.search).get('demo') === '1'; } catch (e) { return false; }
  }
  function detectMode() {
    if (!cfg.LIFF_ID || forcedDemo()) return Promise.resolve('demo');
    if (!cfg.GAS_URL) return Promise.reject(new Error('GAS_URL が空です'));
    return loadScript(LIFF_SDK_URL)
      .then(function () { return liff.init({ liffId: cfg.LIFF_ID }); })
      .then(function () {
        // 外部ブラウザで開いたときだけログインが必要（LINE 内は常にログイン済み）
        if (!liff.isInClient() && !liff.isLoggedIn()) {
          liff.login({ redirectUri: location.href });
          return new Promise(function () {});
        }
        return 'liff';
      });
  }

  // IDトークンが無効なとき：LINE 内は読み込み直し、外部ブラウザは liff.login()。
  // 読み込み直しが続く場合（30秒以内に2回目）は、無限ループを避けて案内だけ出す。
  var RELOAD_KEY = 'sumahoKigen.reloadAt';
  function relogin() {
    if (window.liff && liff.isInClient()) {
      var last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
      if (Date.now() - last < 30000) {
        toast('ログイン情報を確認できませんでした。LINE を再起動してから開き直してください。', true);
        return;
      }
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      toast(ERROR_TEXT.INVALID_TOKEN, true);
      setTimeout(function () { location.reload(); }, 800);
    } else if (window.liff) {
      toast(ERROR_TEXT.INVALID_TOKEN, true);
      setTimeout(function () { liff.login({ redirectUri: location.href }); }, 800);
    }
  }

  function showLauncher() {
    $('boot-message').hidden = true;
    var link = $('launcher-link');
    // 自動でリダイレクトしない（iOS ではユーザーのタップでないと LINE アプリに移らないことがある）
    link.href = 'https://liff.line.me/' + encodeURIComponent(cfg.LIFF_ID);
    $('launcher').hidden = false;
  }

  function showFatal() {
    var m = $('boot-message');
    m.textContent = '読み込みに失敗しました。LINE を再起動してください。';
    m.className = 'boot boot-error';
    m.setAttribute('role', 'alert');
    m.hidden = false;
  }

  function loadPlans() {
    return fetch(cfg.PLANS_URL || '../data/plans.json', { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) { plans = json; })
      .catch(function (e) {
        console.warn('plans.json を読み込めませんでした。', e);
        plans = null;
      });
  }

  function hasConsent() {
    try {
      var c = JSON.parse(localStorage.getItem(CONSENT_KEY) || 'null');
      return !!(c && c.version === CONSENT_VERSION);
    } catch (e) { return false; }
  }

  function boot() {
    // ホーム画面のアイコンから起動（standalone）したときは、LINE で開くための入口だけを出す。
    // iOS のホーム画面アプリは Safari と Cookie を共有せず、外部ブラウザでの LINE ログインから戻れないおそれがあるため、
    // liff.init もログインも行わない。
    if (cfg.LIFF_ID && !forcedDemo() && isStandalone()) {
      showLauncher();
      return;
    }
    Promise.all([detectMode(), loadPlans()]).then(function (r) {
      mode = r[0];
      $('mode-badge').hidden = mode !== 'demo';
      if (mode === 'demo') $('mode-badge').title = 'データはこの端末にだけ保存され、LINE への通知は届きません';
      renderDisclaimer();
      $('boot-message').hidden = true;
      registerSw();
      setupConsent();
      setupFriendGate();
      checkFriendship().then(function (isFriend) {
        if (!isFriend) { showFriendGate(); return; }
        if (hasConsent()) startApp();
        else showConsent();
      });
    }, function (e) {
      console.warn('LIFF の初期化に失敗しました。', e);
      showFatal();
    });
  }

  /* ------------------------------------------------------------------
   * 友だち登録の確認（デモモードでは飛ばす）
   * 友だちでないと通知もブロック時の削除も扱えないので、登録の前に友だち追加をお願いする。
   * ------------------------------------------------------------------ */
  function checkFriendship() {
    if (mode !== 'liff') return Promise.resolve(true);
    return Promise.resolve()
      .then(function () { return liff.getFriendship(); })
      .then(function (r) { return !!(r && r.friendFlag); })
      .catch(function (e) {
        // 確認できないときは先に進む（サーバーが NOT_FRIEND を返せば案内を出す）
        console.warn('友だち状態を確認できませんでした。', e);
        return true;
      });
  }
  function showFriendGate() {
    $('consent').hidden = true;
    $('app').hidden = true;
    $('friend-gate').hidden = false;
    $('friend-gate-title').focus();
  }
  function setupFriendGate() {
    var url = cfg.LINE_ADD_FRIEND_URL ? safeHttpUrl(cfg.LINE_ADD_FRIEND_URL) : null;
    $('friend-add').hidden = !url;
    $('friend-add-missing').hidden = !!url;
    $('friend-add').addEventListener('click', function () {
      if (!url) return;
      if (window.liff && mode === 'liff') liff.openWindow({ url: url, external: !liff.isInClient() });
      else window.open(url, '_blank', 'noopener');
    });
    $('friend-recheck').addEventListener('click', function () {
      checkFriendship().then(function (isFriend) {
        if (!isFriend) { toast('まだ友だち追加が確認できません。追加してから、もう一度お試しください。', true); return; }
        $('friend-gate').hidden = true;
        if (hasConsent()) startApp();
        else showConsent();
      });
    });
  }

  function renderDisclaimer() {
    var text = (plans && plans.disclaimer) || '情報は掲載時点のものです。必ず公式サイトで確認してください。';
    $('disclaimer').textContent = text;
  }

  function setupConsent() {
    var check = $('consent-check');
    check.addEventListener('change', function () { $('consent-submit').disabled = !check.checked; });
    $('consent-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!check.checked) return;
      localStorage.setItem(CONSENT_KEY, JSON.stringify({ version: CONSENT_VERSION, agreed_at: new Date().toISOString() }));
      $('consent').hidden = true;
      startApp();
    });
  }
  function showConsent() {
    var check = $('consent-check');
    check.checked = false;
    $('consent-submit').disabled = true;
    $('app').hidden = true;
    $('consent').hidden = false;
    check.focus();
  }

  var started = false;
  function startApp() {
    $('app').hidden = false;
    if (!started) {
      started = true;
      setupTabs();
      setupAddForms();
      setupDiag();
      setupSettings();
      setupIcsDialog();
      setupA2hs();
      $('ics-all').addEventListener('click', function () { downloadIcs(sortedReminders(), 'sumaho-kigen-all.ics'); });
    }
    refresh();
  }

  function refresh() {
    return api('getState').then(function (res) {
      if (!res || !res.data) return;
      state.notifyEnabled = res.data.notifyEnabled !== false;
      state.contracts = res.data.contracts || [];
      state.reminders = res.data.reminders || [];
      renderList();
      $('notify-toggle').checked = state.notifyEnabled;
    });
  }

  /* ------------------------------------------------------------------
   * タブ
   * ------------------------------------------------------------------ */
  var TAB_IDS = ['list', 'add', 'diag', 'settings'];
  function selectTab(name, focus) {
    TAB_IDS.forEach(function (t) {
      var btn = $('tab-btn-' + t);
      var on = t === name;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
      $('tab-' + t).hidden = !on;
      if (on && focus) btn.focus();
    });
    window.scrollTo(0, 0);
  }
  function setupTabs() {
    TAB_IDS.forEach(function (t, i) {
      var btn = $('tab-btn-' + t);
      btn.addEventListener('click', function () { selectTab(t); });
      btn.addEventListener('keydown', function (e) {
        var j = null;
        if (e.key === 'ArrowRight') j = (i + 1) % TAB_IDS.length;
        else if (e.key === 'ArrowLeft') j = (i - 1 + TAB_IDS.length) % TAB_IDS.length;
        else if (e.key === 'Home') j = 0;
        else if (e.key === 'End') j = TAB_IDS.length - 1;
        if (j !== null) { e.preventDefault(); selectTab(TAB_IDS[j], true); }
      });
    });
  }

  /* ------------------------------------------------------------------
   * 一覧
   * ------------------------------------------------------------------ */
  var TYPE_TEXT = {
    return: '端末返却', return_start: '返却できる時期', option_cancel: '無料オプション',
    discount_end: '割引の終了', custom: 'メモ'
  };

  function sortedReminders() {
    return state.reminders.slice().sort(function (a, b) {
      if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
      return String(a.label).localeCompare(String(b.label), 'ja');
    });
  }
  function contractOf(r) {
    if (!r.contract_id) return null;
    for (var i = 0; i < state.contracts.length; i++) if (state.contracts[i].contract_id === r.contract_id) return state.contracts[i];
    return null;
  }
  function versionOfContract(c) {
    if (!c) return { program: null, version: null };
    var program = findProgram(c.program_code);
    return { program: program, version: findVersionByName(program, c.version) };
  }

  function remainText(due, today) {
    var d = Calc.daysBetween(today, due);
    if (d > 0) return { text: 'あと' + d + '日', cls: d <= 7 ? 'remain-soon' : 'remain' };
    if (d === 0) return { text: '今日が期限', cls: 'remain-today' };
    return { text: '期限切れ', cls: 'remain-past', past: true };
  }

  function renderList() {
    var list = $('reminder-list');
    var today = Calc.todayTokyo();
    var items = sortedReminders();
    list.replaceChildren();
    $('list-empty').hidden = items.length > 0;
    $('ics-all').hidden = items.length === 0;

    items.forEach(function (r) {
      var c = contractOf(r);
      var pv = versionOfContract(c);
      var remain = remainText(r.due_date, today);
      var badges = el('div', { className: 'badges' },
        el('span', { className: 'badge badge-type' }, TYPE_TEXT[r.type] || 'その他'));
      if (pv.version && pv.version.verified === false) {
        badges.appendChild(el('span', { className: 'badge badge-warn', title: 'この条件はまだ公式情報で確認できていません' }, '要確認'));
      }
      if (r.status && r.status !== 'active') badges.appendChild(el('span', { className: 'badge badge-muted' }, '通知済み'));

      var meta = el('div', { className: 'reminder-meta' });
      if (pv.program) meta.appendChild(el('p', {}, pv.program.carrier_name + '・' + pv.program.name));

      var labelId = 'rem-' + r.reminder_id;
      if (remain.past) badges.insertBefore(el('span', { className: 'badge badge-expired' }, '期限切れ'), badges.firstChild);
      var li = el('li', { className: 'reminder-card' + (remain.past ? ' is-expired' : ''), 'aria-labelledby': labelId },
        badges,
        el('p', { className: 'reminder-label', id: labelId }, r.label),
        el('p', { className: 'reminder-date' },
          el('span', {}, jpDate(r.due_date)),
          remain.past ? null : el('span', { className: 'remain ' + remain.cls }, remain.text)),
        meta,
        el('div', { className: 'card-actions' },
          el('button', {
            type: 'button', className: 'btn btn-secondary btn-small',
            onclick: function () { downloadIcs([r], 'sumaho-kigen-' + r.due_date + '.ics'); }
          }, 'カレンダーに追加', el('span', { className: 'sr-only' }, '：' + r.label)),
          el('button', {
            type: 'button', className: 'btn btn-ghost-danger btn-small',
            onclick: function () { deleteReminder(r); }
          }, '削除', el('span', { className: 'sr-only' }, '：' + r.label))
        )
      );
      list.appendChild(li);
    });

    var clist = $('contract-list');
    clist.replaceChildren();
    $('contracts-block').hidden = state.contracts.length === 0;
    state.contracts.forEach(function (c) {
      var program = findProgram(c.program_code);
      var name = program ? program.carrier_name + '・' + program.name : c.program_code;
      clist.appendChild(el('li', { className: 'contract-card' },
        el('div', {},
          el('p', { className: 'contract-name' }, name),
          el('p', { className: 'hint' }, '購入日 ' + jpDate(c.purchase_date) + '／条件の版 ' + c.version)),
        el('button', {
          type: 'button', className: 'btn btn-ghost-danger btn-small',
          onclick: function () { deleteContract(c, name); }
        }, '削除', el('span', { className: 'sr-only' }, '：' + name))
      ));
    });
  }

  function deleteReminder(r) {
    if (!window.confirm('「' + r.label + '」を削除しますか？')) return;
    api('deleteReminder', { reminderId: r.reminder_id }).then(function (res) {
      if (!res || !res.data) return;
      toast('削除しました');
      refresh();
    });
  }
  function deleteContract(c, name) {
    if (!window.confirm('「' + name + '」と、そこから作った期限をすべて削除しますか？')) return;
    api('deleteContract', { contractId: c.contract_id }).then(function (res) {
      if (!res || !res.data) return;
      toast('削除しました');
      refresh();
    });
  }

  function downloadIcs(items, filename) {
    if (!items.length) return;
    var events = items.map(function (r) {
      var pv = versionOfContract(contractOf(r));
      var desc = [];
      if (pv.program) desc.push(pv.program.carrier_name + '・' + pv.program.name);
      if (pv.version && pv.version.source_url) desc.push('公式：' + pv.version.source_url);
      desc.push('期限は目安です。必ず公式サイトで確認してください。');
      return { uid: r.reminder_id + '@sumaho-kigen', date: r.due_date, summary: r.label, description: desc.join('\n') };
    });
    var text = Ics.build(events);
    if (isInLineClient()) {
      // LINE 内のブラウザではファイルを保存できないことが多いので、最初からコピー用の表示にする
      showIcsText(text, events);
      return;
    }
    try {
      var blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = el('a', { href: url, download: filename });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    } catch (e) {
      showIcsText(text, events);
    }
  }

  function isInLineClient() {
    return mode === 'liff' && !!window.liff && liff.isInClient();
  }

  // Google カレンダーの「予定を作成」画面の URL（終日。終了日は翌日）
  function googleCalendarUrl(ev) {
    var d1 = ev.date.replace(/-/g, '');
    var d2 = Calc.addDays(ev.date, 1).replace(/-/g, '');
    return 'https://calendar.google.com/calendar/render?action=TEMPLATE' +
      '&text=' + encodeURIComponent(ev.summary) +
      '&dates=' + d1 + '/' + d2 +
      '&details=' + encodeURIComponent(ev.description || '');
  }
  function openExternal(url) {
    if (window.liff && mode === 'liff') liff.openWindow({ url: url, external: true });
    else window.open(url, '_blank', 'noopener');
  }

  // ダウンロードできない環境向け：内容を表示してコピーしてもらう
  function showIcsText(text, events) {
    var dlg = $('ics-dialog');
    $('ics-text').value = text;
    $('ics-copy-status').textContent = '';
    var ul = $('ics-gcal');
    ul.replaceChildren();
    (events || []).forEach(function (ev) {
      var url = googleCalendarUrl(ev);
      ul.appendChild(el('li', {},
        el('a', {
          href: url, target: '_blank', rel: 'noopener noreferrer', className: 'gcal-link',
          onclick: function (e) { e.preventDefault(); openExternal(url); }
        }, el('span', { className: 'gcal-date' }, jpDate(ev.date)), el('span', {}, ev.summary))));
    });
    $('ics-gcal-block').hidden = !(events && events.length);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    $('ics-text').focus();
  }
  function setupIcsDialog() {
    var dlg = $('ics-dialog');
    $('ics-copy').addEventListener('click', function () {
      var ta = $('ics-text');
      var done = function () { $('ics-copy-status').textContent = 'コピーしました。カレンダーアプリやメモに貼り付けて、拡張子 .ics のファイルとして保存してください。'; };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(ta.value).then(done, function () { ta.select(); document.execCommand('copy'); done(); });
      } else {
        ta.select();
        document.execCommand('copy');
        done();
      }
    });
    $('ics-close').addEventListener('click', function () {
      if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open');
    });
  }

  /* ------------------------------------------------------------------
   * 追加
   * ------------------------------------------------------------------ */
  function currentKind() {
    var r = document.querySelector('input[name="kind"]:checked');
    return r ? r.value : 'program';
  }
  function showKind(kind) {
    document.querySelectorAll('.add-form').forEach(function (f) { f.hidden = f.dataset.kind !== kind; });
  }

  function setupAddForms() {
    document.querySelectorAll('input[name="kind"]').forEach(function (r) {
      r.addEventListener('change', function () { showKind(currentKind()); });
    });
    var today = Calc.todayTokyo();
    $('o-start').value = today;

    // --- 端末プログラム ---
    var carrierSel = $('p-carrier');
    var programSel = $('p-program');
    var dateInput = $('p-date');
    dateInput.max = today;
    var carriers = [];
    programs().forEach(function (p) {
      if (!carriers.some(function (c) { return c.carrier === p.carrier; })) carriers.push({ carrier: p.carrier, name: p.carrier_name });
    });
    carrierSel.appendChild(el('option', { value: '' }, '選んでください'));
    carriers.forEach(function (c) { carrierSel.appendChild(el('option', { value: c.carrier }, c.name)); });
    if (!plans) {
      $('p-preview').replaceChildren(el('p', { className: 'notice notice-warn' }, 'プログラムの情報を読み込めませんでした。「自由に入力」から日付を登録できます。'));
    }

    function fillPrograms() {
      programSel.replaceChildren(el('option', { value: '' }, carrierSel.value ? '選んでください' : '先にキャリアを選んでください'));
      programs().filter(function (p) { return p.carrier === carrierSel.value; }).forEach(function (p) {
        programSel.appendChild(el('option', { value: p.code }, p.name));
      });
      programSel.disabled = !carrierSel.value;
    }
    fillPrograms();
    carrierSel.addEventListener('change', function () { fillPrograms(); updatePreview(); });
    programSel.addEventListener('change', updatePreview);
    dateInput.addEventListener('change', updatePreview);
    dateInput.addEventListener('input', updatePreview);

    function updatePreview() {
      var box = $('p-preview');
      var program = findProgram(programSel.value);
      var date = dateInput.value;
      $('p-submit').disabled = true;
      box.replaceChildren();
      if (!program || !Calc.isYmd(date)) return;
      var v = Calc.findVersion(program, date);
      if (!v) {
        box.appendChild(el('div', { className: 'notice notice-warn' },
          el('p', {}, 'この購入日に当てはまる条件がまだ登録されていません。期限の日付を手入力して登録できます。'),
          el('button', {
            type: 'button', className: 'btn btn-secondary btn-small',
            onclick: function () { switchToManual(program); }
          }, '日付を手入力する')));
        return;
      }
      var rs = Calc.buildProgramReminders(program, date);
      var head = el('div', { className: 'preview-head' }, el('h4', {}, '登録される期限（プレビュー）'));
      if (v.verified === false) head.appendChild(el('span', { className: 'badge badge-warn' }, '要確認'));
      box.appendChild(head);
      var ul = el('ul', { className: 'preview-list' });
      rs.forEach(function (r) {
        ul.appendChild(el('li', {}, el('span', { className: 'preview-date' }, jpDate(r.due_date)), el('span', {}, r.label)));
      });
      if (!rs.length) ul.appendChild(el('li', {}, 'このプログラムには登録できる期限がありません。'));
      box.appendChild(ul);
      var info = el('ul', { className: 'plain-list small' });
      info.appendChild(el('li', {}, '条件の版：' + v.version + '（' + v.effective_from + ' 以降の加入' + (v.effective_to ? '、' + v.effective_to + ' まで' : '') + '）'));
      if (v.shipping && SHIPPING_TEXT[v.shipping.arrival]) info.appendChild(el('li', {}, SHIPPING_TEXT[v.shipping.arrival]));
      if (v.fee_max_yen != null) info.appendChild(el('li', {}, '返却時の利用料：最大' + yen(v.fee_max_yen)));
      if (v.notes) info.appendChild(el('li', {}, v.notes));
      if (v.checked_at) info.appendChild(el('li', {}, '情報の確認日：' + v.checked_at));
      var src = v.source_url && safeHttpUrl(v.source_url);
      if (src) info.appendChild(el('li', {}, el('a', { href: src, target: '_blank', rel: 'noopener noreferrer' }, '公式サイトで条件を確認')));
      box.appendChild(info);
      $('p-submit').disabled = rs.length === 0;
    }

    function switchToManual(program) {
      document.querySelector('input[name="kind"][value="custom"]').checked = true;
      showKind('custom');
      $('c-label').value = program.carrier_name + '・' + program.name + 'の返却期限';
      $('c-date').focus();
      toast('公式サイトで期限を確認して、日付を入力してください');
    }

    $('form-program').addEventListener('submit', function (e) {
      e.preventDefault();
      var program = findProgram(programSel.value);
      if (!program || !Calc.isYmd(dateInput.value)) { toast('キャリア・プログラム・購入日を入力してください', true); return; }
      api('addContract', { carrier: program.carrier, programCode: program.code, purchaseDate: dateInput.value }).then(function (res) {
        if (!res) return;
        if (res.error === 'NO_VERSION') { switchToManual(program); return; }
        if (!res.data) return;
        $('form-program').reset();
        fillPrograms();
        updatePreview();
        afterAdded();
      });
    });

    // --- 無料オプション ---
    $('o-first-month').addEventListener('click', function () {
      var s = $('o-start').value;
      if (!Calc.isYmd(s)) { toast('加入日を入力してください', true); $('o-start').focus(); return; }
      $('o-until').value = Calc.lastDayOfMonth(s.slice(0, 7));
    });
    $('o-days-apply').addEventListener('click', function () {
      var s = $('o-start').value;
      var n = parseInt($('o-days').value, 10);
      if (!Calc.isYmd(s)) { toast('加入日を入力してください', true); $('o-start').focus(); return; }
      if (!(n >= 1 && n <= 366)) { toast('日数は1〜366で入力してください', true); $('o-days').focus(); return; }
      $('o-until').value = Calc.addDays(s, n - 1);
    });
    $('form-option').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = $('o-name').value.trim();
      var until = $('o-until').value;
      if (!name) { toast('名前を入力してください', true); $('o-name').focus(); return; }
      if (!Calc.isYmd(until)) { toast('無料期間の終了日を入力してください', true); $('o-until').focus(); return; }
      api('addReminder', { kind: 'option', name: name, freeUntil: until }).then(function (res) {
        if (!res || !res.data) return;
        $('form-option').reset();
        $('o-start').value = Calc.todayTokyo();
        afterAdded();
      });
    });

    // --- 割引終了 ---
    $('form-discount').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = $('d-name').value.trim();
      var ym = $('d-month').value.trim();
      if (!name) { toast('名前を入力してください', true); $('d-name').focus(); return; }
      if (!Calc.isYm(ym)) { toast('終了月を「2027-03」の形で入力してください', true); $('d-month').focus(); return; }
      api('addReminder', { kind: 'discount', name: name, endYm: ym }).then(function (res) {
        if (!res || !res.data) return;
        $('form-discount').reset();
        afterAdded();
      });
    });

    // --- 自由入力 ---
    $('form-custom').addEventListener('submit', function (e) {
      e.preventDefault();
      var label = $('c-label').value.trim();
      var date = $('c-date').value;
      if (!label) { toast('名前を入力してください', true); $('c-label').focus(); return; }
      if (!Calc.isYmd(date)) { toast('日付を入力してください', true); $('c-date').focus(); return; }
      api('addReminder', { kind: 'custom', label: label, dueDate: date }).then(function (res) {
        if (!res || !res.data) return;
        $('form-custom').reset();
        afterAdded();
      });
    });
  }

  function afterAdded() {
    toast('登録しました');
    refresh().then(function () {
      selectTab('list');
      maybeShowA2hsHint();
    });
  }

  /* ------------------------------------------------------------------
   * 割高診断（入力はサーバーに送らない・保存しない）
   * ------------------------------------------------------------------ */
  var FEE_BANDS = [
    { id: 'f1', label: '3,000円未満', min: 0, max: 3000 },
    { id: 'f2', label: '3,000〜5,000円', min: 3000, max: 5000 },
    { id: 'f3', label: '5,000〜7,000円', min: 5000, max: 7000 },
    { id: 'f4', label: '7,000〜9,000円', min: 7000, max: 9000 },
    { id: 'f5', label: '9,000円以上', min: 9000, max: null }
  ];

  function dataBandLabel(bands, i) {
    var b = bands[i];
    var prev = i > 0 ? bands[i - 1].data_gb_max : null;
    if (b.data_gb_max == null) return (prev != null ? prev + 'GBより多い' : '使い放題') + '（使い放題を含む）';
    return prev != null ? prev + '〜' + b.data_gb_max + 'GB' : b.data_gb_max + 'GB以下';
  }

  function setupDiag() {
    var feeBox = $('diag-fee');
    FEE_BANDS.forEach(function (b, i) {
      var id = 'fee-' + b.id;
      feeBox.appendChild(el('div', { className: 'radio-row' },
        el('input', { type: 'radio', name: 'fee', id: id, value: b.id, checked: i === 2 }),
        el('label', { for: id }, b.label)));
    });
    var bands = (plans && Array.isArray(plans.mvno_bands)) ? plans.mvno_bands.slice() : [];
    bands.sort(function (a, b) {
      if (a.data_gb_max == null) return 1;
      if (b.data_gb_max == null) return -1;
      return a.data_gb_max - b.data_gb_max;
    });
    var dataBox = $('diag-data');
    bands.forEach(function (b, i) {
      var id = 'data-' + i;
      dataBox.appendChild(el('div', { className: 'radio-row' },
        el('input', { type: 'radio', name: 'data', id: id, value: String(i), checked: i === 0 }),
        el('label', { for: id }, dataBandLabel(bands, i))));
    });
    $('diag-updated').textContent = plans && plans.updated_at ? plans.updated_at : '（データを読み込めませんでした）';

    $('form-diag').addEventListener('submit', function (e) {
      e.preventDefault();
      var feeId = (document.querySelector('input[name="fee"]:checked') || {}).value;
      var dataIdx = (document.querySelector('input[name="data"]:checked') || {}).value;
      var fee = FEE_BANDS.filter(function (b) { return b.id === feeId; })[0];
      var band = bands[Number(dataIdx)];
      var box = $('diag-result');
      box.replaceChildren();
      box.hidden = false;
      if (!fee || !band) {
        box.appendChild(el('p', {}, bands.length ? '月額料金とデータ使用量を選んでください。' : '比較用のデータを読み込めませんでした。時間をおいてお試しください。'));
        return;
      }
      var typical = band.typical_monthly_yen;
      var lo = Math.max(0, fee.min - typical);
      var hi = fee.max == null ? null : Math.max(0, fee.max - typical);
      box.appendChild(el('h3', {}, '診断結果（目安）'));
      if (hi === 0 || (hi == null && lo === 0)) {
        box.appendChild(el('p', { className: 'result-main' }, '今の料金は、格安SIMの一般的な料金（月' + yen(typical) + '前後）と大きな差はなさそうです。'));
      } else {
        var monthly = hi == null ? '月' + yen(lo) + '以上' : (lo === 0 ? '月0〜' + yen(hi) : '月' + yen(lo) + '〜' + yen(hi));
        var yearly = hi == null ? '年' + yen(lo * 12) + '以上' : (lo === 0 ? '年0〜' + yen(hi * 12) : '年' + yen(lo * 12) + '〜' + yen(hi * 12));
        box.appendChild(el('p', { className: 'result-main' }, '格安SIMにすると、', el('strong', {}, monthly), '（', yearly, '）ほど安くなる可能性があります。'));
      }
      box.appendChild(el('p', { className: 'hint' }, '比べた料金：選んだデータ量に合う格安SIMの一般的な月額 ' + yen(typical) + '（' + (plans.updated_at || '') + '時点の目安）。'));
      box.appendChild(el('p', { className: 'hint' }, '端末の返却や割引の終了が近い場合は、その後の料金で比べるのがおすすめです。'));
    });

    var links = (plans && Array.isArray(plans.affiliate_links)) ? plans.affiliate_links : [];
    var list = $('affiliate-list');
    links.forEach(function (l) {
      var href = l && l.url ? safeHttpUrl(l.url) : null;
      if (!href) return;
      var li = el('li', {},
        el('a', { href: href, target: '_blank', rel: 'sponsored noopener noreferrer', className: 'affiliate-link' },
          el('span', { className: 'badge badge-pr' }, 'PR'), ' ', l.name || 'リンク'));
      if (l.note) li.appendChild(el('p', { className: 'hint' }, l.note));
      list.appendChild(li);
    });
    $('affiliate-block').hidden = list.children.length === 0;
  }

  /* ------------------------------------------------------------------
   * 設定
   * ------------------------------------------------------------------ */
  function setupSettings() {
    var tg = $('notify-toggle');
    tg.addEventListener('change', function () {
      var want = tg.checked;
      api('setNotify', { enabled: want }).then(function (res) {
        if (!res || !res.data) { tg.checked = !want; return; }
        state.notifyEnabled = want;
        toast(want ? '通知をオンにしました' : '通知をオフにしました');
      });
    });
    $('delete-all').addEventListener('click', function () {
      if (!window.confirm('登録したデータをすべて削除します。元に戻せません。よろしいですか？')) return;
      api('deleteAll').then(function (res) {
        if (!res || !res.data) return;
        state = { notifyEnabled: true, contracts: [], reminders: [] };
        localStorage.removeItem(CONSENT_KEY);
        localStorage.removeItem(A2HS_HINT_KEY);
        $('a2hs-hint').hidden = true;
        renderList();
        toast('すべてのデータを削除しました');
        if (mode === 'liff' && window.liff && liff.isInClient()) {
          setTimeout(function () { liff.closeWindow(); }, 1500);
        } else {
          selectTab('list');
          showConsent();
        }
      });
    });
  }

  // テスト用に計算部分だけ公開する（画面の動作には使わない）
  window.SumahoKigen = { Ics: Ics };

  /* ------------------------------------------------------------------
   * ホーム画面に追加
   * - LINE 内：liff.createShortcutOnHomeScreen（使えなければ手順を案内）
   * - ブラウザ：Android Chrome は beforeinstallprompt、iOS Safari は共有メニューの手順を案内
   * - ホーム画面から起動中（standalone）はボタンも案内も出さない
   * ------------------------------------------------------------------ */
  var A2HS_HINT_KEY = 'sumahoKigen.a2hsHint';
  var A2HS_DESC = '追加したアイコンから、ワンタップで LINE のこの画面を開けます。';
  var deferredInstall = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredInstall = e;
    if (started) renderA2hs();
  });
  window.addEventListener('appinstalled', function () {
    deferredInstall = null;
    if (started) renderA2hs();
  });

  function isStandalone() {
    return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function isIos() {
    var ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  }
  function canLiffShortcut() {
    try {
      return isInLineClient() && typeof liff.isApiAvailable === 'function' && liff.isApiAvailable('createShortcutOnHomeScreen');
    } catch (e) { return false; }
  }
  function helpList(items, note) {
    var box = el('div', {}, el('ol', {}, ...items.map(function (t) { return el('li', {}, t); })));
    if (note) box.appendChild(el('p', { className: 'hint' }, note));
    return box;
  }

  function renderA2hs() {
    var btn = $('a2hs-btn');
    var help = $('a2hs-help');
    var openBrowser = $('a2hs-open-browser');
    btn.hidden = true;
    help.hidden = true;
    openBrowser.hidden = true;
    help.replaceChildren();
    $('a2hs-desc').textContent = A2HS_DESC;

    if (isInLineClient()) {
      if (canLiffShortcut()) {
        btn.hidden = false;
        return;
      }
      help.appendChild(helpList([
        'LINE の画面右上のメニュー（…）を開く',
        '「ホーム画面に追加」があれば、それを押す'
      ], 'メニューに「ホーム画面に追加」がない場合は、下のボタンでブラウザで開き、ブラウザのメニューから追加してください（ブラウザから開くときは LINE へのログインが必要です）。'));
      help.hidden = false;
      openBrowser.hidden = false;
      return;
    }
    if (isStandalone()) {
      $('a2hs-desc').textContent = 'ホーム画面から開いています。追加の操作は必要ありません。';
      return;
    }
    if (deferredInstall) {
      btn.hidden = false;
      return;
    }
    if (isIos()) {
      help.appendChild(helpList([
        'Safari の共有ボタン（四角から上向きの矢印）を押す',
        'メニューの中から「ホーム画面に追加」を選ぶ',
        '右上の「追加」を押す'
      ], '共有ボタンは、iPhone では画面の下、iPad では画面の上にあります。Safari 以外のブラウザでは表示されない場合があります。'));
    } else {
      help.appendChild(helpList([
        'ブラウザのメニュー（︙ など）を開く',
        '「ホーム画面に追加」または「アプリをインストール」を選ぶ'
      ]));
    }
    help.hidden = false;
  }

  function runA2hs() {
    if (canLiffShortcut()) {
      var url = 'https://liff.line.me/' + cfg.LIFF_ID;
      Promise.resolve()
        .then(function () { return liff.createShortcutOnHomeScreen({ url: url }); })
        .catch(function (e) {
          console.warn('ショートカットを作れませんでした。', e);
          toast('この端末ではショートカットを作れませんでした。下の手順をお試しください。', true);
          showManualInLine();
        });
      return;
    }
    if (deferredInstall) {
      var ev = deferredInstall;
      deferredInstall = null;
      ev.prompt();
      Promise.resolve(ev.userChoice).then(function (choice) {
        if (choice && choice.outcome === 'accepted') toast('ホーム画面に追加しました');
        renderA2hs();
      });
    }
  }
  function showManualInLine() {
    $('a2hs-btn').hidden = true;
    var help = $('a2hs-help');
    help.replaceChildren(helpList([
      'LINE の画面右上のメニュー（…）を開く',
      '「ホーム画面に追加」があれば、それを押す'
    ], 'ない場合は、下のボタンでブラウザで開き、ブラウザのメニューから追加してください。'));
    help.hidden = false;
    $('a2hs-open-browser').hidden = false;
  }

  function setupA2hs() {
    $('a2hs-btn').addEventListener('click', runA2hs);
    $('a2hs-open-browser').addEventListener('click', function () {
      // liff.state や認可コードなどのクエリは渡さない
      var url = location.origin + location.pathname;
      if (window.liff && mode === 'liff') liff.openWindow({ url: url, external: true });
      else window.open(url, '_blank', 'noopener');
    });
    $('a2hs-hint-close').addEventListener('click', function () {
      localStorage.setItem(A2HS_HINT_KEY, 'dismissed');
      $('a2hs-hint').hidden = true;
    });
    $('a2hs-hint-go').addEventListener('click', function () {
      localStorage.setItem(A2HS_HINT_KEY, 'dismissed');
      $('a2hs-hint').hidden = true;
      selectTab('settings');
      $('a2hs-card').focus();
      $('a2hs-card').scrollIntoView({ block: 'start' });
    });
    renderA2hs();
  }

  // 最初に期限を登録できたときに1回だけ出す（出した時点で記録し、二度と出さない）
  function maybeShowA2hsHint() {
    if (isStandalone()) return;
    if (localStorage.getItem(A2HS_HINT_KEY)) return;
    localStorage.setItem(A2HS_HINT_KEY, 'shown');
    $('a2hs-hint').hidden = false;
  }

  // Service Worker（fetch はそのままネットワークへ。キャッシュしない）。LINE 内では登録しない。
  function registerSw() {
    if (!('serviceWorker' in navigator) || isInLineClient()) return;
    navigator.serviceWorker.register('sw.js').catch(function (e) {
      console.warn('Service Worker を登録できませんでした。', e);
    });
  }

  boot();
})();
