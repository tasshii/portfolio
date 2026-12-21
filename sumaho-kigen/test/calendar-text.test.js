'use strict';
// カレンダー版の画面：プログラムのコードのような中身（.ics の本文）を見せない・専門用語を出さない
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'liff', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'liff', 'style.css'), 'utf8');

// data-only="line" の要素（入れ子を含めて閉じタグまで）を取り除く
function removeLineOnly(src) {
  const open = /<([a-z0-9]+)\b[^>]*\bdata-only="line"[^>]*>/i;
  let m;
  while ((m = open.exec(src))) {
    const tag = m[1].toLowerCase();
    const re = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'gi');
    re.lastIndex = m.index + m[0].length;
    let depth = 1;
    let end = -1;
    let t;
    while ((t = re.exec(src))) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) { end = t.index + t[0].length; break; }
    }
    assert.ok(end > 0, '閉じタグがない：' + m[0]);
    src = src.slice(0, m.index) + src.slice(end);
  }
  return src;
}

// カレンダー版で利用者に見える（読み上げられる）文字：本文と、aria-label・title・placeholder・alt
function calendarVisibleText(src) {
  const body = removeLineOnly(src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<section id="launcher"[\s\S]*?<\/section>/, '')
    .replace(/<section id="friend-gate"[\s\S]*?<\/section>/, ''));
  const attrs = [];
  body.replace(/\b(?:aria-label|title|placeholder|alt)="([^"]*)"/g, (_, v) => { attrs.push(v); return ''; });
  return body.replace(/<[^>]*>/g, ' ') + '\n' + attrs.join('\n');
}

test('.ics の中身（#ics-text）は画面に出さない。コピーの予備の方法（select）は使えるまま', () => {
  const m = html.match(/<textarea\b[^>]*\bid="ics-text"[^>]*>/);
  assert.ok(m, '#ics-text がない');
  const tag = m[0];
  assert.match(tag, /\bclass="[^"]*\bsr-only\b[^"]*"/);
  assert.match(tag, /\baria-hidden="true"/);
  assert.match(tag, /\btabindex="-1"/);
  assert.match(tag, /\breadonly\b/);
  assert.doesNotMatch(tag, /\bhidden\b(?!=)/, 'hidden 属性だと選択・コピーできない');
  // たたんだ <details> の中に入れると描画されず select() できない
  const before = html.slice(0, html.indexOf(tag));
  const opened = (before.match(/<details\b/g) || []).length;
  const closed = (before.match(/<\/details>/g) || []).length;
  assert.strictEqual(opened, closed, '#ics-text が <details> の中にある');
  // .sr-only は見えなくするだけ（display:none・visibility:hidden にしない）
  const sr = css.match(/\.sr-only\s*\{([^}]*)\}/);
  assert.ok(sr, '.sr-only がない');
  assert.doesNotMatch(sr[1], /display\s*:\s*none|visibility\s*:\s*hidden/);
  assert.match(sr[1], /clip\s*:/);
  // ダイアログの textarea の見た目（幅 100% など）が .sr-only を打ち消さない
  assert.ok(!/\.ics-dialog textarea\s*\{/.test(css), '.ics-dialog textarea が .sr-only の幅・枠を上書きする');
  assert.ok(css.includes('.ics-dialog textarea:not(.sr-only)'));
  // コピーは ta.value を使い、使えないときは ta.select() + execCommand('copy')
  const start = app.indexOf('function copyText(');
  const body = app.slice(start, app.indexOf('\n  }\n', start));
  assert.ok(body.includes('writeText(ta.value)'));
  assert.ok(body.includes('ta.select()') && body.includes("document.execCommand('copy')"));
});

test('コピーの方法は「うまくいかないとき」の中にたたむ', () => {
  const m = html.match(/<details\b[^>]*>\s*<summary>うまくいかないとき<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(m, '「うまくいかないとき」がない');
  assert.ok(m[1].includes('id="ics-copy"'));
  assert.ok(!/<label\b[^>]*for="ics-text"/.test(html), '見せない欄にラベルを付けない');
});

test('カレンダー版で見える文に「.ics」「拡張子」「アラーム」がない', () => {
  const text = calendarVisibleText(html);
  ['.ics', '拡張子', 'アラーム'].forEach((w) => {
    const lines = text.split('\n').filter((l) => l.includes(w)).map((l) => l.trim());
    assert.deepStrictEqual(lines, [], w + ' が見える文に残っている');
  });
  // app.js が画面に出す文字（ファイル名を除く）
  const lits = app.match(/'(?:[^'\\\n]|\\.)*'/g) || [];
  // 例外：「うまくいかないとき」でコピーを選んだ人にだけ出す、保存のしかたの説明（名前の最後を .ics にしないと取り込めない）
  const COPY_DONE = "'コピーしました。メモ帳などに貼り付けて、名前の最後を「.ics」にして保存すると、カレンダーに取り込めます。'";
  const bad = lits.filter((l) => /\.ics|拡張子|アラーム/.test(l) && !/^'(?:sumaho-kigen[\w-]*)?\.ics'$/.test(l) && l !== COPY_DONE);
  assert.deepStrictEqual(bad, []);
});

test('通知の注意は短くしても残す（確かめる・Google は通知なし・「はい」まで未追加・Android）', () => {
  const text = calendarVisibleText(html);
  assert.ok(text.includes('通知が付いているか確かめてください'));
  assert.ok(text.includes('この方法では、このアプリの通知は付きません。'));
  assert.ok(text.includes('Android は、カレンダーのアプリによって開けなかったり、通知が入らなかったりします。'));
  assert.ok(app.includes("'「はい」を押すまで「カレンダー未追加」のままです。'"));
  assert.ok(app.includes("'Google のリンクで入れた予定には、このアプリの通知は付きません。'"));
  // アプリが通知を送る・必ず届く、とは書かない
  assert.ok(!/このアプリ(?:が|から)通知|必ず通知|通知が必ず|確実に通知/.test(text + app));
});
