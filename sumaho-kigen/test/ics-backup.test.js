'use strict';
// カレンダー版：.ics の書き出し（liff/ics.js）と、バックアップの読み込みの確認（liff/backup.js）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const Ics = require(path.join(root, 'liff', 'ics.js'));
const Backup = require(path.join(root, 'liff', 'backup.js'));
const Calc = require(path.join(root, 'liff', 'calc.js'));
const plans = JSON.parse(fs.readFileSync(path.join(root, 'data', 'plans.json'), 'utf8'));

const NOW = new Date('2026-12-16T03:04:05.678Z');
const enc = new TextEncoder();

function rem(over) {
  return Object.assign({
    reminder_id: '11111111-2222-4333-8444-555555555555', contract_id: '', type: 'return',
    label: 'いつでもカエドキプログラム：お得に返却できる期限', due_date: '2027-03-31',
    notify_offsets: [30, 7, 0], sent_log: [], status: 'active', created_at: '2026-12-16T00:00:00.000Z'
  }, over || {});
}
function buildOne(r, opts) {
  return Ics.build([Ics.eventFromReminder(r, { programName: 'ドコモ・いつでもカエドキプログラム', sourceUrl: 'https://www.docomo.ne.jp/example' })], Object.assign({ now: NOW }, opts || {}));
}
// 折り返しを戻して論理行にする（RFC 5545 3.1）
function unfold(text) { return text.replace(/\r\n /g, '').split('\r\n'); }
function alarms(text) {
  const out = [];
  const lines = unfold(text);
  let cur = null;
  lines.forEach((l) => {
    if (l === 'BEGIN:VALARM') cur = {};
    else if (l === 'END:VALARM') { out.push(cur); cur = null; } else if (cur) {
      const i = l.indexOf(':');
      cur[l.slice(0, i)] = l.slice(i + 1);
    }
  });
  return out;
}

// ---------- .ics ----------

test('ics: 通知の日ごとに VALARM を1つ（30・7・0日前の朝9時）', () => {
  const text = buildOne(rem());
  const a = alarms(text);
  assert.deepStrictEqual(a.map((x) => x.TRIGGER), ['-P29DT15H', '-P6DT15H', 'PT9H']);
  a.forEach((x) => assert.strictEqual(x.ACTION, 'DISPLAY'));
  assert.ok(a[0].DESCRIPTION.startsWith('あと30日：'), a[0].DESCRIPTION);
  assert.ok(a[2].DESCRIPTION.startsWith('今日が期限です：'), a[2].DESCRIPTION);
});

test('ics: TRIGGER は「N日前の9:00」（当日 PT9H・1日前 -PT15H・N日前 -P{N-1}DT15H）。符号を混ぜない', () => {
  assert.strictEqual(Ics.triggerFor(0), 'PT9H');
  assert.strictEqual(Ics.triggerFor(1), '-PT15H');
  assert.strictEqual(Ics.triggerFor(3), '-P2DT15H');
  assert.strictEqual(Ics.triggerFor(7), '-P6DT15H');
  assert.strictEqual(Ics.triggerFor(30), '-P29DT15H');
  for (let n = 0; n <= 60; n++) {
    const t = Ics.triggerFor(n);
    assert.match(t, /^-?P(\d+D)?T\d+H$/, t);
    // 終日の開始（0:00）から足すと、N日前の 9:00 になる
    const m = t.match(/^(-?)P(?:(\d+)D)?T(\d+)H$/);
    const hours = (m[1] ? -1 : 1) * (Number(m[2] || 0) * 24 + Number(m[3]));
    assert.strictEqual(hours, -n * 24 + 9, 'n=' + n);
  }
});

test('ics: reminder の notify_offsets に従う（[3, 0]・[7, 0]・重複や不正な値は除く）', () => {
  assert.deepStrictEqual(alarms(buildOne(rem({ type: 'option_cancel', notify_offsets: [3, 0] }))).map((x) => x.TRIGGER), ['-P2DT15H', 'PT9H']);
  assert.deepStrictEqual(alarms(buildOne(rem({ type: 'return_shipping', notify_offsets: [7, 0] }))).map((x) => x.TRIGGER), ['-P6DT15H', 'PT9H']);
  assert.deepStrictEqual(Ics.alarmOffsets(rem({ notify_offsets: [0, 7, 7, -1, 1.5, '3', 400, 30] })), [30, 7, 0]);
  // notify_offsets がなければ 30・7・0日前
  assert.deepStrictEqual(Ics.alarmOffsets(rem({ notify_offsets: undefined })), [30, 7, 0]);
});

test('ics: 開始の日（return_start）は当日の1つだけ。start_text を通知の文に使う', () => {
  const r = rem({ type: 'return_start', label: 'スマホトクするプログラム：利用できるようになる月', due_date: '2027-04-01', notify_offsets: [7, 0], start_text: '今日から使える場合があります' });
  const a = alarms(buildOne(r));
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].TRIGGER, 'PT9H');
  assert.ok(a[0].DESCRIPTION.startsWith('今日から使える場合があります：'), a[0].DESCRIPTION);
  assert.ok(!/あと\d+日/.test(a[0].DESCRIPTION));
});

