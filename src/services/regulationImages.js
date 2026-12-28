// services/regulationImages.js — 把左手 MAP 規範裡的照片搬到我們的儲存空間，掛到對應條文（12-28）
const axios    = require('axios');
const crypto   = require('crypto');
const sharp    = require('sharp');
const supabase = require('../config/supabase');

const MAP_HOST = 'https://map.lohaseyewear.tw';
const BUCKET   = 'operation-photos';
const FOLDER   = 'regulations/map';

const walk = (doc, fn) => (doc.sections || []).forEach((s, si) => { const go = (a) => (a || []).forEach(c => { fn(c, si); go(c.subs); }); go(s.items); });
const pathOf = (raw) => String(raw).replace(/^https?:\/\/map\.(lohasglasses\.com|lohaseyewear\.tw)/i, '');
const nameOf = (raw) => crypto.createHash('md5').update(pathOf(raw)).digest('hex');

let known = null;   // 已經搬過的檔名（不含副檔名）→ 完整檔名；重跑不會重傳
async function loadKnown() {
  const m = new Map();
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from(BUCKET).list(FOLDER, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error) throw new Error(`讀取已搬照片清單失敗：${error.message}`);
    data.forEach(f => m.set(f.name.replace(/\.\w+$/, ''), f.name));
    if (data.length < 1000) return m;
  }
}

async function hostOne(raw) {
  known = known || await loadKnown();
  const key = nameOf(raw);
  if (!known.has(key)) {
    const p = pathOf(raw);
    if (!p.startsWith('/') || p.startsWith('//')) throw new Error('不是 MAP 的圖片');   // 只抓 MAP 主機，不抓別的網址
    const { data } = await axios.get(MAP_HOST + p, { responseType: 'arraybuffer', timeout: 60000, maxContentLength: 40 * 1024 * 1024, proxy: false });
    const moving = ((await sharp(data).metadata()).pages || 1) > 1;   // 會動的 GIF 留著會動
    const img = sharp(data, { animated: moving }).rotate().resize({ width: 1600, height: moving ? undefined : 1600, fit: 'inside', withoutEnlargement: true });
    const buf = moving ? await img.webp({ quality: 80 }).toBuffer() : await img.flatten({ background: '#fff' }).jpeg({ quality: 82 }).toBuffer();
    const file = `${key}.${moving ? 'webp' : 'jpg'}`;
    const { error } = await supabase.storage.from(BUCKET).upload(`${FOLDER}/${file}`, buf, { contentType: moving ? 'image/webp' : 'image/jpeg', upsert: true });
    if (error) throw new Error(error.message);
    known.set(key, file);
  }
  return supabase.storage.from(BUCKET).getPublicUrl(`${FOLDER}/${known.get(key)}`).data.publicUrl;
}

/** 把 doc 裡還指向 MAP 的圖片換成我們的網址；搬不成的拿掉並回報 */
async function hostDoc(doc, failed = []) {
  const jobs = [];
  walk(doc, c => (c.images || []).forEach(im => jobs.push(im)));
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < jobs.length) {
      const im = jobs[i++];
      try { im.url = await hostOne(im.url); } catch (e) { failed.push({ url: im.url, error: e.message }); im.url = null; }
    }
  }));
  walk(doc, c => { if (c.images) { c.images = c.images.filter(im => im.url); if (!c.images.length) delete c.images; } });
  return doc;
}

/** 把 from（MAP 解析、帶圖）的圖掛進 to（現行內容）；不改任何文字。回傳 { added, unplaced } */
function attachImages(to, from) {
  const byCode = new Map(), byText = new Map();
  walk(to, c => { if (c.code) byCode.set(c.code, c); if (c.text) byText.set(c.text, byText.has(c.text) ? null : c); });
  let added = 0; const unplaced = [];
  walk(from, (c, si) => {
    if (!c.images) return;
    const same = byCode.get(c.code);
    let host = same && same.text === c.text ? same : (c.text && byText.get(c.text)) || null;
    if (!host && c.text === '（圖）' && !same) {   // 只有圖、沒有文字的段落：現行內容沒有這一條，補上
      const src = from.sections[si];
      let sec = (to.sections || []).find(s => s.title === src.title);
      if (!sec) { sec = { title: src.title, items: [] }; (to.sections = to.sections || []).push(sec); }
      host = { ...c, images: [] }; sec.items.push(host); byCode.set(c.code, host);
    }
    if (!host) { unplaced.push(...c.images.map(im => ({ code: c.code, url: im.url }))); return; }
    host.images = host.images || [];
    c.images.forEach(im => { if (!host.images.some(x => x.url === im.url)) { host.images.push(im); added += 1; } });
    if (!host.images.length) delete host.images;
  });
  return { added, unplaced };
}

module.exports = { hostDoc, attachImages };
