// 倉庫特例開帳的負數要自己一筆，拆完合計不變
process.env.SUPABASE_URL ||= 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.SUPABASE_KEY ||= 'x'; process.env.SUPABASE_SERVICE_KEY ||= 'x';
const test = require('node:test'); const assert = require('node:assert');
const { shDeduct } = require('../src/services/monthlyReport');
const pack = { name: '包裝', qty: 50, price: 44, date: '2026-12-21' }, lamp = { name: '崁燈(7cm)', qty: -1, price: 236, date: '2026-12-24' };
const row = (items, src = 'manual_misc') => ({ src, id: 'a|misc', date: '2026-12-21', amount: items.reduce((s, i) => s + i.qty * i.price, 0), qty: items.reduce((s, i) => s + i.qty, 0), items });
test('正負分兩筆，合計不變', () => {
  const [a, b] = shDeduct(row([pack, lamp]));
  assert.deepEqual([a.amount, a.qty, b.amount, b.qty, b.date, b.deduct], [2200, 50, -236, -1, '2026-12-24', true]);
  assert.notEqual(a.id, b.id);
});
test('只有負數就一筆；沒有負數、不是特例開帳照舊', () => {
  assert.deepEqual(shDeduct(row([lamp])).map((x) => x.amount), [-236]);
  assert.equal(shDeduct(row([pack]))[0].deduct, undefined);
  const f = row([lamp], 'frame'); assert.deepEqual(shDeduct(f), [f]);
});