test('ics: plans.json の全プログラムで、作った期限ごとに通知の数が notify_offsets（開始は1つ）と合う', () => {
  let checked = 0;
  plans.programs.forEach((p) => {
    ['2025-01-15', '2026-04-30', '2026-12-01'].forEach((d) => {
      const base = Calc.programInputBase(p) === 'join_ym' ? d.slice(0, 7) : d;
      Calc.buildProgramReminders(p, base).forEach((r, i) => {
        const full = Object.assign({ reminder_id: 'r-' + p.code + '-' + i }, r);
        const a = alarms(Ics.build([Ics.eventFromReminder(full)], { now: NOW }));
        const want = r.type === 'return_start' ? 1 : new Set(r.notify_offsets).size;
        assert.strictEqual(a.length, want, p.code + ' ' + r.type);
        checked++;
      });
    });
  });
  assert.ok(checked > 10, 'checked=' + checked);
});

test('ics: 期限が近く、前の日までの通知が残らないときは「1日前」を足す（当日の通知も残す）', () => {
  const triggers = (r, today) => alarms(buildOne(r, { today })).map((x) => x.TRIGGER);
  // レビューの例：期限 2027-01-05、今日 2026-12-31 → 30日前・7日前は過去。1日前と当日
  assert.deepStrictEqual(triggers(rem({ due_date: '2027-01-05' }), '2026-12-31'), ['-PT15H', 'PT9H']);
  // 期限まで5日
  assert.deepStrictEqual(triggers(rem({ due_date: '2026-12-21' }), '2026-12-16'), ['-PT15H', 'PT9H']);
  // 無料オプション（3日前・当日）で期限まで2日
  assert.deepStrictEqual(triggers(rem({ type: 'option_cancel', notify_offsets: [3, 0], due_date: '2026-12-18' }), '2026-12-16'), ['-PT15H', 'PT9H']);
  // 期限が明日：前日＝今日の朝9時も残す
  assert.deepStrictEqual(triggers(rem({ due_date: '2026-12-17' }), '2026-12-16'), ['-PT15H', 'PT9H']);
  // 期限が今日：前日は過去なので足さない
  assert.deepStrictEqual(triggers(rem({ due_date: '2026-12-16' }), '2026-12-16'), ['PT9H']);
  // 期限が過ぎている：通知なし
  assert.deepStrictEqual(triggers(rem({ due_date: '2026-12-15' }), '2026-12-16'), []);
  // 前の日の通知が残るなら足さない（7日前が残る）
  assert.deepStrictEqual(triggers(rem({ due_date: '2026-12-23' }), '2026-12-16'), ['-P6DT15H', 'PT9H']);
  // 開始の日（return_start）は当日だけのまま
  assert.deepStrictEqual(triggers(rem({ type: 'return_start', due_date: '2026-12-18', notify_offsets: [0] }), '2026-12-16'), ['PT9H']);
  // 足した通知の文
  const a = alarms(buildOne(rem({ due_date: '2026-12-21', label: '返却' }), { today: '2026-12-16' }));
  assert.strictEqual(a[0].DESCRIPTION, 'あと1日：返却');
});

test('ics: 画面に出す通知の日（alarmDays）は、ファイルに入る通知といつも同じ', () => {
  const daysOf = (trigger) => {
    const m = trigger.match(/^(-?)P(?:(\d+)D)?T(\d+)H$/);
    const hours = (m[1] ? -1 : 1) * (Number(m[2] || 0) * 24 + Number(m[3]));
    return (9 - hours) / 24;
  };
  const todays = ['2026-12-16', '2027-01-20', '2027-03-01', '2027-03-28', '2027-03-31', '2027-04-01'];
  let checked = 0;
  plans.programs.forEach((p) => {
    const base = Calc.programInputBase(p) === 'join_ym' ? '2025-04' : '2025-04-15';
    Calc.buildProgramReminders(p, base).concat([
      Calc.buildOptionReminder({ name: 'X', freeUntil: '2027-03-31' }),
      Calc.buildCustomReminder({ label: 'Y', dueDate: '2027-03-30' }),
      Calc.buildDiscountReminder({ name: 'Z', endYm: '2027-04' })
    ]).forEach((r, i) => {
      const full = Object.assign({ reminder_id: 'r' + i }, r);
      todays.forEach((today) => {
        const fromFile = alarms(Ics.build([Ics.eventFromReminder(full)], { now: NOW, today })).map((x) => daysOf(x.TRIGGER));
        assert.deepStrictEqual(Ics.alarmDays(full, today), fromFile, p.code + ' ' + r.type + ' ' + r.due_date + ' today=' + today);
        checked++;
      });
    });
  });
  assert.ok(checked > 100, 'checked=' + checked);
  // 表示用の関数は、通知の日（notify_offsets）をそのまま返すのではなく、過去の分を除いて「1日前」を足したもの
  assert.deepStrictEqual(Ics.alarmOffsets(rem({ due_date: '2027-01-05' })), [30, 7, 0]);
  assert.deepStrictEqual(Ics.alarmDays(rem({ due_date: '2027-01-05' }), '2026-12-31'), [1, 0]);
});

