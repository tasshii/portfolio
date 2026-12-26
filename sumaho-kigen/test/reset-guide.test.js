'use strict';
// 返す前の初期化の手順ページ（liff/reset-guide.html）と、返却の予定の説明欄からのリンク
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Ics = require('../liff/ics.js');

const LIFF = path.join(__dirname, '..', 'liff');
const URL_ = 'https://sumaho-kigen.pages.dev/sumaho-kigen/liff/reset-guide.html';
const rem = (type) => ({ reminder_id: 'r1', contract_id: 'c1', type, label: 'テスト', due_date: '2027-01-01', notify_offsets: [7, 0] });

test('返却に関わる予定（return・return_start・return_shipping・return_milestone・return_collection）だけに初期化ページのリンクが入る', () => {
  for (const t of ['return', 'return_start', 'return_shipping', 'return_milestone', 'return_collection']) {
    const ev = Ics.eventFromReminder(rem(t), { resetGuideUrl: URL_ });
    assert.ok(ev.description.includes('返す前の初期化の手順：' + URL_), t);
    assert.ok(Ics.build([ev]).includes('reset-guide.html'), t);
  }
  for (const t of ['option_cancel', 'discount_end', 'custom', 'returnless', '']) {
    const ev = Ics.eventFromReminder(rem(t), { resetGuideUrl: URL_ });
    assert.ok(!ev.description.includes('reset-guide'), t);
  }
});

test('URL を渡さなければリンクは入らない。リンクの有無で予定の目印（UID）は変わらない', () => {
  const a = Ics.eventFromReminder(rem('return'));
  const b = Ics.eventFromReminder(rem('return'), { resetGuideUrl: URL_ });
  assert.ok(!a.description.includes('reset-guide'));
  assert.strictEqual(a.uid, b.uid);
});

test('初期化ページへのリンクは、アプリのほかの画面（HTML・CSS）には置かない', () => {
  for (const f of fs.readdirSync(LIFF)) {
    if (!/\.(html|css)$/.test(f) || f === 'reset-guide.html') continue;
    assert.ok(!fs.readFileSync(path.join(LIFF, f), 'utf8').includes('reset-guide'), f);
  }
  const app = fs.readFileSync(path.join(LIFF, 'app.js'), 'utf8');
  assert.strictEqual((app.match(/'reset-guide\.html'/g) || []).length, 1, 'app.js では説明欄用の URL を作る1か所だけ');
});

test('初期化ページは外部に読み込みをしない・確認5つが済むまで手順を開かない・試作と書いてある', () => {
  const html = fs.readFileSync(path.join(LIFF, 'reset-guide.html'), 'utf8');
  assert.ok(!/<(link|script|img|iframe)[^>]+(href|src)="https?:/i.test(html), '外部の読み込みなし');
  assert.ok(html.includes('noindex'));
  assert.ok(html.includes('試作'));
  assert.ok(html.includes('初期化すると、もとに戻せません'));
  assert.ok(/<button class="btn" id="go" disabled>/.test(html));
  assert.ok(html.includes("['c1','c2','c3','c4','c5']"));
  assert.ok(html.includes("['rest','iphone','android'].forEach(i=>$(i).hidden=true)"));
});
