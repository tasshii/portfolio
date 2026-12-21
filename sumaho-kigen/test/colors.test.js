'use strict';
// 配色：一覧のカードを期限までの日数で色分けすること、:root に色の変数があること
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'liff', 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'liff', 'index.html'), 'utf8');

function extractFn(name) {
  const start = app.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' がない');
  let i = app.indexOf('{', start), depth = 0;
  for (; i < app.length; i++) {
    if (app[i] === '{') depth++;
    else if (app[i] === '}' && --depth === 0) break;
  }
  return app.slice(start, i + 1);
}

// remainText と urgencyClass を取り出して、日数だけを返す Calc で動かす
const make = new Function('Calc',
  extractFn('remainText') + '\n' + extractFn('urgencyClass') +
  '\nreturn function (days, type) { return urgencyClass(remainText(days, 0, type)); };');
const urgencyFor = make({ daysBetween: (today, due) => due });

test('期限までの日数で色のクラスが決まる（0〜7日 赤、8〜30日 オレンジ、31日以上 緑、期限切れ 灰）', () => {
  assert.strictEqual(urgencyFor(0), 'is-urgent');
  assert.strictEqual(urgencyFor(0, 'return_milestone'), 'is-urgent');
  assert.strictEqual(urgencyFor(1), 'is-urgent');
  assert.strictEqual(urgencyFor(7), 'is-urgent');
  assert.strictEqual(urgencyFor(8), 'is-soon');
  assert.strictEqual(urgencyFor(30), 'is-soon');
  assert.strictEqual(urgencyFor(31), 'is-ok');
  assert.strictEqual(urgencyFor(400), 'is-ok');
  assert.strictEqual(urgencyFor(-1), 'is-expired');
});

test('一覧のカードに色のクラスを付け、日付と「あとN日」の文字は残す', () => {
  const body = extractFn('renderList');
  assert.match(body, /className: 'reminder-card ' \+ urgencyClass\(remain\)/);
  assert.match(body, /el\('span', \{\}, jpDate\(r\.due_date\)\)/);
  assert.match(body, /el\('span', \{ className: 'remain ' \+ remain\.cls \}, remain\.text\)/);
  assert.match(body, /'期限切れ'/);
});

test(':root に期限の色の変数があり、カードの色分けに使っている', () => {
  const rootBlock = css.match(/:root\s*\{([^}]*)\}/)[1];
  ['--urgent', '--urgent-soft', '--urgent-text', '--soon', '--soon-soft', '--soon-text',
    '--ok', '--ok-soft', '--ok-text', '--expired'].forEach((v) => {
    assert.match(rootBlock, new RegExp(v + ':\\s*#[0-9a-f]{6};'), v + ' がない');
  });
  assert.match(rootBlock, /color-scheme:\s*light/);
  assert.match(css, /\.reminder-card\.is-urgent\s*\{[^}]*var\(--urgent\)/);
  assert.match(css, /\.reminder-card\.is-soon\s*\{[^}]*var\(--soon\)/);
  assert.match(css, /\.reminder-card\.is-ok\s*\{[^}]*var\(--ok\)/);
  assert.match(css, /\.reminder-card\.is-expired\s*\{[^}]*var\(--expired\)/);
});

test('タブの絵は読み上げない', () => {
  const svgs = html.match(/<svg class="tab-icon"[^>]*>/g) || [];
  assert.strictEqual(svgs.length, 4);
  svgs.forEach((s) => assert.match(s, /aria-hidden="true"/));
});

test('返却できる時期の始まりは、期限ではないので青。過ぎても「期限切れ」にしない', () => {
  assert.strictEqual(urgencyFor(3, 'return_start'), 'is-start');
  assert.strictEqual(urgencyFor(0, 'return_start'), 'is-start');
  assert.strictEqual(urgencyFor(-5, 'return_start'), 'is-start');
  const remainFor = new Function('Calc', extractFn('remainText') + '\nreturn remainText;')({ daysBetween: (t, d) => d });
  assert.strictEqual(remainFor(-5, 0, 'return_start').past, undefined);
  assert.strictEqual(remainFor(-5, 0, 'return_start').text, '返却できる時期です');
  assert.strictEqual(remainFor(3, 0, 'return_start').text, 'あと3日で返却できる');
});