test('ics: today より前になる通知は付けない（過去の通知が一度に鳴らないように）', () => {
  const text = buildOne(rem({ due_date: '2027-01-05' }), { today: '2026-12-16' });
  // 30日前（2026-12-06）は過去、7日前（2026-12-29）と当日は残る
  assert.deepStrictEqual(alarms(text).map((x) => x.TRIGGER), ['-P6DT15H', 'PT9H']);
  // 通知の日が今日なら残す
  assert.deepStrictEqual(alarms(buildOne(rem({ due_date: '2026-12-23' }), { today: '2026-12-16' })).map((x) => x.TRIGGER), ['-P6DT15H', 'PT9H']);
});

test('ics: 行末はすべて CRLF、最後も CRLF。裸の LF / CR がない', () => {
  const text = Ics.build([Ics.eventFromReminder(rem()), Ics.eventFromReminder(rem({ reminder_id: 'abc', label: '2件目' }))], { now: NOW });
  assert.ok(text.endsWith('\r\n'));
  assert.ok(!/[^\r]\n/.test(text), '裸の LF がある');
  assert.ok(!/\r(?!\n)/.test(text), '裸の CR がある');
  const lines = unfold(text);
  assert.strictEqual(lines[0], 'BEGIN:VCALENDAR');
  assert.strictEqual(lines.filter((l) => l === 'BEGIN:VEVENT').length, 2);
  assert.ok(lines.includes('DTSTAMP:20261216T030405Z'));
  assert.ok(lines.includes('DTSTART;VALUE=DATE:20270331'));
  assert.ok(lines.includes('DTEND;VALUE=DATE:20270401'));
  // UID は「期限のID-内容の目印@sumaho-kigen」
  assert.ok(lines.includes('UID:11111111-2222-4333-8444-555555555555-' + Ics.signature(rem()) + '@sumaho-kigen'));
});

test('ics: UID は内容が変わると変わり、同じ内容なら同じ（期限を変えたら別の予定として入る）', () => {
  const uid = (r) => Ics.eventFromReminder(r).uid;
  assert.match(uid(rem()), /^11111111-2222-4333-8444-555555555555-[0-9a-f]{8}@sumaho-kigen$/);
  assert.strictEqual(uid(rem()), uid(rem()));
  assert.strictEqual(uid(rem()), uid(rem({ sent_log: [30], created_at: '' })));
  assert.notStrictEqual(uid(rem()), uid(rem({ due_date: '2027-04-30' })));
  assert.notStrictEqual(uid(rem()), uid(rem({ label: '別の名前' })));
  assert.notStrictEqual(uid(rem()), uid(rem({ notify_offsets: [7, 0] })));
  // 別の期限とは重ならない
  assert.notStrictEqual(uid(rem()), uid(rem({ reminder_id: 'other' })));
});

test('ics: 1行75オクテット以内に折り返す（日本語の途中で切らない）。戻すと元の行になる', () => {
  const long = 'あ'.repeat(40) + 'ABC' + '漢字'.repeat(30) + '😀'.repeat(10);
  const text = buildOne(rem({ label: long }));
  text.split('\r\n').forEach((physical) => {
    assert.ok(enc.encode(physical).length <= 75, physical.length + ':' + physical);
    assert.ok(!physical.includes('�'));
  });
  const summary = unfold(text).filter((l) => l.startsWith('SUMMARY:'))[0];
  assert.strictEqual(summary, 'SUMMARY:' + long);
  // 続きの行は空白1つで始まる
  const raw = text.split('\r\n');
  const i = raw.findIndex((l) => l.startsWith('SUMMARY:'));
  assert.ok(raw[i + 1].startsWith(' '));
  // fold 単体：ASCII 200文字は 75 ＋（空白＋74）＋（空白＋51）
  const f = Ics.fold('X'.repeat(200)).split('\r\n');
  assert.deepStrictEqual(f.map((l) => l.length), [75, 75, 52]);
});

test('ics: TEXT のエスケープ（\\ ; , 改行）。制御文字は消す。ユーザーの入力で行や項目を増やせない', () => {
  assert.strictEqual(Ics.esc('a\\b;c,d\ne\r\nf\rg'), 'a\\\\b\\;c\\,d\\ne\\nf\\ng');
  assert.strictEqual(Ics.esc('x\u0000y\u0007z\u007f\tw'), 'xyzw');
  const evil = 'メモ\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:偽物';
  const text = buildOne(rem({ label: evil, type: 'custom', notify_offsets: [3, 0] }));
  const lines = unfold(text);
  assert.strictEqual(lines.filter((l) => l === 'BEGIN:VEVENT').length, 1);
  assert.strictEqual(lines.filter((l) => l.startsWith('SUMMARY:')).length, 1);
  assert.ok(lines.includes('SUMMARY:メモ\\nEND:VEVENT\\nBEGIN:VEVENT\\nSUMMARY:偽物'));
  // 説明（DESCRIPTION）の改行もエスケープされる
  assert.ok(lines.some((l) => l === 'DESCRIPTION:ドコモ・いつでもカエドキプログラム\\n公式：https://www.docomo.ne.jp/example\\n期限は目安です。必ず公式サイトで確認してください。'));
});

