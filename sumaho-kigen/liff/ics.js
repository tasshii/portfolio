/* カレンダー用ファイル（.ics、RFC 5545）と Google カレンダーのリンク（純粋関数）
 * ブラウザ：window.Ics（先に calc.js を読み込む）／ Node：require('.../liff/ics.js')
 *
 * 予定は終日イベント（DTSTART;VALUE=DATE）。通知（VALARM）は reminder の notify_offsets ごとに1つ付け、
 * 「N日前の朝9時（端末の時刻）」に鳴るようにする。
 *
 * TRIGGER の書き方（終日イベントの開始＝その日の 0:00 からの相対）：
 *   当日 9:00      → TRIGGER:PT9H
 *   1日前 9:00     → TRIGGER:-PT15H
 *   N日前 9:00     → TRIGGER:-P{N-1}DT15H（例：7日前＝-P6DT15H、30日前＝-P29DT15H）
 * iPhone / Mac のカレンダーが終日の予定の通知（「当日（9:00）」「1日前（9:00）」「1週間前」）を
 * 書き出すときと同じ形で、符号を1つだけ使う（RFC 5545 では「-P30DT-9H」のような符号の混在は書けない）。
 * 書き出す日より前になる通知は付けず、前の日までの通知が1つも残らないときは「1日前」を足す（selectAlarms）。
 * 詳しくは docs/SETUP.md「カレンダーの通知（VALARM）」。
 */
