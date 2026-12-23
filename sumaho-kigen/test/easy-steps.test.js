'use strict';
// かんたん登録（#wizard：会社 → 買った月 → この時期にお知らせします → カレンダーに追加しますか → 登録できました）と、
// 会社ごとの色（html[data-carrier]）を、ファイルの中身を読んで確かめる。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'liff', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'liff', 'style.css'), 'utf8');
const plans = JSON.parse(fs.readFileSync(path.join(root, 'data', 'plans.json'), 'utf8'));
const Calc = require(path.join(root, 'liff', 'calc.js'));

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
// かんたん登録の処理（app.js の「かんたん登録（#wizard）」から割高診断の前まで）
const wizardBlock = app.slice(app.indexOf('かんたん登録（#wizard）'), app.indexOf('割高診断（入力はサーバーに送らない'));
const dialogHtml = html.slice(html.indexOf('<dialog id="wizard"'), html.indexOf('</dialog>', html.indexOf('<dialog id="wizard"')));

// --- 色の計算（WCAG 2.x） ---
function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function hsl(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60; if (h < 0) h += 360;
  return { h, s, l };
}
function varOf(block, name) {
  const m = block.match(new RegExp(name + ':\\s*(#[0-9a-f]{6})\\s*;', 'i'));
  return m ? m[1].toLowerCase() : null;
}
function carrierBlock(code) {
  const m = css.match(new RegExp('(?:html)?\\[data-carrier="' + code + '"\\]\\s*\\{([^}]*)\\}'));
  return m ? m[1] : null;
}
const rootBlock = css.match(/:root\s*\{([^}]*)\}/)[1];
const TEXT = varOf(rootBlock, '--text');
const carrierCodes = plans.carriers.map((c) => c.code);

test('かんたん登録の画面：#wizard、6つの画面、一覧の #wizard-open がある', () => {
  assert.match(html, /<dialog id="wizard" class="wizard"/);
  ['carrier', 'program', 'date', 'preview', 'calendar', 'done'].forEach((s) => {
    assert.match(dialogHtml, new RegExp('<section class="wizard-step" data-step="' + s + '"'), s + ' の画面がない');
  });
  assert.strictEqual((dialogHtml.match(/class="wizard-step"/g) || []).length, 6);
  assert.match(html, /<button type="button" id="wizard-open"[^>]*>期限を登録する（かんたん）</);
  assert.match(html, /id="wizard-progress-text">1\/5</);
});

test('画面の文：「この時期にお知らせします」「カレンダーに追加しますか」「登録できました」', () => {
  assert.match(dialogHtml, /data-step="preview"[\s\S]*?この時期にお知らせします/);
  assert.match(dialogHtml, /data-step="calendar"[\s\S]*?カレンダーに追加しますか/);
  assert.match(dialogHtml, /data-step="done"[\s\S]*?登録できました/);
  // 文にむずかしい言葉を入れない
  assert.doesNotMatch(dialogHtml, /\.ics|LINE|ICS/);
});

test('1画面に主ボタンは1つ', () => {
  dialogHtml.split('<section class="wizard-step"').slice(1).forEach((sec) => {
    const step = sec.match(/data-step="(\w+)"/)[1];
    assert.strictEqual((sec.match(/class="wizard-primary"/g) || []).length, 1, step + ' の主ボタンが1つでない');
  });
});

test('plans.json の6社すべてに会社の色があり、4つの変数がそろっている', () => {
  assert.strictEqual(carrierCodes.length, 6);
  carrierCodes.forEach((code) => {
    const b = carrierBlock(code);
    assert.ok(b, code + ' の [data-carrier] の色がない');
    ['--carrier', '--carrier-on', '--carrier-ink', '--carrier-soft'].forEach((v) => assert.ok(varOf(b, v), code + ' の ' + v + ' がない'));
  });
  // data-carrier がないときは今の緑
  assert.strictEqual(varOf(rootBlock, '--carrier'), varOf(rootBlock, '--primary'));
});