test('ics: Google カレンダーのリンクは終日（翌日まで）で、文字はエンコードする', () => {
  const ev = Ics.eventFromReminder(rem({ label: 'A&B 期限#1' }));
  const url = Ics.googleCalendarUrl(ev);
  assert.ok(url.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE&text='));
  assert.ok(url.includes('&dates=20270331/20270401&'));
  assert.ok(url.includes(encodeURIComponent('A&B 期限#1')));
  assert.ok(!url.includes('A&B'));
});

test('ics: 追加済みの目印は日付・名前・通知の日が変わると変わる', () => {
  const r = rem();
  assert.match(Ics.signature(r), /^[0-9a-f]{8}$/);
  assert.strictEqual(Ics.signature(r), Ics.signature(rem()));
  assert.notStrictEqual(Ics.signature(r), Ics.signature(rem({ due_date: '2027-04-30' })));
  assert.notStrictEqual(Ics.signature(r), Ics.signature(rem({ label: '別の名前' })));
  assert.notStrictEqual(Ics.signature(r), Ics.signature(rem({ notify_offsets: [7, 0] })));
  // sent_log や created_at は関係ない
  assert.strictEqual(Ics.signature(r), Ics.signature(rem({ sent_log: [30], created_at: '' })));
});

// ---------- バックアップ ----------

function sampleState() {
  return {
    contracts: [{ contract_id: 'c-1', carrier: 'docomo', program_code: 'docomo_kaedoki', version: '2026-03', purchase_date: '2026-04-30', created_at: '2026-12-16T00:00:00.000Z' }],
    reminders: [
      rem({ reminder_id: 'r-1', contract_id: 'c-1' }),
      rem({ reminder_id: 'r-2', type: 'return_start', label: '受付開始', due_date: '2027-04-01', notify_offsets: [7, 0], start_text: '今日からです' }),
      rem({ reminder_id: 'r-3', type: 'custom', label: '動画の無料体験', due_date: '2027-01-10', notify_offsets: [3, 0] })
    ]
  };
}
function exported(over) {
  const obj = Backup.build(sampleState(), { 'r-1': 'abcdef01', gone: '12345678' }, '2026-12-16T01:02:03.000Z');
  return Object.assign(obj, over || {});
}

test('backup: 書き出した内容はそのまま読み込める（往復で同じ）', () => {
  const obj = exported();
  assert.strictEqual(obj.format, 'sumaho-kigen-backup');
  assert.strictEqual(obj.version, 1);
  // 以前の形式（目印の文字列だけ）は {sig, date: ''} にそろえて書き出す。消えた期限の印は書き出さない
  assert.deepStrictEqual(obj.calendar_added, { 'r-1': { sig: 'abcdef01', date: '' } }, '消えた期限の印は書き出さない');
  const res = Backup.parse(JSON.stringify(obj));
  assert.ok(res.ok, res.error);
  assert.deepStrictEqual(res.data.contracts, obj.contracts);
  assert.deepStrictEqual(res.data.reminders, obj.reminders);
  assert.deepStrictEqual(res.data.calendar_added, { 'r-1': { sig: 'abcdef01', date: '' } });
  // 新しい形式（追加したときの日付つき）も往復で同じ
  const obj2 = Backup.build(sampleState(), { 'r-1': { sig: 'abcdef01', date: '2027-03-31' }, 'r-3': { sig: '0123abcd', date: '2027-01-03' } }, '2026-12-16T01:02:03.000Z');
  const res2 = Backup.parse(JSON.stringify(obj2));
  assert.ok(res2.ok, res2.error);
  assert.deepStrictEqual(res2.data.calendar_added, { 'r-1': { sig: 'abcdef01', date: '2027-03-31' }, 'r-3': { sig: '0123abcd', date: '2027-01-03' } });
  assert.strictEqual(res.data.reminders[1].start_text, '今日からです');
});

test('backup: 知らない項目は捨てる（トップ・契約・期限・__proto__）', () => {
  const obj = exported({ extra: 1 });
  obj.contracts[0].secret = 'x';
  obj.reminders[0].html = '<img src=x onerror=alert(1)>';
  const text = JSON.stringify(obj).replace('"reminder_id":"r-3"', '"__proto__":{"polluted":true},"reminder_id":"r-3"');
  const res = Backup.parse(text);
  assert.ok(res.ok, res.error);
  assert.ok(!('extra' in res.data));
  assert.ok(!('secret' in res.data.contracts[0]));
  assert.ok(!('html' in res.data.reminders[0]));
  assert.strictEqual(Object.getPrototypeOf(res.data.reminders[2]), Object.prototype);
  assert.strictEqual({}.polluted, undefined);
  assert.deepStrictEqual(Object.keys(res.data.reminders[0]).sort(),
    ['contract_id', 'created_at', 'due_date', 'label', 'notify_offsets', 'reminder_id', 'sent_log', 'status', 'type']);
});

test('backup: 形式がちがうものは読み込まない', () => {
  const bad = [
    '', '   ', 'not json', '[]', 'null', '123', '"text"',
    JSON.stringify({ contracts: [], reminders: [] }),
    JSON.stringify(exported({ format: 'other' })),
    JSON.stringify(exported({ version: 2 })),
    JSON.stringify(exported({ version: '1' })),
    JSON.stringify(exported({ contracts: {} })),
    JSON.stringify(exported({ reminders: null })),
    JSON.stringify(exported({ exported_at: 'yesterday' })),
    JSON.stringify(exported({ calendar_added: [] }))
  ];
  bad.forEach((t) => {
    const res = Backup.parse(t);
    assert.strictEqual(res.ok, false, t.slice(0, 60));
    assert.ok(typeof res.error === 'string' && res.error.length > 0);
  });
  assert.strictEqual(Backup.parse(undefined).ok, false);
  assert.strictEqual(Backup.parse('x'.repeat(Backup.MAX_FILE_CHARS + 1)).ok, false);
});

test('backup: 期限の中身を厳しく確かめる（型・長さ・日付・種類・通知の日）', () => {
  const cases = [
    { reminder_id: 123 }, { reminder_id: '' }, { reminder_id: 'a b' }, { reminder_id: 'x'.repeat(65) }, { reminder_id: '<script>' },
    { type: 'unknown' }, { type: undefined },
    { label: '' }, { label: '   ' }, { label: 42 }, { label: 'x'.repeat(301) }, { label: 'a\nb' }, { label: 'a\u0000b' },
    { due_date: '2027-02-30' }, { due_date: '2027/03/31' }, { due_date: '1999-12-31' }, { due_date: '2101-01-01' }, { due_date: 20270331 },
    { notify_offsets: [] }, { notify_offsets: [1, 2, 3, 4, 5, 6] }, { notify_offsets: [-1] }, { notify_offsets: [367] }, { notify_offsets: [1.5] },
    { notify_offsets: ['7'] }, { notify_offsets: [7, 7] }, { notify_offsets: '30,7,0' },
    { sent_log: 'x' }, { status: 'deleted' }, { start_text: 'x'.repeat(201) }, { created_at: 'きのう' },
    { contract_id: 'no-such-contract' }, { contract_id: 5 }
  ];
  cases.forEach((patch) => {
    const obj = exported();
    Object.assign(obj.reminders[0], patch);
    const res = Backup.validate(JSON.parse(JSON.stringify(obj)));
    assert.strictEqual(res.ok, false, JSON.stringify(patch).slice(0, 80));
    assert.ok(res.error.includes('期限1件目'), res.error);
  });
  // 名前は300文字までなら読み込める
  const ok = exported();
  ok.reminders[0].label = 'x'.repeat(300);
  assert.ok(Backup.validate(ok).ok);
});

test('backup: 端末プログラムの中身・重複・件数を確かめる', () => {
  const cases = [
    { contract_id: '' }, { carrier: 'DOCOMO' }, { carrier: 1 }, { program_code: 'a/b' }, { version: 'v 1' }, { version: 5 },
    { purchase_date: '2026-13' }, { purchase_date: '2026-04-31' }, { purchase_date: 'x' }, { created_at: 'x' }
  ];
  cases.forEach((patch) => {
    const obj = exported();
    Object.assign(obj.contracts[0], patch);
    const res = Backup.validate(obj);
    assert.strictEqual(res.ok, false, JSON.stringify(patch));
  });
  // 加入年月（YYYY-MM）と空の購入日は読み込める
  ['2026-04', ''].forEach((pd) => {
    const obj = exported();
    obj.contracts[0].purchase_date = pd;
    assert.ok(Backup.validate(obj).ok, pd);
  });
  // ID の重複
  const dupR = exported();
  dupR.reminders[1].reminder_id = 'r-1';
  assert.strictEqual(Backup.validate(dupR).ok, false);
  const dupC = exported();
  dupC.contracts.push(Object.assign({}, dupC.contracts[0]));
  assert.strictEqual(Backup.validate(dupC).ok, false);
  // 件数の上限（期限100件）
  const many = exported();
  many.reminders = Array.from({ length: 101 }, (_, i) => rem({ reminder_id: 'r' + i }));
  assert.strictEqual(Backup.validate(many).ok, false);
  many.reminders.pop();
  assert.ok(Backup.validate(many).ok);
});

test('backup: カレンダーで確認した印は、ある期限の {8桁の目印, 日付}（以前の文字列の形も読める）だけ', () => {
  const obj = exported({ calendar_added: { 'r-1': 'abcdef01', 'r-3': { sig: '0123abcd', date: '2027-01-10' }, 'r-9': 'deadbeef' } });
  const res = Backup.validate(obj);
  assert.ok(res.ok, res.error);
  assert.deepStrictEqual(res.data.calendar_added, { 'r-1': { sig: 'abcdef01', date: '' }, 'r-3': { sig: '0123abcd', date: '2027-01-10' } });
  assert.strictEqual(Backup.validate(exported({ calendar_added: { 'r-1': 'XYZ' } })).ok, false);
  assert.strictEqual(Backup.validate(exported({ calendar_added: { 'r-1': 1 } })).ok, false);
  assert.strictEqual(Backup.validate(exported({ calendar_added: { 'r-1': { sig: 'XYZ', date: '2027-01-10' } } })).ok, false);
  assert.strictEqual(Backup.validate(exported({ calendar_added: { 'r-1': { sig: 'abcdef01', date: '2027-02-30' } } })).ok, false);
  assert.strictEqual(Backup.validate(exported({ calendar_added: { 'r-1': { sig: 'abcdef01', date: 20270110 } } })).ok, false);
  assert.strictEqual(Backup.validate(exported({ calendar_added: { 'r-1': ['abcdef01'] } })).ok, false);
  // 知らない項目は捨てる
  const extra = Backup.validate(exported({ calendar_added: { 'r-1': { sig: 'abcdef01', date: '', html: '<b>' } } }));
  assert.deepStrictEqual(extra.data.calendar_added, { 'r-1': { sig: 'abcdef01', date: '' } });
  // 印がなくても読み込める
  const none = exported();
  delete none.calendar_added;
  assert.deepStrictEqual(Backup.validate(none).data.calendar_added, {});
});

test('backup: "toString" や "constructor" などの名前でも正しく確かめる（ふつうの {} の落とし穴）', () => {
  // 契約が1つもないのに contract_id が "toString" の期限 → 契約が見つからないので拒否
  for (const name of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
    const obj = exported();
    obj.contracts = [];
    obj.reminders = [rem({ reminder_id: 'r-1', contract_id: name })];
    const res = Backup.validate(JSON.parse(JSON.stringify(obj)));
    assert.strictEqual(res.ok, false, name);
  }
  // "constructor" という ID の契約は、重複していなければ受け付ける
  const c = exported();
  c.contracts[0].contract_id = 'constructor';
  c.reminders[0].contract_id = 'constructor';
  const cres = Backup.validate(c);
  assert.ok(cres.ok, cres.error);
  // "toString" という ID の期限も、重複していなければ受け付ける。本当に重複したら拒否
  const t = exported();
  t.reminders[0].reminder_id = 'toString';
  t.reminders[1].reminder_id = 'valueOf';
  assert.ok(Backup.validate(t).ok);
  t.reminders[1].reminder_id = 'toString';
  assert.strictEqual(Backup.validate(t).ok, false);
  // ない期限の印（valueOf など）は残さない。ある期限の印だけ残す
  const a = exported({ calendar_added: { valueOf: 'abcdef12', toString: 'abcdef12', 'r-1': 'abcdef01' } });
  assert.deepStrictEqual(Backup.validate(a).data.calendar_added, { 'r-1': { sig: 'abcdef01', date: '' } });
  const b = exported({ calendar_added: { toString: 'abcdef12' } });
  b.reminders[0].reminder_id = 'toString';
  const bres = Backup.validate(b);
  assert.deepStrictEqual(bres.data.calendar_added, { toString: { sig: 'abcdef12', date: '' } });
  assert.strictEqual(Object.getPrototypeOf(bres.data.calendar_added), Object.prototype);
  // 書き出し側も、ない期限の印（toString など）を入れない
  const built = Backup.build(sampleState(), { toString: 'abcdef12', constructor: 'abcdef12' }, '2026-12-16T00:00:00Z');
  assert.deepStrictEqual(built.calendar_added, {});
});

test('backup: 空の登録も書き出し・読み込みできる', () => {
  const obj = Backup.build({ contracts: [], reminders: [] }, {}, '2026-12-16T00:00:00Z');
  const res = Backup.parse(JSON.stringify(obj));
  assert.ok(res.ok, res.error);
  assert.deepStrictEqual(res.data.reminders, []);
});

// ---------- 画面（カレンダー版では LINE の案内を出さない） ----------

// data-only="line" の要素（入れ子を含めて閉じタグまで）を取り除く
function removeLineOnly(html) {
  const open = /<([a-z0-9]+)\b[^>]*\bdata-only="line"[^>]*>/i;
  let m;
  while ((m = open.exec(html))) {
    const tag = m[1].toLowerCase();
    const re = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'gi');
    re.lastIndex = m.index + m[0].length;
    let depth = 1;
    let end = -1;
    let t;
    while ((t = re.exec(html))) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) { end = t.index + t[0].length; break; }
    }
    assert.ok(end > 0, '閉じタグがない：' + m[0]);
    html = html.slice(0, m.index) + html.slice(end);
  }
  return html;
}

