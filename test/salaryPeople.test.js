const test = require('node:test'); const assert = require('node:assert');
const f = require.resolve('../src/config/supabase'); require.cache[f] = { id: f, filename: f, loaded: true, exports: {} };
const { view } = require('../src/services/salaryPeople');
const P = [{ name: '甲', amount: 1000, now: null, items: [{ name: '底薪', amount: 1000 }] }, { name: '乙', amount: 80, now: '已離職', items: [{ name: '訂單獎金', amount: 80 }] }];
test('帶入比實際少要提醒；一樣就不提醒', () => {
  assert.match(view(P, 1000).warnings[0], /實際合計 1,080.*差 80/); assert.equal(view(P, 1080).warnings.length, 0); assert.equal(view(P, null).warnings.length, 0);
  assert.equal(view(P, 1080).items[1].note, '已離職\n訂單獎金 80');
});
test('算薪門市 → 門市代號；愛民改名的對得到、總部不算進門市', () => {
  const { toStores } = require('../src/services/salaryMonth');
  const r = toStores([{ name: '新竹店', gross: 10, net: 9, emp_health: 1, people: 2 }, { name: '愛民眼鏡中壢店', gross: 5, net: 5, emp_health: 0, people: 1 }, { name: '總經理室', gross: 7 }], [{ store_erpid: '1', store_name: '新竹店' }, { store_erpid: '2', store_name: '中壢店' }]);
  assert.deepEqual([r.byStore['1'].gross, r.byStore['2'].gross, r.unmatched], [10, 5, ['總經理室']]);
});
