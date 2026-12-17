'use strict';
// 登録した直後に「カレンダーに追加して、通知を受け取りますか？」の画面（ポップアップ）が出ること
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'liff', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');

test('ポップアップの画面と2つのボタンがある', () => {
  assert.match(html, /<dialog id="cal-offer-dialog"[^>]*aria-labelledby="cal-offer-title"/);
  assert.match(html, /id="cal-offer-title">カレンダーに追加して、通知を受け取りますか？</);
  assert.match(html, /id="cal-offer-add"[^>]*>カレンダーに追加する</);
  assert.match(html, /id="cal-offer-later"[^>]*>あとで</);
  assert.doesNotMatch(html.slice(html.indexOf('cal-offer-dialog'), html.indexOf('id="ics-dialog"')), /LINE|友だち/);
});

test('登録・申込日の反映のあとに、ポップアップで案内する', () => {
  const calls = app.match(/\{ popup: true \}/g) || [];
  assert.ok(calls.length >= 3);
  assert.match(app, /function afterAdded\(ids\) \{[\s\S]*?showNextStep\(ids \|\| \[\], \{ popup: true \}\)/);
  assert.match(app, /setupCalOffer\(\);/);
});

test('「カレンダーに追加する」は、先にポップアップを閉じてから追加の画面を開く', () => {
  const body = app.slice(app.indexOf("$('cal-offer-add').addEventListener"), app.indexOf("$('cal-offer-later').addEventListener"));
  assert.ok(body.indexOf('closeCalOffer()') >= 0 && body.indexOf('closeCalOffer()') < body.indexOf('downloadIcs('));
  assert.match(body, /nextStepTapped = true/);
});
