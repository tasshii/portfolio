'use strict';
// 2026-12-13 に公式ページで確認して plans.json とコードを直した点の回帰テスト。入力はすべて架空の値。
// - 郵送の期限の新しい値 next_month_25（au＋・UQ 通常版：申込の翌月25日まで。発送か到着かは公式に書いていないので言い切らず、早めの発送を案内。店頭は翌月末）
// - au（無印）の25カ月目は「回収の期限」（25カ月目のうちに au が受け取る必要がある）。翌月25日までの郵送は label に付けない
// - ソフトバンク：next_month_end_assessed（申込の翌月末までに回収・査定完了。届くだけでは足りない）
// - 楽天の next_month_15 は「返送」で、必着とは言い切らない。47か月目＝回収で解約できる最終月
// - ソフトバンク：購入日が属する請求月＝1か月目（以前は翌月＝1か月目で1か月遅かった）
// - ソフトバンク（旧）：13か月目（バリュー・早トクオプション付きプレミアム）と25か月目（スタンダード・オプションなしプレミアム）の2つの開始
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const logic = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, 'gas', 'logic.js'), 'utf8'), logic, { filename: 'logic.js' });
const Calc = require(path.join(root, 'liff', 'calc.js'));
const plans = JSON.parse(fs.readFileSync(path.join(root, 'data', 'plans.json'), 'utf8'));
const plain = (v) => JSON.parse(JSON.stringify(v));
const prog = (code) => {
  const p = plans.programs.find((x) => x.code === code);
  assert.ok(p, code + ' が plans.json にない');
  return p;
};
function build(p, base, versionCode) {
  const a = plain(logic.buildProgramReminders(p, base, versionCode));
  const b = plain(Calc.buildProgramReminders(p, base, versionCode));
  assert.deepStrictEqual(b, a, '画面側（calc.js）と裏側（logic.js）の結果が一致すること @' + base);
  return a;
}

// ---------- next_month_25 ----------

test('next_month_25：申込の翌月25日（年またぎ・2月も25日）', () => {
  [['2026-12', '2027-01-25'], ['2027-01', '2027-02-25'], ['2028-01', '2028-02-25'], ['2026-06', '2026-07-25']].forEach(([ym, d]) => {
    assert.strictEqual(logic.shippingArrivalDate(ym, 'next_month_25'), d, ym);
    assert.strictEqual(Calc.shippingArrivalDate(ym, 'next_month_25'), d, ym);
  });
  // 既存の値は変わらない
  assert.strictEqual(logic.shippingArrivalDate('2026-12', 'next_month_end'), '2027-01-31');
  assert.strictEqual(logic.shippingArrivalDate('2026-12', 'next_month_15'), '2027-01-15');
  // next_month_end_assessed は next_month_end と同じ日（翌月末。うるう年の2月も）
  [['2026-12', '2027-01-31'], ['2028-01', '2028-02-29'], ['2027-01', '2027-02-28']].forEach(([ym, d]) => {
    assert.strictEqual(logic.shippingArrivalDate(ym, 'next_month_end_assessed'), d, ym);
    assert.strictEqual(Calc.shippingArrivalDate(ym, 'next_month_end_assessed'), d, ym);
  });
  assert.strictEqual(logic.shippingArrivalDate('2026-12', 'unknown'), null);
  assert.strictEqual(Calc.shippingArrivalDate('2026-12', 'unknown'), null);
});

test('next_month_25：label は早めの発送を案内し、「必着」「到着」とも「〜までに発送」とも言い切らない。店頭は翌月末と添える', () => {
  const p = {
    code: 'x', carrier: 'c', name: 'P',
    versions: [{ version: 'v', effective_from: '2020-01-01', effective_to: null, anchor: 'purchase_month_as_1',
      windows: [{ label: '期限', from_month: null, to_month: 25 }], shipping: { arrival: 'next_month_25' } }]
  };
  const ret = build(p, '2025-01-15').filter((r) => r.type === 'return');
  assert.strictEqual(ret.length, 1);
  assert.strictEqual(ret[0].due_date, '2027-01-31', '購入月を1カ月目とした25カ月目の末日');
  assert.strictEqual(ret[0].label, 'P：期限（郵送は申込の翌月25日まで。届くまでの日数を見込んで早めに。店頭は申込の翌月末まで）');
  assert.ok(!/必着|到着|までに発送/.test(ret[0].label), ret[0].label);
});

