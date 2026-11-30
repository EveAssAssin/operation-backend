// 跑法：node test/erpItemSchedules.test.js
const assert = require('assert');
const Module = require('module');
const orig = Module._load;
Module._load = function (req, ...a) { if (/middleware\/auth$/.test(req)) return { authorize: () => (q, s, n) => n() }; return orig.call(this, req, ...a); };
const T = require('../src/routes/erpItemSchedules')._test;
const K = 'k'.repeat(40);
assert.strictEqual(T.headersFor({ member_id: '28001', name: '王小明' }, {}), null);                       // 沒設金鑰
assert.strictEqual(T.headersFor({ member_id: '28001', name: '王小明' }, { OPS_EIS_KEY: 'short' }), null);  // 太短
assert.deepStrictEqual(T.headersFor({ member_id: 28001, name: '王小明' }, { OPS_EIS_KEY: K }), { 'x-ops-key': K, 'x-ops-actor': `28001|${encodeURIComponent('王小明')}` });
assert.strictEqual(T.errText({ message: ['a', 'b'] }, 400), 'a、b');
assert.strictEqual(T.errText({ message: '品項名稱不能有底線' }, 400), '品項名稱不能有底線');
assert.strictEqual(T.errText(null, 503), '企劃部平台回應 503');
console.log('erpItemSchedules ok');