test('画面：config.js はカレンダー版が標準。index.html の LINE の文は data-only="line" の中だけ', () => {
  const cfgText = fs.readFileSync(path.join(root, 'liff', 'config.js'), 'utf8');
  assert.match(cfgText, /NOTIFY_MODE:\s*"calendar"/);
  assert.match(cfgText, /LIFF_ID:\s*""/);
  const html = fs.readFileSync(path.join(root, 'liff', 'index.html'), 'utf8');
  // LINE 専用の画面（起動画面・友だち追加）は、スクリプトが LINE 版のときだけ出す。それ以外で LINE と書いている要素は data-only="line" にする
  const body = removeLineOnly(html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<section id="launcher"[\s\S]*?<\/section>/, '')
    .replace(/<section id="friend-gate"[\s\S]*?<\/section>/, ''));
  const offenders = [];
  body.split('\n').forEach((line, i) => {
    if (/LINE|ＬＩＮＥ|友だち|LIFF/.test(line)) offenders.push((i + 1) + ': ' + line.trim());
  });
  assert.deepStrictEqual(offenders, []);
  assert.ok(!/デモ/.test(body), 'カレンダー版で見える場所に「デモ」がない');
  assert.ok(html.includes('<script src="ics.js"></script>') && html.includes('<script src="backup.js"></script>'));
});