test('au（無印）：25カ月目は「回収の期限」。翌月25日までの郵送を label に付けず、user_note で25カ月目の前半までの申込を勧める', () => {
  const p = prog('au_smatoku');
  const v = p.versions[0];
  assert.strictEqual(v.shipping.arrival, 'unknown', '回収が25カ月目のうちに要るので、翌月25日の郵送期限を label に出さない');
  const rs = build(p, '2025-01-15');
  const ret = rs.filter((r) => r.type === 'return');
  assert.strictEqual(ret.length, 1);
  assert.strictEqual(ret[0].due_date, '2027-01-31', '購入月を1カ月目とした25カ月目の末日');
  assert.strictEqual(ret[0].label, 'スマホトクするプログラム：最終回の支払いが不要になる回収の期限（この月のうちに au が端末を受け取っている必要があります）');
  assert.ok(!/翌月25日|必着|到着/.test(ret[0].label), ret[0].label);
  assert.match(v.user_note, /25カ月目の前半までに申し込んでください/);
  assert.match(v.user_note, /翌月25日/);
  // UQ 通常版も同じ注意を書く
  assert.match(prog('uq_smatoku').versions[0].user_note, /25カ月目の前半までに申し込んでください/);
});

test('next_month_25：別項目（separate_item）にしたときは「郵送返却の期限」と書いて早めの発送を添え、日付は翌月25日', () => {
  const p = {
    code: 'x', carrier: 'c', name: 'P',
    versions: [{ version: 'v', effective_from: '2020-01-01', effective_to: null, anchor: 'purchase_month_as_1',
      windows: [{ label: '期限', from_month: null, to_month: 25 }], shipping: { arrival: 'next_month_25', separate_item: true } }]
  };
  const rs = build(p, '2026-01-10');
  assert.deepStrictEqual(rs.map((r) => r.type), ['return', 'return_shipping']);
  assert.strictEqual(rs[0].label, 'P：期限', '別項目のときは label の末尾に付けない');
  assert.strictEqual(rs[1].due_date, '2028-02-25');
  assert.strictEqual(rs[1].label, 'P：郵送返却の期限（2028年1月に返却を申し込んだ場合。早めに発送。店頭は申込の翌月末まで）');
  assert.ok(!/発送期限|到着|必着/.test(rs[1].label), rs[1].label);
  assert.deepStrictEqual(rs[1].notify_offsets, [7, 0]);
  // 同じ形で next_month_15 は「返送期限」、next_month_end は従来どおり「到着期限」
  p.versions[0].shipping.arrival = 'next_month_15';
  assert.strictEqual(build(p, '2026-01-10')[1].label, 'P：郵送返却の返送期限（2028年1月に返却を申し込んだ場合）');
  p.versions[0].shipping.arrival = 'next_month_end';
  assert.strictEqual(build(p, '2026-01-10')[1].label, 'P：郵送返却の到着期限（2028年1月に返却を申し込んだ場合）');
  // 回収・査定の完了が条件（ソフトバンク）：日付は翌月末で、名前は「回収・査定の完了期限」
  p.versions[0].shipping.arrival = 'next_month_end_assessed';
  assert.strictEqual(build(p, '2026-01-10')[1].label, 'P：回収・査定の完了期限（2028年1月に返却を申し込んだ場合）');
  assert.strictEqual(build(p, '2026-01-10')[1].due_date, '2028-02-29');
  assert.strictEqual(logic.shippingItemLabel('P：', '2028-01', 'unknown'), null);
  assert.strictEqual(Calc.shippingItemLabel('P：', '2028-01', 'unknown'), null);
});

test('au・UQ：next_month_25 を使うのは au＋と UQ 通常版だけ（au 無印は回収の期限なので unknown、UQ＋は未確認なので unknown）', () => {
  const uses = [];
  plans.programs.forEach((p) => p.versions.forEach((v) => {
    if (v.shipping && v.shipping.arrival === 'next_month_25') uses.push(p.code);
  }));
  assert.deepStrictEqual(uses.sort(), ['au_smatoku_plus', 'uq_smatoku']);
  assert.strictEqual(prog('uq_smatoku_plus').versions[0].shipping.arrival, 'unknown');
  assert.match(prog('uq_smatoku_plus').versions[0].user_note, /期限/);
});

// ---------- 楽天 ----------

