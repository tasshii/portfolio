'use strict';
// GAS のファイルを、GAS のサービスの代わりの簡単な偽物と一緒に vm で読み込むための道具（テスト専用）。
// 外部パッケージは使わない。

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const GAS_DIR = path.join(__dirname, '..', 'gas');

/** スプレッドシートの偽物（getRange / getValues / setValues / clearContent など、store.js が使う分だけ） */
function makeSpreadsheet() {
  const sheets = {};
  function makeSheet(name) {
    const data = []; // data[row-1][col-1]
    let hidden = false;
    let maxRows = 1000;   // 本物と同じく、新しいシートは1000行。はみ出す getRange は失敗する
    const sheet = {
      name,
      data,
      failNextSetValues: false,
      getLastRow() {
        for (let i = data.length - 1; i >= 0; i--) {
          if ((data[i] || []).some((v) => v !== '' && v !== undefined && v !== null)) return i + 1;
        }
        return 0;
      },
      getMaxRows() { return maxRows; },
      insertRowsAfter(after, n) { maxRows += n; },
      getRange(row, col, nr, nc) {
        nr = nr || 1; nc = nc || 1;
        if (row < 1 || row + nr - 1 > maxRows) throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
        return {
          getValues() {
            const out = [];
            for (let r = 0; r < nr; r++) {
              const line = [];
              for (let c = 0; c < nc; c++) {
                const v = (data[row - 1 + r] || [])[col - 1 + c];
                line.push(v === undefined ? '' : v);
              }
              out.push(line);
            }
            return out;
          },
          setValues(values) {
            if (sheet.failNextSetValues) {
              sheet.failNextSetValues = false;
              throw new Error('fake setValues failure');
            }
            for (let r = 0; r < nr; r++) {
              data[row - 1 + r] = data[row - 1 + r] || [];
              for (let c = 0; c < nc; c++) data[row - 1 + r][col - 1 + c] = values[r][c];
            }
          },
          clearContent() {
            for (let r = 0; r < nr; r++) {
              if (!data[row - 1 + r]) continue;
              for (let c = 0; c < nc; c++) data[row - 1 + r][col - 1 + c] = '';
            }
          },
          setNumberFormat() {}
        };
      },
      clearContents() { data.length = 0; },
      setFrozenRows() {},
      hideSheet() { hidden = true; },
      isSheetHidden() { return hidden; }
    };
    return sheet;
  }
  return {
    sheets,
    getSheetByName(name) { return sheets[name] || null; },
    insertSheet(name) { sheets[name] = makeSheet(name); return sheets[name]; }
  };
}

function makeCache() {
  const store = {};
  return {
    store,
    get(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    put(k, v) { store[k] = String(v); }
  };
}

function makeProps(initial) {
  const store = Object.assign({}, initial || {});
  return {
    store,
    getProperty(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setProperty(k, v) { store[k] = String(v); },
    deleteProperty(k) { delete store[k]; }
  };
}

function makeTriggers() {
  const list = [];
  return {
    list,
    api: {
      getProjectTriggers() { return list.slice(); },
      deleteTrigger(t) { const i = list.indexOf(t); if (i >= 0) list.splice(i, 1); },
      newTrigger(handler) {
        const t = { handler, afterMs: null, getHandlerFunction() { return handler; } };
        const b = {
          timeBased() { return b; },
          after(ms) { t.afterMs = ms; return b; },
          everyDays() { return b; },
          atHour() { return b; },
          inTimezone() { return b; },
          create() { list.push(t); return t; }
        };
        return b;
      }
    }
  };
}

/**
 * files（gas/ の中のファイル名）を1つの context に読み込む。
 * opts.props: Script Properties の初期値。opts.extra: context に足す値（偽の関数で上書きしたいときは読み込み後に ctx.x = ...）
 */
function loadGas(files, opts) {
  opts = opts || {};
  const ss = makeSpreadsheet();
  const cache = makeCache();
  const props = makeProps(opts.props);
  const triggers = makeTriggers();
  const mails = [];
  const logs = [];
  let uuid = 0;
  const ctx = vm.createContext(Object.assign({
    console: {
      log: (...a) => logs.push(['log', a.join(' ')]),
      error: (...a) => logs.push(['error', a.join(' ')])
    },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    CacheService: { getScriptCache: () => cache },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    ScriptApp: triggers.api,
    MailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
    Utilities: {
      getUuid: () => 'uuid-' + (++uuid),
      base64DecodeWebSafe: (s) => Array.from(Buffer.from(s, 'base64url')),
      newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes.map((b) => (b + 256) % 256)).toString('utf8') }),
      formatDate: (d) => d.toISOString(),
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => Array.from(require('node:crypto').createHash('sha256').update(String(text), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b))
    }
  }, opts.extra || {}));
  files.forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(GAS_DIR, f), 'utf8'), ctx, { filename: f });
  });
  return { ctx, ss, cache, props, triggers, mails, logs };
}

module.exports = { loadGas };