test('規約・ポリシー：カレンダー版の内容（LINE・サーバー保存なし、localStorage、Cloudflare、Google カレンダー）', () => {
  const terms = fs.readFileSync(path.join(root, 'liff', 'terms.html'), 'utf8');
  const privacy = fs.readFileSync(path.join(root, 'liff', 'privacy.html'), 'utf8');
  [terms, privacy].forEach((t) => {
    assert.ok(!/LINE|userId|Apps Script|スプレッドシート/.test(t), 'LINE やサーバー保存の記述が残っている');
    ['（運営者名）', '（お問い合わせ先）'].forEach((ph) => assert.ok(!t.includes(ph), '空欄が残っている: ' + ph));
    ['（制定日）', '（改定日）'].forEach((ph) => assert.ok(!t.includes(ph), '空欄が残っている: ' + ph));
    assert.ok(t.includes('運営者：スマホ期限リマインダー運営'), '運営者名');
    assert.ok(t.includes('https://docs.google.com/forms/d/e/1FAIpQLSeKzb5p-Rt9cOV_ktFVeg1WvxNTgZhkQNgL3kvsj9n5NoVd9A/viewform'), '問い合わせフォーム');
  });
  ['localStorage', 'Cloudflare', 'Google カレンダー', 'アクセス解析'].forEach((w) => assert.ok(privacy.includes(w), w));
  const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
  const m = app.match(/var CONSENT_VERSION = '(\d{4}-\d{2}-\d{2})'/);
  assert.ok(m && m[1] > '2026-12-09', '同意の版を上げる');
});