test('楽天：翌月15日は「返送」と書き、「必着」と言い切らない。47か月目が回収で解約できる最終月', () => {
  const p = prog('rakuten_kaikae');
  const rs = build(p, '2026-01-20');
  assert.deepStrictEqual(rs.map((r) => [r.type, r.due_date]), [['return_start', '2028-01-01'], ['return', '2029-11-30']]);
  assert.strictEqual(rs[1].label, '買い替え超トクプログラム：回収による返却（解約）ができる最終月（郵送は申込の翌月15日までに返送）');
  rs.forEach((r) => assert.ok(!r.label.includes('必着'), r.label));
  const v = p.versions[0];
  assert.strictEqual(v.shipping.arrival, 'next_month_15');
  assert.strictEqual(v.effective_period_unverified, true, '提供開始日は公式で確認できていない');
  assert.match(v.user_note, /受け取った/);
});

// ---------- ソフトバンク ----------

test('ソフトバンク（旧）：購入月＝1か月目。13か月目と25か月目の2つの開始（以前は翌月＝1か月目の13か月目だけ）', () => {
  const p = prog('softbank_shintoku');
  const v = p.versions[0];
  assert.strictEqual(v.anchor, 'purchase_month_as_1');
  assert.strictEqual(v.effective_from, '2021-10-13');
  assert.strictEqual(v.fee_max_yen, 29700);
  assert.strictEqual(v.source_url, 'https://www.softbank.jp/mobile/products/new-tokusuru-support/');
  const rs = build(p, '2025-01-15');
  assert.deepStrictEqual(rs.map((r) => [r.type, r.due_date]), [['return_start', '2026-01-01'], ['return_start', '2027-01-01']]);
  assert.notStrictEqual(rs[0].due_date, '2026-02-01', '修正前（1か月遅い）の値ではないこと');
  assert.strictEqual(rs[0].label, '新トクするサポート：13か月目（2026年1月）＝特典を使えるようになる月（バリュー、または早トクオプションを付けたプレミアムの場合）');
  assert.strictEqual(rs[1].label, '新トクするサポート：25か月目（2027年1月）＝特典を使えるようになる月（スタンダード、または早トクオプションなしのプレミアムの場合）');
  // 受付期間の外（2021-10-12 以前、2025-10-17 以降）は計算しない
  assert.deepStrictEqual(build(p, '2021-10-12'), []);
  assert.deepStrictEqual(build(p, '2025-10-17'), []);
  assert.strictEqual(build(p, '2025-10-16').length, 2);
});

test('ソフトバンク（旧）：どちらのタイプの人にも「期限」のお知らせを送らない（開始の当日に1回だけ）', () => {
  const p = prog('softbank_shintoku');
  const rs = build(p, '2025-01-15');
  rs.forEach((r) => {
    assert.strictEqual(r.type, 'return_start', '期限（return）や目安（return_milestone）にしない');
    assert.deepStrictEqual(r.notify_offsets, [0]);
  });
  const reminders = rs.map((r) => Object.assign({ status: 'active', sent_log: [] }, r));
  // 13か月目の前日・7日前には何も送らない
  assert.strictEqual(logic.selectDueToday(reminders, '2025-12-31', false).length, 0);
  assert.strictEqual(logic.selectDueToday(reminders, '2025-12-25', false).length, 0);
  const due = logic.selectDueToday(reminders, '2026-01-01', false);
  assert.strictEqual(due.length, 1);
  const text = logic.formatDigest(due, '2026-01-01');
  assert.ok(!text.includes('今日が期限です'), text);
  assert.ok(text.includes('バリュー、または早トクオプションを付けたプレミアムの場合'), 'どのタイプ向けかが通知文に出る');
  // 開始の当日の文は全員向けの「今日からお得に返却できます」にしない（スタンダードの人は13か月目には使えない）
  assert.ok(!text.includes('今日からお得に返却できます'), text);
  assert.ok(text.includes('今日から使える場合があります（タイプによって13か月目または25か月目から）'), text);
  rs.forEach((r) => assert.strictEqual(r.start_text, '今日から使える場合があります（タイプによって13か月目または25か月目から）'));
  // 『一覧』でも開始の日を「あとN日」と書かない
  const list = logic.formatList(reminders, '2025-12-01');
  assert.ok(list.includes('（31日後から）'), list);
  assert.ok(!/あと\d+日/.test(list), list);
});

