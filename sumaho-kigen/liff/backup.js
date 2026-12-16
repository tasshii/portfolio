/* データの書き出し・読み込み（バックアップの JSON。純粋関数）
 * ブラウザ：window.Backup（先に calc.js を読み込む）／ Node：require('.../liff/backup.js')
 *
 * 読み込むファイルは利用者が選んだものだが、中身は信用しない：
 * - 形式・版・件数・文字数・日付を厳しく確かめ、1つでもおかしければ全体を読み込まない
 * - 知らない項目は捨て、決まった項目だけで作り直す
 */
(function (root) {
  'use strict';

  var Calc = (typeof module !== 'undefined' && module.exports) ? require('./calc.js') : root.Calc;

  var FORMAT = 'sumaho-kigen-backup';
  var VERSION = 1;
  var MAX_FILE_CHARS = 1000000; // 1MB 程度。100件なら数十KBで足りる
  var MAX_REMINDERS = 100;
  var MAX_CONTRACTS = 100;
  var MAX_LABEL = 300;
  var MAX_START_TEXT = 200;
  var MAX_OFFSET = 366;
  var TYPES = ['return', 'return_start', 'return_milestone', 'return_shipping', 'return_collection', 'option_cancel', 'discount_end', 'custom'];
  var ID_RE = /^[A-Za-z0-9-]{1,64}$/;
  var CODE_RE = /^[a-z0-9_]{1,64}$/;
  var VERSION_CODE_RE = /^[A-Za-z0-9_.-]{0,32}$/;
  var SIG_RE = /^[0-9a-f]{8}$/;
  // eslint-disable-next-line no-control-regex
  var CONTROL_RE = /[\u0000-\u001f\u007f]/;

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
  }
  function inRange(ymd) {
    var y = Number(ymd.slice(0, 4));
    return y >= 2000 && y <= 2100;
  }
  function okDate(s) { return Calc.isYmd(s) && inRange(s); }
  function okYm(s) { return Calc.isYm(s) && inRange(s); }
  function okText(s, max, allowEmpty) {
    return typeof s === 'string' && s.length <= max && (allowEmpty || s.trim().length > 0) && !CONTROL_RE.test(s);
  }
  function okTimestamp(s) {
    return s === '' || (typeof s === 'string' && s.length <= 40 && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/.test(s) && !isNaN(Date.parse(s)));
  }
  function okOffsets(a, min, max) {
    if (!Array.isArray(a) || a.length < min || a.length > max) return false;
    var seen = Object.create(null);
    for (var i = 0; i < a.length; i++) {
      var n = a[i];
      if (typeof n !== 'number' || Math.floor(n) !== n || n < 0 || n > MAX_OFFSET || seen[n]) return false;
      seen[n] = true;
    }
    return true;
  }

  function fail(msg) { return { ok: false, error: msg }; }

  /* カレンダーで確認した印の1件を {sig, date} にそろえる。正しくなければ null。
   * 以前の形式（目印の文字列だけ）も読める（そのときは date が ''）。 */
  function normalizeAdded(v) {
    if (typeof v === 'string') return SIG_RE.test(v) ? { sig: v, date: '' } : null;
    if (!isPlainObject(v)) return null;
    if (typeof v.sig !== 'string' || !SIG_RE.test(v.sig)) return null;
    var date = v.date == null ? '' : v.date;
    if (!(date === '' || okDate(date))) return null;
    return { sig: v.sig, date: date };
  }

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  // 書き出す内容（state：{contracts, reminders}、calendarAdded：{reminder_id: {sig, date}}）
  function build(state, calendarAdded, nowIso) {
    var ids = Object.create(null);
    var reminders = ((state && state.reminders) || []).map(function (r) {
      ids[r.reminder_id] = true;
      return cleanReminder(r);
    });
    var added = {};
    var src = calendarAdded || {};
    Object.keys(src).forEach(function (k) {
      var n = ids[k] && hasOwn(src, k) ? normalizeAdded(src[k]) : null;
      if (n) added[k] = n;
    });
    return {
      format: FORMAT,
      version: VERSION,
      exported_at: nowIso || new Date().toISOString(),
      contracts: ((state && state.contracts) || []).map(cleanContract),
      reminders: reminders,
      calendar_added: added
    };
  }

  function cleanContract(c) {
    return {
      contract_id: c.contract_id, carrier: c.carrier, program_code: c.program_code,
      version: c.version == null ? '' : c.version, purchase_date: c.purchase_date == null ? '' : c.purchase_date,
      created_at: c.created_at == null ? '' : c.created_at
    };
  }
  function cleanReminder(r) {
    var out = {
      reminder_id: r.reminder_id, contract_id: r.contract_id || '', type: r.type, label: r.label,
      due_date: r.due_date, notify_offsets: (r.notify_offsets || []).slice(), sent_log: (r.sent_log || []).slice(),
      status: 'active', created_at: r.created_at == null ? '' : r.created_at
    };
    if (r.start_text) out.start_text = r.start_text;
    return out;
  }

  function checkContract(c, i) {
    var where = '端末プログラム' + (i + 1) + '件目';
    if (!isPlainObject(c)) return where + 'の形が正しくありません。';
    if (typeof c.contract_id !== 'string' || !ID_RE.test(c.contract_id)) return where + 'の ID が正しくありません。';
    if (typeof c.carrier !== 'string' || !CODE_RE.test(c.carrier)) return where + 'のキャリアが正しくありません。';
    if (typeof c.program_code !== 'string' || !CODE_RE.test(c.program_code)) return where + 'のプログラムが正しくありません。';
    if (c.version != null && (typeof c.version !== 'string' || !VERSION_CODE_RE.test(c.version))) return where + 'の条件の版が正しくありません。';
    var pd = c.purchase_date == null ? '' : c.purchase_date;
    if (!(pd === '' || okDate(pd) || okYm(pd))) return where + 'の購入日（加入年月）が正しくありません。';
    if (c.created_at != null && !okTimestamp(c.created_at)) return where + 'の登録日時が正しくありません。';
    return null;
  }

  function checkReminder(r, i, contractIds) {
    var where = '期限' + (i + 1) + '件目';
    if (!isPlainObject(r)) return where + 'の形が正しくありません。';
    if (typeof r.reminder_id !== 'string' || !ID_RE.test(r.reminder_id)) return where + 'の ID が正しくありません。';
    var cid = r.contract_id == null ? '' : r.contract_id;
    if (typeof cid !== 'string' || (cid !== '' && !contractIds[cid])) return where + 'の端末プログラムが見つかりません。';
    if (TYPES.indexOf(r.type) < 0) return where + 'の種類が正しくありません。';
    if (!okText(r.label, MAX_LABEL)) return where + 'の名前が正しくありません（空・長すぎる・使えない文字）。';
    if (!okDate(r.due_date)) return where + 'の日付が正しくありません。';
    if (!okOffsets(r.notify_offsets, 1, 5)) return where + 'の通知の日が正しくありません。';
    if (r.sent_log != null && !okOffsets(r.sent_log, 0, 5)) return where + 'の記録が正しくありません。';
    if (r.status != null && r.status !== 'active') return where + 'の状態が正しくありません。';
    if (r.start_text != null && r.start_text !== '' && !okText(r.start_text, MAX_START_TEXT)) return where + 'の開始の文が正しくありません。';
    if (r.created_at != null && !okTimestamp(r.created_at)) return where + 'の登録日時が正しくありません。';
    return null;
  }

  /* 読み込んだ文字列を確かめる。
   * 成功：{ok: true, data: {contracts, reminders, calendar_added, exported_at}}
   * 失敗：{ok: false, error: 利用者向けの文} */
  function parse(text) {
    if (typeof text !== 'string' || !text.trim()) return fail('ファイルが空です。');
    if (text.length > MAX_FILE_CHARS) return fail('ファイルが大きすぎます。このアプリで書き出したファイルを選んでください。');
    var obj;
    try { obj = JSON.parse(text); } catch (e) { return fail('ファイルの形式が正しくありません（JSON として読めません）。'); }
    return validate(obj);
  }

  function validate(obj) {
    if (!isPlainObject(obj) || obj.format !== FORMAT) return fail('このアプリで書き出したバックアップのファイルではありません。');
    if (obj.version !== VERSION) return fail('このバックアップの形式（版 ' + String(obj.version).slice(0, 10) + '）には対応していません。');
    if (!Array.isArray(obj.contracts) || !Array.isArray(obj.reminders)) return fail('ファイルの中身が足りません。');
    if (obj.contracts.length > MAX_CONTRACTS) return fail('端末プログラムが多すぎます（' + MAX_CONTRACTS + '件まで）。');
    if (obj.reminders.length > MAX_REMINDERS) return fail('期限が多すぎます（' + MAX_REMINDERS + '件まで）。');
    if (obj.exported_at != null && !okTimestamp(obj.exported_at)) return fail('書き出した日時が正しくありません。');

    // 名前の表に Object.create(null) を使う（"toString" や "constructor" などの ID がすり抜けたり、重複と誤認されたりしないように）
    var contractIds = Object.create(null);
    for (var i = 0; i < obj.contracts.length; i++) {
      var ce = checkContract(obj.contracts[i], i);
      if (ce) return fail(ce);
      if (contractIds[obj.contracts[i].contract_id]) return fail('端末プログラム' + (i + 1) + '件目の ID が重複しています。');
      contractIds[obj.contracts[i].contract_id] = true;
    }
    var reminderIds = Object.create(null);
    for (var j = 0; j < obj.reminders.length; j++) {
      var re = checkReminder(obj.reminders[j], j, contractIds);
      if (re) return fail(re);
      if (reminderIds[obj.reminders[j].reminder_id]) return fail('期限' + (j + 1) + '件目の ID が重複しています。');
      reminderIds[obj.reminders[j].reminder_id] = true;
    }
    var added = Object.create(null);
    if (obj.calendar_added != null) {
      if (!isPlainObject(obj.calendar_added)) return fail('カレンダーに追加した記録の形が正しくありません。');
      var keys = Object.keys(obj.calendar_added);
      if (keys.length > MAX_REMINDERS) return fail('カレンダーに追加した記録が多すぎます。');
      for (var k = 0; k < keys.length; k++) {
        // 消した期限の記録は捨てる（害はないので、ファイル全体は止めない）
        if (!reminderIds[keys[k]]) continue;
        var n = normalizeAdded(obj.calendar_added[keys[k]]);
        if (!n) return fail('カレンダーに追加した記録が正しくありません。');
        added[keys[k]] = n;
      }
    }
    return {
      ok: true,
      data: {
        exported_at: obj.exported_at || '',
        contracts: obj.contracts.map(cleanContract),
        reminders: obj.reminders.map(cleanReminder),
        calendar_added: Object.assign({}, added)
      }
    };
  }

  var Backup = {
    FORMAT: FORMAT, VERSION: VERSION, MAX_FILE_CHARS: MAX_FILE_CHARS,
    build: build, parse: parse, validate: validate, normalizeAdded: normalizeAdded
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Backup;
  else root.Backup = Backup;
})(typeof window !== 'undefined' ? window : this);
