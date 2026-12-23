// 特定技能ノート（tokutei.biglight.jp）— 2026-12-12
//  ・記事: admin.biglight.jp の 記事で 掲載先（posts.site）が 'tokutei' の もの。
//  ・受入れ実績: CRM の /public/tokutei-feed（入社日・国籍・分野・都道府県・人数だけ）を 10 分 覚える。
//    管理画面（admin.biglight.jp の「受入れ実績」）で 1 行ずつ 表示／非表示。非表示の id は app_meta 'tokutei_feed_hidden'。
//  ・公開 API（鍵なし・ビルド用。tokutei/build.cjs が deploy-tokutei.yml の中で 読む）:
//      GET /api/public/tokutei/posts  … site='tokutei' の 公開記事
//      GET /api/public/tokutei/feed   … 非表示を 除いた 受入れ実績
//    どちらも 公開サイトに そのまま 出る 内容だけ を 返す（下書き・非表示は 返さない）。
module.exports = function mountTokutei(app, d) {
  const { pool, requireAuth, requirePerm, audit, publicBody } = d;
  const CRM = String(process.env.CRM_LIBRARY_URL || 'https://api-crm.biglight.jp').replace(/\/+$/, '');
  let FEED = { at: 0, items: null, error: '' };
  async function crmFeed(force) {
    if (!force && FEED.items && Date.now() - FEED.at < 10 * 60 * 1000) return FEED;
    const k = String(process.env.CRM_LIBRARY_KEY || '');
    if (k.length < 32) { FEED = { at: Date.now(), items: FEED.items || [], error: 'CRM との 鍵（CRM_LIBRARY_KEY）が 未設定です' }; return FEED; }
    try {
      const r = await fetch(CRM + '/public/tokutei-feed', { headers: { 'X-Library-Key': k }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error('CRM ' + r.status);
      const j = await r.json();
      FEED = { at: Date.now(), items: Array.isArray(j.items) ? j.items : [], error: '' };
    } catch (e) {
      console.warn('tokutei feed:', e.message);
      FEED = { at: Date.now(), items: FEED.items || [], error: 'CRM から 読めませんでした（' + e.message + '）' };
    }
    return FEED;
  }
  const hiddenSet = async () => new Set(((await pool.query("SELECT val FROM app_meta WHERE key='tokutei_feed_hidden'")).rows[0] || {}).val || []);
  const clean = (x) => ({ id: String(x.id || ''), kind: x.kind === '内定' ? '内定' : '入社', date: String(x.date || ''), nationality: String(x.nationality || ''), field: String(x.field || ''), pref: String(x.pref || ''), n: Math.max(1, parseInt(x.n, 10) || 1) });

  // ---- 管理画面 ----
  app.get('/api/tokutei/feed', requireAuth, async (req, res) => {
    const f = await crmFeed(req.query.refresh === '1');
    const hid = await hiddenSet();
    res.json({ items: (f.items || []).map(clean).map(x => Object.assign(x, { hidden: hid.has(x.id) })), error: f.error, at: f.at });
  });
  app.put('/api/tokutei/feed/:id', requireAuth, requirePerm('posts', 'edit'), async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[0-9a-f]{16}$/.test(id)) return res.status(400).json({ error: 'bad id' });
    const hide = !!(req.body || {}).hidden;
    const hid = await hiddenSet();
    if (hide) hid.add(id); else hid.delete(id);
    await pool.query("INSERT INTO app_meta(key,val) VALUES('tokutei_feed_hidden',$1) ON CONFLICT(key) DO UPDATE SET val=$1", [JSON.stringify([...hid].slice(-2000))]);
    audit(req, 'update', 'tokutei_feed', id, hide ? '受入れ実績を非表示' : '受入れ実績を表示');
    res.json({ ok: true, hidden: hide });
    require('./tokuteiRebuild').schedule('受入れ実績 表示切替', 60000);
  });

  // ---- 公開（ビルド用）----
  app.get('/api/public/tokutei/feed', async (req, res) => {
    const f = await crmFeed(false);
    const hid = await hiddenSet();
    res.set('Cache-Control', 'no-store');
    res.json({ items: (f.items || []).map(clean).filter(x => x.id && x.date && !hid.has(x.id)).slice(0, 60), ok: !f.error });
  });
  const PUB_COLS = 'slug,title,category,excerpt,body,cover_image,cover_alt,meta_description,seo_title,published_at,updated_at,author,tags,faq,og_image,robots_index,lazy_load';
  const arr = (v) => { try { const j = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(j) ? j : []; } catch (e) { return []; } };
  app.get('/api/public/tokutei/posts', async (req, res) => {
    const r = await pool.query(`SELECT ${PUB_COLS} FROM posts WHERE site='tokutei' AND status='published' AND (published_at IS NULL OR published_at <= now()) ORDER BY published_at DESC NULLS LAST, created_at DESC LIMIT 500`);
    res.set('Cache-Control', 'no-store');
    // body = đúng thân bài trang công khai hiện (có id tiêu đề + mục lục); faq luôn là mảng
    res.json({ items: r.rows.map(p => { const o = Object.assign({}, p, { body: publicBody(p), faq: arr(p.faq) }); delete o.lazy_load; return o; }) });
  });
};