test('作者の指定：ドコモは赤、au はオレンジ、ソフトバンクはグレー', () => {
  const d = hsl(varOf(carrierBlock('docomo'), '--carrier'));
  assert.ok((d.h >= 340 || d.h <= 10) && d.s >= 0.6, 'ドコモが赤でない ' + JSON.stringify(d));
  const a = hsl(varOf(carrierBlock('au'), '--carrier'));
  assert.ok(a.h >= 15 && a.h <= 40 && a.s >= 0.6, 'au がオレンジでない ' + JSON.stringify(a));
  const s = hsl(varOf(carrierBlock('softbank'), '--carrier'));
  assert.ok(s.s <= 0.15, 'ソフトバンクがグレーでない ' + JSON.stringify(s));
  // 6社の色は互いに見分けられる（色相か明るさが違う）
  const all = carrierCodes.map((c) => ({ c, v: hsl(varOf(carrierBlock(c), '--carrier')) }));
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const x = all[i].v, y = all[j].v;
      const dh = Math.min(Math.abs(x.h - y.h), 360 - Math.abs(x.h - y.h));
      assert.ok(dh >= 12 || Math.abs(x.l - y.l) >= 0.12 || Math.abs(x.s - y.s) >= 0.4, all[i].c + ' と ' + all[j].c + ' が似すぎ');
    }
  }
});

test('6社すべて（と緑）で、文字と地の色の比が 4.5:1 以上', () => {
  [['(なし)', rootBlock]].concat(carrierCodes.map((c) => [c, carrierBlock(c)])).forEach(([code, b]) => {
    const c = varOf(b, '--carrier'), on = varOf(b, '--carrier-on'), ink = varOf(b, '--carrier-ink'), soft = varOf(b, '--carrier-soft');
    [['--carrier-on / --carrier', on, c], ['--carrier-ink / 白', ink, '#ffffff'],
      ['--text / --carrier-soft', TEXT, soft], ['--carrier-ink / --carrier-soft', ink, soft]].forEach(([name, fg, bg]) => {
      const r = ratio(fg, bg);
      assert.ok(r >= 4.5, code + ' の ' + name + ' が ' + r.toFixed(2) + ':1');
    });
  });
});

test('会社の色の上の文字は var(--carrier-on)。白文字を直書きするのは濃い色（--carrier-ink）の上だけ', () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  rules.filter((r) => /background(-color)?:\s*var\(--carrier\)\s*[;}]?/.test(r.body + ';') && /(^|;)\s*color:/.test(r.body))
    .forEach((r) => assert.match(r.body, /(^|;)\s*color:\s*var\(--carrier-on\)/, r.sel + ' の文字が --carrier-on でない'));
  rules.filter((r) => /wizard|carrier/.test(r.sel) && /(^|;)\s*color:\s*(#fff\b|#ffffff|white)/i.test(r.body))
    .forEach((r) => assert.match(r.body, /background(-color)?:\s*var\(--carrier-ink\)/, r.sel + ' の白文字の地が --carrier-ink でない'));
});