// ---------- 画面：カレンダーに入ったかの確認・古い予定の案内（レビュー M1〜M5・S1〜S9） ----------
// この環境にはブラウザがないため、画面の流れは app.js / index.html の中身で確かめる。

const appJs = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'liff', 'index.html'), 'utf8');

// app.js の中の function name(...) { ... } の本文（波かっこの対応で切り出す）
function fnBody(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' がない');
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('閉じかっこがない：' + name);
}

test('画面 M1：押しただけでは「確認済み」にしない。「はい」と答えたときだけ印を付ける', () => {
  assert.ok(!/markCalendarAdded/.test(appJs), '押した時点で印を付ける関数が残っている');
  // 印を付ける呼び出しは1か所だけで、それは確認の質問への答え
  const calls = appJs.match(/CalAdded\.mark\(/g) || [];
  assert.strictEqual(calls.length, 1, 'CalAdded.mark の呼び出しは1か所');
  assert.ok(fnBody(appJs, 'answerCalendarConfirm').includes('CalAdded.mark('));
  // ダウンロード・コピー・Google リンクは確認の質問を出すだけ
  assert.ok(fnBody(appJs, 'downloadIcs').includes('askCalendarConfirm('));
  assert.ok(!fnBody(appJs, 'downloadIcs').includes('CalAdded.mark'));
  assert.ok(fnBody(appJs, 'setupIcsDialog').includes('askCalendarConfirm(dialogItems'));
  assert.ok(fnBody(appJs, 'showIcsText').includes("askCalendarConfirm([r], 'google')"));
  // 質問・はい／まだ・Google の注意
  const fill = fnBody(appJs, 'fillCalendarConfirm');
  assert.ok(fill.includes('カレンダーに入りましたか？'));
  assert.ok(fill.includes('通知が付いているか確かめてください'));
  assert.ok(fill.includes('「はい」を押すまで「カレンダー未追加」のままです。'));
  assert.ok(fill.includes("'はい'") && fill.includes("'まだ'"));
  assert.ok(fill.includes('このアプリの通知は付きません'));
  assert.ok(indexHtml.includes('id="cal-confirm"') && indexHtml.includes('id="ics-confirm"'));
  // バッジ名と、ダウンロードの成功を断定しない文
  assert.ok(appJs.includes("'カレンダーで確認済み'") && !appJs.includes('カレンダー追加済み'));
  assert.ok(appJs.includes('ダウンロードを始めました。カレンダーに入ったか確かめてください。'));
  assert.ok(!appJs.includes('ダウンロードしました。開いたカレンダーの画面で'));
});

test('画面 M2：変更・削除した期限の古い予定を、日付つきで消すよう案内する', () => {
  assert.ok(fnBody(appJs, 'staleText').includes('古い日付で通知が鳴ります'));
  assert.ok(indexHtml.includes('id="stale-banner"') && indexHtml.includes('id="stale-done"'));
  // 印には日付も残す。上書き・削除のときは古い予定として残す
  const block = appJs.slice(appJs.indexOf('var CalAdded = {'), appJs.indexOf('function upcomingReminders'));
  assert.ok(block.includes('{ sig: Ics.signature(r), date: r.due_date }'));
  assert.ok(block.includes('Stale.add(stale)'));
  assert.ok(fnBody(appJs, 'deleteReminder').includes('CalAdded.removed('));
  assert.ok(fnBody(appJs, 'deleteContract').includes('CalAdded.removed('));
  // あと1ステップにも赤字で出す
  assert.ok(fnBody(appJs, 'renderCalendarSteps').includes('stale-line'));
});

test('画面 M4/M5：通知の表示はファイルと同じ関数から作る。Android・Google カレンダーで言い切らない', () => {
  assert.ok(!/Ics\.alarmOffsets\(/.test(appJs), '画面が alarmOffsets（過去の分を除く前）を表示している');
  assert.ok(fnBody(appJs, 'alarmDescription').includes('Ics.alarmDays('));
  assert.ok(fnBody(appJs, 'alarmDescription').includes('今日の9時を過ぎている場合'));
  assert.ok(!indexHtml.includes('Android ではカレンダーのアプリを選ぶと取り込めます'));
  assert.ok(indexHtml.includes('通知が付いているか確かめてください'));
  assert.ok(fnBody(appJs, 'renderCalendarSteps').includes('通知が付いているか確かめてください'));
  // Android は開けない・通知が入らないことがある（「くわしく」の中）。Google のリンクは通知が付かない
  assert.ok(indexHtml.includes('Android は、カレンダーのアプリによって開けなかったり、通知が入らなかったりします。'));
  assert.ok(indexHtml.includes('この方法では、このアプリの通知は付きません。'));
  const terms = fs.readFileSync(path.join(root, 'liff', 'terms.html'), 'utf8');
  assert.ok(terms.includes('.ics ファイルに入れた通知が取り込まれず、カレンダー側の初期設定の通知になることがあります'));
  const setup = fs.readFileSync(path.join(root, 'docs', 'SETUP.md'), 'utf8');
  assert.ok(/必須（Android）/.test(setup) && /Google カレンダーのアプリだけの端末/.test(setup));
});

test('画面 S1〜S9：重複・読み込み・削除の文・保存の失敗・参照元・データの消去', () => {
  // S1：まとめて追加は未確認の分だけ。全部入れ直すときは確認する
  assert.ok(appJs.includes('var items = unaddedReminders();'));
  assert.ok(appJs.includes('すでにカレンダーにある予定は、もう1件増えることがあります。続けますか？'));
  assert.ok(appJs.includes('カレンダーに予定がない期限だけ、一覧の「カレンダーに追加」で追加してください'));
  // S2：読み込みのとき、前の端末の印を引き継ぐか聞く
  const imp = fnBody(appJs, 'importBackupText');
  assert.ok(imp.includes('この端末のカレンダーに、前の予定（通知つき）がすでに入っていますか？'));
  assert.ok(imp.includes('CalAdded.save(keepMarks ?'));
  // S3：削除の確認文
  assert.ok(appJs.includes('（カレンダーに追加した予定は消えません。カレンダーのアプリで消してください）'));
  assert.ok(fnBody(appJs, 'deleteReminder').includes('CALENDAR_DELETE_NOTE') && fnBody(appJs, 'deleteContract').includes('CALENDAR_DELETE_NOTE'));
  // S5：保存の失敗を知らせる
  const apiBody = fnBody(appJs, 'api');
  assert.ok(apiBody.includes('.catch(') && apiBody.includes("error: 'STORAGE'"));
  assert.ok(fnBody(appJs, 'saveJson').includes('STORAGE_ERROR_TEXT'));
  // S6：データを消さないよう頼む・設定に注意
  assert.ok(fnBody(appJs, 'requestPersistentStorage').includes('navigator.storage.persist()'));
  assert.ok(indexHtml.includes('Safari では、しばらく開かないとデータが消えることがあります'));
  // S7：Google に参照元を送らない
  assert.ok(fnBody(appJs, 'openExternal').includes("'noopener,noreferrer'"));
  assert.ok(fnBody(appJs, 'showIcsText').includes("referrerpolicy: 'no-referrer'"));
  // S9：ダウンロードの URL を早く消さない。ホーム画面起動では「まとめて追加」
  assert.ok(fnBody(appJs, 'saveFile').includes('60000'));
  assert.ok(fnBody(appJs, 'showIcsText').includes("'まとめて追加'"));
});

test('画面：利用者の入力を innerHTML などに入れない（liff/ の JS に HTML を直接書き込む処理がない）', () => {
  ['app.js', 'ics.js', 'backup.js', 'calc.js'].forEach((f) => {
    const src = fs.readFileSync(path.join(root, 'liff', f), 'utf8');
    assert.ok(!/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/.test(src), f);
  });
});