test('ソフトバンク（旧・＋）：期限は申込の翌月末までに回収・査定完了（next_month_end_assessed）。画面の説明に「必着」と書かない', () => {
  ['softbank_shintoku', 'softbank_shintoku_plus'].forEach((code) => {
    const v = prog(code).versions[0];
    assert.strictEqual(v.shipping.arrival, 'next_month_end_assessed', code);
  });
  const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
  const m = app.match(/next_month_end_assessed: '([^']+)'/);
  assert.ok(m, 'liff/app.js の SHIPPING_TEXT に next_month_end_assessed がある');
  assert.ok(m[1].includes('回収と査定') && m[1].includes('届くだけでは足りません') && !m[1].includes('必着'), m[1]);
  const m25 = app.match(/next_month_25: '([^']+)'/);
  assert.ok(m25 && m25[1].includes('早めに') && !/到着の期限ではありません|までに発送してください/.test(m25[1]), m25 && m25[1]);
});

test('ソフトバンク（＋）：購入月＝1か月目。特典Aは13か月目、特典Bは25か月目（以前は1か月遅かった）', () => {
  const p = prog('softbank_shintoku_plus');
  assert.strictEqual(p.versions[0].anchor, 'purchase_month_as_1');
  const rs = build(p, '2026-04-30');
  assert.deepStrictEqual(rs.map((r) => [r.type, r.due_date]), [['return_start', '2027-04-01'], ['return_start', '2028-04-01']]);
  assert.deepStrictEqual(build(p, '2026-12-01').map((r) => r.due_date), ['2027-12-01', '2028-12-01']);
});

// ---------- au・ドコモ ----------

test('au（無印）：通常の返却の利用料は0円。au（＋）：25カ月目は期限ではなく目安', () => {
  assert.strictEqual(prog('au_smatoku').versions[0].fee_max_yen, 0);
  const plus = prog('au_smatoku_plus');
  const rs = build(plus, '2026-03-05');
  assert.deepStrictEqual(rs.map((r) => [r.type, r.due_date]), [['return_start', '2027-03-01'], ['return_milestone', '2028-03-31']]);
  assert.ok(rs[1].label.includes('25カ月目以降も特典は使えます'), rs[1].label);
});

test('ドコモ（2026年3月4日までの加入）：提供開始は2021年9月24日', () => {
  const p = prog('docomo_kaedoki');
  assert.strictEqual(p.versions.find((v) => v.version === '2022-07').effective_from, '2021-09-24');
  assert.strictEqual(logic.findVersion(p, '2021-09').version, '2022-07');
  assert.strictEqual(logic.findVersion(p, '2021-08'), null);
  // 2021年10月加入 → 23か月目（加入翌月を1か月目）は2023年9月
  const m = build(p, '2021-10').filter((r) => r.type === 'return_milestone');
  assert.strictEqual(m[0].due_date, '2023-09-30');
});

// ---------- データ全体 ----------

test('2026-12-13：確認した版はすべて checked_at が入り、利用者向けの文に URL がない', () => {
  assert.strictEqual(plans.updated_at, '2026-12-13');
  plans.programs.forEach((p) => p.versions.forEach((v) => {
    const where = p.code + '/' + v.version;
    assert.strictEqual(v.checked_at, '2026-12-13', where);
    if (v.user_note) assert.ok(!/https?:|www\./.test(v.user_note), where + ' user_note');
    assert.ok(!/https?:|www\./.test(v.notes || ''), where + ' notes');
    (v.windows || []).forEach((w) => assert.ok(!/https?:/.test(w.label), where + ' label'));
  }));
  assert.ok(!/https?:/.test(plans.mvno_bands_note));
  // 10〜20GB の帯は変えない（2,000円）
  assert.strictEqual(plans.mvno_bands.find((b) => b.data_gb_max === 20).typical_monthly_yen, 2000);
  // verified: true は、使う項目をすべて公式で確認できたドコモ 2026-03 版だけ
  const verified = [];
  plans.programs.forEach((p) => p.versions.forEach((v) => { if (v.verified) verified.push(p.code + '/' + v.version); }));
  assert.deepStrictEqual(verified, ['docomo_kaedoki/2026-03']);
});

// ---------- 公開前レビュー（2026-12-13）：保存・ログ・画面の文 ----------

const { loadGas } = require('./gas-harness');
const U_REG = 'U' + 'a'.repeat(32);
const U_NEW = 'U' + 'b'.repeat(32);

