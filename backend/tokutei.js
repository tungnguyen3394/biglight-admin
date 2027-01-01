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

  // ---- BIGLIGHT リサーチ（2026-12-31）----
  //  CRM の /public/tokutei-research は「いまの集計」。サイトに 出すのは、管理画面で「公開」を 押した ときの 数字だけ（app_meta 'tokutei_research_published'）。
  //  入力の 途中の 数字や 入力まちがいが そのまま サイトに 出ないように、自動では 変えない。
  let RS = { at: 0, data: null, error: '' };
  const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1e7 ? Math.round(n) : 0; };
  const lab = (v) => String(v == null ? '' : v).replace(/[<>"'&]/g, '').slice(0, 40);
  const rows = (a, w) => (Array.isArray(a) ? a : []).slice(0, 30).filter(Array.isArray).map(r => [lab(r[0])].concat(Array.from({ length: w - 1 }, (_, i) => num(r[i + 1])))).filter(r => r[0]);
  const ym = (v) => (/^\d{4}-\d{2}$/.test(String(v || '')) ? String(v) : '');
  // 形を 決め打ちで 写す（CRM が 余計な 項目を 返しても サイトには 出ない）
  function cleanResearch(j) {
    if (!j || typeof j !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(String(j.asOf || ''))) return null;
    const A = j.active, X = j.shinsa;
    const active = A && num(A.workers) ? { workers: num(A.workers), companies: num(A.companies), ssw2: num(A.ssw2), field: rows(A.field, 3), pref: rows(A.pref, 2), nat: rows(A.nat, 2), age: rows(A.age, 2), ageJoin: rows(A.ageJoin, 2), tenure: rows(A.tenure, 2), perCo: rows(A.perCo, 2), gender: rows(A.gender, 2), marital: rows(A.marital, 2) } : null;
    const shinsa = X && num(X.n) ? { n: num(X.n), from: ym(X.from), to: ym(X.to), pending: num(X.pending), median: num(X.median), p25: num(X.p25), p75: num(X.p75), bucket: rows(X.bucket, 2), target: rows(X.target, 2), kind: rows(X.kind, 5), method: rows(X.method, 3) } : null;
    // 退職理由（うち est 件は 担当者の 見立てを 割り振った 推定）。無ければ 項目ごと 無い
    const Q = j.quit, yr = (v) => (/^\d{4}$/.test(String(v || '')) ? String(v) : '');
    const quit = Q && num(Q.n) >= 30 ? { n: num(Q.n), est: Math.min(num(Q.est), num(Q.n)), from: yr(Q.from), to: yr(Q.to), reason: rows(Q.reason, 2) } : null;
    return active && shinsa ? Object.assign({ asOf: String(j.asOf), active, shinsa }, quit ? { quit } : {}) : null;
  }
  async function crmResearch(force) {
    if (!force && RS.data && Date.now() - RS.at < 10 * 60 * 1000) return RS;
    const k = String(process.env.CRM_LIBRARY_KEY || '');
    if (k.length < 32) { RS = { at: Date.now(), data: RS.data, error: 'CRM との 鍵（CRM_LIBRARY_KEY）が 未設定です' }; return RS; }
    try {
      const r = await fetch(CRM + '/public/tokutei-research', { headers: { 'X-Library-Key': k }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('CRM ' + r.status);
      const d = cleanResearch((await r.json()).data);
      RS = { at: Date.now(), data: d, error: d ? '' : 'データが 少ないため 集計できません（30 件未満）' };
    } catch (e) {
      console.warn('tokutei research:', e.message);
      RS = { at: Date.now(), data: RS.data, error: 'CRM から 読めませんでした（' + e.message + '）' };
    }
    return RS;
  }
  const publishedResearch = async () => { const v = ((await pool.query("SELECT val FROM app_meta WHERE key='tokutei_research_published'")).rows[0] || {}).val; const o = typeof v === 'string' ? JSON.parse(v) : v; return o && o.data ? { data: cleanResearch(o.data), at: o.at || '', by: o.by || '' } : { data: null, at: '', by: '' }; };
  const researchHistory = async () => { const v = ((await pool.query("SELECT val FROM app_meta WHERE key='tokutei_research_history'")).rows[0] || {}).val; const o = typeof v === 'string' ? JSON.parse(v) : v;
    return (o && Array.isArray(o.items) ? o.items : []).filter(x => x && /^\d{4}-Q[1-4]$/.test(String(x.q || ''))).map(x => ({ q: String(x.q), asOf: /^\d{4}-\d{2}-\d{2}$/.test(String(x.asOf || '')) ? String(x.asOf) : '', workers: num(x.workers), companies: num(x.companies), ssw2: num(x.ssw2), shinsaN: num(x.shinsaN), median: num(x.median), p25: num(x.p25), p75: num(x.p75) })); };
  async function publishResearch(by) {
    const c = await crmResearch(true);
    if (!c.data || c.error) return { error: c.error || 'データが ありません' };
    await pool.query("INSERT INTO app_meta(key,val) VALUES('tokutei_research_published',$1) ON CONFLICT(key) DO UPDATE SET val=$1", [JSON.stringify({ data: c.data, at: new Date().toISOString(), by })]);
    /* 四半期ごとの 推移（2026-12-31）: 公開する たびに、その 四半期の 行を 入れ替える（同じ 四半期に 何度 公開しても 1 行）。
       残すのは 主な 数字だけ。サイトでは 2 四半期 たまってから「これまでの推移」として 出す。 */
    const d = c.data, q = d.asOf.slice(0, 4) + '-Q' + (Math.floor((Number(d.asOf.slice(5, 7)) - 1) / 3) + 1);
    const row = { q, asOf: d.asOf, workers: d.active.workers, companies: d.active.companies, ssw2: d.active.ssw2, shinsaN: d.shinsa.n, median: d.shinsa.median, p25: d.shinsa.p25, p75: d.shinsa.p75 };
    const hist = (await researchHistory()).filter(x => x.q !== q).concat([row]).sort((a, b) => (a.q < b.q ? -1 : 1)).slice(-40);
    await pool.query("INSERT INTO app_meta(key,val) VALUES('tokutei_research_history',$1) ON CONFLICT(key) DO UPDATE SET val=$1", [JSON.stringify({ items: hist })]);
    require('./tokuteiRebuild').schedule('リサーチ 公開', 60000);
    return { data: c.data };
  }
  app.get('/api/tokutei/research', requireAuth, async (req, res) => {
    const c = await crmResearch(req.query.refresh === '1'), p = await publishedResearch();
    res.json({ current: c.data, error: c.error, published: p.data, published_at: p.at, published_by: p.by, history: await researchHistory() });
  });
  app.post('/api/tokutei/research/publish', requireAuth, requirePerm('posts', 'edit'), async (req, res) => {
    const u = (req.session && req.session.user) || {};
    const r = await publishResearch(String(u.name || u.email || '').slice(0, 80));
    if (r.error) return res.status(409).json({ error: r.error });
    audit(req, 'update', 'tokutei_research', r.data.asOf, 'リサーチの数字を公開（支援中 ' + r.data.active.workers + ' 名・在留申請 ' + r.data.shinsa.n + ' 件）');
    res.json({ ok: true, published: r.data });
  });
  /* サーバー自身（127.0.0.1）から、CRM との 鍵 付き だけ。CEO の 指示で 管理画面を 開かずに 公開する とき 用（2026-12-31） */
  app.post('/internal/tokutei/research/publish', async (req, res) => {
    const ip = String((req.socket && req.socket.remoteAddress) || '');
    if (req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) return res.status(404).json({ error: 'not found' });
    const k = String(process.env.CRM_LIBRARY_KEY || ''), h = String(req.headers['x-library-key'] || '');
    if (k.length < 32 || h.length !== k.length || !require('crypto').timingSafeEqual(Buffer.from(h), Buffer.from(k))) return res.status(401).json({ error: 'unauthorized' });
    const r = await publishResearch(String((req.body && req.body.by) || 'server').slice(0, 80));
    if (r.error) return res.status(409).json({ error: r.error });
    audit(req, 'update', 'tokutei_research', r.data.asOf, 'リサーチの数字を公開（サーバーから・' + String((req.body && req.body.by) || '') + '）', null, { email: 'system', name: 'system' });
    res.json({ ok: true, asOf: r.data.asOf, workers: r.data.active.workers, shinsa: r.data.shinsa.n, quit: r.data.quit ? [r.data.quit.n, r.data.quit.est] : null });
  });
  app.delete('/api/tokutei/research/publish', requireAuth, requirePerm('posts', 'edit'), async (req, res) => {
    await pool.query("DELETE FROM app_meta WHERE key='tokutei_research_published'");
    audit(req, 'update', 'tokutei_research', '-', 'リサーチの公開を止めた');
    res.json({ ok: true });
    require('./tokuteiRebuild').schedule('リサーチ 公開停止', 60000);
  });

  // ---- 公開（ビルド用）----
  app.get('/api/public/tokutei/feed', async (req, res) => {
    const f = await crmFeed(false);
    const hid = await hiddenSet();
    res.set('Cache-Control', 'no-store');
    res.json({ items: (f.items || []).map(clean).filter(x => x.id && x.date && !hid.has(x.id)).slice(0, 60), ok: !f.error });
  });
  app.get('/api/public/tokutei/research', async (req, res) => {
    const p = await publishedResearch();
    res.set('Cache-Control', 'no-store');
    res.json({ data: p.data, published_at: p.at ? String(p.at).slice(0, 10) : '', history: p.data ? await researchHistory() : [] });
  });
  /* 2027-01-01 biglight.jp（お知らせ）用: 公開サイトの 組み立て（redesign/fetch-news.cjs）が、HTML から 読めない 項目を ここから 足す。
     SEOタイトル・Noindex・画像の Alt・固定。本文は 返さない（本文は これまで どおり）。 */
  app.get('/api/public/corp/posts', async (req, res) => {
    const r = await pool.query("SELECT slug,title,seo_title,meta_description,cover_image,cover_alt,robots_index,pinned,published_at,updated_at FROM posts WHERE site='corp' AND status='published' AND (published_at IS NULL OR published_at <= now()) ORDER BY published_at DESC NULLS LAST, created_at DESC LIMIT 500");
    res.set('Cache-Control', 'no-store');
    res.json({ items: r.rows });
  });
  /* 公開中の 記事の 古い URL → いまの URL（両サイト）。公開サイトの 組み立てが 301 に する。 */
  app.get('/api/public/redirects', async (req, res) => {
    const r = await pool.query("SELECT d.site, d.old_slug, p.site AS to_site, p.slug AS to_slug FROM post_redirects d JOIN posts p ON p.id=d.post_id WHERE p.status='published' AND (p.published_at IS NULL OR p.published_at <= now()) AND NOT (d.site=p.site AND d.old_slug=p.slug) ORDER BY d.created_at LIMIT 2000");
    res.set('Cache-Control', 'no-store');
    res.json({ items: r.rows.filter(x => /^[a-z0-9-]+$/.test(x.old_slug) && /^[a-z0-9-]+$/.test(x.to_slug)).map(x => ({ site: x.site, from: x.old_slug, to_site: x.to_site, to: x.to_slug })) });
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
