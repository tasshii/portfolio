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
   * 期限計算（gas/logic.js と同じ規則。デモモードとプレビュー用）
   * 日付は文字列 YYYY-MM-DD / YYYY-MM のまま扱い、UTC で計算してタイムゾーンの影響を避ける。
   * ------------------------------------------------------------------ */
  var Calc = (function () {
    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function isYmd(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(toUtc(s)); }
    function isYm(s) { return typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s); }
    function toUtc(s) {
      var p = s.split('-').map(Number);
      var t = Date.UTC(p[0], p[1] - 1, p[2]);
      var d = new Date(t);
      // 2027-02-31 のような存在しない日付を弾く
      if (d.getUTCFullYear() !== p[0] || d.getUTCMonth() !== p[1] - 1 || d.getUTCDate() !== p[2]) return NaN;
      return t;
    }
    function fromUtc(t) {
      var d = new Date(t);
      return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    }
    function addMonthsYm(ym, k) {
      var p = ym.split('-').map(Number);
      var idx = p[0] * 12 + (p[1] - 1) + k;
      return Math.floor(idx / 12) + '-' + pad2((idx % 12) + 1);
    }
    function lastDayOfMonth(ym) {
      var p = ym.split('-').map(Number);
      return ym + '-' + pad2(new Date(Date.UTC(p[0], p[1], 0)).getUTCDate());
    }
    function firstDayOfMonth(ym) { return ym + '-01'; }
    function addDays(s, n) { return fromUtc(toUtc(s) + n * 86400000); }
    function daysBetween(a, b) { return Math.round((toUtc(b) - toUtc(a)) / 86400000); }
    function todayTokyo() {
      // en-CA の書式は YYYY-MM-DD
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    }

    // n カ月目の年月。anchor の意味は SPEC.md「日付の扱い」。
    function monthIndexToYm(purchaseYm, n, anchor) {
      if (anchor === 'purchase_month_as_1') return addMonthsYm(purchaseYm, n - 1);
      if (anchor === 'next_month_as_1' || anchor === 'first_billing_month_as_1') return addMonthsYm(purchaseYm, n);
      throw new Error('unknown anchor: ' + anchor);
    }

    // effective_from <= 加入日 <= effective_to（null は上限なし）
    function findVersion(program, purchaseDate) {
      var vs = (program && program.versions) || [];
      for (var i = 0; i < vs.length; i++) {
        var v = vs[i];
        if (v.effective_from && purchaseDate < v.effective_from) continue;
        if (v.effective_to && purchaseDate > v.effective_to) continue;
        return v;
      }
      return null;
    }

    function buildProgramReminders(program, purchaseDate) {
      var v = findVersion(program, purchaseDate);
      if (!v) return [];
      var ym = purchaseDate.slice(0, 7);
      var out = [];
      (v.windows || []).forEach(function (w) {
        if (w.to_month != null) {
          out.push({ type: 'return', label: w.label + 'の期限', due_date: lastDayOfMonth(monthIndexToYm(ym, w.to_month, v.anchor)), notify_offsets: [30, 7, 0] });
        } else if (w.from_month != null) {
          out.push({ type: 'return_start', label: w.label + '（ここから得に返却できます）', due_date: firstDayOfMonth(monthIndexToYm(ym, w.from_month, v.anchor)), notify_offsets: [0] });
        }
      });
      return out;
    }
    function buildOptionReminder(o) {
      return { type: 'option_cancel', label: o.name, due_date: o.freeUntil, notify_offsets: [3, 0] };
    }
    function buildDiscountReminder(o) {
      return { type: 'discount_end', label: o.name, due_date: firstDayOfMonth(o.endYm), notify_offsets: [30, 0] };
    }
    function buildCustomReminder(o) {
      return { type: 'custom', label: o.label, due_date: o.dueDate, notify_offsets: [3, 0] };
    }

    return {
      isYmd: isYmd, isYm: isYm, addDays: addDays, daysBetween: daysBetween, lastDayOfMonth: lastDayOfMonth,
      todayTokyo: todayTokyo, monthIndexToYm: monthIndexToYm, findVersion: findVersion,
      buildProgramReminders: buildProgramReminders, buildOptionReminder: buildOptionReminder,
      buildDiscountReminder: buildDiscountReminder, buildCustomReminder: buildCustomReminder
    };
  })();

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
    NO_VERSION: 'この購入日に当てはまるプログラムの条件が見つかりませんでした。日付を手入力してください。'
  };

  function callApi(action, payload) {
    if (mode === 'demo') {
      return new Promise(function (resolve) {
        resolve(Demo.handle(action, payload || {}));
      });
    }
    var idToken = window.liff && liff.getIDToken();
    if (!idToken) return Promise.resolve({ ok: false, error: 'ログイン情報を取得できませんでした。画面を開き直してください。' });
    var body = Object.assign({}, payload || {}, { action: action, idToken: idToken });
    return fetch(cfg.GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(function (res) { return res.json(); })
      .catch(function () { return { ok: false, error: '通信に失敗しました。電波の良い場所でもう一度お試しください。' }; });
  }

  // 失敗したらメッセージを出して null を返す
  function api(action, payload) {
    if (busy) return Promise.resolve(null);
    busy = true;
    document.body.setAttribute('aria-busy', 'true');
    return callApi(action, payload).then(function (res) {
      if (!res || res.ok !== true) {
        var err = (res && res.error) || 'エラーが発生しました。';
        if (!(err === 'NO_VERSION' && action === 'addContract')) toast(ERROR_TEXT[err] || err, true);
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
          if (!program || program.carrier !== p.carrier) return ng('プログラムが見つかりません。');
          if (!Calc.isYmd(p.purchaseDate)) return ng('購入日が正しくありません。');
          var v = Calc.findVersion(program, p.purchaseDate);
          if (!v) return ng('NO_VERSION');
          var contract = {
            contract_id: uuid(), carrier: p.carrier, program_code: p.programCode, version: v.version,
            purchase_date: p.purchaseDate, created_at: new Date().toISOString()
          };
          var rs = Calc.buildProgramReminders(program, p.purchaseDate).map(function (r) { return Demo.newReminder(r, contract.contract_id); });
          s.contracts.push(contract);
          s.reminders = s.reminders.concat(rs);
          return ok({ contract: contract, reminders: rs });
        }
        case 'addReminder': {
          var base;
          if (p.kind === 'option') {
            if (!p.name || !Calc.isYmd(p.freeUntil)) return ng('入力内容を確認してください。');
            base = Calc.buildOptionReminder({ name: p.name, freeUntil: p.freeUntil });
          } else if (p.kind === 'discount') {
            if (!p.name || !Calc.isYm(p.endYm)) return ng('入力内容を確認してください。');
            base = Calc.buildDiscountReminder({ name: p.name, endYm: p.endYm });
          } else if (p.kind === 'custom') {
            if (!p.label || !Calc.isYmd(p.dueDate)) return ng('入力内容を確認してください。');
            base = Calc.buildCustomReminder({ label: p.label, dueDate: p.dueDate });
          } else {
            return ng('種類が正しくありません。');
          }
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
          return ng('不明な操作です。');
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

  function detectMode() {
    if (!cfg.LIFF_ID || !cfg.GAS_URL) return Promise.resolve('demo');
    return loadScript(LIFF_SDK_URL)
      .then(function () { return liff.init({ liffId: cfg.LIFF_ID }); })
      .then(function () {
        if (!liff.isInClient()) return 'demo';
        if (!liff.isLoggedIn()) { liff.login(); return new Promise(function () {}); }
        return 'liff';
      })
      .catch(function (e) {
        console.warn('LIFF の初期化に失敗したため、デモモードで動かします。', e);
        return 'demo';
      });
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
    Promise.all([detectMode(), loadPlans()]).then(function (r) {
      mode = r[0];
      $('mode-badge').hidden = mode !== 'demo';
      if (mode === 'demo') $('mode-badge').title = 'データはこの端末にだけ保存され、LINE への通知は届きません';
      renderDisclaimer();
      $('boot-message').hidden = true;
      setupConsent();
      if (hasConsent()) startApp();
      else showConsent();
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
    return { text: Math.abs(d) + '日前に過ぎました', cls: 'remain-past' };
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
      if (r.type === 'return' && pv.version && pv.version.shipping) {
        var st = SHIPPING_TEXT[pv.version.shipping.arrival];
        if (st) meta.appendChild(el('p', {}, st));
      }

      var labelId = 'rem-' + r.reminder_id;
      var li = el('li', { className: 'reminder-card', 'aria-labelledby': labelId },
        badges,
        el('p', { className: 'reminder-label', id: labelId }, r.label),
        el('p', { className: 'reminder-date' },
          el('span', {}, jpDate(r.due_date)),
          el('span', { className: 'remain ' + remain.cls }, remain.text)),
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
    var text = Ics.build(items.map(function (r) {
      var pv = versionOfContract(contractOf(r));
      var desc = [];
      if (pv.program) desc.push(pv.program.carrier_name + '・' + pv.program.name);
      if (r.type === 'return' && pv.version && pv.version.shipping && SHIPPING_TEXT[pv.version.shipping.arrival]) desc.push(SHIPPING_TEXT[pv.version.shipping.arrival]);
      if (pv.version && pv.version.source_url) desc.push('公式：' + pv.version.source_url);
      desc.push('期限は目安です。必ず公式サイトで確認してください。');
      return { uid: r.reminder_id + '@sumaho-kigen', date: r.due_date, summary: r.label, description: desc.join('\n') };
    }));
    var blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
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
    refresh().then(function () { selectTab('list'); });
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
  window.SumahoKigen = { Calc: Calc, Ics: Ics };

  boot();
})();