test('reminders の保存：start_text を最後の列に保存し、読み戻せる（ない窓は空）', () => {
  const env = loadGas(['logic.js', 'store.js']);
  env.ctx.nowJst_ = () => '2026-12-13T09:00:00+09:00';
  const cols = env.ctx.STORE_SHEETS.reminders;
  assert.strictEqual(cols[cols.length - 1], 'start_text', '既存の列の並びを変えないよう最後に足す');
  assert.deepStrictEqual(plain(cols.slice(0, 10)), ['reminder_id', 'line_user_id', 'contract_id', 'type', 'label', 'due_date', 'notify_offsets', 'sent_log', 'status', 'created_at']);
  const rs = logic.buildProgramReminders(prog('softbank_shintoku'), '2025-01-15')
    .concat(logic.buildProgramReminders(prog('au_smatoku'), '2025-03-15'));
  env.ctx.addContractWithReminders(U_REG, { carrier: 'softbank', program_code: 'softbank_shintoku', version: 'legacy', purchase_date: '2025-01-15' }, rs);
  const saved = plain(env.ctx.listReminders(U_REG));
  assert.deepStrictEqual(saved.map((r) => r.start_text), [
    '今日から使える場合があります（タイプによって13か月目または25か月目から）',
    '今日から使える場合があります（タイプによって13か月目または25か月目から）',
    '', ''
  ]);
  // 保存した行から作った通知文でも、全員向けの文にならない
  const due = logic.selectDueToday(saved.map((r) => Object.assign({}, r, { status: 'active' })), '2026-01-01', false);
  assert.strictEqual(due.length, 1);
  const text = logic.formatDigest(due, '2026-01-01');
  assert.ok(!text.includes('今日からお得に返却できます'), text);
  assert.ok(text.includes('今日から使える場合があります'), text);
  // start_text が空の行（au）は、これまでどおり共通の文
  const auDue = logic.selectDueToday(saved.map((r) => Object.assign({}, r, { status: 'active' })), '2026-03-01', false);
  assert.match(logic.formatDigest(auDue, '2026-03-01'), /今日からお得に返却できます/);
});

function loadWebhook(getUser) {
  const env = loadGas(['logic.js', 'webhook.js']);
  env.ctx.getUser = getUser;
  return env;
}

test('webhook のエラーログ：友だち追加しただけの人（未登録）は userId を書かず「(未登録)」、登録済みの人は userId', () => {
  // 未登録：返信の途中で失敗
  let env = loadWebhook(() => null);
  env.ctx.reply_ = () => { throw new Error('boom'); };
  env.ctx.handleWebhook({ events: [{ type: 'follow', webhookEventId: 'e1', replyToken: '0'.repeat(32), source: { type: 'user', userId: U_NEW } }] });
  let errs = env.logs.filter((l) => l[0] === 'error').map((l) => l[1]);
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('user=(未登録)'), errs[0]);
  assert.ok(!errs[0].includes(U_NEW), errs[0]);
  // users を読む前（読むこと自体）で失敗しても userId を書かない
  env = loadWebhook(() => { throw new Error('sheet down'); });
  env.ctx.handleWebhook({ events: [{ type: 'message', webhookEventId: 'e2', replyToken: '0'.repeat(32), source: { type: 'user', userId: U_REG }, message: { type: 'text', text: '一覧' } }] });
  errs = env.logs.filter((l) => l[0] === 'error').map((l) => l[1]);
  assert.ok(errs[0].includes('user=(未登録)') && !errs[0].includes(U_REG), errs[0]);
  // 登録済み：調べるために userId を残す
  env = loadWebhook(() => ({ line_user_id: U_REG }));
  env.ctx.reply_ = () => { throw new Error('boom'); };
  env.ctx.handleWebhook({ events: [{ type: 'follow', webhookEventId: 'e3', replyToken: '0'.repeat(32), source: { type: 'user', userId: U_REG } }] });
  errs = env.logs.filter((l) => l[0] === 'error').map((l) => l[1]);
  assert.ok(errs[0].includes('user=' + U_REG), errs[0]);
});

test('画面：返却時の利用料が0円なら「なし（故障などの場合を除く）」、それ以外は「最大◯円」', () => {
  const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
  assert.ok(app.includes("v.fee_max_yen === 0 ? '返却時の利用料：なし（故障などの場合を除く）' : '返却時の利用料：最大' + yen(v.fee_max_yen)"));
  assert.ok(!app.includes("info.appendChild(el('li', {}, '返却時の利用料：最大' + yen(v.fee_max_yen)));"), '0円でも「最大0円」と出す古い行が残っていない');
});
