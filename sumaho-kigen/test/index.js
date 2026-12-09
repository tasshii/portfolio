'use strict';
// Node 22 以降の `node --test sumaho-kigen/test/` はディレクトリを走査せず、
// このディレクトリをモジュールとして読み込むため、ここで *.test.js をまとめて読み込む。
const fs = require('node:fs');
const path = require('node:path');

fs.readdirSync(__dirname)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .forEach((f) => require(path.join(__dirname, f)));