(function (root) {
  'use strict';

  var Calc = (typeof module !== 'undefined' && module.exports) ? require('./calc.js') : root.Calc;

  var DEFAULT_OFFSETS = [30, 7, 0];
  var MAX_OFFSET = 366;
  var PRODID = '-//sumaho-kigen//reminder//JA';
  var UID_DOMAIN = '@sumaho-kigen';

  var enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function octets(ch) {
    if (enc) return enc.encode(ch).length;
    var c = ch.codePointAt(0);
    return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }

  // TEXT の値のエスケープ（\ ; , と改行）。改行以外の制御文字は取り除く。
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/\r\n|\r|\n/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
      .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
      .replace(/\n/g, '\\n');
  }

  // 1行75オクテット以内に折り返す（続きの行は空白1つで始める）。マルチバイト文字の途中では切らない。
  function fold(line) {
    var out = [];
    var cur = '';
    var curLen = 0;
    for (var ch of line) {
      var len = octets(ch);
      if (curLen + len > 75) {
        out.push(cur);
        cur = ' ';
        curLen = 1;
      }
      cur += ch;
      curLen += len;
    }
    out.push(cur);
    return out.join('\r\n');
  }

  function dateValue(ymd) { return ymd.replace(/-/g, ''); }
  function stamp(now) {
    return (now || new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  }

  // 何日前に通知するか（大きい順・重複なし）。開始の日（return_start）はカウントダウンにせず、当日だけ。
  function alarmOffsets(reminder) {
    if (reminder && reminder.type === 'return_start') return [0];
    var src = reminder && Array.isArray(reminder.notify_offsets) && reminder.notify_offsets.length
      ? reminder.notify_offsets : DEFAULT_OFFSETS;
    var seen = Object.create(null);
    var out = [];
    src.forEach(function (n) {
      if (typeof n !== 'number' || !isFinite(n) || Math.floor(n) !== n || n < 0 || n > MAX_OFFSET || seen[n]) return;
      seen[n] = true;
      out.push(n);
    });
    return out.sort(function (a, b) { return b - a; });
  }

  // N日前の朝9時（終日イベントの開始＝0:00 からの相対）
  function triggerFor(days) {
    if (days === 0) return 'PT9H';
    if (days === 1) return '-PT15H';
    return '-P' + (days - 1) + 'DT15H';
  }

  function alarmText(reminder, days) {
    var label = String((reminder && reminder.label) || '');
    if (reminder && reminder.type === 'return_start') return (reminder.start_text || '今日からです') + '：' + label;
    if (days === 0) return '今日が期限です：' + label;
    return 'あと' + days + '日：' + label;
  }

  /* 実際にファイルへ入れる通知（{days, text} の配列。大きい順）。画面の表示も必ずこれを使う。
   * - today（YYYY-MM-DD）より前になる通知は付けない（取り込んだとたんに古い通知が鳴らないように）
   * - 前の日までの通知が1つも残らないとき（期限が近い・当日の通知しかない）は、
   *   前日の朝9時が today 以降なら「1日前」を1つ足す（当日の朝では間に合わない期限があるため）。
   *   開始の日（return_start）はカウントダウンにしないので足さない。 */
  function selectAlarms(ev, today) {
    if (!ev || !Calc.isYmd(ev.date)) return [];
    today = today && Calc.isYmd(today) ? today : null;
    var kept = (ev.alarms || []).filter(function (a) {
      return !today || Calc.addDays(ev.date, -a.days) >= today;
    });
    var hasBefore = kept.some(function (a) { return a.days > 0; });
    if (ev.type !== 'return_start' && !hasBefore && (!today || Calc.addDays(ev.date, -1) >= today)) {
      kept = [{ days: 1, text: 'あと1日：' + ev.summary }].concat(kept);
    }
    return kept;
  }

  /* reminder（一覧の1件）から .ics の予定を作る。
   * info：{ programName, sourceUrl }（どちらも任意）
   * UID には内容の目印（signature）を入れる：同じ内容なら同じ UID（取り込み直しても重複しにくい）、
   * 日付・名前・通知の日が変わったら新しい UID（別の予定として必ず入る。古い予定は利用者が消す）。 */
  function isReturnType(type) {
    return /^return(_|$)/.test(String(type || ''));
  }

  function eventFromReminder(reminder, info) {
    info = info || {};
    var desc = [];
    if (info.programName) desc.push(info.programName);
    if (info.sourceUrl) desc.push('公式：' + info.sourceUrl);
    // 返却に関わる予定だけに、返す前の初期化の手順ページを載せる（ほかの画面からはリンクしない）
    if (info.resetGuideUrl && isReturnType(reminder.type)) desc.push('返す前の初期化の手順：' + info.resetGuideUrl);
    desc.push('期限は目安です。必ず公式サイトで確認してください。');
    return {
      uid: String(reminder.reminder_id) + '-' + signature(reminder) + UID_DOMAIN,
      date: reminder.due_date,
      type: reminder.type,
      summary: String(reminder.label || ''),
      description: desc.join('\n'),
      alarms: alarmOffsets(reminder).map(function (n) {
        return { days: n, text: alarmText(reminder, n) };
      })
    };
  }

  // 画面に出す「通知の日」（ファイルに入るものと同じ。selectAlarms の days だけ）
  function alarmDays(reminder, today) {
    return selectAlarms(eventFromReminder(reminder), today).map(function (a) { return a.days; });
  }

  /* 予定の配列から .ics の文字列を作る（行末は CRLF、各行は75オクテットで折り返す）。
   * opts.now：DTSTAMP に使う時刻（Date。テスト用）
   * opts.today：YYYY-MM-DD。通知の日がこれより前の VALARM は付けない（過去の通知が一度に鳴らないように）。
   *   前の日までの通知が残らないときは「1日前」を足す（selectAlarms） */
  function build(events, opts) {
    opts = opts || {};
    var now = stamp(opts.now);
    var today = opts.today && Calc.isYmd(opts.today) ? opts.today : null;
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:' + PRODID, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    (events || []).forEach(function (ev) {
      if (!ev || !Calc.isYmd(ev.date)) return;
      lines.push(
        'BEGIN:VEVENT',
        'UID:' + esc(ev.uid),
        'DTSTAMP:' + now,
        'DTSTART;VALUE=DATE:' + dateValue(ev.date),
        'DTEND;VALUE=DATE:' + dateValue(Calc.addDays(ev.date, 1)),
        'SUMMARY:' + esc(ev.summary),
        'DESCRIPTION:' + esc(ev.description || ''),
        'TRANSP:TRANSPARENT'
      );
      selectAlarms(ev, today).forEach(function (a) {
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(a.text || ev.summary), 'TRIGGER:' + triggerFor(a.days), 'END:VALARM');
      });
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  // Google カレンダーの「予定を作成」画面の URL（終日。終了日は翌日）。この方法では通知（アラーム）を指定できない。
  function googleCalendarUrl(ev) {
    return 'https://calendar.google.com/calendar/render?action=TEMPLATE' +
      '&text=' + encodeURIComponent(ev.summary) +
      '&dates=' + dateValue(ev.date) + '/' + dateValue(Calc.addDays(ev.date, 1)) +
      '&details=' + encodeURIComponent(ev.description || '');
  }

  /* カレンダーに追加したときの内容の目印（8桁の16進数）。
   * 日付・名前・通知の日が変わったら値が変わるので、「追加済み」の印を古いものとして扱える。 */
  function signature(reminder) {
    var s = [reminder && reminder.due_date, reminder && reminder.label, alarmOffsets(reminder).join(','), reminder && reminder.type].join('|');
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  var Ics = {
    esc: esc, fold: fold, alarmOffsets: alarmOffsets, triggerFor: triggerFor, alarmText: alarmText,
    eventFromReminder: eventFromReminder, isReturnType: isReturnType, selectAlarms: selectAlarms, alarmDays: alarmDays, build: build, googleCalendarUrl: googleCalendarUrl, signature: signature,
    DEFAULT_OFFSETS: DEFAULT_OFFSETS
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Ics;
  else root.Ics = Ics;
})(typeof window !== 'undefined' ? window : this);
