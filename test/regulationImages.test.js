const test = require('node:test');
const assert = require('node:assert');
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const { parseRegulation, imagesFromHtml } = require('../src/services/regulationParser');
const { attachImages } = require('../src/services/regulationImages');
const noImg = (d) => JSON.stringify(d.sections, (k, v) => (k === 'images' ? undefined : v));

test('照片掛在前一條、文字解析不變；file: 的略過', () => {
  const plain = '一、流程\r\n1.先擦拭。\r\n\r\n2.再收好。';
  const html = '<p>一、流程</p>\r\n<p>1.先擦拭。</p>\r\n<img src="/a.jpg"><img src="file:///C:/x.png">\r\n<p>2.再收好。<img alt="x" src="/b.jpg" /></p>';
  const images = imagesFromHtml(html, plain);
  assert.deepStrictEqual(images.map(i => i.url), ['/a.jpg', '/b.jpg']);
  const d = parseRegulation(9, plain, { images });
  assert.deepStrictEqual(d.sections[0].items.map(c => c.images[0].url), ['/a.jpg', '/b.jpg']);
  assert.strictEqual(noImg(d), noImg(parseRegulation(9, plain)));
});
test('整份只有圖也放得進去', () => {
  const d = parseRegulation(9, '', { images: imagesFromHtml('<img src="/a.jpg">', '') });
  assert.strictEqual(d.sections[0].items[0].images.length, 1);
});
test('改過的規範：文字不同就不掛、不動文字；重跑不重複', () => {
  const from = parseRegulation(9, '一、流程\n1.先擦拭。\n2.再收好。', { images: [{ line: 1, url: '/a' }, { line: 2, url: '/b' }] });
  const to = { sections: [{ title: '流程', items: [{ code: '9-1.1', text: '先擦拭。', subs: [] }, { code: '9-1.2', text: '改過了', subs: [] }] }] };
  const r = attachImages(to, from);
  assert.strictEqual(r.added, 1); assert.strictEqual(r.unplaced.length, 1);
  assert.strictEqual(to.sections[0].items[1].text, '改過了');
  assert.strictEqual(attachImages(to, from).added, 0);
});
