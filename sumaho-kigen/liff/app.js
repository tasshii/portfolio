/* スマホ期限リマインダーの画面
 * - カレンダー版（標準。config.js の NOTIFY_MODE: 'calendar'、または LIFF_ID が空）：
 *   データはこの端末の localStorage にだけ保存し、サーバーも LINE も使わない。
 *   期限のお知らせは、利用者がカレンダーに追加した予定の通知（.ics の VALARM。liff/ics.js）で届く。
 * - LINE 版（NOTIFY_MODE: 'line' かつ LIFF_ID あり）：LIFF の中で開き、GAS の API（SPEC.md「LIFF → GAS API」）を呼ぶ。
 *   URL に ?demo=1 を付けると、API を呼ばずに localStorage で動く「デモモード」になる。
 * ユーザー入力は innerHTML に入れない（要素生成と textContent だけを使う）。
 */
(function () {
  'use strict';

  var LIFF_SDK_URL = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
  var CONSENT_KEY = 'sumahoKigen.consent';
  // 端末に保存する登録データ（名前は以前のデモモードのまま。保存済みのデータをそのまま引き継ぐため）
  var LOCAL_KEY = 'sumahoKigen.demoState.v1';
  // カレンダーで確認した印 {reminder_id: {sig: Ics.signature(reminder), date: 追加したときの期限の日}}（カレンダー版）
  // 以前の形式（目印の文字列だけ）も読める
  var CAL_ADDED_KEY = 'sumahoKigen.calendarAdded.v1';
  // カレンダーに残っている古い予定（期限を変更・削除したもの）[{date, label}]。利用者が「消しました」を押すまで案内する
  var CAL_STALE_KEY = 'sumahoKigen.calendarStale.v1';
  // かんたん登録で「日」がわからず、月の1日として登録した契約（この端末の表示用の印。{contract_id: 登録した日付}）
  var DAY_UNKNOWN_KEY = 'sumahoKigen.dayUnknown.v1';
  var STORAGE_ERROR_TEXT = 'この端末に保存できませんでした。ブラウザの設定（プライベートブラウズなど）やスマホのあき容量を確認してください。';
  // 規約・ポリシーを改定したら更新する。保存済みの値と違えば同意を取り直す。
  var CONSENT_VERSION = '2026-12-16';

  /* ------------------------------------------------------------------
   * 期限計算は liff/calc.js（gas/logic.js と同じ規則）
   * ------------------------------------------------------------------ */
  var Calc = window.Calc; // liff/calc.js

  // .ics（RFC 5545）と Google カレンダーのリンクは liff/ics.js、バックアップの確認は liff/backup.js
  var Ics = window.Ics;
  var Backup = window.Backup;

  /* ------------------------------------------------------------------
   * 状態
   * ------------------------------------------------------------------ */
  var cfg = window.APP_CONFIG || {};
  // カレンダー版か（LINE 版は NOTIFY_MODE: 'line' かつ LIFF_ID があるときだけ）
  var calendarMode = !(cfg.NOTIFY_MODE === 'line' && cfg.LIFF_ID);
  var mode = 'local'; // 'local'（カレンダー版）| 'demo'（LINE 版の ?demo=1）| 'liff'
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
  // 会社の一覧（plans.json の carriers の順。なければプログラムから作る）
  function carrierList() {
    var list = (plans && Array.isArray(plans.carriers) && plans.carriers.length) ? plans.carriers.slice() : [];
    if (!list.length) {
      programs().forEach(function (p) {
        if (!list.some(function (c) { return c.code === p.carrier; })) list.push({ code: p.carrier, name: p.carrier_name });
      });
    }
    return list;
  }
  function findVersionByName(program, name) {
    var vs = (program && program.versions) || [];
    for (var i = 0; i < vs.length; i++) if (vs[i].version === name) return vs[i];
    return null;
  }
  var SHIPPING_TEXT = {
    next_month_end: '郵送で返却する場合は、申込の翌月末までに必着です。',
    next_month_end_assessed: '申込の翌月末までに、回収と査定が終わっている必要があります（届くだけでは足りません）。早めに送ってください。',
    next_month_15: '郵送で返却する場合は、申込の翌月15日までに返送してください。',
    next_month_25: '郵送で返却する場合の期限は、申込の翌月25日までです（発送の日か届いた日かは公式に書かれていないので、届くまでの日数を見込んで早めに送ってください）。店頭に持ち込む場合は、申込の翌月末までです。',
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
    NEED_VERSION: 'この月は途中で条件が切り替わっています。加入日がどちらの期間かを選んでください。',
    NEED_JOIN_YM: 'このプログラムは、契約画面で確認した加入年月が必要です。わからない場合は日付を手入力してください。',
    MANUAL_ONLY: 'このプログラムは期限を計算できません。契約画面で確認した日付を手入力してください。',
    NEED_CONFIRMED_DATE: '契約画面で確認した「特典の受付開始日」を入力してください。',
    LIMIT_EXCEEDED: '登録できるのは100件までです。',
    NOT_FRIEND: '通知を受け取るには、公式アカウントの友だち追加が必要です。',
    NOT_FOUND: '登録が見つかりませんでした。画面を読み込み直してください。',
    RATE_LIMITED: '短い時間に操作が続いたため、いったん止めています。1分ほど待ってからもう一度お試しください。',
    NETWORK: '通信に失敗しました。電波の良い場所でもう一度お試しください。',
    SERVER_ERROR: 'サーバーでエラーが起きました。時間をおいてもう一度お試しください。'
  };
  var LIMIT = 100;

  function callApi(action, payload) {
    if (mode !== 'liff') {
      return new Promise(function (resolve) {
        resolve(Local.handle(action, payload || {}));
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
        if (!((err === 'NO_VERSION' || err === 'NEED_JOIN_YM' || err === 'MANUAL_ONLY') && action === 'addContract')) toast(ERROR_TEXT[err] || 'エラーが発生しました。もう一度お試しください。', true);
        return { error: err };
      }
      return { data: res.data || {} };
    }).catch(function (e) {
      // 端末への保存（localStorage）に失敗したときなど。何も言わずに終わらないようにする
      console.warn('処理に失敗しました。', e);
      toast(mode === 'liff' ? 'エラーが発生しました。もう一度お試しください。' : STORAGE_ERROR_TEXT, true);
      return { error: 'STORAGE' };
    }).finally(function () {
      busy = false;
      document.body.removeAttribute('aria-busy');
    });
  }

  // 端末だけで動くときの API（カレンダー版・LINE 版のデモモード）。gas/api.js と同じ規則で localStorage に保存する。
  var Local = {
    load: function () {
      try {
        var s = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
        if (s && Array.isArray(s.contracts) && Array.isArray(s.reminders)) return s;
      } catch (e) { /* 壊れていたら作り直す */ }
      return { notifyEnabled: true, contracts: [], reminders: [] };
    },
    save: function (s) { localStorage.setItem(LOCAL_KEY, JSON.stringify(s)); },
    newReminder: function (base, contractId) {
      var r = {
        reminder_id: uuid(), contract_id: contractId || '', type: base.type, label: base.label,
        due_date: base.due_date, notify_offsets: base.notify_offsets, sent_log: [], status: 'active',
        created_at: new Date().toISOString()
      };
      if (base.start_text) r.start_text = base.start_text;
      return r;
    },
    // gas/api.js の addConfirmedContract_ と同じ規則
    addConfirmed: function (s, program, p, ok, ng) {
      var blank = function (v) { return v === undefined || v === null || v === ''; };
      if (blank(p.startDate)) return ng('NEED_CONFIRMED_DATE');
      if (!Calc.isYmd(p.startDate)) return ng('BAD_REQUEST');
      var startDate = p.startDate;
      var applyDate = '';
      if (!blank(p.applyDate)) {
        if (!Calc.isYmd(p.applyDate) || p.applyDate < startDate) return ng('BAD_REQUEST');
        applyDate = p.applyDate;
      }
      var purchaseDate = '';
      if (!blank(p.purchaseDate)) {
        if (!Calc.isYmd(p.purchaseDate) || p.purchaseDate > Calc.todayTokyo()) return ng('BAD_REQUEST');
        purchaseDate = p.purchaseDate;
      }
      if (purchaseDate && startDate < purchaseDate) return ng('BAD_REQUEST');
      // 同じ端末（同じプログラム・同じ受付開始日）の登録があれば、新しい契約は作らない
      var same = Calc.findSameConfirmedContract(s.contracts, s.reminders, program.code, startDate, purchaseDate);
      if (same) {
        var merged;
        if (applyDate) {
          var res = Local.applyDateToContract(s, same.contract_id, applyDate);
          if (res.error) return ng(res.error);
          merged = res.data;
        } else {
          merged = { contract: same, reminders: Local.contractReminders(s, same.contract_id) };
        }
        merged.merged = true;
        return ok(merged);
      }
      var vcode = typeof p.version === 'string' && p.version ? p.version : null;
      var versionBase = purchaseDate || startDate;
      if (!vcode && Calc.findVersionCandidates(program, versionBase).length > 1) return ng('NEED_VERSION');
      var v = Calc.pickVersion(program, versionBase, vcode);
      if (!v) return ng(vcode ? 'NEED_VERSION' : 'NO_VERSION');
      var built = Calc.buildConfirmedReminders(program, { startDate: startDate, applyDate: applyDate }, v.version);
      if (!built.length) return ng('BAD_REQUEST');
      if (s.reminders.length + built.length > LIMIT) return ng('LIMIT_EXCEEDED');
      var contract = {
        contract_id: uuid(), carrier: program.carrier, program_code: program.code, version: v.version,
        purchase_date: purchaseDate, created_at: new Date().toISOString()
      };
      var rs = built.map(function (r) { return Local.newReminder(r, contract.contract_id); });
      s.contracts.push(contract);
      s.reminders = s.reminders.concat(rs);
      return ok({ contract: contract, reminders: rs });
    },
    contractReminders: function (s, contractId) {
      return s.reminders.filter(function (r) { return r.contract_id === contractId; })
        .sort(function (a, b) { return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0; });
    },
    // gas/api.js の applyDateToContract_ と同じ規則（add / update / none。update は sent_log をリセット）
    applyDateToContract: function (s, contractId, applyDate) {
      var contract = s.contracts.filter(function (c) { return c.contract_id === contractId; })[0];
      if (!contract) return { error: 'NOT_FOUND' };
      var program = findProgram(contract.program_code);
      if (!program || Calc.isManualOnly(program) || Calc.programInputBase(program) !== 'confirmed_dates') return { error: 'NOT_FOUND' };
      var mine = Local.contractReminders(s, contractId);
      var start = null;
      var existing = null;
      mine.forEach(function (r) {
        if (r.type === 'return_start' && !start) start = r;
        if (r.type === 'return_collection' && !existing) existing = r;
      });
      if (!start) return { error: 'NOT_FOUND' };
      if (!Calc.isYmd(applyDate) || applyDate < start.due_date) return { error: 'BAD_REQUEST' };
      var versionCode = (program.versions || []).some(function (v) { return v.version === contract.version; }) ? contract.version : null;
      var plan = Calc.planApplyDate(program, start.due_date, applyDate, existing, versionCode);
      if (plan.action === 'add') {
        if (s.reminders.length + 1 > LIMIT) return { error: 'LIMIT_EXCEEDED' };
        s.reminders.push(Local.newReminder(plan.fields, contractId));
      } else if (plan.action === 'update') {
        Object.keys(plan.fields).forEach(function (k) { existing[k] = plan.fields[k]; });
      }
      return { data: { contract: contract, reminders: Local.contractReminders(s, contractId) } };
    },
    handle: function (action, p) {
      var s = Local.load();
      var ok = function (data) { Local.save(s); return { ok: true, data: data || {} }; };
      var ng = function (msg) { return { ok: false, error: msg }; };
      switch (action) {
        case 'getState':
          return ok({ notifyEnabled: s.notifyEnabled, contracts: s.contracts, reminders: s.reminders });
        case 'addContract': {
          var program = findProgram(p.programCode);
          if (typeof p.carrier !== 'string' || typeof p.programCode !== 'string') return ng('BAD_REQUEST');
          if (!program || program.carrier !== p.carrier) return ng('NO_PROGRAM');
          if (Calc.isManualOnly(program)) return ng('MANUAL_ONLY');
          if (Calc.programInputBase(program) === 'confirmed_dates') return Local.addConfirmed(s, program, p, ok, ng);
          // 本番の gas/api.js と同じ：加入年月が必要なプログラムは joinYm（YYYY-MM）だけを受け付ける
          var base;
          var todayStr = Calc.todayTokyo();
          if (Calc.programInputBase(program) === 'join_ym') {
            if (!Calc.isYm(p.joinYm)) return ng('NEED_JOIN_YM');
            base = p.joinYm;
            if (base > todayStr.slice(0, 7)) return ng('BAD_REQUEST');
          } else {
            if (!Calc.isYmd(p.purchaseDate)) return ng('BAD_REQUEST');
            base = p.purchaseDate;
            if (base > todayStr) return ng('BAD_REQUEST');
          }
          var cands = Calc.findVersionCandidates(program, base);
          if (!cands.length) return ng('NO_VERSION');
          var vcode = null;
          if (cands.length > 1) {
            if (!p.version) return ng('NEED_VERSION');
            vcode = p.version;
          }
          var v = Calc.pickVersion(program, base, vcode);
          if (!v) return ng('NEED_VERSION');
          var contract = {
            contract_id: uuid(), carrier: p.carrier, program_code: p.programCode, version: v.version,
            purchase_date: base, created_at: new Date().toISOString()
          };
          var built = Calc.buildProgramReminders(program, base, vcode);
          if (s.reminders.length + built.length > LIMIT) return ng('LIMIT_EXCEEDED');
          var rs = built.map(function (r) { return Local.newReminder(r, contract.contract_id); });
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
          var r = Local.newReminder(base, '');
          s.reminders.push(r);
          return ok({ reminder: r });
        }
        case 'setApplyDate': {
          if (typeof p.contractId !== 'string' || !p.contractId) return ng('BAD_REQUEST');
          var ar = Local.applyDateToContract(s, p.contractId, p.applyDate);
          if (ar.error) return ng(ar.error);
          return ok(ar.data);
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
          localStorage.removeItem(LOCAL_KEY);
          return { ok: true, data: {} };
        case 'replaceAll': {
          // バックアップの読み込み（カレンダー版）。もう一度確かめてから、全体を置き換える
          var checked = Backup.validate(Object.assign({ format: Backup.FORMAT, version: Backup.VERSION }, {
            contracts: p.contracts, reminders: p.reminders, calendar_added: p.calendar_added
          }));
          if (!checked.ok) return ng('BAD_REQUEST');
          s.contracts = checked.data.contracts;
          s.reminders = checked.data.reminders;
          return ok({ contracts: s.contracts, reminders: s.reminders, calendar_added: checked.data.calendar_added });
        }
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

  // カレンダー版は常に 'local'。LINE 版は ?demo=1 のときだけデモモード。LIFF の初期化に失敗したらエラー表示にする（reject）。
  function forcedDemo() {
    try { return new URLSearchParams(location.search).get('demo') === '1'; } catch (e) { return false; }
  }
  function detectMode() {
    if (calendarMode) return Promise.resolve('local');
    if (forcedDemo()) return Promise.resolve('demo');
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
    m.textContent = calendarMode ? '読み込みに失敗しました。ページを読み込み直してください。' : '読み込みに失敗しました。LINE を再起動してください。';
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
    applyModeVisibility();
    if (!calendarMode && !forcedDemo() && isStandalone()) {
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

  // data-only="line" / "calendar" の要素を、いまの版に合わせて出し分ける（カレンダー版では LINE の案内を出さない）
  function applyModeVisibility() {
    var want = calendarMode ? 'calendar' : 'line';
    document.querySelectorAll('[data-only]').forEach(function (n) {
      n.hidden = n.getAttribute('data-only') !== want;
    });
    if (!calendarMode) {
      $('a2hs-hint-text').textContent = '次から開きやすくするために、ホーム画面に追加できます。追加したアイコンから、ワンタップで LINE のこの画面を開けます。';
    }
  }

  /* ------------------------------------------------------------------
   * 友だち登録の確認（カレンダー版・デモモードでは飛ばす）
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
      try {
        localStorage.setItem(CONSENT_KEY, JSON.stringify({ version: CONSENT_VERSION, agreed_at: new Date().toISOString() }));
      } catch (err) {
        toast(STORAGE_ERROR_TEXT, true);
      }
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
      setupCalendarSteps();
      setupCalOffer();
      setupWizard();
      if (calendarMode) setupBackup();
      if (calendarMode) requestPersistentStorage();
      $('ics-all').addEventListener('click', function () {
        if (!calendarMode) {
          var all = sortedReminders();
          if (all.length) downloadIcs(all, 'sumaho-kigen-all.ics');
          return;
        }
        // カレンダー版：期限が過ぎたものは入れない。まずはカレンダーで確認していない分だけ（入れ直しで予定が重複しないように）
        var items = unaddedReminders();
        if (!items.length) {
          items = upcomingReminders();
          if (!items.length) { toast('カレンダーに追加できる期限（今日以降）がありません', true); return; }
          if (!window.confirm('すでにカレンダーにある予定は、もう1件増えることがあります。続けますか？')) return;
        }
        downloadIcs(items, 'sumaho-kigen-all.ics');
        renderList();
      });
    }
    refresh();
  }

  // Safari などがしばらく使われないサイトのデータを消さないように頼む（できなくても何もしない）
  function requestPersistentStorage() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(function () { /* 失敗しても続ける */ });
      }
    } catch (e) { /* 使えないブラウザ */ }
  }

  function refresh() {
    return api('getState').then(function (res) {
      if (!res || !res.data) return;
      state.notifyEnabled = res.data.notifyEnabled !== false;
      state.contracts = res.data.contracts || [];
      state.reminders = res.data.reminders || [];
      if (calendarMode) CalAdded.prune(state.reminders);
      DayUnknown.prune(state.contracts);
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
    return: '端末返却', return_start: '返却できる時期', return_milestone: '返却の目安',
    return_shipping: '郵送の期限', return_collection: '回収・査定の期限', option_cancel: '無料オプション',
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

  function remainText(due, today, type) {
    var d = Calc.daysBetween(today, due);
    // 返却できる時期の始まり：期限ではないので「期限切れ」にしない
    if (type === 'return_start') {
      if (d > 0) return { text: 'あと' + d + '日で返却できる', cls: 'remain', days: d, start: true };
      return { text: '返却できる時期です', cls: 'remain', days: d, start: true, started: true };
    }
    if (type === 'return_milestone' && d === 0) return { text: '今日がこの月の最終日', cls: 'remain-today', days: d };
    if (d > 0) return { text: 'あと' + d + '日', cls: d <= 7 ? 'remain-soon' : 'remain', days: d };
    if (d === 0) return { text: '今日が期限', cls: 'remain-today', days: d };
    return { text: '期限切れ', cls: 'remain-past', past: true, days: d };
  }
  // 一覧のカードの色分け（色だけで伝えないよう、日付と「あとN日」の文字はそのまま出す）
  // 0〜7日：赤、8〜30日：オレンジ、31日以上：緑、期限切れ：灰
  // 返却できる時期の始まり（期限ではない）：青
  function urgencyClass(remain) {
    if (remain.start) return 'is-start';
    if (remain.past) return 'is-expired';
    if (remain.days <= 7) return 'is-urgent';
    if (remain.days <= 30) return 'is-soon';
    return 'is-ok';
  }

  function renderList() {
    var list = $('reminder-list');
    var today = Calc.todayTokyo();
    var items = sortedReminders();
    list.replaceChildren();
    $('list-empty').hidden = items.length > 0;
    $('ics-all').hidden = items.length === 0;
    if (calendarMode) {
      $('ics-all').textContent = unaddedReminders().length ? 'まとめてカレンダーに追加' : 'すべてカレンダーに入れ直す';
    }
    renderCalendarSteps();

    items.forEach(function (r) {
      var c = contractOf(r);
      var pv = versionOfContract(c);
      var remain = remainText(r.due_date, today, r.type);
      var badges = el('div', { className: 'badges' },
        pv.program ? el('span', { className: 'badge badge-carrier' }, pv.program.carrier_name) : null,
        el('span', { className: 'badge badge-type' }, TYPE_TEXT[r.type] || 'その他'));
      if (pv.version && pv.version.verified === false) {
        badges.appendChild(el('span', { className: 'badge badge-warn', title: 'この条件はまだ公式情報で確認できていません' }, '要確認'));
      }
      if (r.status && r.status !== 'active') badges.appendChild(el('span', { className: 'badge badge-muted' }, '通知済み'));
      if (calendarMode && !remain.past && !remain.started) {
        badges.appendChild(CalAdded.isAdded(r)
          ? el('span', { className: 'badge badge-added' }, 'カレンダーで確認済み')
          : el('span', { className: 'badge badge-unadded', title: 'カレンダーに追加しないと、お知らせは届きません' }, 'カレンダー未追加'));
      }

      var meta = el('div', { className: 'reminder-meta' });
      if (pv.program) meta.appendChild(el('p', {}, pv.program.carrier_name + '・' + pv.program.name));

      var labelId = 'rem-' + r.reminder_id;
      if (remain.past) badges.insertBefore(el('span', { className: 'badge badge-expired' }, '期限切れ'), badges.firstChild);
      var li = el('li', { className: 'reminder-card ' + urgencyClass(remain), 'data-carrier': pv.program ? pv.program.carrier : null, 'aria-labelledby': labelId },
        badges,
        el('p', { className: 'reminder-label', id: labelId }, r.label),
        el('p', { className: 'reminder-date' },
          el('span', {}, jpDate(r.due_date)),
          remain.past ? null : el('span', { className: 'remain ' + remain.cls }, remain.text)),
        meta,
        el('div', { className: 'card-actions' },
          el('button', {
            type: 'button', className: 'btn btn-secondary btn-small',
            onclick: function () { downloadIcs([r], 'sumaho-kigen-' + r.due_date + '.ics'); if (calendarMode) renderList(); }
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
      var card = el('li', { className: 'contract-card', 'data-contract-id': c.contract_id, 'data-carrier': program ? program.carrier : null },
        el('div', { className: 'contract-main' },
          el('div', {},
            el('p', { className: 'contract-name' }, name),
            el('p', { className: 'hint' }, contractDetail(c, program))),
          el('button', {
            type: 'button', className: 'btn btn-ghost-danger btn-small',
            onclick: function () { deleteContract(c, name); }
          }, '削除', el('span', { className: 'sr-only' }, '：' + name))));
      if (program && Calc.programInputBase(program) === 'confirmed_dates') card.appendChild(applyDateBlock(c, name));
      clist.appendChild(card);
    });
  }

  /* 確認した日付で登録した契約（ワイモバイル）：あとから申込日を追加・変更する */
  var openApplyFor = null;
  function contractReminders(c) {
    return state.reminders.filter(function (r) { return r.contract_id === c.contract_id; });
  }
  function applyDateBlock(c, name) {
    var rs = contractReminders(c);
    var start = rs.filter(function (r) { return r.type === 'return_start'; })[0];
    var coll = rs.filter(function (r) { return r.type === 'return_collection'; })[0];
    var startDate = start ? start.due_date : '';
    var box = el('div', { className: 'apply-block' });
    if (startDate) box.appendChild(el('p', { className: 'hint' }, '受付開始日 ' + jpDate(startDate)));
    if (coll) box.appendChild(el('p', { className: 'apply-current' }, '今の回収・査定完了期限：' + jpDate(coll.due_date)));
    var btnText = coll ? '申込日を変更' : '申込日を追加';
    var formId = 'apply-form-' + c.contract_id;
    var toggle = el('button', {
      type: 'button', className: 'btn btn-secondary btn-small apply-toggle',
      'aria-expanded': openApplyFor === c.contract_id ? 'true' : 'false', 'aria-controls': formId,
      onclick: function () { openApplyFor = openApplyFor === c.contract_id ? null : c.contract_id; renderList(); }
    }, btnText, el('span', { className: 'sr-only' }, '：' + name));
    box.appendChild(toggle);
    if (openApplyFor !== c.contract_id) return box;

    var inputId = 'apply-input-' + c.contract_id;
    var errId = 'apply-err-' + c.contract_id;
    var input = el('input', { type: 'date', id: inputId, className: 'apply-input', 'aria-describedby': errId });
    if (startDate) input.min = startDate;
    var err = el('p', { className: 'field-error', id: errId, role: 'alert' });
    var form = el('form', { className: 'apply-form', id: formId, novalidate: true },
      el('label', { for: inputId }, '申込日（返却を申し込んだ日）'),
      input, err,
      el('div', { className: 'card-actions' },
        el('button', { type: 'submit', className: 'btn btn-primary btn-small' }, '保存'),
        el('button', { type: 'button', className: 'btn btn-ghost btn-small', onclick: function () { openApplyFor = null; renderList(); } }, 'やめる')));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = input.value;
      err.textContent = '';
      if (!Calc.isYmd(v)) { err.textContent = '申込日を入力してください。'; input.focus(); return; }
      if (startDate && v < startDate) { err.textContent = '申込日は、受付開始日（' + jpDate(startDate) + '）以降の日付を入れてください。'; input.focus(); return; }
      api('setApplyDate', { contractId: c.contract_id, applyDate: v }).then(function (res) {
        if (!res || !res.data) return;
        openApplyFor = null;
        toast('申込日を保存しました');
        refresh().then(function () {
          // 回収・査定完了期限が増えた・変わったときは、カレンダーへの追加を案内する
          var ids = (res.data.reminders || []).filter(function (r) {
            return r.type === 'return_collection';
          }).map(function (r) { return r.reminder_id; }).filter(function (id) {
            var r = state.reminders.filter(function (x) { return x.reminder_id === id; })[0];
            return r && !CalAdded.isAdded(r);
          });
          if (ids.length) showNextStep(ids, { popup: true });
        });
      });
    });
    box.appendChild(form);
    setTimeout(function () { input.focus(); }, 0);
    return box;
  }

  // 登録済みの契約の説明（加入年月・購入日・確認した日付）。購入日が空でも壊れないようにする
  function contractDetail(c, program) {
    var pd = c.purchase_date || '';
    var parts = [];
    if (program && Calc.programInputBase(program) === 'confirmed_dates') {
      parts.push(program.carrier === 'ymobile' ? 'My Y!mobile で確認した日付で登録' : '契約画面で確認した日付で登録');
      if (Calc.isYmd(pd)) parts.push('購入日 ' + jpDate(pd));
    } else if (Calc.isYm(pd)) {
      parts.push('加入年月 ' + Calc.formatJpYm(pd));
    } else if (Calc.isYmd(pd) && DayUnknown.has(c)) {
      // かんたん登録で日がわからなかった：1日は仮の日。期限は月で決まるので同じ
      parts.push('購入日 ' + Calc.formatJpYm(pd.slice(0, 7)) + '（日はわからないので1日として登録）');
    } else if (Calc.isYmd(pd)) {
      parts.push('購入日 ' + jpDate(pd));
    }
    var v = findVersionByName(program, c.version);
    if (!(v && v.effective_period_unverified) && c.version) parts.push('条件の版 ' + c.version);
    return parts.join('／');
  }

  var CALENDAR_DELETE_NOTE = calendarMode ? '\n（カレンダーに追加した予定は消えません。カレンダーのアプリで消してください）' : '';
  function deleteReminder(r) {
    if (!window.confirm('「' + r.label + '」を削除しますか？' + CALENDAR_DELETE_NOTE)) return;
    api('deleteReminder', { reminderId: r.reminder_id }).then(function (res) {
      if (!res || !res.data) return;
      var left = calendarMode && CalAdded.removed([r]);
      toast(left ? '削除しました。カレンダーに追加した予定は、カレンダーのアプリで消してください' : '削除しました');
      refresh();
    });
  }
  function deleteContract(c, name) {
    if (!window.confirm('「' + name + '」と、そこから作った期限をすべて削除しますか？' + CALENDAR_DELETE_NOTE)) return;
    var mine = contractReminders(c);
    api('deleteContract', { contractId: c.contract_id }).then(function (res) {
      if (!res || !res.data) return;
      var left = calendarMode && CalAdded.removed(mine);
      toast(left ? '削除しました。カレンダーに追加した予定は、カレンダーのアプリで消してください' : '削除しました');
      refresh();
    });
  }

  // 返す前の初期化の手順ページ（liff/reset-guide.html）。返却の予定の説明欄からだけリンクする
  function resetGuideUrl() {
    try {
      var u = new URL('reset-guide.html', location.href);
      return u.protocol === 'https:' ? u.href : '';
    } catch (e) { return ''; }
  }
  function eventForReminder(r) {
    var pv = versionOfContract(contractOf(r));
    return Ics.eventFromReminder(r, {
      programName: pv.program ? pv.program.carrier_name + '・' + pv.program.name : '',
      sourceUrl: pv.version && pv.version.source_url && safeHttpUrl(pv.version.source_url) ? pv.version.source_url : '',
      resetGuideUrl: resetGuideUrl()
    });
  }
  function icsText(items) {
    return Ics.build(items.map(eventForReminder), { today: Calc.todayTokyo() });
  }

  // ファイルとして保存する（ダウンロード）。できなかったら false
  function saveFile(text, filename, type) {
    try {
      var blob = new Blob([text], { type: type });
      var url = URL.createObjectURL(blob);
      var a = el('a', { href: url, download: filename });
      document.body.appendChild(a);
      a.click();
      a.remove();
      // iPhone の「ダウンロードしますか？」で待っている間に消えないよう、長めに残す
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      return true;
    } catch (e) {
      console.warn('ファイルを保存できませんでした。', e);
      return false;
    }
  }
  // ダウンロードが届かないことが多い環境：LINE の中のブラウザ、iPhone のホーム画面から開いたとき
  function downloadUnreliable() {
    return isInLineClient() || (isIos() && isStandalone());
  }

  function downloadIcs(items, filename) {
    if (!items.length) return;
    if (downloadUnreliable()) {
      // 最初から、ダウンロード・Google カレンダー・コピーを選べる画面にする
      showIcsText(items, filename);
      return;
    }
    if (!saveFile(icsText(items), filename, 'text/calendar;charset=utf-8')) {
      showIcsText(items, filename);
      return;
    }
    // ダウンロードできても、カレンダーに入ったとは限らない。利用者が確かめるまで「未追加」のまま
    askCalendarConfirm(items, 'file', true);
  }

  function isInLineClient() {
    return mode === 'liff' && !!window.liff && liff.isInClient();
  }

  function openExternal(url) {
    if (window.liff && mode === 'liff') liff.openWindow({ url: url, external: true });
    // 参照元（このサイトの URL）を Google などに送らない
    else window.open(url, '_blank', 'noopener,noreferrer');
  }

  // ダウンロードできない環境向け：もう一度ダウンロード／Google カレンダーに1件ずつ／内容をコピー
  var dialogItems = [];
  var dialogFilename = 'sumaho-kigen.ics';
  function showIcsText(items, filename) {
    dialogItems = items.slice();
    dialogFilename = filename || 'sumaho-kigen.ics';
    var dlg = $('ics-dialog');
    $('ics-text').value = icsText(dialogItems);
    $('ics-copy-status').textContent = '';
    $('ics-retry').textContent = 'まとめて追加';
    // ホーム画面から開いたときなどは、カレンダーが開かないことが多い。そのときは Google カレンダーへ案内する
    $('ics-file-note').textContent = downloadUnreliable()
      ? 'この画面からは開かないことがあります。開かなければ、下の Google カレンダーで追加してください。'
      : 'ボタンを押して、カレンダーで「追加」を押します。';
    var ul = $('ics-gcal');
    ul.replaceChildren();
    dialogItems.forEach(function (r) {
      var ev = eventForReminder(r);
      var url = Ics.googleCalendarUrl(ev);
      ul.appendChild(el('li', {},
        el('a', {
          href: url, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer', className: 'gcal-link',
          onclick: function (e) { e.preventDefault(); openExternal(url); askCalendarConfirm([r], 'google'); }
        }, el('span', { className: 'gcal-date' }, jpDate(ev.date)), el('span', {}, ev.summary))));
    });
    $('ics-gcal-block').hidden = dialogItems.length === 0;
    renderCalendarConfirm();
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    // 中身（ics-text）は見せないので、LINE 版では最初のリンク（なければ「閉じる」）に移す
    (calendarMode ? $('ics-retry') : (ul.querySelector('a') || $('ics-close'))).focus();
  }
  function setupIcsDialog() {
    var dlg = $('ics-dialog');
    $('ics-copy').addEventListener('click', function () {
      var ta = $('ics-text');
      var done = function () {
        $('ics-copy-status').textContent = 'コピーしました。メモ帳などに貼り付けて、名前の最後を「.ics」にして保存すると、カレンダーに取り込めます。';
        askCalendarConfirm(dialogItems, 'file');
      };
      copyText(ta, done);
    });
    $('ics-retry').addEventListener('click', function () {
      if (saveFile($('ics-text').value, dialogFilename, 'text/calendar;charset=utf-8')) {
        askCalendarConfirm(dialogItems, 'file');
        $('ics-copy-status').textContent = 'ダウンロードを始めました。カレンダーに入ったか確かめてください。';
      } else {
        $('ics-copy-status').textContent = 'ダウンロードできませんでした。Google カレンダーのリンクを使ってください。';
      }
    });
    $('ics-close').addEventListener('click', function () {
      if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open');
    });
    dlg.addEventListener('close', function () { renderList(); });
  }
  function copyText(ta, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(ta.value).then(done, function () { ta.select(); document.execCommand('copy'); done(); });
    } else {
      ta.select();
      document.execCommand('copy');
      done();
    }
  }

  /* ------------------------------------------------------------------
   * カレンダーで確認した印（カレンダー版）
   * ダウンロード・コピー・Google カレンダーのリンクを押しただけでは「追加した」とはみなさない
   * （取り込み画面でキャンセルした、ファイルが開かなかった、などが分からないため）。
   * そのあと「カレンダーに予定と通知が入ったのを確認しましたか？」に「はい」と答えたときだけ印を付ける。
   * 日付・名前・通知の日が変わったら（申込日の変更など）、印は古いものとして「未追加」に戻り、
   * 前に追加した古い日付の予定を消すよう案内する。
   * ------------------------------------------------------------------ */
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      console.warn('保存できませんでした。', e);
      toast(STORAGE_ERROR_TEXT, true);
      return false;
    }
  }
  function loadJsonObject(key) {
    try {
      var o = JSON.parse(localStorage.getItem(key) || 'null');
      if (o && typeof o === 'object' && !Array.isArray(o)) return o;
    } catch (e) { /* 壊れていたら空にする */ }
    return {};
  }

  // カレンダーに残っている古い予定 [{date, label}]
  var Stale = {
    load: function () {
      try {
        var a = JSON.parse(localStorage.getItem(CAL_STALE_KEY) || '[]');
        if (Array.isArray(a)) {
          return a.filter(function (x) {
            return x && typeof x === 'object' && (x.date === '' || Calc.isYmd(x.date)) && typeof x.label === 'string';
          });
        }
      } catch (e) { /* 壊れていたら空にする */ }
      return [];
    },
    add: function (entries) {
      var a = Stale.load();
      entries.forEach(function (x) {
        if (!a.some(function (y) { return y.date === x.date && y.label === x.label; })) a.push({ date: x.date || '', label: String(x.label || '') });
      });
      return saveJson(CAL_STALE_KEY, a);
    },
    clear: function () { try { localStorage.removeItem(CAL_STALE_KEY); } catch (e) { /* 何もしない */ } }
  };

  // 「日はわからないので1日として登録した」印。表示のためだけで、期限の計算には使わない（期限は月で決まる）
  var DayUnknown = {
    load: function () { return loadJsonObject(DAY_UNKNOWN_KEY); },
    mark: function (c) {
      var o = DayUnknown.load();
      o[c.contract_id] = c.purchase_date;
      return saveJson(DAY_UNKNOWN_KEY, o);
    },
    // 印を付けたときと同じ日付のままの契約だけ「日は仮」とする
    has: function (c) {
      var o = DayUnknown.load();
      return hasOwn(o, c.contract_id) && o[c.contract_id] === c.purchase_date;
    },
    prune: function (contracts) {
      var o = DayUnknown.load();
      var ids = Object.create(null);
      contracts.forEach(function (c) { ids[c.contract_id] = true; });
      var changed = false;
      Object.keys(o).forEach(function (k) { if (!ids[k]) { delete o[k]; changed = true; } });
      if (changed) saveJson(DAY_UNKNOWN_KEY, o);
    },
    clear: function () { try { localStorage.removeItem(DAY_UNKNOWN_KEY); } catch (e) { /* 何もしない */ } }
  };

  var CalAdded = {
    load: function () { return loadJsonObject(CAL_ADDED_KEY); },
    save: function (o) { return saveJson(CAL_ADDED_KEY, o); },
    // {sig, date} または null（以前の形式の文字列も読む）
    get: function (id) {
      var o = CalAdded.load();
      return hasOwn(o, id) ? Backup.normalizeAdded(o[id]) : null;
    },
    isAdded: function (r) {
      var m = CalAdded.get(r.reminder_id);
      return !!m && m.sig === Ics.signature(r);
    },
    // 前に追加した印があるのに中身が変わった期限 → 前の予定（古い日付）がカレンダーに残っている
    changedMark: function (r) {
      var m = CalAdded.get(r.reminder_id);
      return m && m.sig !== Ics.signature(r) ? m : null;
    },
    mark: function (rs) {
      var o = CalAdded.load();
      var stale = [];
      rs.forEach(function (r) {
        var old = hasOwn(o, r.reminder_id) ? Backup.normalizeAdded(o[r.reminder_id]) : null;
        // 古い内容の予定は、新しい予定を追加してもカレンダーに残る（UID が変わるため）。消すまで案内を続ける
        if (old && old.sig !== Ics.signature(r)) stale.push({ date: old.date, label: r.label });
        o[r.reminder_id] = { sig: Ics.signature(r), date: r.due_date };
      });
      if (stale.length) Stale.add(stale);
      return CalAdded.save(o);
    },
    // 期限を削除したとき：カレンダーに追加していたものを「古い予定」として案内する。案内したら true
    removed: function (rs) {
      var o = CalAdded.load();
      var stale = [];
      rs.forEach(function (r) {
        var m = hasOwn(o, r.reminder_id) ? Backup.normalizeAdded(o[r.reminder_id]) : null;
        if (m) stale.push({ date: m.date || r.due_date, label: r.label });
        delete o[r.reminder_id];
      });
      if (!stale.length) return false;
      Stale.add(stale);
      CalAdded.save(o);
      return true;
    },
    // 「古い予定を消しました」：変わった期限の印を消す（その期限は「未追加」として残る）
    forget: function (ids) {
      var o = CalAdded.load();
      ids.forEach(function (id) { delete o[id]; });
      CalAdded.save(o);
    },
    // 消した期限の印を捨てる
    prune: function (reminders) {
      var o = CalAdded.load();
      var ids = Object.create(null);
      reminders.forEach(function (r) { ids[r.reminder_id] = true; });
      var changed = false;
      Object.keys(o).forEach(function (k) { if (!ids[k]) { delete o[k]; changed = true; } });
      if (changed) CalAdded.save(o);
    },
    clear: function () {
      try { localStorage.removeItem(CAL_ADDED_KEY); } catch (e) { /* 何もしない */ }
      Stale.clear();
    }
  };

  function upcomingReminders() {
    var today = Calc.todayTokyo();
    return sortedReminders().filter(function (r) { return r.due_date >= today; });
  }
  function unaddedReminders() {
    return upcomingReminders().filter(function (r) { return !CalAdded.isAdded(r); });
  }

  // 画面に出す通知の説明。ファイルに入れる通知と同じ関数（Ics.alarmDays）から作る
  function alarmDescription(r) {
    var today = Calc.todayTokyo();
    var days = Ics.alarmDays(r, today);
    if (!days.length) return '通知：なし（期限が過ぎています）';
    var text = '通知：' + days.map(function (n) { return n === 0 ? '当日' : n + '日前'; }).join('・') + 'の朝9時';
    if (days.some(function (n) { return Calc.addDays(r.due_date, -n) === today; })) {
      text += '。今日の9時を過ぎている場合、今日の分の通知は出ないことがあります';
    }
    return text;
  }

  // カレンダーに残っている古い予定（変更した期限の前の予定・削除した期限の予定）。過ぎた日付のものは出さない
  function staleCalendarEntries() {
    var today = Calc.todayTokyo();
    var out = [];
    sortedReminders().forEach(function (r) {
      var m = CalAdded.changedMark(r);
      if (m && (!m.date || m.date >= today)) out.push({ date: m.date, label: r.label, changedId: r.reminder_id, sameDate: m.date === r.due_date });
    });
    Stale.load().forEach(function (x) {
      if (!x.date || x.date >= today) out.push({ date: x.date, label: x.label });
    });
    return out;
  }
  function staleText(x) {
    var when = x.date ? jpDate(x.date) + ' ' : '';
    return when + '「' + x.label + '」の古い予定を、カレンダーで消してください。' +
      (x.sameDate ? '残すと、同じ予定が2つになります。' : '残すと、古い日付で通知が鳴ります。');
  }

  /* 「カレンダーに予定と通知が入ったのを確認しましたか？」（カレンダー版）
   * pendingConfirm：[{id, sig, google}]。答えるまで、その期限は「カレンダー未追加」のまま */
  var pendingConfirm = [];
  function askCalendarConfirm(items, via, focus) {
    if (!calendarMode || !items.length) return;
    items.forEach(function (r) {
      var sig = Ics.signature(r);
      var prev = pendingConfirm.filter(function (p) { return p.id === r.reminder_id && p.sig === sig; })[0];
      pendingConfirm = pendingConfirm.filter(function (p) { return p.id !== r.reminder_id; });
      pendingConfirm.push({ id: r.reminder_id, sig: sig, google: via === 'google' || !!(prev && prev.google) });
    });
    renderCalendarConfirm();
    if (focus) {
      var panel = $('cal-confirm');
      if (!panel.hidden) {
        panel.focus();
        if (panel.scrollIntoView) panel.scrollIntoView({ block: 'start' });
      }
    }
  }
  // まだ同じ内容で残っている期限だけ（途中で変更・削除されたものは除く）
  function pendingReminders() {
    return sortedReminders().filter(function (r) {
      return pendingConfirm.some(function (p) { return p.id === r.reminder_id && p.sig === Ics.signature(r); });
    });
  }
  function answerCalendarConfirm(yes) {
    var items = pendingReminders();
    pendingConfirm = [];
    if (yes && items.length) {
      if (CalAdded.mark(items)) toast('「カレンダーで確認済み」にしました');
      if (nextStepIds.length && nextStepReminders().every(function (r) { return CalAdded.isAdded(r); })) nextStepIds = [];
      var dlg = $('ics-dialog');
      if (dlg.open || dlg.hasAttribute('open')) { if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open'); }
    } else if (!yes) {
      toast('「カレンダー未追加」のままにしました。あとで追加し直せます');
    }
    renderList();
  }
  // 確認の質問の中身を作る（一覧の上と、カレンダーに追加の画面の中の2か所）
  function fillCalendarConfirm(box, items, idPrefix) {
    box.replaceChildren();
    var titleId = idPrefix + '-title';
    box.setAttribute('aria-labelledby', titleId);
    box.appendChild(el('h3', { id: titleId }, 'カレンダーに入りましたか？'));
    box.appendChild(el('p', { className: 'hint' },
      '予定を開いて、通知が付いているか確かめてください。', el('br'), '通知がなければ、自分で付けてください。'));
    var ul = el('ul', { className: 'next-step-list' });
    items.forEach(function (r) {
      ul.appendChild(el('li', {}, jpDate(r.due_date) + '　' + r.label + '（' + alarmDescription(r) + '）'));
    });
    box.appendChild(ul);
    var viaGoogle = items.some(function (r) {
      return pendingConfirm.some(function (p) { return p.id === r.reminder_id && p.google; });
    });
    if (viaGoogle) {
      box.appendChild(el('p', { className: 'notice notice-warn' },
        el('strong', {}, 'Google のリンクで入れた予定には、このアプリの通知は付きません。'), el('br'),
        '通知を自分で付けてから「はい」を押してください。'));
    }
    box.appendChild(el('p', { className: 'hint' }, '「はい」を押すまで「カレンダー未追加」のままです。'));
    box.appendChild(el('div', { className: 'card-actions' },
      el('button', { type: 'button', className: 'btn btn-primary', onclick: function () { answerCalendarConfirm(true); } }, 'はい'),
      el('button', { type: 'button', className: 'btn btn-secondary', onclick: function () { answerCalendarConfirm(false); } }, 'まだ')));
  }
  function renderCalendarConfirm() {
    var items = calendarMode ? pendingReminders() : [];
    [['cal-confirm', 'cal-confirm'], ['ics-confirm', 'ics-confirm']].forEach(function (pair) {
      var box = $(pair[0]);
      if (!box) return;
      box.hidden = items.length === 0;
      if (items.length) fillCalendarConfirm(box, items, pair[1]);
      else box.replaceChildren();
    });
  }

  /* 登録した直後の「あと1ステップ：カレンダーに追加」と、未追加・古い予定のお知らせ（カレンダー版） */
  var nextStepIds = [];
  var nextStepTapped = false;
  function nextStepReminders() {
    var ids = {};
    nextStepIds.forEach(function (id) { ids[id] = true; });
    return sortedReminders().filter(function (r) { return ids[r.reminder_id]; });
  }
  // opts.popup：登録した直後など。「カレンダーに追加しますか？」の画面を前面に出す
  function showNextStep(ids, opts) {
    if (!calendarMode) return;
    var today = Calc.todayTokyo();
    nextStepIds = (ids || []).filter(function (id) {
      return state.reminders.some(function (r) { return r.reminder_id === id && r.due_date >= today; });
    });
    nextStepTapped = false;
    renderCalendarSteps();
    if (nextStepIds.length) {
      var card = $('next-step');
      card.focus();
      if (card.scrollIntoView) card.scrollIntoView({ block: 'start' });
      if (opts && opts.popup) openCalOffer();
    }
  }

  // 「カレンダーに追加して、通知を受け取りますか？」の画面（ポップアップ）
  function nextStepLine(r) {
    return jpDate(r.due_date) + '　' + r.label + '（' + alarmDescription(r) + '）';
  }
  function openCalOffer() {
    var items = nextStepReminders();
    var dlg = $('cal-offer-dialog');
    if (!items.length || !dlg) return;
    var ul = $('cal-offer-list');
    ul.replaceChildren();
    items.forEach(function (r) {
      var li = el('li', {}, nextStepLine(r));
      // 申込日などで日付が変わったときは、前に入れた古い予定を消すよう案内する
      var m = CalAdded.changedMark(r);
      if (m) li.appendChild(el('span', { className: 'stale-line' }, staleText({ date: m.date, label: r.label, sameDate: m.date === r.due_date })));
      ul.appendChild(li);
    });
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
    $('cal-offer-add').focus();
  }
  function closeCalOffer() {
    var dlg = $('cal-offer-dialog');
    if (!dlg) return;
    if (typeof dlg.close === 'function') { if (dlg.open) dlg.close(); } else dlg.removeAttribute('open');
  }
  function setupCalOffer() {
    if (!$('cal-offer-dialog')) return;
    $('cal-offer-add').addEventListener('click', function () {
      var items = nextStepReminders();
      // 先に閉じる（このあと開く「カレンダーに追加」の画面と重ならないように）
      closeCalOffer();
      if (!items.length) { hideNextStep(); return; }
      nextStepTapped = true;
      downloadIcs(items, 'sumaho-kigen-' + items[0].due_date + '.ics');
      renderList();
    });
    $('cal-offer-later').addEventListener('click', function () {
      closeCalOffer();
      toast('あとで一覧から追加できます');
      hideNextStep();
      maybeShowA2hsHint();
    });
  }
  function hideNextStep() {
    nextStepIds = [];
    nextStepTapped = false;
    renderCalendarSteps();
  }
  function renderCalendarSteps() {
    var card = $('next-step');
    var banner = $('unadded-banner');
    var staleBanner = $('stale-banner');
    renderCalendarConfirm();
    if (!calendarMode) { card.hidden = true; banner.hidden = true; staleBanner.hidden = true; return; }
    var pending = nextStepReminders();
    card.hidden = pending.length === 0;
    if (pending.length) {
      var ul = $('next-step-list');
      ul.replaceChildren();
      pending.forEach(function (r) {
        var li = el('li', {}, nextStepLine(r));
        var m = CalAdded.changedMark(r);
        if (m) {
          li.appendChild(el('span', { className: 'stale-line' },
            staleText({ date: m.date, label: r.label, sameDate: m.date === r.due_date })));
        }
        ul.appendChild(li);
      });
      var detail = $('next-step-detail');
      if (nextStepTapped) {
        detail.replaceChildren('追加したら、予定の通知を確かめてください。', el('br'), '開かなかったときは「ほかの方法で追加」へ。');
      } else {
        detail.replaceChildren('下のボタンを押し、カレンダーで「追加」を押します。', el('br'), '予定を開いて、通知が付いているか確かめてください。');
      }
      $('next-step-add').textContent = nextStepTapped ? 'もう一度追加' : 'カレンダーに追加';
      $('next-step-later').textContent = nextStepTapped ? '閉じる' : 'あとで';
    }
    var waiting = pendingReminders().map(function (r) { return r.reminder_id; });
    var unadded = unaddedReminders().filter(function (r) {
      return nextStepIds.indexOf(r.reminder_id) < 0 && waiting.indexOf(r.reminder_id) < 0;
    });
    banner.hidden = unadded.length === 0;
    if (unadded.length) {
      $('unadded-text').replaceChildren('カレンダー未追加が' + unadded.length + '件あります。', el('br'), '追加しないと、通知は届きません。');
    }
    // 古い予定のお知らせ（あと1ステップに出ている分は、そちらで案内する）
    var stale = staleCalendarEntries().filter(function (x) { return !(x.changedId && nextStepIds.indexOf(x.changedId) >= 0); });
    staleBanner.hidden = stale.length === 0;
    var sl = $('stale-list');
    sl.replaceChildren();
    stale.forEach(function (x) { sl.appendChild(el('li', {}, staleText(x))); });
  }
  function setupCalendarSteps() {
    $('next-step-add').addEventListener('click', function () {
      var items = nextStepReminders();
      if (!items.length) { hideNextStep(); return; }
      nextStepTapped = true;
      downloadIcs(items, 'sumaho-kigen-' + items[0].due_date + '.ics');
      renderList();
    });
    $('next-step-help').addEventListener('click', function () {
      var items = nextStepReminders();
      if (items.length) showIcsText(items, 'sumaho-kigen-' + items[0].due_date + '.ics');
    });
    $('next-step-later').addEventListener('click', function () {
      if (!nextStepTapped) toast('あとで一覧から追加できます');
      hideNextStep();
      maybeShowA2hsHint();
    });
    $('unadded-add').addEventListener('click', function () {
      var items = unaddedReminders();
      if (items.length) downloadIcs(items, 'sumaho-kigen-unadded.ics');
      renderList();
    });
    $('unadded-help').addEventListener('click', function () {
      var items = unaddedReminders();
      if (items.length) showIcsText(items, 'sumaho-kigen-unadded.ics');
    });
    $('stale-done').addEventListener('click', function () {
      var changedIds = staleCalendarEntries().filter(function (x) { return x.changedId; }).map(function (x) { return x.changedId; });
      if (changedIds.length) CalAdded.forget(changedIds);
      Stale.clear();
      toast('古い予定のお知らせを閉じました');
      renderList();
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
    // ステップ1：キャリア（plans.json の carriers の順）→ ステップ2：プログラム → ステップ3：必要な日付（programInputBase による）
    var UNKNOWN_PROGRAM = '__unknown__';
    var dateInput = $('p-date');
    var ymInput = $('p-ym');
    var ymUnknown = $('p-ym-unknown');
    var startInput = $('p-start');
    var startUnknown = $('p-start-unknown');
    var applyInput = $('p-apply');
    var purchaseRefInput = $('p-purchase-ref');
    dateInput.max = today;
    ymInput.max = today.slice(0, 7);
    purchaseRefInput.max = today;
    var selectedVersion = null; // 版が2つ当てはまる月に、利用者が選んだ版
    var lastPreviewKey = null;

    function selectedCarrier() {
      var r = document.querySelector('input[name="p-carrier"]:checked');
      return r ? r.value : '';
    }
    function selectedProgramCode() {
      var r = document.querySelector('input[name="p-program"]:checked');
      return r ? r.value : '';
    }
    function currentProgram() {
      var code = selectedProgramCode();
      return code && code !== UNKNOWN_PROGRAM ? findProgram(code) : null;
    }
    function inputBase(program) { return program ? Calc.programInputBase(program) : ''; }
    function needsJoinYm(program) { return inputBase(program) === 'join_ym'; }

    // キャリアのボタン
    var carrierBox = $('p-carriers');
    carrierList().forEach(function (c) {
      var id = 'p-carrier-' + String(c.code).replace(/[^\w-]/g, '_');
      carrierBox.appendChild(el('label', { className: 'kind-option', for: id },
        el('input', { type: 'radio', name: 'p-carrier', id: id, value: c.code }),
        el('span', {}, c.name)));
    });
    if (!plans) {
      $('p-preview').replaceChildren(el('p', { className: 'notice notice-warn' }, 'プログラムの情報を読み込めませんでした。「自由に入力」から日付を登録できます。'));
    }

    // 日付・チェック・版の選択・プレビューを消す（プログラムや キャリアを選び直したとき）
    function clearDates() {
      [dateInput, ymInput, startInput, applyInput, purchaseRefInput].forEach(function (i) { i.value = ''; i.disabled = false; });
      ymUnknown.checked = false;
      startUnknown.checked = false;
      selectedVersion = null;
      lastPreviewKey = null;
      $('p-preview').replaceChildren();
      $('p-submit').disabled = true;
    }

    function fillPrograms() {
      var box = $('p-programs');
      box.replaceChildren();
      var carrier = selectedCarrier();
      $('p-step-program').hidden = !carrier;
      if (!carrier) return;
      var list = programs().filter(function (p) { return p.carrier === carrier; });
      list.concat([{ code: UNKNOWN_PROGRAM, name: 'わからない・この中にない' }]).forEach(function (p, i) {
        var id = 'p-program-' + i;
        box.appendChild(el('div', { className: 'radio-row' + (p.code === UNKNOWN_PROGRAM ? ' radio-row-unknown' : '') },
          el('input', { type: 'radio', name: 'p-program', id: id, value: p.code }),
          el('label', { for: id }, p.name)));
      });
    }

    // 選んだプログラムに合わせて、案内と日付の欄を切り替える
    function syncSteps() {
      var code = selectedProgramCode();
      var program = currentProgram();
      var manual = $('p-manual');
      manual.hidden = true;
      $('p-step-dates').hidden = true;
      $('p-date-field').hidden = true;
      $('p-ym-field').hidden = true;
      $('p-confirmed-field').hidden = true;
      if (!code) return;
      if (code === UNKNOWN_PROGRAM || !program) {
        $('p-manual-text').textContent = '契約画面で確認した日付を手入力してください。';
        manual.hidden = false;
        return;
      }
      if (Calc.isManualOnly(program)) {
        $('p-manual-text').textContent = program.manual_note || '契約画面で確認した日付を手入力してください。';
        manual.hidden = false;
        return;
      }
      $('p-step-dates').hidden = false;
      var b = inputBase(program);
      if (b === 'join_ym') {
        $('p-ym-field').hidden = false;
        $('p-ym-note').textContent = program.input_note || '';
        ymInput.disabled = ymUnknown.checked;
      } else if (b === 'confirmed_dates') {
        $('p-confirmed-field').hidden = false;
        startInput.disabled = startUnknown.checked;
        applyInput.disabled = startUnknown.checked;
      } else {
        $('p-date-field').hidden = false;
      }
    }

    carrierBox.addEventListener('change', function () {
      // キャリアを変えたら、プログラムの選択・日付・チェック・版の選択・プレビューをすべて消す
      fillPrograms();
      clearDates();
      syncSteps();
    });
    $('p-programs').addEventListener('change', function (e) {
      if (e.target.name !== 'p-program') return;
      clearDates();
      syncSteps();
      updatePreview();
    });
    $('p-manual-btn').addEventListener('click', function () {
      switchToManual(currentProgram(), selectedCarrier());
    });
    [dateInput, ymInput, startInput, applyInput, purchaseRefInput].forEach(function (i) {
      i.addEventListener('change', updatePreview);
      i.addEventListener('input', updatePreview);
    });
    ymUnknown.addEventListener('change', function () { syncSteps(); updatePreview(); });
    startUnknown.addEventListener('change', function () { syncSteps(); updatePreview(); });

    function currentBase(program) {
      if (needsJoinYm(program)) return ymUnknown.checked ? '' : ymInput.value.trim();
      return dateInput.value;
    }

    function previewHead(v) {
      var head = el('div', { className: 'preview-head' }, el('h4', {}, '登録される期限（プレビュー）'));
      if (v && v.verified === false) head.appendChild(el('span', { className: 'badge badge-warn' }, '要確認'));
      return head;
    }
    var PREVIEW_BADGE = { return_start: '受付開始日', return_collection: '回収・査定の期限' };
    function previewList(rs, badgeMap) {
      var ul = el('ul', { className: 'preview-list' });
      rs.forEach(function (r) {
        var badge = (badgeMap && badgeMap[r.type]) || TYPE_TEXT[r.type] || 'その他';
        ul.appendChild(el('li', { 'data-type': r.type },
          el('span', { className: 'preview-row-head' },
            el('span', { className: 'badge badge-type' }, badge),
            el('span', { className: 'preview-date' }, jpDate(r.due_date))),
          el('span', {}, r.label)));
      });
      if (!rs.length) ul.appendChild(el('li', {}, 'このプログラムには登録できる期限がありません。'));
      return ul;
    }
    function versionInfo(v) {
      var info = el('ul', { className: 'plain-list small' });
      // 適用期間が未確認の版は、期間の行を出さない（effective_from は技術的な仮の値なので表示しない）
      if (!v.effective_period_unverified) {
        info.appendChild(el('li', {}, '条件の版：' + v.version + '（' + v.effective_from + ' 以降の加入' + (v.effective_to ? '、' + v.effective_to + ' まで' : '') + '）'));
      }
      var arrival = v.shipping && v.shipping.arrival;
      if (v.confirmed && v.confirmed.apply_arrival && v.confirmed.apply_arrival !== 'unknown') {
        // 確認した日付で登録するプラン（ワイモバイル）：回収・査定完了期限は申込日から別に計算する
        info.appendChild(el('li', {}, '回収・査定完了期限は、申込日を入れた場合だけ、申込月の翌月末として別に表示します。受付開始日とは別のものです。'));
      } else if (arrival === 'unknown' || !arrival) {
        info.appendChild(el('li', {}, '郵送や回収の期限は、申込・回収方法によって異なります。契約画面やキャリアの案内で確認してください。'));
      } else if (SHIPPING_TEXT[arrival]) {
        info.appendChild(el('li', {}, SHIPPING_TEXT[arrival]));
      }
      if (v.fee_max_yen != null) {
        info.appendChild(el('li', {}, (v.fee_max_yen === 0 ? '返却時の利用料：なし（故障などの場合を除く）' : '返却時の利用料：最大' + yen(v.fee_max_yen)) +
          (v.fee_note ? '（' + v.fee_note + '）' : '')));
      }
      // notes は作者向けの内部メモなので出さない。利用者向けの注意は user_note
      if (v.user_note) info.appendChild(el('li', { className: 'user-note' }, v.user_note));
      if (v.checked_at) info.appendChild(el('li', {}, '情報の確認日：' + v.checked_at));
      var src = v.source_url && safeHttpUrl(v.source_url);
      if (src) info.appendChild(el('li', {}, el('a', { href: src, target: '_blank', rel: 'noopener noreferrer' }, '公式サイトで条件を確認')));
      var faq = v.source_url_faq && safeHttpUrl(v.source_url_faq);
      if (faq) info.appendChild(el('li', {}, el('a', { href: faq, target: '_blank', rel: 'noopener noreferrer' }, '公式FAQ（何か月目かの数え方）')));
      return info;
    }
    function manualNotice(lines, program) {
      var box = el('div', { className: 'notice notice-warn' });
      lines.forEach(function (t) { box.appendChild(el('p', {}, t)); });
      box.appendChild(el('button', {
        type: 'button', className: 'btn btn-secondary btn-small',
        onclick: function () { switchToManual(program, selectedCarrier()); }
      }, '確認した日付を手入力する'));
      return box;
    }

    function updatePreview() {
      var box = $('p-preview');
      var program = currentProgram();
      $('p-submit').disabled = true;
      box.replaceChildren();
      if (!program || Calc.isManualOnly(program)) return;
      if (inputBase(program) === 'confirmed_dates') { updateConfirmedPreview(program, box); return; }

      var date = currentBase(program);
      var previewKey = program.code + '|' + date;
      if (previewKey !== lastPreviewKey) { selectedVersion = null; lastPreviewKey = previewKey; }
      // 加入年月を確認できないときは、推定で計算しない（通知・カレンダーには使わない）。確認した日付の手入力へ案内する
      if (needsJoinYm(program) && ymUnknown.checked) {
        box.appendChild(manualNotice([
          '加入年月がわからないまま推定した日付は、通知やカレンダーに使いません。',
          'My docomo などの契約画面で確認できた日付を、手入力で登録してください。'
        ], program));
        return;
      }
      if (!Calc.isValidProgramBase(program, date)) return;
      if (needsJoinYm(program) && date > today.slice(0, 7)) {
        box.appendChild(el('p', { className: 'notice notice-warn' }, '加入年月に未来の月は入力できません。'));
        return;
      }
      if (!needsJoinYm(program) && date > today) {
        box.appendChild(el('p', { className: 'notice notice-warn' }, '購入日に未来の日付は入力できません。'));
        return;
      }
      var cands = Calc.findVersionCandidates(program, date);
      var chosen = null;
      if (cands.length > 1) {
        // 月の途中で条件が切り替わる：推定で選ばず、加入日の期間を選んでもらう
        var fs = el('fieldset', { className: 'version-choice' },
          el('legend', {}, 'この月は途中で条件が切り替わります。加入日はどちらですか'));
        cands.slice().reverse().forEach(function (c) {
          var id = 'p-ver-' + c.version.replace(/[^\w-]/g, '_');
          var text = (c.effective_from.slice(0, 7) === date ? Calc.formatJpYm(date) + Number(c.effective_from.slice(8, 10)) + '日以降' : '')
            + (c.effective_to && c.effective_to.slice(0, 7) === date ? Calc.formatJpYm(date) + Number(c.effective_to.slice(8, 10)) + '日以前' : '')
            + '（条件の版 ' + c.version + '）';
          var radio = el('input', { type: 'radio', name: 'p-version', id: id, value: c.version });
          if (c.version === selectedVersion) radio.checked = true;
          radio.addEventListener('change', function () { selectedVersion = c.version; updatePreview(); });
          fs.appendChild(el('div', { className: 'check-row' }, radio, el('label', { 'for': id, className: 'check-label' }, text)));
        });
        box.appendChild(fs);
        chosen = cands.filter(function (c) { return c.version === selectedVersion; })[0] || null;
        if (!chosen) return;
      }
      var v = chosen || cands[0] || null;
      if (!v) {
        box.appendChild(manualNotice([(needsJoinYm(program) ? 'この加入年月' : 'この購入日') + 'に当てはまる条件がまだ登録されていません。期限の日付を手入力して登録できます。'], program));
        return;
      }
      var rs = Calc.buildProgramReminders(program, date, chosen ? chosen.version : null);
      box.appendChild(previewHead(v));
      box.appendChild(previewList(rs));
      box.appendChild(versionInfo(v));
      $('p-submit').disabled = rs.length === 0;
    }

    // ワイモバイルなど：契約画面で確認した日付から作る。購入日は参考表示だけ（通知・カレンダーには使わない）
    function updateConfirmedPreview(program, box) {
      if (startUnknown.checked) {
        box.appendChild(manualNotice([
          '受付開始日がわからないまま推定した日付は、通知やカレンダーに使いません。',
          'My Y!mobile などの契約画面で確認できた日付を、手入力で登録してください。'
        ], program));
        return;
      }
      var start = startInput.value;
      var apply = applyInput.value;
      var purchase = purchaseRefInput.value;
      if (purchase && Calc.isYmd(purchase) && purchase > today) {
        box.appendChild(el('p', { className: 'notice notice-warn' }, '購入日に未来の日付は入力できません。'));
        return;
      }
      var vcode = null;
      var v = Calc.isYmd(start) ? Calc.pickVersion(program, (Calc.isYmd(purchase) ? purchase : '') || start, vcode) : null;
      if (Calc.isYmd(start)) {
        if (Calc.isYmd(purchase) && start < purchase) {
          box.appendChild(el('p', { className: 'notice notice-warn' }, '受付開始日は、購入日と同じ日かそれより後の日付を入れてください。'));
        } else if (apply && Calc.isYmd(apply) && apply < start) {
          box.appendChild(el('p', { className: 'notice notice-warn' }, '申込日は、受付開始日と同じ日かそれより後の日付を入れてください。'));
        } else if (Calc.isYmd(purchase) && start < purchase) {
          box.appendChild(el('p', { className: 'notice notice-warn' }, '受付開始日は、購入日より後の日付になるはずです。My Y!mobile の表示をもう一度確認してください。'));
        } else if (v) {
          var rs = Calc.buildConfirmedReminders(program, { startDate: start, applyDate: Calc.isYmd(apply) ? apply : '' }, v.version);
          box.appendChild(previewHead(v));
          box.appendChild(previewList(rs, PREVIEW_BADGE));
          if (!Calc.isYmd(apply)) box.appendChild(el('p', { className: 'hint' }, '申し込んだ後は、一覧の『登録した端末プログラム』から申込日を追加できます（登録し直す必要はありません）。'));
          box.appendChild(versionInfo(v));
          $('p-submit').disabled = rs.length === 0;
        } else {
          box.appendChild(manualNotice(['当てはまる条件が見つかりませんでした。確認した日付を手入力してください。'], program));
        }
      } else {
        box.appendChild(el('p', { className: 'hint' }, '特典の受付開始日を入れると、登録される期限が表示されます。'));
      }
      // 参考：購入日から数えた目安（表示だけ。登録・通知・カレンダーには使わない）
      if (Calc.isYmd(purchase)) {
        var est = Calc.estimateWindows(program, purchase, v ? v.version : null);
        if (est.length) {
          var ref = el('div', { className: 'estimate-box', role: 'note' },
            el('p', { className: 'estimate-title' }, '参考（通知・カレンダーには使いません）'));
          est.forEach(function (w) {
            ref.appendChild(el('p', {}, '購入日から数えた' + w.n + 'か月目の目安 ' + Calc.formatJpYm(w.ym) + '。請求月の区切りによって異なる場合があります。正式な日付は My Y!mobile で確認してください。'));
          });
          box.appendChild(ref);
        }
      }
    }

    function switchToManual(program, carrierCode) {
      document.querySelector('input[name="kind"][value="custom"]').checked = true;
      showKind('custom');
      var carrierName = program ? program.carrier_name
        : ((carrierList().filter(function (c) { return c.code === carrierCode; })[0] || {}).name || '');
      $('c-label').value = program
        ? program.carrier_name + '・' + program.name + '：契約画面で確認した日付'
        : (carrierName ? carrierName + '・' : '') + '端末返却：契約画面で確認した日付';
      $('c-date').focus();
      toast('契約画面で確認した日付を入力してください');
    }

    // かんたん登録から「くわしく入力する」で来たとき：選んだ会社・プログラム・日付を入れた状態で追加タブを開く
    // o.manual：計算しないで、確認した日付を手入力する（自由に入力）へ
    detailedAdd = function (o) {
      o = o || {};
      selectTab('add');
      var program = o.programCode ? findProgram(o.programCode) : null;
      if (o.manual) { switchToManual(program, o.carrier || ''); return; }
      document.querySelector('input[name="kind"][value="program"]').checked = true;
      showKind('program');
      resetProgramForm();
      var radioOf = function (name, value) {
        return [].filter.call(document.querySelectorAll('input[name="' + name + '"]'), function (i) { return i.value === value; })[0] || null;
      };
      var cr = o.carrier ? radioOf('p-carrier', o.carrier) : null;
      if (!cr) { $('tab-add').focus(); return; }
      cr.checked = true;
      cr.dispatchEvent(new Event('change', { bubbles: true }));
      var pr = program ? radioOf('p-program', program.code) : null;
      if (!pr) { cr.focus(); return; }
      pr.checked = true;
      pr.dispatchEvent(new Event('change', { bubbles: true }));
      var b = inputBase(program);
      var target = b === 'join_ym' ? ymInput : b === 'confirmed_dates' ? startInput : dateInput;
      var v = b === 'join_ym' ? o.joinYm : b === 'confirmed_dates' ? o.startDate : o.purchaseDate;
      if (v) { target.value = v; updatePreview(); }
      target.focus();
    };

    function resetProgramForm() {
      $('form-program').reset();
      fillPrograms();
      clearDates();
      syncSteps();
    }

    $('form-program').addEventListener('submit', function (e) {
      e.preventDefault();
      var program = currentProgram();
      if (!program) { toast('キャリアとプログラムを選んでください', true); return; }
      if (Calc.isManualOnly(program)) { switchToManual(program); return; }
      var payload = { carrier: program.carrier, programCode: program.code };
      if (inputBase(program) === 'confirmed_dates') {
        if (startUnknown.checked || !Calc.isYmd(startInput.value)) { toast('特典の受付開始日を入力してください', true); startInput.focus(); return; }
        payload.startDate = startInput.value;
        if (Calc.isYmd(applyInput.value)) payload.applyDate = applyInput.value;
        if (Calc.isYmd(purchaseRefInput.value)) payload.purchaseDate = purchaseRefInput.value;
      } else {
        var base = currentBase(program);
        if (!Calc.isValidProgramBase(program, base)) {
          toast(needsJoinYm(program) ? '加入年月を入力してください' : '購入日を入力してください', true);
          return;
        }
        if (Calc.findVersionCandidates(program, base).length > 1) {
          if (!selectedVersion) { toast('加入日がどちらの期間かを選んでください', true); return; }
          payload.version = selectedVersion;
        }
        if (needsJoinYm(program)) payload.joinYm = base; else payload.purchaseDate = base;
      }
      api('addContract', payload).then(function (res) {
        if (!res) return;
        if (res.error === 'NO_VERSION' || res.error === 'NEED_JOIN_YM' || res.error === 'MANUAL_ONLY') { switchToManual(program); return; }
        if (!res.data) return;
        resetProgramForm();
        var ids = (res.data.reminders || []).map(function (r) { return r.reminder_id; });
        if (res.data.merged) {
          // 同じ端末（同じプログラム・同じ受付開始日）の登録があった：新しい契約は作られない
          toast(payload.applyDate ? '同じ端末の登録に申込日を反映しました' : 'この端末はすでに登録されています');
          refresh().then(function () {
            selectTab('list');
            // 申込日で回収・査定完了期限が増えた・変わったときは、カレンダーへの追加を案内する
            if (payload.applyDate) showNextStep(ids.filter(function (id) {
              var r = state.reminders.filter(function (x) { return x.reminder_id === id; })[0];
              return r && !CalAdded.isAdded(r);
            }), { popup: true });
          });
          return;
        }
        afterAdded(ids);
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
        afterAdded(reminderIdsOf(res.data));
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
        afterAdded(reminderIdsOf(res.data));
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
        afterAdded(reminderIdsOf(res.data));
      });
    });
  }

  var detailedAdd = null; // setupAddForms が入れる（かんたん登録の「くわしく入力する」）

  function reminderIdsOf(data) {
    return data && data.reminder ? [data.reminder.reminder_id] : [];
  }
  // ids：いま登録した期限。カレンダー版では「あと1ステップ：カレンダーに追加」を出す
  function afterAdded(ids) {
    toast('登録しました');
    refresh().then(function () {
      selectTab('list');
      if (calendarMode) showNextStep(ids || [], { popup: true });
      else maybeShowA2hsHint();
    });
  }

  /* ------------------------------------------------------------------
   * かんたん登録（#wizard）
   * 会社 → （プログラムが2つ以上の会社だけ）プログラム → 日付 → この時期にお知らせします → カレンダーに追加しますか → 登録できました
   * 計算は calc.js、保存は api('addContract')。「追加」タブの端末プログラムのフォームと同じ結果になるようにする。
   * 版を選ぶ必要がある・計算しないプログラム・日付がわからないときは、「くわしく入力する」（追加タブ）へ案内する。
   * ------------------------------------------------------------------ */
  var WIZ_UNKNOWN = '__unknown__';
  var wz = null;
  function wizReset() {
    wz = {
      step: 'carrier', carrier: '', program: '', year: 0, month: 0, day: 0, dateUnknown: false, version: '',
      resolved: null, escape: null, saved: null, calAnswer: ''
    };
  }
  function wizPad(n) { return (n < 10 ? '0' : '') + n; }
  function wizYm() { return wz.year && wz.month ? wz.year + '-' + wizPad(wz.month) : ''; }
  function wizCarrierName(code) {
    return (carrierList().filter(function (c) { return c.code === code; })[0] || {}).name || '';
  }
  function wizCarrierPrograms(carrier) {
    return programs().filter(function (p) { return p.carrier === carrier; });
  }
  // 「わからない」を選んだとき、買った日からプログラムを探せる会社か（全部が購入日で計算し、期間がはっきりしている）
  function wizCanSearch(carrier) {
    var ps = wizCarrierPrograms(carrier);
    return ps.length > 1 && ps.every(function (p) {
      var vs = p.versions || [];
      return !Calc.isManualOnly(p) && Calc.programInputBase(p) === 'purchase_date' && vs.length > 0 &&
        vs.every(function (v) { return v && v.effective_from && !v.effective_period_unverified; });
    });
  }
  // 日付から期限を作る候補のプログラム（選んだときはそれだけ。「わからない」で探せる会社は全部）
  function wizPrograms() {
    if (wz.program && wz.program !== WIZ_UNKNOWN) {
      var p = findProgram(wz.program);
      return p && !Calc.isManualOnly(p) ? [p] : [];
    }
    if (wz.program === WIZ_UNKNOWN && wizCanSearch(wz.carrier)) return wizCarrierPrograms(wz.carrier);
    return [];
  }
  function wizBase() {
    var ps = wizPrograms();
    return ps.length ? Calc.programInputBase(ps[0]) : 'purchase_date';
  }
  // 楽天モバイルは「製品を受け取った月」を1か月目として数える（plans.json の user_note）。かんたん登録でも「受け取った」と聞く
  function wizBoughtWord(carrier) { return carrier === 'rakuten' ? '受け取った' : '買った'; }
  function wizNeedsProgramStep() {
    var ps = wizCarrierPrograms(wz.carrier);
    return ps.length > 1 || (ps.length === 1 && Calc.isManualOnly(ps[0]));
  }
  // いまの選び方で通る画面の順番（進み具合「1/5」に使う。「登録できました」は数えない）
  function wizPath() {
    var path = ['carrier'];
    if (!wz.carrier || wizNeedsProgramStep()) path.push('program');
    path.push('date', 'preview');
    if (calendarMode) path.push('calendar');
    path.push('done');
    return path;
  }
  function wizNote(node, text) {
    node.textContent = text || '';
    node.hidden = !text;
  }
  // 主ボタン：かんたん登録で扱えないときは「くわしく入力する」に変わる（1画面に主ボタンは1つ）
  function wizSetPrimary(btn, enabled) {
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = wz.escape ? 'くわしく入力する' : btn.dataset.label;
    btn.disabled = !wz.escape && !enabled;
  }
  function wizPress(box, attr, value) {
    box.querySelectorAll('.wizard-choice').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute(attr) === String(value) ? 'true' : 'false');
    });
  }

  function wizUpdateBar() {
    var step = wz.step;
    var path = wizPath();
    var count = path.length - 1;
    var i = path.indexOf(step);
    var showProgress = step !== 'done' && i >= 0;
    $('wizard-progress').hidden = !showProgress;
    if (showProgress) {
      $('wizard-progress-text').textContent = (i + 1) + '/' + count;
      $('wizard-progress-fill').style.width = Math.round((i + 1) / count * 100) + '%';
    }
    // 登録したあと（カレンダー・登録できました）は、もどらない（同じ期限を二重に登録しないように）
    $('wizard-back').hidden = step === 'carrier' || step === 'calendar' || step === 'done';
    var tag = $('wizard-carrier-tag');
    tag.textContent = wizCarrierName(wz.carrier);
    tag.hidden = !wz.carrier;
  }
  function wizShow(step) {
    wz.step = step;
    var dlg = $('wizard');
    dlg.querySelectorAll('.wizard-step').forEach(function (sec) { sec.hidden = sec.dataset.step !== step; });
    dlg.setAttribute('aria-labelledby', 'wizard-title-' + step);
    wizUpdateBar();
    dlg.scrollTop = 0;
    var title = $('wizard-title-' + step);
    if (title) title.focus();
  }
  function wizGo(step) {
    if (step === 'carrier') wizRenderCarriers();
    else if (step === 'program') wizRenderPrograms();
    else if (step === 'date') wizRenderDate();
    else if (step === 'preview') wizRenderPreview();
    wizShow(step);
  }

  // --- 1. 会社 ---
  function wizRenderCarriers() {
    var box = $('wizard-carriers');
    box.replaceChildren();
    carrierList().forEach(function (c) {
      box.appendChild(el('button', {
        type: 'button', className: 'wizard-choice wizard-carrier', 'data-carrier': c.code,
        'aria-pressed': c.code === wz.carrier ? 'true' : 'false',
        onclick: function () { wizPickCarrier(c.code); }
      }, c.name));
    });
    wz.escape = null;
    wizSetPrimary($('wizard-carrier-next'), !!wz.carrier);
  }
  function wizPickCarrier(code) {
    if (wz.carrier !== code) {
      wz.carrier = code;
      wz.program = '';
      wizClearDate();
      var only = wizCarrierPrograms(code);
      if (only.length === 1 && !Calc.isManualOnly(only[0])) wz.program = only[0].code;
    }
    // 会社の色：ページ全体（背景・枠・ボタン）をその会社の色にする。閉じたら外す
    document.documentElement.dataset.carrier = code;
    wizPress($('wizard-carriers'), 'data-carrier', code);
    wizSetPrimary($('wizard-carrier-next'), true);
    wizUpdateBar();
  }

  // --- 2. プログラム（その会社にプログラムが2つ以上あるときだけ） ---
  function wizProgramPeriod(p) {
    if (Calc.isManualOnly(p)) return '期限はアプリで計算できません';
    var b = Calc.programInputBase(p);
    if (b === 'confirmed_dates') return '';
    var vs = (p.versions || []).filter(function (v) { return v && v.effective_from; });
    if (!vs.length) return '';
    var word = b === 'join_ym' ? '入った' : '買った';
    var from = vs.map(function (v) { return v.effective_from; }).sort()[0];
    var to = vs.some(function (v) { return !v.effective_to; }) ? '' : vs.map(function (v) { return v.effective_to; }).sort().slice(-1)[0];
    var fromOk = !vs.some(function (v) { return v.effective_period_unverified; });
    if (fromOk && to) return Calc.formatJpYmd(from) + '〜' + Calc.formatJpYmd(to) + 'に' + word;
    if (fromOk) return Calc.formatJpYmd(from) + '以降に' + word;
    if (to) return Calc.formatJpYmd(to) + 'までに' + word;
    return '';
  }
  function wizRenderPrograms() {
    var box = $('wizard-programs');
    box.replaceChildren();
    var list = wizCarrierPrograms(wz.carrier).map(function (p) {
      return { code: p.code, name: p.name, sub: wizProgramPeriod(p) };
    });
    list.push({ code: WIZ_UNKNOWN, name: 'わからない', sub: wizCanSearch(wz.carrier) ? '買った日から探します' : '' });
    list.forEach(function (o) {
      box.appendChild(el('button', {
        type: 'button', className: 'wizard-choice' + (o.code === WIZ_UNKNOWN ? ' wizard-choice-unknown' : ''),
        'data-code': o.code, 'aria-pressed': o.code === wz.program ? 'true' : 'false',
        onclick: function () { wizPickProgram(o.code); }
      }, el('span', { className: 'wizard-choice-main' }, o.name),
      o.sub ? el('span', { className: 'wizard-choice-sub' }, o.sub) : null));
    });
    wizSyncProgram();
  }
  function wizPickProgram(code) {
    if (wz.program !== code) { wz.program = code; wizClearDate(); }
    wizPress($('wizard-programs'), 'data-code', code);
    wizSyncProgram();
  }
  function wizSyncProgram() {
    var code = wz.program;
    var p = code && code !== WIZ_UNKNOWN ? findProgram(code) : null;
    var msg = '';
    wz.escape = null;
    if (p && Calc.isManualOnly(p)) {
      // 追加タブの「計算しない・わからないときの案内」と同じ：確認した日付の手入力へ
      wz.escape = { manual: true, carrier: wz.carrier, programCode: p.code };
      msg = 'このプログラムは、アプリで期限を計算できません。契約画面で確かめた日付を、「くわしく入力する」で入れてください。';
    } else if (code === WIZ_UNKNOWN && !wizCanSearch(wz.carrier)) {
      wz.escape = { manual: true, carrier: wz.carrier };
      msg = '名前がわからないときは、契約画面で確かめた日付を「くわしく入力する」で入れられます。';
    } else if (code === WIZ_UNKNOWN) {
      msg = '次の画面で選んだ日から、当てはまるプログラムを探します。';
    }
    wizNote($('wizard-program-note'), msg);
    wizSetPrimary($('wizard-program-next'), !!code);
  }

  // --- 3. 日付（join_ym＝入った月、purchase_date＝買った月（日はわかれば）、confirmed_dates＝受付開始日） ---
  function wizClearDate() {
    wz.year = 0; wz.month = 0; wz.day = 0; wz.dateUnknown = false; wz.version = ''; wz.resolved = null;
  }
  function wizRenderDate() {
    var b = wizBase();
    var ps = wizPrograms();
    var carrier = ps.length ? ps[0].carrier : wz.carrier;
    var today = Calc.todayTokyo();
    var ty = Number(today.slice(0, 4));
    var title, lead;
    if (b === 'join_ym') {
      title = 'プログラムに入った月はいつですか？';
      lead = '買った日ではなく、契約画面' + (carrier === 'docomo' ? '（My docomo など）' : '') + 'にある「プログラムに入った月」です。';
    } else if (b === 'confirmed_dates') {
      title = '「特典の受付開始日」はいつですか？';
      lead = (carrier === 'ymobile' ? 'My Y!mobile' : '契約画面') + 'の契約内容に出ている日です。';
    } else if (carrier === 'rakuten') {
      title = 'スマホを受け取った月はいつですか？';
      lead = '買った月ではなく、スマホが届いた（受け取った）月です。「日」がわからなければ、「わからない」のままで大丈夫です。';
    } else {
      title = 'スマホを買った月はいつですか？';
      lead = '「日」がわからなければ、「わからない」のままで大丈夫です。';
    }
    $('wizard-title-date').textContent = title;
    $('wizard-date-lead').textContent = lead;
    // 「日」の選択にも「わからない」があるので、こちらは何がわからないのかを書く
    $('wizard-date-unknown').textContent = b === 'join_ym' ? '入った月がわからない'
      : b === 'confirmed_dates' ? '受付開始日がわからない' : wizBoughtWord(carrier) + '月がわからない';

    var years = [];
    var y;
    if (b === 'confirmed_dates') for (y = ty - 1; y <= ty + 3; y++) years.push(y);
    else for (y = ty - 5; y <= ty; y++) years.push(y);
    var ybox = $('wizard-years');
    ybox.replaceChildren();
    years.forEach(function (yy) {
      ybox.appendChild(el('button', {
        type: 'button', className: 'wizard-choice', 'data-value': String(yy), 'aria-pressed': 'false',
        onclick: function () { wz.year = yy; wz.version = ''; wz.dateUnknown = false; wizSyncDate(); }
      }, yy + '年'));
    });
    var mbox = $('wizard-months');
    mbox.replaceChildren();
    for (var m = 1; m <= 12; m++) {
      (function (mm) {
        mbox.appendChild(el('button', {
          type: 'button', className: 'wizard-choice', 'data-value': String(mm), 'aria-pressed': 'false',
          onclick: function () { wz.month = mm; wz.version = ''; wz.dateUnknown = false; wizSyncDate(); }
        }, mm + '月'));
      })(m);
    }
    $('wizard-day-field').hidden = b === 'join_ym';
    $('wizard-versions').hidden = true;
    $('wizard-versions').dataset.key = '';
    wizSyncDate();
  }
  // 年・月・日のボタンと選択肢を、いまの選び方に合わせる（先の日付は選べない。受付開始日だけは先の日付でよい）
  function wizSyncDate() {
    var b = wizBase();
    var today = Calc.todayTokyo();
    var futureOk = b === 'confirmed_dates';
    var mbox = $('wizard-months');
    mbox.querySelectorAll('.wizard-choice').forEach(function (btn) {
      var mm = Number(btn.getAttribute('data-value'));
      var future = !futureOk && wz.year && (wz.year + '-' + wizPad(mm)) > today.slice(0, 7);
      btn.disabled = !!future;
      if (future && wz.month === mm) wz.month = 0;
    });
    wizPress($('wizard-years'), 'data-value', wz.year);
    wizPress(mbox, 'data-value', wz.month);
    // 日の選択肢（その月の日数まで）
    var sel = $('wizard-day');
    var ym = wizYm();
    var n = ym ? Number(Calc.lastDayOfMonth(ym).slice(8)) : 31;
    if (wz.day > n) wz.day = 0;
    sel.replaceChildren(el('option', { value: '' }, futureOk ? '選んでください' : 'わからない'));
    for (var d = 1; d <= n; d++) {
      var future = !futureOk && ym && (ym + '-' + wizPad(d)) > today;
      if (future && wz.day === d) wz.day = 0;
      sel.appendChild(el('option', { value: String(d), disabled: !!future }, d + '日'));
    }
    sel.value = wz.day ? String(wz.day) : '';
    var unknown = $('wizard-date-unknown');
    unknown.setAttribute('aria-pressed', wz.dateUnknown ? 'true' : 'false');
    wizEvaluate();
  }
  // 選んだ日付から、登録する内容を決める（追加タブのフォームと Local.handle('addContract') と同じ規則）
  function wizResolve() {
    var ps = wizPrograms();
    var ym = wizYm();
    if (!ps.length || !ym) return {};
    var b = Calc.programInputBase(ps[0]);
    var today = Calc.todayTokyo();
    var ymd = wz.day ? ym + '-' + wizPad(wz.day) : '';
    var single = ps.length === 1 ? ps[0].code : '';
    function noVersion(what) {
      return {
        msg: what + 'の条件が、まだアプリに入っていません。契約画面で確かめた日付を、「くわしく入力する」で入れてください。',
        escape: { manual: true, carrier: wz.carrier, programCode: single }
      };
    }
    var p, base, vcode = null, rs, payload, summary, version, dayUnknown = false;
    if (b === 'join_ym') {
      p = ps[0];
      if (ym > today.slice(0, 7)) return { msg: '先の月は選べません。' };
      var cands = Calc.findVersionCandidates(p, ym);
      if (!cands.length) return noVersion('この月に入ったとき');
      if (cands.length > 1) {
        // 月の途中で条件が切り替わる：推定で選ばず、入った日がどちらかを選んでもらう
        var chosen = cands.filter(function (c) { return c.version === wz.version; })[0];
        if (!chosen) return { versions: cands, ym: ym };
        vcode = chosen.version;
      }
      base = ym;
      rs = Calc.buildProgramReminders(p, base, vcode);
      payload = { carrier: p.carrier, programCode: p.code, joinYm: base };
      if (vcode) payload.version = vcode;
      version = Calc.pickVersion(p, base, vcode);
      summary = Calc.formatJpYm(base) + 'に入った';
    } else if (b === 'confirmed_dates') {
      p = ps[0];
      if (!ymd) return { msg: '「日」も選んでください。' };
      if (!Calc.isYmd(ymd)) return {};
      var cc = Calc.findVersionCandidates(p, ymd);
      if (!cc.length) return noVersion('この日');
      if (cc.length > 1) {
        return { msg: 'この日は、条件が2つ考えられます。「くわしく入力する」で選んでください。', escape: { carrier: p.carrier, programCode: p.code, startDate: ymd } };
      }
      version = cc[0];
      rs = Calc.buildConfirmedReminders(p, { startDate: ymd, applyDate: '' }, version.version);
      payload = { carrier: p.carrier, programCode: p.code, startDate: ymd };
      summary = '受付開始日 ' + Calc.formatJpYmd(ymd);
    } else if (ymd) {
      if (!Calc.isYmd(ymd)) return {};
      if (ymd > today) return { msg: '先の日は選べません。' };
      var hits = ps.map(function (q) { return { p: q, c: Calc.findVersionCandidates(q, ymd) }; }).filter(function (h) { return h.c.length; });
      if (!hits.length) return noVersion('この日に買ったとき');
      if (hits.length > 1) return { msg: 'この日に買った場合、プログラムが' + hits.length + 'つ考えられます。「もどる」で、契約書などにある名前を選んでください。' };
      if (hits[0].c.length > 1) {
        return { msg: 'この日は、条件が2つ考えられます。「くわしく入力する」で選んでください。', escape: { carrier: hits[0].p.carrier, programCode: hits[0].p.code, purchaseDate: ymd } };
      }
      p = hits[0].p;
      base = ymd;
      summary = Calc.formatJpYmd(ymd) + 'に' + wizBoughtWord(p.carrier);
    } else {
      // 日がわからない：その月がまるごと1つの条件に入るときだけ、月の1日として計算する（期限は月で決まるので同じになる）
      if (ym > today.slice(0, 7)) return { msg: '先の月は選べません。' };
      var mhits = [];
      ps.forEach(function (q) { Calc.findVersionCandidates(q, ym).forEach(function (v) { mhits.push({ p: q, v: v }); }); });
      if (!mhits.length) return noVersion('この月に買ったとき');
      var first = Calc.firstDayOfMonth(ym);
      var h = mhits[0];
      if (mhits.length > 1 || h.v.effective_from > first || (h.v.effective_to && h.v.effective_to < Calc.lastDayOfMonth(ym))) {
        return { msg: 'この月は、途中で条件が変わります。買った「日」も選んでください。' };
      }
      p = h.p;
      base = first;
      dayUnknown = true;
      summary = Calc.formatJpYm(ym) + 'に' + wizBoughtWord(p.carrier) + '（日は1日として登録します。期限は同じです）';
    }
    if (b === 'purchase_date') {
      rs = Calc.buildProgramReminders(p, base, null);
      payload = { carrier: p.carrier, programCode: p.code, purchaseDate: base };
      version = Calc.pickVersion(p, base, null);
    }
    if (!rs.length) return { msg: 'このプログラムには、登録できる期限がありません。' };
    return { ok: true, program: p, version: version, payload: payload, reminders: rs, summary: summary, found: wz.program === WIZ_UNKNOWN, dayUnknown: dayUnknown };
  }
  function wizEvaluate() {
    var b = wizBase();
    var r;
    if (wz.dateUnknown) {
      var single = wizPrograms().length === 1 ? wizPrograms()[0].code : '';
      r = { escape: { manual: true, carrier: wz.carrier, programCode: single } };
      if (b === 'join_ym') r.msg = '入った月がわからないまま計算すると、日付がずれることがあります。契約画面で確かめた日付を、「くわしく入力する」で入れてください。';
      else if (b === 'confirmed_dates') r.msg = '受付開始日は、契約内容の画面で確かめられます。確かめた日付は「くわしく入力する」で入れられます。';
      else if (wz.carrier === 'rakuten') r.msg = '受け取った月がわからないと、期限を計算できません。注文のメールなどで確かめてください。確かめた日付は「くわしく入力する」でも入れられます。';
      else r.msg = '買った月がわからないと、期限を計算できません。契約書や、買ったときのメールで確かめてください。確かめた日付は「くわしく入力する」でも入れられます。';
    } else {
      r = wizResolve();
    }
    var vbox = $('wizard-versions');
    if (r.versions) {
      if (vbox.dataset.key !== r.ym) {
        vbox.dataset.key = r.ym;
        vbox.querySelectorAll('.wizard-choice').forEach(function (n) { n.remove(); });
        r.versions.slice().reverse().forEach(function (c) {
          var t;
          if (c.effective_to && c.effective_to.slice(0, 7) === r.ym) t = Calc.formatJpYmd(c.effective_to) + 'までに入った';
          else if (c.effective_from.slice(0, 7) === r.ym) t = Calc.formatJpYmd(c.effective_from) + '以降に入った';
          else t = '条件の版 ' + c.version;
          vbox.appendChild(el('button', {
            type: 'button', className: 'wizard-choice', 'data-version': c.version, 'aria-pressed': 'false',
            onclick: function () { wz.version = c.version; wizEvaluate(); }
          }, t));
        });
      }
      vbox.hidden = false;
      wizPress(vbox, 'data-version', wz.version);
    } else if (!(wz.version && vbox.dataset.key === wizYm())) {
      vbox.hidden = true;
    } else {
      wizPress(vbox, 'data-version', wz.version);
    }
    wizNote($('wizard-date-note'), r.msg || '');
    wz.escape = r.escape || null;
    wz.resolved = r.ok ? r : null;
    wizSetPrimary($('wizard-date-next'), !!r.ok);
  }

  // --- 4. この時期にお知らせします ---
  function wizAlarmText(r) {
    if (calendarMode) return alarmDescription(r);
    var days = (r.notify_offsets || []).slice().sort(function (a, b) { return b - a; });
    return 'お知らせ：' + days.map(function (n) { return n === 0 ? '当日' : n + '日前'; }).join('・');
  }
  function wizRenderPreview() {
    var r = wz.resolved;
    if (!r) return;
    var today = Calc.todayTokyo();
    var p = r.program;
    $('wizard-preview-lead').textContent = calendarMode
      ? '次の画面でカレンダーに入れると、その予定の通知でお知らせが届きます。'
      : (state.notifyEnabled ? '期限が近づくと、LINE でお知らせします。' : '設定で「LINE で通知を受け取る」をオンにすると、お知らせが届きます。');
    var sum = $('wizard-summary');
    sum.replaceChildren(el('strong', {}, p.carrier_name + '・' + p.name), el('br'), r.summary);
    if (r.found) sum.appendChild(el('span', { className: 'wizard-found' }, '（買った日から、このプログラムだと考えられます。違うときは「もどる」で選び直してください）'));
    var ul = $('wizard-dates');
    ul.replaceChildren();
    var prefix = (p.label_name || p.name) + '：';
    r.reminders.slice().sort(function (a, b) { return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0; }).forEach(function (x) {
      var text = x.label.indexOf(prefix) === 0 ? x.label.slice(prefix.length) : x.label;
      var past = x.due_date < today;
      ul.appendChild(el('li', { 'data-type': x.type },
        el('span', { className: 'wizard-date' }, jpDate(x.due_date)),
        el('span', { className: 'wizard-date-note' }, text),
        past
          ? el('span', { className: 'wizard-date-past' }, x.type === 'return_start' ? 'もう、この時期に入っています' : 'この日は、もう過ぎています')
          : el('span', { className: 'wizard-date-alarm' }, wizAlarmText(x))));
    });
    var un = $('wizard-user-note');
    if (un) wizNote(un, r.version && r.version.user_note ? r.version.user_note : '');
    var src = $('wizard-source');
    src.replaceChildren();
    var url = r.version && r.version.source_url && safeHttpUrl(r.version.source_url);
    if (r.version && r.version.verified === false) {
      src.appendChild(el('span', { className: 'badge badge-warn', title: 'この条件はまだ公式情報で確認できていません' }, '要確認'));
      src.appendChild(document.createTextNode(' '));
    }
    if (url) src.appendChild(el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, '公式サイトで条件を見る'));
    src.hidden = !src.childNodes.length;
    wizNote($('wizard-save-note'), '');
    wz.escape = null;
    var save = $('wizard-save');
    wizSetPrimary(save, true);
  }
  // 保存のエラー：かんたん登録の言葉で伝え、扱えないものは「くわしく入力する」へ
  var WIZ_SAVE_ERROR = {
    NO_VERSION: 'この日付に当てはまる条件が、まだアプリに入っていません。「くわしく入力する」で日付を入れてください。',
    NEED_VERSION: 'この月は、途中で条件が変わっています。「くわしく入力する」で選んでください。',
    NEED_JOIN_YM: '入った月が必要です。「くわしく入力する」で入れてください。',
    MANUAL_ONLY: 'このプログラムは、アプリで期限を計算できません。「くわしく入力する」で日付を入れてください。',
    NEED_CONFIRMED_DATE: '受付開始日が必要です。「くわしく入力する」で入れてください。'
  };
  function wizSave() {
    var r = wz.resolved;
    if (!r || !r.payload) return;
    var save = $('wizard-save');
    var note = $('wizard-save-note');
    save.disabled = true;
    api('addContract', r.payload).then(function (res) {
      save.disabled = false;
      if (!res) { wizNote(note, '少し待ってから、もう一度押してください。'); return; }
      if (res.error) {
        if (res.error === 'NOT_FRIEND' || res.error === 'INVALID_TOKEN') { closeWizard(); return; }
        if (WIZ_SAVE_ERROR[res.error]) {
          wz.escape = { manual: res.error === 'NO_VERSION' || res.error === 'MANUAL_ONLY', carrier: r.payload.carrier, programCode: r.payload.programCode,
            joinYm: r.payload.joinYm, purchaseDate: r.payload.purchaseDate, startDate: r.payload.startDate };
          wizSetPrimary(save, true);
          wizNote(note, WIZ_SAVE_ERROR[res.error]);
        } else {
          wizNote(note, ERROR_TEXT[res.error] || (res.error === 'STORAGE' ? STORAGE_ERROR_TEXT : 'エラーが発生しました。もう一度お試しください。'));
        }
        return;
      }
      if (!res.data) return;
      var ids = (res.data.reminders || []).map(function (x) { return x.reminder_id; });
      if (r.dayUnknown && !res.data.merged && res.data.contract) DayUnknown.mark(res.data.contract);
      wz.saved = { ids: ids, merged: !!res.data.merged, upcoming: [] };
      refresh().then(function () {
        var today = Calc.todayTokyo();
        var upcoming = ids.filter(function (id) {
          return state.reminders.some(function (x) { return x.reminder_id === id && x.due_date >= today; });
        });
        wz.saved.upcoming = upcoming;
        if (wz.saved.merged) wizDone('merged');
        else if (!calendarMode) wizDone('line');
        else if (!upcoming.length) wizDone('past');
        else {
          $('wizard-cal-count').textContent = '期限' + upcoming.length + '件を、通知付きの予定として入れます。';
          wizShow('calendar');
        }
      });
    });
  }

  // --- 5. カレンダーに追加しますか → 登録できました ---
  function wizDone(kind) {
    var title = '登録できました';
    var text;
    if (kind === 'added') text = 'カレンダーの画面で「追加」を押してください。そのあと一覧の「カレンダーに入りましたか？」に答えてください。';
    else if (kind === 'later') text = 'カレンダーには、あとで一覧の「カレンダーに追加」から入れられます。入れるまで、通知は届きません。';
    else if (kind === 'line') text = state.notifyEnabled ? '期限が近づくと、LINE でお知らせします。' : '設定で「LINE で通知を受け取る」をオンにすると、お知らせが届きます。';
    else if (kind === 'past') text = 'どの期限も、もう過ぎています。カレンダーには入れません。';
    else { title = 'もう登録してあります'; text = 'この内容は、前に登録してあります。一覧で確かめてください。'; }
    $('wizard-title-done').textContent = title;
    $('wizard-done-text').textContent = text;
    wizShow('done');
  }

  function openWizard() {
    if (!plans || !programs().length) {
      toast('プログラムの情報を読み込めませんでした。「追加」の「自由に入力」から登録できます。', true);
      selectTab('add');
      return;
    }
    wizReset();
    document.documentElement.removeAttribute('data-carrier');
    var dlg = $('wizard');
    wizRenderCarriers();
    if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
    wizShow('carrier');
  }
  function closeWizard() {
    var dlg = $('wizard');
    if (typeof dlg.close === 'function') { if (dlg.open) dlg.close(); } // あと片付けは close のとき（wizOnClose）
    else if (dlg.hasAttribute('open')) { dlg.removeAttribute('open'); wizOnClose(); }
  }
  // 閉じたとき：会社の色を外す。登録したあとなら一覧を出す
  function wizOnClose() {
    document.documentElement.removeAttribute('data-carrier');
    if (!wz || !wz.saved) return;
    var answer = wz.calAnswer;
    var merged = wz.saved.merged;
    var upcoming = wz.saved.upcoming.length;
    wz.saved = null;
    selectTab('list');
    renderList();
    if (calendarMode && answer === 'add') {
      var panel = !$('cal-confirm').hidden ? $('cal-confirm') : $('next-step');
      if (!panel.hidden) {
        panel.focus();
        if (panel.scrollIntoView) panel.scrollIntoView({ block: 'start' });
      }
      return;
    }
    if (calendarMode && upcoming && !merged) toast('あとで一覧から追加できます');
    maybeShowA2hsHint();
  }
  // 「くわしく入力する」：かんたん登録を閉じて、追加タブ（今までのフォーム）を開く
  function wizDetailed(o) {
    closeWizard();
    if (detailedAdd) detailedAdd(o);
    else selectTab('add');
  }

  function setupWizard() {
    var dlg = $('wizard');
    if (!dlg) return;
    $('wizard-open').addEventListener('click', openWizard);
    dlg.addEventListener('close', wizOnClose);
    $('wizard-close').addEventListener('click', closeWizard);
    $('wizard-back').addEventListener('click', function () {
      var path = wizPath();
      var i = path.indexOf(wz.step);
      if (i > 0) wizGo(path[i - 1]);
    });
    $('wizard-other').addEventListener('click', function () {
      closeWizard();
      selectTab('add');
      $('tab-add').focus();
    });
    $('wizard-carrier-next').addEventListener('click', function () {
      if (!wz.carrier) return;
      wizGo(wizNeedsProgramStep() ? 'program' : 'date');
    });
    $('wizard-program-next').addEventListener('click', function () {
      if (wz.escape) { wizDetailed(wz.escape); return; }
      if (wz.program) wizGo('date');
    });
    $('wizard-day').addEventListener('change', function () {
      wz.day = Number(this.value) || 0;
      if (wz.day) wz.dateUnknown = false;
      wizSyncDate();
    });
    $('wizard-date-unknown').addEventListener('click', function () {
      wz.dateUnknown = !wz.dateUnknown;
      wizSyncDate();
    });
    $('wizard-date-next').addEventListener('click', function () {
      if (wz.escape) { wizDetailed(wz.escape); return; }
      if (wz.resolved) wizGo('preview');
    });
    $('wizard-save').addEventListener('click', function () {
      if (wz.escape) { wizDetailed(wz.escape); return; }
      wizSave();
    });
    // 「はい、追加する」：今の「カレンダーに追加する」と同じ（あと1ステップに残し、入ったかの確認は一覧で）。ポップアップは出さない
    $('wizard-cal-add').addEventListener('click', function () {
      wz.calAnswer = 'add';
      showNextStep(wz.saved ? wz.saved.upcoming : []);
      var items = nextStepReminders();
      if (items.length) {
        nextStepTapped = true;
        downloadIcs(items, 'sumaho-kigen-' + items[0].due_date + '.ics');
      }
      renderList();
      wizDone('added');
    });
    $('wizard-cal-later').addEventListener('click', function () {
      wz.calAnswer = 'later';
      wizDone('later');
    });
    $('wizard-finish').addEventListener('click', closeWizard);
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
      var msg = calendarMode
        ? 'この端末に保存した期限のデータをすべて削除します。元に戻せません（カレンダーに追加した予定は消えません）。よろしいですか？'
        : '登録したデータをすべて削除します。元に戻せません。よろしいですか？';
      if (!window.confirm(msg)) return;
      api('deleteAll').then(function (res) {
        if (!res || !res.data) return;
        state = { notifyEnabled: true, contracts: [], reminders: [] };
        localStorage.removeItem(CONSENT_KEY);
        localStorage.removeItem(A2HS_HINT_KEY);
        CalAdded.clear();
        DayUnknown.clear();
        nextStepIds = [];
        pendingConfirm = [];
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

  /* ------------------------------------------------------------------
   * データの書き出し・読み込み（カレンダー版）。確かめる処理は liff/backup.js
   * ------------------------------------------------------------------ */
  var BACKUP_TYPE = 'application/json;charset=utf-8';
  function backupText() {
    return JSON.stringify(Backup.build(state, CalAdded.load(), new Date().toISOString()), null, 2);
  }
  function openBackupDialog(prefill) {
    var dlg = $('backup-dialog');
    $('backup-textarea').value = prefill || '';
    $('backup-status').textContent = prefill ? '書き出す内容です。「コピー」を押して保管してください。' : '保管しておいた内容を貼り付けて「読み込む」を押してください。';
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    $('backup-textarea').focus();
  }
  function closeBackupDialog() {
    var dlg = $('backup-dialog');
    if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open');
  }
  function importBackupText(text, statusNode) {
    var res = Backup.parse(text);
    if (!res.ok) {
      if (statusNode) statusNode.textContent = res.error;
      toast('読み込めませんでした：' + res.error, true);
      return;
    }
    var d = res.data;
    var when = d.exported_at && !isNaN(Date.parse(d.exported_at)) ? new Date(d.exported_at).toLocaleString('ja-JP') : '不明';
    var msg = 'いまの登録（期限' + state.reminders.length + '件）を、読み込んだデータ（期限' + d.reminders.length + '件、書き出した日時：' + when + '）で置き換えます。\n' +
      'いまの登録は消えます。よろしいですか？';
    if (!window.confirm(msg)) return;
    // 前の端末で「カレンダーで確認済み」だった印は、この端末のカレンダーには当てはまらないことがある（別のカレンダー・別のアカウント）
    var hasMarks = Object.keys(d.calendar_added || {}).length > 0;
    var keepMarks = hasMarks && window.confirm('この端末のカレンダーに、前の予定（通知つき）がすでに入っていますか？\nOK＝入っている／キャンセル＝入っていない（あとで追加する）');
    api('replaceAll', { contracts: d.contracts, reminders: d.reminders, calendar_added: d.calendar_added }).then(function (r) {
      if (!r || !r.data) return;
      CalAdded.save(keepMarks ? (r.data.calendar_added || {}) : {});
      nextStepIds = [];
      pendingConfirm = [];
      closeBackupDialog();
      refresh().then(function () {
        selectTab('list');
        toast('読み込みました。カレンダーに予定がない期限だけ、一覧の「カレンダーに追加」で追加してください');
      });
    });
  }
  function setupBackup() {
    $('backup-export').addEventListener('click', function () {
      if (!state.reminders.length && !state.contracts.length) { toast('書き出す登録がありません', true); return; }
      var text = backupText();
      var name = 'sumaho-kigen-backup-' + Calc.todayTokyo() + '.json';
      if (downloadUnreliable() || !saveFile(text, name, BACKUP_TYPE)) { openBackupDialog(text); return; }
      toast('書き出しました。ファイルを大切に保管してください');
    });
    $('backup-text').addEventListener('click', function () {
      openBackupDialog(state.reminders.length || state.contracts.length ? backupText() : '');
    });
    var file = $('backup-file');
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      if (f.size > Backup.MAX_FILE_CHARS) { toast('ファイルが大きすぎます。このアプリで書き出したファイルを選んでください。', true); return; }
      var reader = new FileReader();
      reader.onload = function () { importBackupText(String(reader.result || ''), null); };
      reader.onerror = function () { toast('ファイルを読めませんでした。', true); };
      reader.readAsText(f);
    });
    $('backup-copy').addEventListener('click', function () {
      copyText($('backup-textarea'), function () { $('backup-status').textContent = 'コピーしました。メモアプリなどに貼り付けて保管してください。'; });
    });
    $('backup-paste-import').addEventListener('click', function () {
      importBackupText($('backup-textarea').value, $('backup-status'));
    });
    $('backup-close').addEventListener('click', closeBackupDialog);
  }

  // テスト用に計算部分だけ公開する（画面の動作には使わない）
  window.SumahoKigen = { Ics: Ics, Backup: Backup };

  /* ------------------------------------------------------------------
   * ホーム画面に追加
   * - LINE 内：liff.createShortcutOnHomeScreen（使えなければ手順を案内）
   * - ブラウザ：Android Chrome は beforeinstallprompt、iOS Safari は共有メニューの手順を案内
   * - ホーム画面から起動中（standalone）はボタンも案内も出さない
   * ------------------------------------------------------------------ */
  var A2HS_HINT_KEY = 'sumahoKigen.a2hsHint';
  var A2HS_DESC = !calendarMode ? '追加したアイコンから、ワンタップで LINE のこの画面を開けます。'
    : '追加したアイコンから、ワンタップでこの画面を開けます。' + (isIos()
      ? 'iPhone では、ホーム画面のアイコンから開いた画面と Safari で開いた画面とで、登録した内容が別々に保存されます。Safari で登録した内容は、Safari で「データを書き出す」→ アイコンから開いて「データを読み込む」で移せます。'
      : '');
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