test('app.js が付けるクラス名・属性に、style.css の見た目がある', () => {
  ['wizard-choice', 'wizard-carrier', 'wizard-choice-unknown', 'wizard-choice-main', 'wizard-choice-sub',
    'wizard-date', 'wizard-date-note', 'wizard-date-alarm', 'wizard-date-past', 'wizard-found',
    'badge-carrier', 'carrier-tag', 'wizard-user-note'].forEach((cls) => {
    assert.ok(wizardBlock.includes("'" + cls) || wizardBlock.includes(' ' + cls) || html.includes(cls) || app.includes("'badge " + cls), cls + ' を使っていない');
    assert.match(css, new RegExp('\\.' + cls + '[\\s,{:.\\[]'), cls + ' の見た目がない');
  });
  // 会社のボタンは data-carrier を付けて、その会社の色で描く。選んだ印は aria-pressed（CSS も aria-pressed で塗る）
  assert.match(wizardBlock, /className: 'wizard-choice wizard-carrier', 'data-carrier': c\.code/);
  assert.match(wizardBlock, /setAttribute\('aria-pressed'/);
  assert.match(css, /\.wizard-choice\[aria-pressed="true"\][^{]*\{[^}]*background:\s*var\(--carrier\);\s*color:\s*var\(--carrier-on\)/);
  assert.match(css, /\.wizard-choice\[aria-pressed="true"\]::after[^{]*\{[^}]*content:\s*"✓"/, '選んだ印が色だけ');
  // 一覧のカードに会社の色と会社名
  assert.match(extractFn('renderList'), /'data-carrier': pv\.program \? pv\.program\.carrier : null/);
  assert.match(extractFn('renderList'), /className: 'badge badge-carrier' \}, pv\.program\.carrier_name/);
});

test('選んだボタンをもう一度さわっても（スマホはタップのあと hover が残る）、薄い地に白文字にならない', () => {
  assert.doesNotMatch(css, /\.wizard-carrier:hover\s*\{/);
  assert.doesNotMatch(css, /\.wizard-choice:hover\s*\{/);
  [...css.matchAll(/([^{}]*\.wizard-(?:choice|carrier)[^{}]*:hover[^{}]*)\{([^}]*)\}/g)].forEach((m) => {
    if (/background/.test(m[2])) assert.match(m[1], /:not\(\[aria-pressed="true"\]\)/, m[1].trim() + ' が選んだボタンにも効く');
  });
  // 押せない月は、色だけでなく線でも分かる
  assert.match(css, /\.wizard-choice:disabled\s*\{[^}]*dotted[^}]*line-through/);
});

test('かんたん登録は afterAdded（cal-offer を開く呼び方）を呼ばない。保存は api(\'addContract\')', () => {
  assert.doesNotMatch(wizardBlock, /afterAdded\(/);
  assert.doesNotMatch(wizardBlock, /popup:\s*true/);
  assert.doesNotMatch(wizardBlock, /openCalOffer\(/);
  assert.match(extractFn('wizSave'), /api\('addContract', r\.payload\)/);
  // 「はい、追加する」：今の cal-offer-add と同じく、ファイルを出す前に nextStepTapped を立てる
  const add = wizardBlock.slice(wizardBlock.indexOf("$('wizard-cal-add')"), wizardBlock.indexOf("$('wizard-cal-later')"));
  assert.ok(add.indexOf('nextStepTapped = true') >= 0 && add.indexOf('nextStepTapped = true') < add.indexOf('downloadIcs('));
  // 登録したあとは「もどる」を出さない（二重登録を防ぐ）
  assert.match(extractFn('wizUpdateBar'), /step === 'calendar' \|\| step === 'done'/);
});

test('閉じるとき（とじる・一覧を見る・Esc・くわしく入力へ）に data-carrier を外す', () => {
  assert.match(extractFn('wizOnClose'), /^function wizOnClose\(\) \{\s*document\.documentElement\.removeAttribute\('data-carrier'\)/);
  assert.match(extractFn('setupWizard'), /dlg\.addEventListener\('close', wizOnClose\)/);
  assert.match(extractFn('openWizard'), /removeAttribute\('data-carrier'\)/);
  assert.match(extractFn('wizDetailed'), /closeWizard\(\)/);
  assert.match(extractFn('wizPickCarrier'), /document\.documentElement\.dataset\.carrier = code/);
});

test('年月から期限を出す計算は、追加タブと同じ calc.js の関数を使い、自分で月を数えない', () => {
  const resolve = extractFn('wizResolve');
  ['Calc.findVersionCandidates', 'Calc.buildProgramReminders', 'Calc.buildConfirmedReminders', 'Calc.pickVersion'].forEach((f) => {
    assert.ok(resolve.includes(f + '('), 'かんたん登録が ' + f + ' を使っていない');
  });
  const addForms = extractFn('setupAddForms');
  ['Calc.findVersionCandidates', 'Calc.buildProgramReminders', 'Calc.buildConfirmedReminders', 'Calc.pickVersion'].forEach((f) => {
    assert.ok(addForms.includes(f + '('), '追加タブが ' + f + ' を使っていない');
  });
  assert.doesNotMatch(wizardBlock, /new Date\(|setMonth|getMonth|addMonths/);
});

test('日がわからず「月の1日として登録」しても、その月のどの日で登録したときと期限が同じ', () => {
  let checked = 0;
  plans.programs.filter((p) => !Calc.isManualOnly(p) && Calc.programInputBase(p) === 'purchase_date').forEach((p) => {
    for (let y = 2021; y <= 2026; y++) {
      for (let m = 1; m <= 12; m++) {
        const ym = y + '-' + String(m).padStart(2, '0');
        const first = ym + '-01', last = Calc.lastDayOfMonth(ym);
        const c = Calc.findVersionCandidates(p, ym);
        // かんたん登録が1日として登録するのは、月がまるごと1つの条件に入るときだけ（wizResolve と同じ条件）
        if (c.length !== 1 || c[0].effective_from > first || (c[0].effective_to && c[0].effective_to < last)) continue;
        const key = (d) => JSON.stringify(Calc.buildProgramReminders(p, d, null).map((r) => [r.type, r.label, r.due_date]));
        [ym + '-15', last].forEach((d) => { assert.strictEqual(key(d), key(first), p.code + ' ' + d); checked++; });
      }
    }
  });
  assert.ok(checked > 100);
  // 一覧では、1日が仮の日だと分かるように出す
  assert.match(extractFn('contractDetail'), /DayUnknown\.has\(c\)[\s\S]*?日はわからないので1日として登録/);
  assert.match(extractFn('wizSave'), /r\.dayUnknown && !res\.data\.merged && res\.data\.contract\) DayUnknown\.mark/);
});

test('進み具合：プログラムの画面がある会社（5画面）とない会社（4画面）で数え方が食い違わない', () => {
  const make = new Function('Calc', 'plans', 'calendarMode', 'wz',
    'function programs() { return plans.programs; }\n' +
    extractFn('wizCarrierPrograms') + '\n' + extractFn('wizNeedsProgramStep') + '\n' + extractFn('wizPath') +
    '\nreturn wizPath();');
  const multi = carrierCodes.filter((c) => plans.programs.filter((p) => p.carrier === c).length > 1);
  assert.deepStrictEqual(make(Calc, plans, true, { carrier: '' }), ['carrier', 'program', 'date', 'preview', 'calendar', 'done']);
  carrierCodes.forEach((c) => {
    [true, false].forEach((cal) => {
      const p = make(Calc, plans, cal, { carrier: c });
      assert.strictEqual(p[0], 'carrier');
      assert.strictEqual(p[p.length - 1], 'done');
      assert.strictEqual(p.includes('program'), multi.includes(c), c + ' のプログラムの画面');
      assert.strictEqual(p.includes('calendar'), cal);
      assert.strictEqual(p.length - 1, 3 + (multi.includes(c) ? 1 : 0) + (cal ? 1 : 0), c + ' の画面の数');
    });
  });
  // 数は「いまの画面の番号／通る画面の数」。「登録できました」では出さない
  const bar = extractFn('wizUpdateBar');
  assert.match(bar, /var count = path\.length - 1;/);
  assert.match(bar, /\(i \+ 1\) \+ '\/' \+ count/);
  assert.match(bar, /step !== 'done'/);
});

test('楽天は「受け取った月」で聞く。「わからない」ボタンは何がわからないのかを書く。注意（user_note）も出す', () => {
  const r = plans.programs.find((p) => p.carrier === 'rakuten');
  assert.match(r.versions[0].user_note, /受け取った/);
  const date = extractFn('wizRenderDate');
  assert.match(date, /carrier === 'rakuten'[\s\S]*?スマホを受け取った月はいつですか？/);
  assert.match(date, /'入った月がわからない'/);
  assert.match(date, /'受付開始日がわからない'/);
  assert.match(extractFn('wizBoughtWord'), /'rakuten' \? '受け取った' : '買った'/);
  assert.match(dialogHtml, /id="wizard-user-note"/);
  assert.match(extractFn('wizRenderPreview'), /r\.version\.user_note/);
});
