#!/usr/bin/env node
/* ============================================================================
   Kiểm thử các bản vá audit 2026-10-06 — chạy MÁY CHỦ THẬT trên Postgres thật.
     TEST_DATABASE_URL=postgres://admin:adminlocal@127.0.0.1:55436/admin node test/audit.test.js
   Database đó sẽ bị XOÁ SẠCH (DROP SCHEMA public) — đừng trỏ vào DB thật.
   Postgres nhanh: docker run -d --name bladm-pg -e POSTGRES_USER=admin -e POSTGRES_PASSWORD=adminlocal \
                     -e POSTGRES_DB=admin -p 55436:5432 postgres:16-alpine
   ============================================================================ */
'use strict';
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { Pool } = require('pg');
const signature = require('cookie-signature');
const { SMTPServer } = require('smtp-server');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { console.log('TEST_DATABASE_URL chưa đặt — bỏ qua.'); process.exit(0); }
if (!/127\.0\.0\.1|localhost/.test(DB)) { console.error('Chỉ chạy với Postgres cục bộ (DB sẽ bị xoá sạch).'); process.exit(1); }

const ROOT = path.join(__dirname, '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const PORT = 4600 + Math.floor(Math.random() * 300);
const BASE = 'http://127.0.0.1:' + PORT;
const SITE = fs.mkdtempSync(path.join(os.tmpdir(), 'bladm-site-'));
const ADMIN = 'boss@example.com', STAFF = 'staff@example.com', STAFF2 = 'staff2@example.com';
const pool = new Pool({ connectionString: DB });
let pass = 0, fail = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---- SMTP giả (nodemailer 10) + GAS giả ---- */
const smtpGot = [];
const smtp = new SMTPServer({ authOptional: true, logger: false,   // STARTTLS bật (chứng chỉ tự ký của smtp-server) — mã thật đặt requireTLS
  onData(stream, session, cb) { let d = ''; stream.on('data', c => { d += c; }); stream.on('end', () => { smtpGot.push({ to: session.envelope.rcptTo.map(r => r.address), raw: d }); cb(); }); } });
const gasGot = [];
const GAS_PORT = PORT + 400;
const gas = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
    if (req.method === 'GET') return res.end('BIGLIGHT mail GAS v4 - test');
    const p = JSON.parse(b || '{}'); gasGot.push(p);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(p.secret && p.secret === gas.secret ? { ok: true } : { ok: false, error: 'forbidden_secret' }));
  });
});

let srv = null, srvLog = '';
function startServer(extraEnv) {
  return new Promise((resolve, reject) => {
    srvLog = '';
    srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: DB, SESSION_SECRET: SECRET, PORT: String(PORT),
      SITE_DIR: SITE, ADMIN_EMAILS: ADMIN, GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com', NODE_ENV: 'test', NODE_TLS_REJECT_UNAUTHORIZED: '0',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(PORT + 500), SMTP_SECURE: 'false', SMTP_NOAUTH: 'true', SMTP_USER: 'no-reply@example.com',
      MAIL_FROM: 'BIGLIGHT <no-reply@example.com>', ADMIN_NOTIFY_TO: 'notify@example.com', CRM_RELAY_URL: 'http://127.0.0.1:' + (PORT + 700) + '/relay', ...(extraEnv || {}) } });
    srv.stdout.on('data', d => { srvLog += d; }); srv.stderr.on('data', d => { srvLog += d; });
    const t0 = Date.now();
    (async function wait() {
      try { const r = await fetch(BASE + '/healthz'); if (r.ok) return resolve(); } catch (e) {}
      if (srv.exitCode != null) return reject(new Error('server exited: ' + srvLog));
      if (Date.now() - t0 > 20000) return reject(new Error('server start timeout: ' + srvLog));
      setTimeout(wait, 200);
    })();
  });
}
async function cookieFor(email) {
  const p = (await pool.query('SELECT * FROM profiles WHERE email=$1', [email])).rows[0];
  const sid = crypto.randomBytes(16).toString('hex');
  const sess = { cookie: { originalMaxAge: 7 * 864e5, expires: new Date(Date.now() + 7 * 864e5).toISOString(), httpOnly: true, path: '/', sameSite: 'lax' },
    user: { email: p.email, name: p.name, picture: '', role: p.role, mail_enabled: p.mail_enabled, gas_url: p.gas_url || '', status: p.status } };
  await pool.query('INSERT INTO admin_session(sid,sess,expire) VALUES($1,$2,now()+interval \'7 days\')', [sid, JSON.stringify(sess)]);
  return 'connect.sid=' + encodeURIComponent('s:' + signature.sign(sid, SECRET));
}
async function call(p, opt) {
  opt = opt || {};
  const headers = { 'Content-Type': 'application/json', ...(opt.headers || {}) };
  if (opt.cookie) headers.Cookie = opt.cookie;
  const r = await fetch(BASE + p, { method: opt.method || 'GET', headers, body: opt.body === undefined ? undefined : (typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body)) });
  let j = null; const txt = await r.text(); try { j = JSON.parse(txt); } catch (e) {}
  return { status: r.status, json: j, text: txt, headers: r.headers };
}

(async () => {
  await new Promise(r => smtp.listen(PORT + 500, '127.0.0.1', r));
  await new Promise(r => gas.listen(GAS_PORT, '127.0.0.1', r));
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await pool.query(`CREATE TABLE IF NOT EXISTS admin_session (sid varchar NOT NULL PRIMARY KEY, sess json NOT NULL, expire timestamp(6) NOT NULL)`);

  console.log('\nKhởi động');
  await ok('production + SESSION_SECRET yếu → máy chủ TỪ CHỐI chạy', async () => {
    const p = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: DB, SESSION_SECRET: 'change-me', NODE_ENV: 'production', PORT: String(PORT + 1), SITE_DIR: SITE } });
    const code = await new Promise(r => p.on('exit', r));
    assert.strictEqual(code, 1);
  });
  await startServer();
  await ok('schema chạy trên DB trống + cột mới gas_secret / owner_email có mặt', async () => {
    const c = (await pool.query("SELECT table_name||'.'||column_name k FROM information_schema.columns WHERE column_name IN ('gas_secret','owner_email')")).rows.map(x => x.k).sort();
    assert.deepStrictEqual(c, ['mail_drafts.owner_email', 'profiles.gas_secret']);
  });
  await pool.query(`INSERT INTO profiles(email,name,role,status,mail_enabled) VALUES
    ($1,'Boss','admin','active',true),($2,'Staff','staff','active',true),($3,'Staff2','staff','active',false)`, [ADMIN, STAFF, STAFF2]);
  const A = await cookieFor(ADMIN), S = await cookieFor(STAFF), S2 = await cookieFor(STAFF2);

  console.log('\nTrang quản trị: CSP + Quill tự lưu');
  await ok('2026-12-28 biểu tượng logo BIGLIGHT: favicon · icon 192/512 · apple-touch · manifest (không cần đăng nhập) + trang khai đủ thẻ + khối chặn bôi chữ máy cảm ứng', async () => {
    for (const [u, ct] of [['/favicon.ico', /icon/], ['/icon-192.png', /png/], ['/icon-512.png', /png/], ['/apple-touch-icon.png', /png/], ['/logo-mark.png', /png/], ['/manifest.webmanifest', /json/]]) {
      const r = await fetch(BASE + u); assert.strictEqual(r.status, 200, u); assert.ok(ct.test(r.headers.get('content-type') || ''), u + ' content-type');
    }
    const m = await (await fetch(BASE + '/manifest.webmanifest')).json(); assert.ok(m.icons.some(i => i.sizes === '512x512') && m.start_url === '/');
    const h = await (await fetch(BASE + '/')).text();
    for (const s of ['rel="icon" href="/favicon.ico"', 'rel="apple-touch-icon"', 'rel="manifest"', '(hover: none) and (pointer: coarse)', '/logo-mark.png']) assert.ok(h.includes(s), s);
    assert.ok(!/border-left:\s*[2-9]px[^;]*;[^}]*}/.test(h.replace(/#qeditor \.ncallout\{[^}]*}/, '')), 'viền trái màu');
  });
  await ok('/ có Content-Security-Policy (frame-ancestors none, object-src none) và không còn x-powered-by', async () => {
    const r = await call('/');
    const csp = r.headers.get('content-security-policy') || '';
    assert.ok(/frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp), csp);
    assert.ok(!r.headers.get('x-powered-by'));
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(r.text.includes('/vendor/quill.min.js') && !r.text.includes('cdn.quilljs.com'));
  });
  await ok('/posts/12 (đường SPA) cũng có CSP · /vendor/quill.min.js tải được', async () => {
    assert.ok(/default-src 'self'/.test((await call('/posts/12')).headers.get('content-security-policy') || ''));
    const q = await call('/vendor/quill.min.js'); assert.strictEqual(q.status, 200); assert.ok(q.text.length > 100000);
  });

  console.log('\n#3 Phiên: vô hiệu hoá / hạ quyền có tác dụng NGAY');
  await ok('印刷データ: chưa đăng nhập → 401; đăng nhập → danh sách + tải được PDF, có ghi 監査ログ; tên ngoài manifest → 404', async () => {
    assert.strictEqual((await call('/api/print-list')).status, 401);
    assert.strictEqual((await call('/api/print-file/kaisha-annai-nyuko.pdf')).status, 401);
    const l = await call('/api/print-list', { cookie: S2 }); assert.strictEqual(l.status, 200);
    const it = l.json.items.find(x => x.id === 'kaisha-annai'); assert.ok(it, 'thiếu kaisha-annai');
    assert.deepStrictEqual(it.files.map(f => f.key), ['nyuko', 'book', 'sra3', 'a3full', 'a3', 'a4']); assert.ok(it.files.every(f => f.size > 1e6), 'PDF phải có trong backend/print');
    const po = l.json.items.find(x => x.id === 'poster-gaikokujin'); assert.ok(po, 'thiếu poster-gaikokujin');
    assert.deepStrictEqual(po.files.map(f => f.key), ['vi-a2', 'vi-a3', 'id-a2', 'id-a3', 'my-a2', 'my-a3']); assert.ok(po.files.every(f => f.size > 1e5), 'PDF poster phải có trong backend/print');
    const r = await fetch(BASE + '/api/print-file/kaisha-annai-nyuko.pdf', { headers: { Cookie: S2 } }); assert.strictEqual(r.status, 200);
    assert.ok(/attachment/.test(r.headers.get('content-disposition') || '')); const b = Buffer.from(await r.arrayBuffer()); assert.strictEqual(b.subarray(0, 5).toString(), '%PDF-');
    const fl = l.json.items.find(x => x.id === 'chirashi-tobikomi'); assert.ok(fl && fl.kind === 'flyer', 'thiếu チラシ'); assert.deepStrictEqual(fl.files.map(f => f.label), ['溶接', '機械加工', '建設', '全業種']); assert.ok(fl.files.every(f => f.size > 1e5));
    const ms = l.json.items.find(x => x.id === 'chirashi-meishi-stand'); assert.ok(ms && ms.kind === 'flyer' && ms.files.length === 1 && ms.files[0].size > 1e5, 'thiếu チラシ 名刺スタンド');
    const kg = l.json.items.find(x => x.id === 'kaigo-guide'); assert.ok(kg && kg.pick === 'ダウンロード' && kg.files.length === 1 && kg.files[0].size > 1e5, 'thiếu 営業資料 介護 受入れガイド');
    const ks = l.json.items.find(x => x.id === 'kaigo-slides'); assert.ok(ks && ks.pick === 'ダウンロード' && ks.files.length === 1 && ks.files[0].size > 1e5, 'thiếu プレゼン資料 介護');
    const ty = l.json.items.find(x => x.id === 'teian-yosetsu'); assert.ok(ty && ty.pick === 'ダウンロード' && ty.files.length === 1 && ty.files[0].size > 1e5, 'thiếu 営業資料 溶接');
    assert.strictEqual((await call('/api/print-file/chirashi-yosetsu.pdf')).status, 401);
    assert.strictEqual((await fetch(BASE + '/api/print-file/manifest.json', { headers: { Cookie: S2 } })).status, 404);
    assert.strictEqual((await fetch(BASE + '/api/print-file/..%2Fserver.js', { headers: { Cookie: S2 } })).status, 404);
    const a = await pool.query("SELECT count(*)::int n FROM audit_logs WHERE entity='print' AND action='export'"); assert.strictEqual(a.rows[0].n, 1);
  });
  await ok('staff đang đăng nhập đọc được /api/inquiries', async () => { assert.strictEqual((await call('/api/inquiries', { cookie: S2 })).status, 200); });
  await ok('admin đặt staff2 = 無効 → request kế tiếp của staff2 bị 401 (không chờ 14 ngày)', async () => {
    assert.strictEqual((await call('/api/profiles/' + STAFF2, { method: 'PUT', cookie: A, body: { status: 'disabled' } })).status, 200);
    assert.strictEqual((await call('/api/inquiries', { cookie: S2 })).status, 401);
    const S2b = await cookieFor(STAFF2); const me = await call('/api/me', { cookie: S2b });
    assert.strictEqual(me.status, 200); assert.strictEqual(me.json.user, null, '/api/me phải trả user=null');
    assert.strictEqual((await pool.query("SELECT count(*)::int n FROM admin_session WHERE sess->'user'->>'email'=$1", [STAFF2])).rows[0].n, 0, 'phiên chưa bị xoá');
  });
  await ok('hạ staff → viewer: quyền tạo bài mất trong ≤ 20 giây (cache), không cần đăng xuất', async () => {
    const S3 = await cookieFor(STAFF);
    assert.strictEqual((await call('/api/profiles/' + STAFF, { method: 'PUT', cookie: A, body: { role: 'viewer' } })).status, 200);
    const r = await call('/api/posts', { method: 'POST', cookie: S3, body: { title: 'x', body: '<p>x</p>' } });
    assert.strictEqual(r.status, 403);
    await call('/api/profiles/' + STAFF, { method: 'PUT', cookie: A, body: { role: 'staff' } });
  });
  await ok('xoá người dùng → phiên của họ bị xoá ngay', async () => {
    await pool.query("INSERT INTO profiles(email,name,role,status) VALUES('temp@example.com','T','staff','active')");
    const T = await cookieFor('temp@example.com');
    assert.strictEqual((await call('/api/profiles/temp@example.com', { method: 'DELETE', cookie: A })).status, 200);
    assert.strictEqual((await call('/api/stats', { cookie: T })).status, 401);
  });

  console.log('\nLỗi máy chủ: không sập, không lộ SQL');
  await ok('PATCH /api/inquiries/abc → 500 chung chung, máy chủ vẫn sống (trước: unhandled rejection làm tắt Node 22)', async () => {
    const r = await call('/api/inquiries/abc', { method: 'PATCH', cookie: A, body: { status: 'done' } });
    assert.strictEqual(r.status, 500); assert.ok(!/bigint|syntax|invalid input/i.test(r.text), r.text);
    await sleep(300); assert.strictEqual((await call('/healthz')).status, 200);
  });
  await ok('DELETE /api/posts/xyz + JSON hỏng → không sập', async () => {
    await call('/api/posts/xyz', { method: 'DELETE', cookie: A });
    assert.strictEqual((await call('/api/inquiry', { method: 'POST', body: '{bad json' })).status, 400);
    assert.strictEqual((await call('/healthz')).status, 200);
  });

  console.log('\n#2/#6 Lọc HTML bài viết + URL');
  const EVIL = '<h2>見出し</h2><p onclick="steal()">本文<img src="x" onerror="alert(1)"></p><script>alert(document.cookie)</script>' +
    '<a href="javascript:alert(1)">bad</a><a href="/news/" target="_blank">ok</a><iframe src="https://evil.example/x"></iframe>' +
    '<div class="nembed"><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" allowfullscreen></iframe></div><div class="ncallout">注意</div>';
  let pid = null;
  await ok('staff tạo bài chứa <script>/onerror/javascript:/iframe lạ → lưu bản ĐÃ LỌC, giữ phần hợp lệ', async () => {
    const r = await call('/api/posts', { method: 'POST', cookie: S, body: { site: 'corp', excerpt: '説明', title: 'テスト記事', slug: 'test-xss', body: EVIL, status: 'published' } });
    assert.strictEqual(r.status, 200, r.text); pid = r.json.item.id;
    const b = (await pool.query('SELECT body FROM posts WHERE id=$1', [pid])).rows[0].body;
    assert.ok(!/<script|onerror|onclick|javascript:|evil\.example/i.test(b), b);
    assert.ok(/youtube\.com\/embed\/dQw4w9WgXcQ/.test(b) && /class="ncallout"/.test(b) && /<h2>/.test(b), b);
    assert.ok(/rel="noopener noreferrer"/.test(b), 'target=_blank thiếu rel');
  });
  await ok('bài CŨ (lưu thẳng vào DB, chưa lọc) → GET /api/posts/:id trả bản đã lọc', async () => {
    await pool.query('UPDATE posts SET body=$1 WHERE id=$2', [EVIL, pid]);
    const r = await call('/api/posts/' + pid, { cookie: A });
    assert.ok(!/<script|onerror|javascript:/i.test(r.json.item.body), r.json.item.body);
  });
  await ok('trang tĩnh biglight.jp/news/test-xss/ sinh ra không có script độc (kể cả từ bài cũ)', async () => {
    await call('/api/news/regenerate', { method: 'POST', cookie: A });
    const html = fs.readFileSync(path.join(SITE, 'news', 'test-xss', 'index.html'), 'utf8');
    const art = html.slice(html.indexOf('<div class="nbody">'), html.indexOf('</article>'));
    assert.ok(!/alert\(|onerror|javascript:/i.test(art), art.slice(0, 400));
  });
  await ok('ảnh bìa / CTA / canonical là javascript: hoặc chứa dấu nháy → 400 nói rõ ô nào', async () => {
    let r = await call('/api/posts/' + pid, { method: 'PUT', cookie: A, body: { cover_image: 'javascript:alert(1)' } });
    assert.strictEqual(r.status, 400); assert.ok(/画像URL/.test(r.json.error), r.text);
    r = await call('/api/posts/' + pid, { method: 'PUT', cookie: A, body: { cta_blocks: [{ label: 'x', url: 'javascript:x' }] } });
    assert.strictEqual(r.status, 400); assert.ok(/CTA 1/.test(r.json.error));
    r = await call('/api/posts/' + pid, { method: 'PUT', cookie: A, body: { canonical_url: 'https://biglight.jp/a"><script>' } });
    assert.strictEqual(r.status, 400);
  });
  await ok("ảnh bìa có ' ( ) → mã hoá, không thoát được khỏi url('…') trong CSS", async () => {
    const r = await call('/api/posts/' + pid, { method: 'PUT', cookie: A, body: { cover_image: "https://biglight.jp/a').x{(b)" } });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.item.cover_image, 'https://biglight.jp/a%27%29.x{%28b%29');
  });
  await ok('regenerate gọi 5 lần cùng lúc → không lỗi, file đầy đủ (hàng đợi)', async () => {
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => call('/api/news/regenerate', { method: 'POST', cookie: A })));
    assert.ok(rs.every(r => r.status === 200), rs.map(r => r.status).join(','));
    assert.ok(fs.existsSync(path.join(SITE, 'news', 'index.html')));
  });

  console.log('\n#5 Form công khai: IP + chống bắn mail');
  await ok('đổi phần đầu X-Forwarded-For KHÔNG né được hạn mức 8 lần/10 phút (IP lấy từ proxy tin cậy)', async () => {
    const codes = [];
    for (let i = 0; i < 9; i++) codes.push((await call('/api/download', { method: 'POST', headers: { 'X-Forwarded-For': '10.0.0.' + i + ', 203.0.113.9' }, body: { name: 'n', email: 'a' + i + '@example.com' } })).status);
    assert.deepStrictEqual(codes.slice(0, 8), [200, 200, 200, 200, 200, 200, 200, 200]); assert.strictEqual(codes[8], 429);
    const ips = (await pool.query('SELECT DISTINCT ip FROM downloads')).rows.map(r => r.ip);
    assert.deepStrictEqual(ips, ['203.0.113.9'], 'IP ghi sai: ' + ips);
  });
  // Mã thời gian (2026-10-08): form thật lấy ft từ /api/form-config rồi mới gửi (≥ 3 giây sau).
  const FT = (await call('/api/form-config')).json.ft; await sleep(3100);
  await ok('cùng một email gửi form 5 lần/24h → chỉ 3 thư tự động trả lời tới email đó (thông báo nội bộ vẫn đủ 5)', async () => {
    smtpGot.length = 0;
    /* 2026-11-01 お礼は CRM の 口（relay）で 送る。上限 3 通は 同じ */
    const relayed = [];
    const crm0 = http.createServer((q, w) => { let b = ''; q.on('data', c => b += c); q.on('end', async () => { relayed.push(await (await fetch(BASE + '/api/public/mail-ticket/' + JSON.parse(b).ticket)).json()); w.setHeader('Content-Type', 'application/json'); w.end('{"ok":true}'); }); });
    await new Promise(r => crm0.listen(PORT + 700, '127.0.0.1', r));
    for (let i = 0; i < 5; i++) await call('/api/inquiry', { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.' + i }, body: { name: 'N', email: 'victim@example.com', tel: '000', message: 'hi', ft: FT } });
    await sleep(1500);
    crm0.close();
    const toVictim = relayed.filter(m => m.to.includes('victim@example.com')).length, toNotify = smtpGot.filter(m => m.to.includes('notify@example.com')).length;
    assert.strictEqual(toVictim, 3, 'victim ' + toVictim); assert.strictEqual(toNotify, 5, 'notify ' + toNotify);
  });

  await ok('cùng một email lần thứ 6 trong 24h → 429 (đổi IP cũng không qua)', async () => {
    const r = await call('/api/inquiry', { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.77' }, body: { name: 'N', email: 'VICTIM@example.com', tel: '000', message: 'hi', ft: FT } });
    assert.strictEqual(r.status, 429, r.text);
  });

  console.log('\n2026-10-08 Chống bot + lọc 営業');
  const inq = (ip, body) => call('/api/inquiry', { method: 'POST', headers: { 'X-Forwarded-For': ip }, body: { name: '林', tel: '052', ...body } });
  const lastInq = async email => (await pool.query('SELECT * FROM inquiries WHERE email=$1 ORDER BY id DESC LIMIT 1', [email])).rows[0];
  await ok('/api/form-config: CORS biglight.jp, no-store, ft có chữ ký, chưa có khoá Turnstile → null', async () => {
    const r = await call('/api/form-config');
    assert.strictEqual(r.headers.get('access-control-allow-origin'), 'https://biglight.jp');
    assert.strictEqual(r.headers.get('cache-control'), 'no-store');
    assert.ok(/^\d+\.[A-Za-z0-9_-]{22}$/.test(r.json.ft)); assert.strictEqual(r.json.turnstileSiteKey, null);
  });
  await ok('CORS: tokutei.biglight.jp được nhận, nguồn lạ → trả biglight.jp', async () => {
    const a = await call('/api/form-config', { headers: { Origin: 'https://tokutei.biglight.jp' } });
    assert.strictEqual(a.headers.get('access-control-allow-origin'), 'https://tokutei.biglight.jp');
    const b = await call('/api/form-config', { headers: { Origin: 'https://evil.example' } });
    assert.strictEqual(b.headers.get('access-control-allow-origin'), 'https://biglight.jp');
  });
  await ok('không có ft (bot POST thẳng) → vẫn lưu nhưng spam=bot, KHÔNG gửi mail nào', async () => {
    smtpGot.length = 0;
    assert.strictEqual((await inq('192.0.2.1', { email: 'bot1@example.com', message: '採用を検討しています' })).status, 200);
    await sleep(800);
    const r = await lastInq('bot1@example.com'); assert.strictEqual(r.spam, 'bot'); assert.ok(/トークンなし/.test(r.spam_reason));
    assert.strictEqual(smtpGot.length, 0);
  });
  await ok('ft giả chữ ký / gửi ngay khi vừa mở form (< 3 giây) → spam=bot', async () => {
    await inq('192.0.2.2', { email: 'bot2@example.com', message: 'x', ft: Date.now() + '.AAAAAAAAAAAAAAAAAAAAAA' });
    assert.ok(/不正/.test((await lastInq('bot2@example.com')).spam_reason));
    const fresh = (await call('/api/form-config')).json.ft;
    await inq('192.0.2.3', { email: 'bot3@example.com', message: 'x', ft: fresh });
    assert.ok(/速すぎる/.test((await lastInq('bot3@example.com')).spam_reason));
  });
  await ok('thư chào hàng (突然のご連絡…ご案内) → spam=sales, không thông báo', async () => {
    smtpGot.length = 0;
    await inq('192.0.2.4', { email: 'sales@example.com', company: '株式会社マルジュ', ft: FT, message: '突然のご連絡失礼いたします。株式会社マルジュの庭木と申します。弊社では登録支援機関様向けにフォームDMツールを提供しております。ぜひご案内させていただきたく、ご連絡いたしました。' });
    await sleep(800);
    const r = await lastInq('sales@example.com'); assert.strictEqual(r.spam, 'sales', JSON.stringify(r)); assert.strictEqual(smtpGot.length, 0);
  });
  await ok('người gửi tự chọn 種別「営業・ご提案」 → spam=sales, cột kind lưu lại', async () => {
    await inq('192.0.2.5', { email: 'kind@example.com', kind: '営業・ご提案', message: 'よろしくお願いします', ft: FT });
    const r = await lastInq('kind@example.com'); assert.strictEqual(r.spam, 'sales'); assert.strictEqual(r.kind, '営業・ご提案');
  });
  await ok('khách thật viết trang trọng (と申します・弊社・採用を検討) → KHÔNG bị gắn 営業, thông báo có 種別', async () => {
    smtpGot.length = 0;
    await inq('192.0.2.6', { email: 'act@example.com', company: 'アクト株式会社', kind: '外国人材の採用について', ft: FT, message: 'はじめまして。愛知県清須市で精密加工業を営んでおります、アクト株式会社の林と申します。このたび製造部門の体制強化に伴い、ベトナム人材の採用を検討しており、ご相談させていただきたくご連絡いたしました。弊社は半導体関連の部品を製造しております。' });
    await sleep(800);
    const r = await lastInq('act@example.com'); assert.strictEqual(r.spam, null, r.spam_reason);
    const n = smtpGot.find(m => m.to.includes('notify@example.com')); assert.ok(n, 'không có thông báo');
  });
  await ok('stats: 未対応 / 合計 không tính 営業・迷惑; có số 30 ngày', async () => {
    const st = (await call('/api/stats', { cookie: A })).json;
    const real = (await pool.query("SELECT count(*)::int n FROM inquiries WHERE spam IS NULL")).rows[0].n;
    assert.strictEqual(st.inquiriesTotal, real); assert.ok(st.inquiriesSpam30d >= 5, JSON.stringify(st));
  });
  await ok('PATCH spam: 「営業ではない」 trả về null + 監査ログ; giá trị lạ → 400; 資料請求 cũng đổi được', async () => {
    const id = (await lastInq('kind@example.com')).id;
    assert.strictEqual((await call('/api/inquiries/' + id, { method: 'PATCH', cookie: A, body: { spam: 'xxx' } })).status, 400);
    assert.strictEqual((await call('/api/inquiries/' + id, { method: 'PATCH', cookie: A, body: { spam: null } })).status, 200);
    assert.strictEqual((await lastInq('kind@example.com')).spam, null);
    const a = (await pool.query("SELECT detail FROM audit_logs WHERE entity='inquiry' AND entity_id=$1 ORDER BY id DESC LIMIT 1", [String(id)])).rows[0];
    assert.deepStrictEqual(a.detail.spam, { from: 'sales', to: null });
    const did = (await pool.query('SELECT id FROM downloads ORDER BY id LIMIT 1')).rows[0].id;
    assert.strictEqual((await call('/api/downloads/' + did, { method: 'PATCH', cookie: A, body: { spam: null } })).status, 200);
  });
  await ok('資料DL không ft → vẫn 200 (PDF đã tải) nhưng spam=bot; có ft → bình thường', async () => {
    await call('/api/download', { method: 'POST', headers: { 'X-Forwarded-For': '192.0.2.20' }, body: { name: 'n', email: 'dl1@example.com' } });
    await call('/api/download', { method: 'POST', headers: { 'X-Forwarded-For': '192.0.2.20' }, body: { name: 'n', email: 'dl2@example.com', ft: FT } });
    const rows = (await pool.query("SELECT email,spam FROM downloads WHERE email IN ('dl1@example.com','dl2@example.com') ORDER BY email")).rows;
    assert.deepStrictEqual(rows.map(r => r.spam), ['bot', null]);
  });

  console.log('\n2026-10-08 (G) Đăng nhập chỉ cho người đã thêm');
  await ok('admin thêm người dùng → active ngay; trùng → 409; email sai → 400; staff → 403', async () => {
    const r = await call('/api/profiles', { method: 'POST', cookie: A, body: { email: 'New@Example.com', role: 'staff', mail_enabled: true } });
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.item.status, 'active'); assert.strictEqual(r.json.item.email, 'new@example.com');
    assert.strictEqual((await call('/api/profiles', { method: 'POST', cookie: A, body: { email: 'new@example.com' } })).status, 409);
    assert.strictEqual((await call('/api/profiles', { method: 'POST', cookie: A, body: { email: 'abc' } })).status, 400);
    assert.strictEqual((await call('/api/profiles', { method: 'POST', cookie: S, body: { email: 'x@example.com' } })).status, 403);
  });
  await ok('/auth/google: quá 20 lần / 10 phút / IP → 429', async () => {
    const codes = [];
    for (let i = 0; i < 21; i++) codes.push((await call('/auth/google', { method: 'POST', headers: { 'X-Forwarded-For': '192.0.2.99' }, body: { credential: 'bad.token.' + i } })).status);
    assert.ok(codes.slice(0, 20).every(c => c === 401), codes.join(',')); assert.strictEqual(codes[20], 429);
  });

  console.log('\nGAS v4 + gửi mail (nodemailer 10)');
  await ok('/api/profiles KHÔNG trả URL GAS của người khác (chỉ gas_set)', async () => {
    await pool.query('UPDATE profiles SET gas_url=$1 WHERE email=$2', ['http://127.0.0.1:' + GAS_PORT + '/exec', STAFF]);
    const r = await call('/api/profiles', { cookie: A });
    const st = r.json.items.find(x => x.email === STAFF);
    assert.strictEqual(st.gas_set, true); assert.ok(!('gas_url' in st) && !/127\.0\.0\.1/.test(r.text));
  });
  let secret = null;
  await ok('/api/me/gas-secret: tạo 1 lần, gọi lại trả cùng khoá; người khác không đọc được khoá của mình', async () => {
    const a = await call('/api/me/gas-secret', { cookie: S }), b = await call('/api/me/gas-secret', { cookie: S });
    secret = a.json.secret; assert.ok(secret && secret.length >= 30); assert.strictEqual(b.json.secret, secret);
    assert.notStrictEqual((await call('/api/me/gas-secret', { cookie: A })).json.secret, secret);
  });
  await ok('gửi qua GAS mang theo khoá; GAS v4 có khoá khác → lỗi rõ ràng, KHÔNG ghi 送信', async () => {
    gas.secret = 'khac'; gasGot.length = 0;
    let r = await call('/api/mail/send', { method: 'POST', cookie: S, body: { to: 'c@example.com', subject: 's', body: 'b' } });
    assert.strictEqual(r.status, 500); assert.ok(/鍵が一致しません/.test(r.json.error), r.text);
    assert.strictEqual(gasGot[0].secret, secret);
    gas.secret = secret;
    r = await call('/api/mail/send', { method: 'POST', cookie: S, body: { to: 'c@example.com', subject: 's', body: 'b' } });
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.via, 'gas');
  });
  await ok('kiểm phiên bản GAS nhận ra v4', async () => {
    const r = await call('/api/gas/check', { method: 'POST', cookie: S, body: {} });
    assert.strictEqual(r.json.version, 'v4', r.text);
  });
  await ok('không có GAS → gửi bằng SMTP qua nodemailer 10, kèm file đính kèm', async () => {
    const MAT = path.join(SITE, 'assets', 'materials'); fs.mkdirSync(MAT, { recursive: true });
    fs.writeFileSync(path.join(MAT, 'mat-1-testfile.pdf'), '%PDF-1.4 test');
    const m = (await pool.query("INSERT INTO materials(name,filename,size) VALUES('会社案内','mat-1-testfile.pdf',13) RETURNING id")).rows[0];
    smtpGot.length = 0;
    const r = await call('/api/mail/send', { method: 'POST', cookie: A, body: { to: 'x@example.com', subject: '件名', body: '本文', attachIds: [m.id] } });
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.via, 'smtp');
    await sleep(500); assert.ok(smtpGot.length === 1 && /会社案内|filename/.test(smtpGot[0].raw));
  });

  console.log('\nNháp, lịch sử, danh sách');
  await ok('nháp mail: người khác không đọc / sửa / xoá được nháp của mình', async () => {
    const d = (await call('/api/mail/drafts', { method: 'POST', cookie: S, body: { subject: 'mine', body: 'b' } })).json.item;
    assert.strictEqual((await call('/api/mail/drafts', { cookie: A })).json.items.length, 0);
    await call('/api/mail/drafts', { method: 'POST', cookie: A, body: { id: d.id, subject: 'hijack' } });
    await call('/api/mail/drafts/' + d.id, { method: 'DELETE', cookie: A });
    const row = (await pool.query('SELECT subject FROM mail_drafts WHERE id=$1', [d.id])).rows[0];
    assert.strictEqual(row && row.subject, 'mine');
  });
  await ok('送信履歴: staff không xoá được (403), admin xoá được', async () => {
    const id = (await pool.query('SELECT id FROM mail_logs ORDER BY id LIMIT 1')).rows[0].id;
    assert.strictEqual((await call('/api/mail/logs/' + id, { method: 'DELETE', cookie: S })).status, 403);
    assert.strictEqual((await call('/api/mail/logs/' + id, { method: 'DELETE', cookie: A })).status, 200);
  });
  await ok('danh sách 問い合わせ trả total; limit nhỏ hơn total vẫn báo đúng tổng', async () => {
    const r = await call('/api/inquiries?limit=2', { cookie: A });
    assert.strictEqual(r.json.items.length, 2); assert.ok(r.json.total >= 5, r.text.slice(0, 200));
  });

  console.log('\nMCP vẫn chạy qua route đã bọc');
  await ok('khoá write: tools/list + admin_create_post với <script> → bài nháp đã lọc', async () => {
    const k = (await call('/api/api-keys', { method: 'POST', cookie: A, body: { name: 'test', scopes: ['read', 'write'] } })).json.key;
    const rpc = (method, params) => call('/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + k }, body: { jsonrpc: '2.0', id: 1, method, params } });
    const tl = await rpc('tools/list', {}); assert.ok(tl.json.result.tools.some(t => t.name === 'admin_create_post'));
    const c = await rpc('tools/call', { name: 'admin_create_post', arguments: { title: 'MCP記事', body: '<p>ok</p><script>x()</script>' } });
    assert.strictEqual(c.json.result.isError, false, c.text);
    const b = (await pool.query("SELECT body,status FROM posts WHERE title='MCP記事'")).rows[0];
    assert.strictEqual(b.status, 'draft'); assert.ok(!/script/.test(b.body), b.body);
    const li = await rpc('tools/call', { name: 'admin_list_inquiries', arguments: { limit: 3 } });
    assert.strictEqual(li.json.result.isError, false, li.text);
  });

  await ok('監査ログ: canonical_url・robots_follow の 変更前→変更後 が 残る（画面 と API/MCP の 両方）', async () => {
    const mk = await call('/api/posts', { method: 'POST', cookie: A, body: { title: '監査canonical', body: '<p>x</p>', status: 'draft' } });
    assert.strictEqual(mk.status, 200, mk.text); const id = mk.json.item.id;
    const last = async () => (await pool.query("SELECT actor_name,detail FROM audit_logs WHERE entity='post' AND action='update' AND entity_id=$1 ORDER BY id DESC LIMIT 1", [String(id)])).rows[0];
    const u = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { canonical_url: 'https://biglight.jp/contact/', robots_follow: false } });
    assert.strictEqual(u.status, 200, u.text);
    const a1 = await last();
    assert.deepStrictEqual(a1.detail.canonical_url, { from: null, to: '/contact/' });
    assert.deepStrictEqual(a1.detail.robots_follow, { from: true, to: false });
    assert.strictEqual(a1.detail.robots_index, undefined);   // 変えていない 項目は 出ない
    assert.ok(!/^API:/.test(a1.actor_name || ''));
    const k = (await call('/api/api-keys', { method: 'POST', cookie: A, body: { name: 'canon', scopes: ['read', 'write'] } })).json.key;
    const c = await call('/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + k }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'admin_update_post', arguments: { id, canonical_url: 'https://biglight.jp/company/', robots_follow: true } } } });
    assert.strictEqual(c.json.result.isError, false, c.text);
    const a2 = await last();
    assert.ok(/^API:canon／/.test(a2.actor_name), a2.actor_name);
    assert.deepStrictEqual(a2.detail.canonical_url, { from: '/contact/', to: '/company/' });
    assert.deepStrictEqual(a2.detail.robots_follow, { from: false, to: true });
    await call('/api/posts/' + id, { method: 'DELETE', cookie: A });
  });

  await ok('trong suốt bài test máy chủ không in unhandledRejection', async () => { assert.ok(!/unhandledRejection/.test(srvLog), srvLog.slice(-500)); });

  console.log('\n2026-11-01 資料請求の設定');
  await ok('設定: 管理者のみ・公開 API に 通知先は 出ない', async () => {
    assert.strictEqual((await call('/api/material-settings', { cookie: S })).status, 403);
    const b = { fromName: 'BIGLIGHT', fromAddr: 'info@biglight.jp', replyTo: 'sales@biglight.jp', notifyTo: 'a@biglight.jp, b@biglight.jp', subject: '件名', body: 'x {{資料リンク}}', days: 90, docDays: { profile: 14, guide: 90, preparation: 30, field: 365 }, inquirySubject: 'お礼', inquiryBody: '{{お名前}} {{お問い合わせ内容}}' };
    assert.strictEqual((await call('/api/material-settings', { method: 'PUT', cookie: A, body: { ...b, fromAddr: 'x@gmail.com' } })).status, 400);
    assert.strictEqual((await call('/api/material-settings', { method: 'PUT', cookie: A, body: { ...b, body: 'リンクなし' } })).status, 400);
    assert.strictEqual((await call('/api/material-settings', { method: 'PUT', cookie: A, body: { ...b, days: 7 } })).status, 400);
    const r = await call('/api/material-settings', { method: 'PUT', cookie: A, body: b }); assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(r.json.settings.notifyTo, ['a@biglight.jp', 'b@biglight.jp']);
    const p = await call('/api/public/material-settings');
    assert.strictEqual(p.json.fromAddr, 'info@biglight.jp'); assert.strictEqual(p.json.notifyTo, undefined);
    assert.strictEqual(p.json.docDays.profile, 14); assert.strictEqual(p.json.inquiryBody, undefined);
    assert.strictEqual((await call('/api/material-settings', { method: 'PUT', cookie: A, body: { ...b, inquiryBody: 'なし' } })).status, 400);
    assert.strictEqual((await call('/api/material-settings', { method: 'PUT', cookie: A, body: { ...b, docDays: { profile: 7 } } })).status, 400);
  });
  await ok('テスト送信: 券は 1 回限り・宛先は ログイン中の本人', async () => {
    let got = null;
    const crm = http.createServer((q, w) => { let b = ''; q.on('data', c => b += c); q.on('end', async () => { const t = JSON.parse(b).ticket; got = await (await fetch(BASE + '/api/public/mail-ticket/' + t)).json(); const again = await fetch(BASE + '/api/public/mail-ticket/' + t); w.setHeader('Content-Type', 'application/json'); w.end(JSON.stringify({ ok: again.status === 404 })); }); });
    await new Promise(r => crm.listen(PORT + 700, '127.0.0.1', r));
    const r = await call('/api/material-settings/test', { method: 'POST', cookie: A, body: {} });
    crm.close();
    assert.strictEqual(r.json.ok, true, r.text); assert.deepStrictEqual(got.to, [ADMIN]); assert.strictEqual(got.fresh, true);
  });
  await ok('お問い合わせ: お礼は 本人へ 内容つき・通知は 分類つき・営業は どちらも 送らない・自動送付は お礼なし', async () => {
    const got = [];
    const crm = http.createServer((q, w) => { let b = ''; q.on('data', c => b += c); q.on('end', async () => { got.push(await (await fetch(BASE + '/api/public/mail-ticket/' + JSON.parse(b).ticket)).json()); w.setHeader('Content-Type', 'application/json'); w.end('{"ok":true}'); }); });
    await new Promise(r => crm.listen(PORT + 700, '127.0.0.1', r));
    const F = (await call('/api/form-config')).json.ft; await sleep(3100);
    const send = (ip, x) => call('/api/inquiry', { method: 'POST', headers: { 'X-Forwarded-For': ip }, body: { name: '林', tel: '052', company: '株式会社A', ft: F, ...x } });
    await send('192.0.2.71', { email: 't1@example.com', kind: '無料相談（採用について）', message: '採用を検討しています。溶接3名' }); await sleep(500);
    const th = got.find(x => x.to[0] === 't1@example.com'), nf = got.find(x => x.to[0] === 'a@biglight.jp');
    assert.ok(th && th.text.includes('採用を検討しています。溶接3名'), JSON.stringify(got)); assert.ok(nf && nf.subject.startsWith('【採用のご相談】'), JSON.stringify(got));
    got.length = 0;
    await send('192.0.2.72', { email: 't2@example.com', kind: 'その他', message: '突然のご連絡失礼いたします。弊社は人材紹介サービスを運営しております。ご提案させていただきたく' }); await sleep(400);
    assert.strictEqual(got.length, 0, JSON.stringify(got));
    await send('192.0.2.73', { email: 't3@example.com', kind: '資料請求（自動送付）', message: '【資料請求】会社案内' }); await sleep(400);
    assert.ok(!got.some(x => x.to[0] === 't3@example.com')); assert.ok(got.some(x => x.subject.startsWith('【資料請求】')));
    got.length = 0;
    await send('192.0.2.74', { email: 't4@example.com', kind: '資料請求（自動送付・特定技能ノート）', message: '【資料請求】特定技能ガイド' }); await sleep(400);
    const n4 = got.find(x => x.subject.startsWith('【資料請求・特定技能ノート】'));
    assert.ok(!got.some(x => x.to[0] === 't4@example.com'), JSON.stringify(got));
    assert.ok(n4 && n4.to.includes('n-tung@biglight.jp') && n4.to.includes('a@biglight.jp'), JSON.stringify(got));
    crm.close();
  });
  await ok('?shiryo=1 は 資料請求だけ', async () => {
    await pool.query("INSERT INTO inquiries(company,name,email,tel,message,kind) VALUES('C','N','s1@example.com','0','m','資料請求（自動送付）'),('C','N','s2@example.com','0','m','無料相談')");
    const r = await call('/api/inquiries?shiryo=1', { cookie: A });
    assert.ok(r.json.items.some(x => x.email === 's1@example.com')); assert.ok(!r.json.items.some(x => x.email === 's2@example.com'));
  });
  await ok('請求一覧: ログイン必須・CRM へは 券だけ・券は purpose status', async () => {
    assert.notStrictEqual((await call('/api/material-requests')).status, 200);
    let tk = null, url = '';
    const crm = http.createServer((q, w) => { url = q.url; let b = ''; q.on('data', c => b += c); q.on('end', async () => { tk = await (await fetch(BASE + '/api/public/mail-ticket/' + JSON.parse(b).ticket)).json(); w.setHeader('Content-Type', 'application/json'); w.end(JSON.stringify({ items: [{ id: 'MR1', email: 'a@b.jp', links: [{ label: '会社案内', opens: 2, pdfs: 1 }] }] })); }); });
    await new Promise(r => crm.listen(PORT + 700, '127.0.0.1', r));
    const r = await call('/api/material-requests', { cookie: A }); crm.close();
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.items[0].links[0].opens, 2); assert.strictEqual(tk.purpose, 'status'); assert.ok(url.endsWith('/status'), url);
  });
  await ok('資料一覧の /api/shiryo-list と メールの /api/materials は 別物', async () => {
    assert.ok(Array.isArray((await call('/api/materials', { cookie: A })).json.items));
    assert.notStrictEqual((await call('/api/shiryo-list')).status, 200);
  });

  console.log('\n2026-12-10 標準テンプレート + 送信履歴の本文 + 相手ごとのやり取り');
  await ok('DB trống → 30 mẫu chuẩn được nạp, 3 nhóm mới đứng đầu danh mục', async () => {
    const { SEED_TEMPLATES, SEED_CATS } = require('../mailSeeds');
    assert.strictEqual(SEED_TEMPLATES.length, 30); assert.strictEqual(new Set(SEED_TEMPLATES.map(x => x.key)).size, 30);
    const l = (await call('/api/mail/templates', { cookie: A })).json.items;
    for (const x of SEED_TEMPLATES) assert.ok(l.some(y => y.name === x.name && y.category === x.category && y.body === x.body), x.key);
    const cats = (await call('/api/mail/meta', { cookie: A })).json.tpl_cats;
    assert.deepStrictEqual(cats.slice(0, 3), SEED_CATS); assert.ok(cats.includes('その他') && cats.includes('資料送付'));
    for (const x of SEED_TEMPLATES) assert.ok(cats.includes(x.category), x.category);
  });
  await ok('mẫu chuẩn: không còn ${…} sót, chỉ dùng biến có thật, link JOB đúng, mẫu 企業 có chữ ký + số điện thoại', async () => {
    const { SEED_TEMPLATES, CAT_JOB } = require('../mailSeeds');
    const VARS = ['company_name', 'contact_name', 'today', 'sales_name', 'phone', 'email', 'industry', 'address'];
    for (const x of SEED_TEMPLATES) {
      const all = x.subject + '\n' + x.body;
      assert.ok(!/\$\{|undefined/.test(all), x.key + ' sót biến JS');
      for (const v of all.match(/\{\{\w+\}\}/g) || []) assert.ok(VARS.includes(v.slice(2, -2)), x.key + ' biến lạ ' + v);
      if (x.category === CAT_JOB) { assert.ok(/https:\/\/job\.biglight\.jp\/(register|app)/.test(x.body), x.key + ' thiếu link JOB'); assert.ok(!/●/.test(all), x.key); }
      else { assert.ok(/052-908-7944/.test(x.body) && /\{\{sales_name\}\}\nBIGLIGHT株式会社/.test(x.body), x.key + ' thiếu chữ ký'); assert.ok(x.body.startsWith('{{company_name}}\n{{contact_name}} 様'), x.key); }
    }
  });
  let delName = '';
  await ok('sửa 1 mẫu + xoá 1 mẫu → khởi động lại: không nạp lại, không ghi đè, không trùng', async () => {
    const l = (await call('/api/mail/templates', { cookie: A })).json.items;
    const n0 = l.length, ed = l.find(x => x.name.startsWith('日程｜面談の候補日')), del = l.find(x => x.name.startsWith('企業｜営業・ご提案')); delName = del.name;
    assert.strictEqual((await call('/api/mail/templates/' + ed.id, { method: 'PUT', cookie: A, body: { body: '社内で直した本文' } })).status, 200);
    assert.strictEqual((await call('/api/mail/templates/' + del.id, { method: 'DELETE', cookie: A })).status, 200);
    srv.kill(); await new Promise(r => srv.on('exit', r)); await startServer();
    const l2 = (await call('/api/mail/templates', { cookie: A })).json.items;
    assert.strictEqual(l2.length, n0 - 1); assert.ok(!l2.some(x => x.name === delName));
    assert.strictEqual(l2.find(x => x.id === ed.id).body, '社内で直した本文');
    assert.strictEqual((await pool.query("SELECT jsonb_array_length(val) n FROM mail_meta WHERE key='tpl_seeded'")).rows[0].n, 30);
  });
  await ok('gửi mail → 送信履歴 lưu nội dung; danh sách chung không kèm nội dung (has_body), mở 1 thư thì có', async () => {
    await inq('192.0.2.61', { company: '株式会社やり取り', name: '履歴 太郎', email: 'Thread@Example.com', tel: '052-000-0000', kind: '外国人材の採用について', message: '特定技能の採用を検討しています。面談希望です。', ft: FT });
    const q = (await pool.query("SELECT * FROM inquiries WHERE lower(email)='thread@example.com' ORDER BY id DESC LIMIT 1")).rows[0]; assert.ok(q, 'inquiry không lưu');
    const r = await call('/api/mail/send', { method: 'POST', cookie: A, body: { to: 'thread@example.com', toName: '履歴 太郎', recipientKey: 'inquiry:' + q.id, subject: '日程のご相談', body: '候補日時\n① 12月15日（火）10:00〜', templateName: '日程｜面談の候補日を3つお送りする' } });
    assert.strictEqual(r.status, 200, r.text);
    await pool.query("INSERT INTO mail_logs(sender,to_email,subject) VALUES('旧','old@example.com','本文の列ができる前の記録')");
    const list = (await call('/api/mail/logs', { cookie: S })).json.items, g = list.find(x => x.to_email === 'thread@example.com');
    assert.ok(g && g.has_body === true && g.body === undefined, JSON.stringify(g));
    assert.ok(list.some(x => x.has_body === false), 'thư cũ (trước khi có cột body) phải là has_body=false');
    const one = await call('/api/mail/logs/' + g.id, { cookie: S });
    assert.strictEqual(one.json.item.body, '候補日時\n① 12月15日（火）10:00〜');
    assert.strictEqual((await call('/api/mail/logs/999999', { cookie: S })).status, 404);
    assert.strictEqual((await call('/api/mail/logs/abc', { cookie: S })).status, 404);
  });
  await ok('翻訳: chưa đăng nhập 401; ngôn ngữ lạ 400; rỗng → rỗng; có mạng → tiếng Việt sang 日本語', async () => {
    assert.strictEqual((await call('/api/translate', { method: 'POST', body: { text: 'Xin chào', to: 'ja' } })).status, 401);
    assert.strictEqual((await call('/api/translate', { method: 'POST', cookie: S, body: { text: 'Xin chào', to: 'xx' } })).status, 400);
    assert.strictEqual((await call('/api/translate', { method: 'POST', cookie: S, body: { text: '  ', to: 'ja' } })).json.text, '');
    const r = await call('/api/translate', { method: 'POST', cookie: S, body: { text: 'Tôi muốn tìm việc làm.\nXin cảm ơn.', to: 'ja' } });
    if (r.status === 502) { console.log('    (không có mạng — bỏ qua phần dịch thật)'); return; }
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.src, 'vi');
    assert.ok(/[぀-ヿ一-鿿]/.test(r.json.text) && r.json.text.includes('\n'), r.json.text);
  });
  await ok('やり取り theo địa chỉ mail: gộp 受信 (2 lần hỏi, khác hoa/thường) + 送信 kèm nội dung, mới nhất trước; người khác không lẫn', async () => {
    await inq('192.0.2.62', { company: '株式会社やり取り', name: '履歴 太郎', email: 'thread@example.com', tel: '052-000-0000', kind: '料金・資料について', message: '料金も教えてください。', ft: FT });
    const t = (await call('/api/mail/thread?email=' + encodeURIComponent('THREAD@example.com'), { cookie: S })).json.items;
    assert.deepStrictEqual(t.map(x => x.type).sort(), ['inquiry', 'inquiry', 'sent']);
    assert.strictEqual(t[0].type, 'inquiry'); assert.strictEqual(t[0].kind, '料金・資料について');
    assert.ok(t.find(x => x.type === 'sent').body.includes('12月15日'));
    for (let i = 1; i < t.length; i++) assert.ok(new Date(t[i - 1].created_at) >= new Date(t[i].created_at));
    assert.ok(!t.some(x => x.ip || x.user_agent), 'không trả IP');
    assert.deepStrictEqual((await call('/api/mail/thread?email=nobody@example.com', { cookie: S })).json.items, []);
    assert.deepStrictEqual((await call('/api/mail/thread?email=xx', { cookie: S })).json.items, []);
    assert.strictEqual((await call('/api/mail/thread?email=thread@example.com')).status, 401);
    assert.strictEqual((await call('/api/mail/logs/1')).status, 401);
  });

  console.log('\n2026-12-12 一つの 管理画面・記事の 掲載先（特定技能ノート / biglight.jp）');
  const hreq = (host, p, o) => new Promise((ok2, ng) => { o = o || {}; const body = o.body === undefined ? null : JSON.stringify(o.body);
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: p, method: o.method || 'GET', headers: Object.assign({ Host: host, 'Content-Type': 'application/json' }, o.cookie ? { Cookie: o.cookie } : {}, body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, rs => {
      let d = ''; rs.on('data', c => d += c); rs.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} ok2({ status: rs.statusCode, headers: rs.headers, text: d, json: j }); }); });
    rq.on('error', ng); if (body) rq.write(body); rq.end(); });
  const TKH = 'tokutei.biglight.jp';
  let TKID = null, TKSLUG = '';
  await ok('tokutei.biglight.jp/admin は admin.biglight.jp へ 移動・それ以外は 404', async () => {
    assert.strictEqual((await hreq(TKH, '/api/me')).status, 404);
    assert.strictEqual((await hreq(TKH, '/')).status, 404);
    const r = await hreq(TKH, '/admin/'); assert.strictEqual(r.status, 302); assert.strictEqual(r.headers.location, 'https://admin.biglight.jp/posts');
    assert.strictEqual((await hreq(TKH, '/admin/posts/12')).headers.location, 'https://admin.biglight.jp/posts/12');
    assert.strictEqual((await hreq(TKH, '/admin/jisseki')).headers.location, 'https://admin.biglight.jp/jisseki');
    assert.strictEqual((await hreq(TKH, '/admin/api/posts', { cookie: A })).headers.location, 'https://admin.biglight.jp/');
    assert.strictEqual((await hreq(TKH, '/admin/auth/google', { method: 'POST', body: {} })).status, 302);
    assert.strictEqual((await call('/auth/handoff/tokutei', { cookie: A })).status, 404);
    const cr = await call('/'); assert.ok(!cr.text.includes('window.BL_SITE={base')); assert.ok(cr.text.includes('id="navJisseki"'));
    assert.strictEqual((await call('/api/config')).json.site, 'corp');
  });
  await ok('掲載先: 特定技能ノート の 記事は biglight.jp/news/ に 出ない・一覧は 掲載先で 絞れる', async () => {
    const c = await call('/api/posts', { method: 'POST', cookie: A, body: { site: 'tokutei', excerpt: '説明', title: '特定技能ノートのテスト記事', slug: 'tk-test-post', status: 'published', body: '<h2>見出し</h2><p>本文 <a href="/articles/x/">内部</a></p>', category: 'seido', faq: [{ q: '質問', a: '答え' }] } });
    assert.strictEqual(c.status, 200, c.text); assert.strictEqual(c.json.item.site, 'tokutei'); assert.strictEqual(c.json.item.category, 'seido'); TKID = c.json.item.id; TKSLUG = c.json.item.slug;
    const tl = (await call('/api/posts?site=tokutei', { cookie: A })).json.items; assert.ok(tl.some(x => x.id === TKID) && tl.every(x => x.site === 'tokutei'));
    const cl = (await call('/api/posts?site=corp', { cookie: A })).json.items; assert.ok(!cl.some(x => x.id === TKID)); assert.ok(cl.every(x => x.site === 'corp'));
    assert.ok((await call('/api/posts', { cookie: A })).json.items.some(x => x.id === TKID));
    assert.strictEqual((await call('/api/posts/' + TKID, { cookie: A })).json.item.site, 'tokutei');
    await sleep(500); assert.ok(!fs.existsSync(path.join(SITE, 'news', TKSLUG)), 'biglight.jp/news に 書かれた');
    const cats = (await call('/api/categories?site=tokutei', { cookie: A })).json.items.map(x => x.slug); assert.deepStrictEqual(cats, ['tokutei', 'ikusei', 'seido', 'teichaku', 'bunya']);
    assert.ok(!(await call('/api/categories?site=corp', { cookie: A })).json.items.some(x => x.slug === 'magazine'));
    const lt = (await call('/api/posts/latest')).json.items; assert.ok(!lt.some(x => x.slug === TKSLUG));
  });
  await ok('掲載先 の 決まり: 書かなければ お知らせ だけ biglight.jp・HR Magazine は 特定技能ノート・biglight.jp に HR Magazine は 置けない', async () => {
    const mk = async (b) => call('/api/posts', { method: 'POST', cookie: A, body: Object.assign({ title: '掲載先テスト', body: '<p>x</p>' }, b) });
    const a1 = await mk({ slug: 'site-rule-news', category: 'news' }); assert.strictEqual(a1.json.item.site, 'corp'); assert.strictEqual(a1.json.item.category, 'news');
    const a2 = await mk({ slug: 'site-rule-mag', category: 'magazine' }); assert.strictEqual(a2.json.item.site, 'tokutei'); assert.strictEqual(a2.json.item.category, 'tokutei');
    const a3 = await mk({ slug: 'site-rule-none' }); assert.strictEqual(a3.json.item.site, 'tokutei'); assert.strictEqual(a3.json.item.category, 'tokutei');
    const a4 = await mk({ slug: 'site-rule-bad', site: 'corp', category: 'magazine' }); assert.strictEqual(a4.status, 400); assert.ok(/特定技能ノート/.test(a4.json.error));
    assert.strictEqual((await mk({ slug: 'site-rule-x', site: 'other' })).status, 400);
    // 編集で 掲載先を 変える: tokutei → corp で /news/ に 出る、戻すと 消える
    const pub = await call('/api/posts/' + a3.json.item.id, { method: 'PUT', cookie: A, body: { site: 'corp', category: 'news', status: 'published', excerpt: '説明' } });
    assert.strictEqual(pub.status, 200, pub.text); assert.strictEqual(pub.json.item.site, 'corp'); await sleep(600);
    assert.ok(fs.existsSync(path.join(SITE, 'news', 'site-rule-none', 'index.html')));
    const back = await call('/api/posts/' + a3.json.item.id, { method: 'PUT', cookie: A, body: { site: 'tokutei' } });
    assert.strictEqual(back.json.item.site, 'tokutei'); assert.strictEqual(back.json.item.category, 'tokutei'); assert.strictEqual(back.json.item.status, 'published'); await sleep(600);
    assert.ok(!fs.existsSync(path.join(SITE, 'news', 'site-rule-none')), '掲載先を 変えても biglight.jp/news に 残った');
    // 掲載先を 書かない 編集は そのまま
    assert.strictEqual((await call('/api/posts/' + a1.json.item.id, { method: 'PUT', cookie: A, body: { title: '掲載先テスト 2' } })).json.item.site, 'corp');
    for (const x of [a1, a2, a3]) await call('/api/posts/' + x.json.item.id, { method: 'DELETE', cookie: A });
  });
  await ok('公開 API: 公開済みの 特定技能ノート 記事だけ・本文は 見出し id 付き・faq は 配列', async () => {
    const r = await call('/api/public/tokutei/posts'); assert.strictEqual(r.status, 200);
    const it = r.json.items.find(x => x.slug === TKSLUG); assert.ok(it); assert.ok(!('id' in it)); assert.ok(!('lazy_load' in it));
    assert.ok(it.body.includes('<h2 id="toc-1">見出し</h2>'), it.body); assert.deepStrictEqual(it.faq, [{ q: '質問', a: '答え' }]);
    await call('/api/posts/' + TKID, { method: 'PUT', cookie: A, body: { status: 'draft' } });
    assert.ok(!(await call('/api/public/tokutei/posts')).json.items.some(x => x.slug === TKSLUG));
  });
  await ok('公開日時: 時差なし（管理画面）は 日本時間・保存を 繰り返しても ずれない・+09:00/Z は そのまま', async () => {
    const c = await call('/api/posts', { method: 'POST', cookie: A, body: { site: 'tokutei', excerpt: '説明', title: 'JST テスト', slug: 'tk-jst', status: 'published', body: '<p>x</p>', category: 'seido', published_at: '2026-10-13T09:00' } });
    assert.strictEqual(c.status, 200, c.text); const id = c.json.item.id;
    assert.strictEqual(new Date(c.json.item.published_at).toISOString(), '2026-10-13T00:00:00.000Z');
    for (let i = 0; i < 2; i++) { // 画面と 同じ: 表示（JST）→ +09:00 を 付けて 送り直す
      const u = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { title: 'JST テスト ' + i, published_at: '2026-10-13T09:00:00+09:00' } });
      assert.strictEqual(new Date(u.json.item.published_at).toISOString(), '2026-10-13T00:00:00.000Z');
    }
    const z = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { published_at: '2026-10-14T03:00:00.000Z' } });
    assert.strictEqual(new Date(z.json.item.published_at).toISOString(), '2026-10-14T03:00:00.000Z');
    const rb = await call('/api/tokutei/rebuild', { method: 'POST', cookie: A });
    assert.strictEqual(rb.status, 503); // 鍵 未設定 → 503（GitHub は 呼ばない）
    const rg = await call('/api/news/regenerate', { method: 'POST', cookie: A });
    assert.strictEqual(rg.status, 200, rg.text); assert.strictEqual(rg.json.site, 'not_configured'); // corp: 鍵 未設定 → HTML だけ 書く（GitHub は 呼ばない）
    await call('/api/posts/' + id, { method: 'DELETE', cookie: A });
  });
  await ok('公開の 関門（2027-01-01）: 未記入メモ・説明なし は 公開できない／下書きは 保存できる／公開中の 編集は 止めない／スラッグ 重複は エラー', async () => {
    const mk = (b) => call('/api/posts', { method: 'POST', cookie: A, body: Object.assign({ site: 'tokutei', title: '関門テスト', body: '<p>本文</p>', category: 'seido' }, b) });
    let r = await mk({ slug: 'gate-a', status: 'published' }); assert.strictEqual(r.status, 400); assert.ok(r.json.gate && /メタディスクリプション/.test(r.json.error), r.text);
    r = await mk({ slug: 'gate-a', status: 'published', excerpt: '説明', body: '<p>【事例: 担当者が記入】</p>' }); assert.strictEqual(r.status, 400); assert.ok(/未記入/.test(r.json.error), r.text);
    r = await mk({ slug: 'gate-a', status: 'scheduled', published_at: '2099-01-01T09:00', excerpt: '説明', faq: [{ q: '質問', a: '【担当者が確認】出典' }] }); assert.strictEqual(r.status, 400, r.text);
    r = await mk({ slug: 'gate-a', status: 'draft', body: '<p>【事例: 担当者が記入】</p>' }); assert.strictEqual(r.status, 200, r.text); const id = r.json.item.id;
    r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { status: 'published', excerpt: '説明' } }); assert.strictEqual(r.status, 400, r.text);
    r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { status: 'published', excerpt: '説明', body: '<p>本文</p>' } }); assert.strictEqual(r.status, 200, r.text);
    // 公開中の 記事: 未記入メモが 入って いても 編集は 通る（いま 公開中の 記事の 誤字修正を 止めない）
    r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { body: '<p>本文 【担当者が確認】</p>' } }); assert.strictEqual(r.status, 200, r.text);
    r = await mk({ slug: 'gate-a', status: 'draft' }); assert.strictEqual(r.status, 400); assert.ok(/スラッグ/.test(r.json.error), r.text);
    const o = await mk({ slug: 'gate-b', status: 'draft' }); assert.strictEqual(o.status, 200, o.text);
    r = await call('/api/posts/' + o.json.item.id, { method: 'PUT', cookie: A, body: { slug: 'gate-a' } }); assert.strictEqual(r.status, 400, r.text);
    assert.strictEqual((await pool.query('SELECT slug FROM posts WHERE id=$1', [o.json.item.id])).rows[0].slug, 'gate-b');
    for (const x of [id, o.json.item.id]) await call('/api/posts/' + x, { method: 'DELETE', cookie: A });
  });
  await ok('更新日（2027-01-01）: 保存だけ では 変わらない・中身を 変えると 進む・「更新日時」を 手で 変えれば その 日時', async () => {
    const c = await call('/api/posts', { method: 'POST', cookie: A, body: { site: 'tokutei', title: '更新日テスト', slug: 'upd-a', status: 'published', excerpt: '説明', body: '<p>本文</p>', category: 'seido', faq: [{ q: '質問', a: '答え' }] } });
    assert.strictEqual(c.status, 200, c.text); const id = c.json.item.id;
    await pool.query("UPDATE posts SET updated_at='2026-06-01T00:00:00Z' WHERE id=$1", [id]);
    const U = async (b) => { const r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: b }); assert.strictEqual(r.status, 200, r.text); return new Date(r.json.item.updated_at).toISOString(); };
    assert.strictEqual(await U({ title: '更新日テスト', body: '<p>本文</p>', excerpt: '説明', faq: [{ a: '答え', q: '質問' }], tags: ['a'], seo_title: 'x', updated_at: '2026-06-01T09:00:00+09:00' }), '2026-06-01T00:00:00.000Z');
    assert.strictEqual(await U({ updated_at: '2026-07-02T09:00:00+09:00' }), '2026-07-02T00:00:00.000Z');
    assert.ok((await U({ body: '<p>本文を 直した</p>', updated_at: '2026-07-02T09:00:00+09:00' })) > '2026-12-31');
    await call('/api/posts/' + id, { method: 'DELETE', cookie: A });
  });
  await ok('古い URL（2027-01-01）: 公開中の スラッグ・掲載先を 変えると /api/public/redirects に 出る・下書きの 変更は 出ない・戻すと 消える・corp の 公開 API', async () => {
    const mk = (b) => call('/api/posts', { method: 'POST', cookie: A, body: Object.assign({ site: 'tokutei', title: '転送テスト', body: '<p>本文</p>', excerpt: '説明', category: 'seido' }, b) });
    const red = async () => (await call('/api/public/redirects')).json.items;
    const d = await mk({ slug: 'mv-draft', status: 'draft' }); await call('/api/posts/' + d.json.item.id, { method: 'PUT', cookie: A, body: { slug: 'mv-draft-2' } });
    assert.deepStrictEqual(await red(), []);
    const c = await mk({ slug: 'mv-old', status: 'published' }); const id = c.json.item.id;
    let r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { slug: 'mv-new' } }); assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(await red(), [{ site: 'tokutei', from: 'mv-old', to_site: 'tokutei', to: 'mv-new' }]);
    r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { slug: 'mv-newer' } });
    assert.deepStrictEqual((await red()).map(x => x.from + '>' + x.to).sort(), ['mv-new>mv-newer', 'mv-old>mv-newer']);
    r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { slug: 'mv-old' } });   // 元に 戻す → mv-old の 行は 消える
    assert.deepStrictEqual((await red()).map(x => x.from + '>' + x.to).sort(), ['mv-new>mv-old', 'mv-newer>mv-old']);
    r = await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { site: 'corp', category: 'news', seo_title: 'SEO の 題', cover_alt: '画像の 説明', robots_index: false, pinned: true } }); assert.strictEqual(r.status, 200, r.text);
    assert.ok((await red()).some(x => x.site === 'tokutei' && x.from === 'mv-old' && x.to_site === 'corp' && x.to === 'mv-old'));
    const cp = (await call('/api/public/corp/posts')).json.items.find(x => x.slug === 'mv-old');
    assert.ok(cp && cp.seo_title === 'SEO の 題' && cp.cover_alt === '画像の 説明' && cp.robots_index === false && cp.pinned === true && !('body' in cp) && !('id' in cp), JSON.stringify(cp));
    await call('/api/posts/' + id, { method: 'PUT', cookie: A, body: { status: 'draft' } });      // 下書きに 戻す → 転送先が 無い → 出さない
    assert.deepStrictEqual(await red(), []); assert.ok(!(await call('/api/public/corp/posts')).json.items.some(x => x.slug === 'mv-old'));
    for (const x of [id, d.json.item.id]) await call('/api/posts/' + x, { method: 'DELETE', cookie: A });
    assert.strictEqual(Number((await pool.query('SELECT count(*) FROM post_redirects WHERE post_id=$1', [id])).rows[0].count), 0);
  });
  await ok('流入元: パスと ホスト名だけ 保存・形が 違う値は 捨てる・概況に 30 日の 集計', async () => {
    const r = await inq('192.0.2.77', { email: 'src1@example.com', message: '特定技能の受入れを検討しています', ft: FT,
      src: { page: 'https://biglight.jp/contact/?x=1', from: 'tokutei.biglight.jp/articles/abc-def/', ref: 'https://www.google.com/search?q=secret', utm: 'facebook' } });
    assert.strictEqual(r.status, 200, r.text);
    const row = await lastInq('src1@example.com');
    assert.strictEqual(row.src_page, 'biglight.jp/contact/'); assert.strictEqual(row.src_from, 'tokutei.biglight.jp/articles/abc-def/');
    assert.strictEqual(row.src_ref, 'google.com'); assert.strictEqual(row.src_utm, 'facebook');
    const r2 = await inq('192.0.2.78', { email: 'src2@example.com', message: '特定技能の受入れを検討しています', ft: FT,
      src: { page: 'evil.example/contact/', from: 'biglight.jp/<script>', ref: 'tokutei.biglight.jp', utm: 'a b' } });
    assert.strictEqual(r2.status, 200, r2.text);
    const row2 = await lastInq('src2@example.com');
    assert.deepStrictEqual([row2.src_page, row2.src_from, row2.src_ref, row2.src_utm], [null, null, null, null]);
    const st = (await call('/api/stats', { cookie: A })).json;
    assert.ok(st.leadSources30d.some(x => x.from === 'tokutei.biglight.jp/articles/abc-def/' && x.ref === 'google.com'));
  });
  await ok('流入元の 見分け（部品）: AI アシスタントの ホスト名・utm_source は ai、それ以外は 空', async () => {
    const { leadChannel, leadChannelLabel, isAiHost } = require('../leadSource');
    for (const h of ['chatgpt.com', 'chat.openai.com', 'openai.com', 'perplexity.ai', 'www.perplexity.ai', 'claude.ai', 'copilot.microsoft.com', 'gemini.google.com', 'bard.google.com', 'you.com', 'phind.com', 'WWW.ChatGPT.com', 'https://chatgpt.com/c/abc'])
      assert.strictEqual(leadChannel({ ref: h, utm: '' }), 'ai', h);
    for (const h of ['google.com', 'bing.com', 'microsoft.com', 'facebook.com', 't.co', 'notchatgpt.com', 'chatgpt.com.evil.example', 'thankyou.com', 'myclaude.ai', ''])
      assert.strictEqual(leadChannel({ ref: h, utm: '' }), '', h);
    assert.strictEqual(leadChannel({ ref: '', utm: 'chatgpt.com' }), 'ai');
    assert.strictEqual(leadChannel({ ref: 'google.com', utm: 'perplexity.ai' }), 'ai');
    assert.strictEqual(leadChannel({ ref: '', utm: 'facebook' }), '');
    assert.strictEqual(leadChannel({ ref: null, utm: undefined }), ''); assert.strictEqual(leadChannel(null), '');
    assert.strictEqual(isAiHost('chatgpt'), false);
    assert.strictEqual(leadChannelLabel('ai'), 'AI検索'); assert.strictEqual(leadChannelLabel(''), '');
  });
  await ok('概況: AI から 来た 問い合わせの 行に channel=ai・「AI検索」、件数は leadSourcesAi30d', async () => {
    const before = (await call('/api/stats', { cookie: A })).json;
    assert.strictEqual(before.leadSourcesAi30d, 0);
    assert.ok(before.leadSources30d.every(x => x.channel === '' && x.channelLabel === ''));
    let r = await inq('192.0.2.79', { email: 'src3@example.com', message: '特定技能の受入れを検討しています', ft: FT, src: { page: 'biglight.jp/contact/', ref: 'https://chatgpt.com/', utm: '' } });
    assert.strictEqual(r.status, 200, r.text);
    r = await inq('192.0.2.80', { email: 'src4@example.com', message: '特定技能の受入れを検討しています', ft: FT, src: { page: 'biglight.jp/contact/', utm: 'perplexity.ai' } });
    assert.strictEqual(r.status, 200, r.text);
    const st = (await call('/api/stats', { cookie: A })).json;
    assert.strictEqual(st.leadSourcesAi30d, 2);
    const ai = st.leadSources30d.filter(x => x.channel === 'ai');
    assert.deepStrictEqual(ai.map(x => x.ref || x.utm).sort(), ['chatgpt.com', 'perplexity.ai']);
    assert.ok(ai.every(x => x.channelLabel === 'AI検索' && x.n === 1));
    const g = st.leadSources30d.find(x => x.ref === 'google.com');
    assert.deepStrictEqual(Object.keys(g).sort(), ['channel', 'channelLabel', 'from', 'n', 'ref', 'utm']); assert.strictEqual(g.channel, '');
  });
  await ok('HR Magazine の 記事は 起動時に 1 回だけ 特定技能ノート へ 移る（slug・日付は そのまま）', async () => {
    const pg = new Pool({ connectionString: DB });
    try {
      await pg.query("INSERT INTO posts(slug,title,category,status,published_at,updated_at,site,body,tags) VALUES('mag-old-1','育成就労制度とは',$1,'published','2026-10-01','2026-10-02','corp','<p>a</p>',''),('mag-old-2','特定技能の費用',$1,'published','2026-10-03','2026-10-04','corp','<p>b</p>',''),('news-old-1','年末年始のお知らせ','news','published','2026-10-05','2026-10-05','corp','<p>c</p>','')", ['magazine']);
      await pg.query("DELETE FROM app_meta WHERE key='posts_magazine_moved'");
      fs.mkdirSync(path.join(SITE, 'news', 'mag-old-1'), { recursive: true }); fs.writeFileSync(path.join(SITE, 'news', 'mag-old-1', 'index.html'), 'old');
      srv.kill(); await new Promise(r => srv.on('exit', r)); await startServer(); await sleep(800);
      const rows = (await pg.query("SELECT slug,site,category,to_char(updated_at,'YYYY-MM-DD') u FROM posts WHERE slug IN ('mag-old-1','mag-old-2','news-old-1') ORDER BY slug")).rows;
      assert.deepStrictEqual(rows, [{ slug: 'mag-old-1', site: 'tokutei', category: 'ikusei', u: '2026-10-02' }, { slug: 'mag-old-2', site: 'tokutei', category: 'tokutei', u: '2026-10-04' }, { slug: 'news-old-1', site: 'corp', category: 'news', u: '2026-10-05' }]);
      assert.ok(!fs.existsSync(path.join(SITE, 'news', 'mag-old-1')), '旧サイトの ページが 残った');
      assert.ok(fs.existsSync(path.join(SITE, 'news', 'news-old-1', 'index.html')));
      // 2 回目は 動かない
      await pg.query("UPDATE posts SET site='corp', category='magazine' WHERE slug='mag-old-2'");
      srv.kill(); await new Promise(r => srv.on('exit', r)); await startServer(); await sleep(500);
      assert.strictEqual((await pg.query("SELECT site FROM posts WHERE slug='mag-old-2'")).rows[0].site, 'corp');
      await pg.query("DELETE FROM posts WHERE slug IN ('mag-old-1','mag-old-2','news-old-1')");
    } finally { await pg.end(); }
  });
  await ok('受入れ実績: CRM の 鍵 → 一覧・非表示は 公開 API から 消える', async () => {
    const crmGot = [];
    const crm2 = http.createServer((q, w) => { crmGot.push(q.headers['x-library-key']); w.setHeader('Content-Type', 'application/json');
      if (q.url !== '/public/tokutei-feed' || q.headers['x-library-key'] !== 'k'.repeat(40)) { w.statusCode = 401; return w.end('{}'); }
      w.end(JSON.stringify({ items: [{ id: 'aaaaaaaaaaaaaaaa', kind: '内定', date: '2026-12-01', nationality: 'ベトナム', field: '工業製品製造業', pref: '愛知県', n: 2, name: '漏れてはいけない' }, { id: 'bbbbbbbbbbbbbbbb', date: '2026-11-20', nationality: 'ネパール', field: '介護', pref: '岐阜県', n: 1 }] })); });
    await new Promise(r => crm2.listen(PORT + 800, '127.0.0.1', r));
    srv.kill(); await new Promise(r => srv.on('exit', r));
    await startServer({ CRM_LIBRARY_URL: 'http://127.0.0.1:' + (PORT + 800), CRM_LIBRARY_KEY: 'k'.repeat(40) });
    const a1 = await call('/api/tokutei/feed', { cookie: A }); assert.strictEqual(a1.status, 200, a1.text);
    assert.strictEqual(a1.json.items.length, 2); assert.ok(!a1.text.includes('漏れて')); assert.strictEqual(crmGot[0], 'k'.repeat(40));
    assert.strictEqual((await call('/api/tokutei/feed')).status, 401);
    assert.strictEqual((await call('/api/tokutei/feed/aaaaaaaaaaaaaaaa', { method: 'PUT', cookie: A, body: { hidden: true } })).status, 200);
    assert.strictEqual(a1.json.items[0].kind, '内定'); assert.strictEqual(a1.json.items[1].kind, '入社');
    const pub = (await call('/api/public/tokutei/feed')).json.items; assert.deepStrictEqual(pub.map(x => x.id), ['bbbbbbbbbbbbbbbb']);
    assert.ok(!JSON.stringify(pub).includes('漏れて'));
    assert.strictEqual((await call('/api/tokutei/feed/zz', { method: 'PUT', cookie: A, body: { hidden: true } })).status, 400);
    // 2026-12-31 BIGLIGHT リサーチ: 「公開」を 押すまで 公開 API は 空。押した ときの 数字で 止まる。余計な 項目は 写さない。
    crm2.removeAllListeners('request');
    let RSW = 218;
    crm2.on('request', (q, w) => { w.setHeader('Content-Type', 'application/json');
      if (q.url !== '/public/tokutei-research' || q.headers['x-library-key'] !== 'k'.repeat(40)) { w.statusCode = 401; return w.end('{}'); }
      w.end(JSON.stringify({ data: { asOf: '2026-12-31', secret: '漏れてはいけない', active: { workers: RSW, companies: 50, ssw2: 13, name: '漏れてはいけない', field: [['工業製品製造業', 93, 26, '漏れてはいけない']], pref: [['愛知県', 72]], nat: [['ベトナム', 191]], age: [['25〜29歳', 105]], tenure: [['1〜2年', 61]], perCo: [['1名', 18]], gender: [['男性', 130], ['女性', 76]], marital: [['未婚', 155], ['既婚', 42]] },
        shinsa: { n: 82, from: '2026-06', to: '2026-12', pending: 40, median: 52, p25: 40, p75: 67, bucket: [['30日以内', 6]], kind: [['在留期間更新', 43, 51, 42, 63]], method: [['オンライン申請', 32, 49]] },
        quit: { n: 259, est: 259, from: '2022', to: '2026', who: '漏れてはいけない', reason: [['人間関係', 151], ['帰国（本人の希望）', 59], ['賃金・収入', 49]] } } })); });
    assert.strictEqual((await call('/api/tokutei/research')).status, 401);
    assert.strictEqual((await call('/api/public/tokutei/research')).json.data, null);
    const r1 = await call('/api/tokutei/research', { cookie: A }); assert.strictEqual(r1.status, 200, r1.text);
    assert.strictEqual(r1.json.current.active.workers, 218); assert.strictEqual(r1.json.published, null); assert.ok(!r1.text.includes('漏れて'));
    assert.strictEqual((await call('/api/tokutei/research/publish', { method: 'POST' })).status, 401);
    assert.strictEqual((await call('/api/tokutei/research/publish', { method: 'POST', cookie: A })).status, 200);
    RSW = 300;   // CRM の 数字が 変わっても、公開中の 数字は 変わらない
    const r2 = await call('/api/tokutei/research?refresh=1', { cookie: A }); assert.strictEqual(r2.json.current.active.workers, 300); assert.strictEqual(r2.json.published.active.workers, 218);
    const pb = (await call('/api/public/tokutei/research')); assert.strictEqual(pb.json.data.active.workers, 218); assert.strictEqual(pb.json.data.shinsa.median, 52); assert.ok(!pb.text.includes('漏れて'));
    assert.deepStrictEqual(pb.json.data.active.field, [['工業製品製造業', 93, 26]]);
    assert.deepStrictEqual(pb.json.data.active.gender, [['男性', 130], ['女性', 76]]); assert.deepStrictEqual(pb.json.data.active.marital, [['未婚', 155], ['既婚', 42]]);
    assert.deepStrictEqual(pb.json.data.quit, { n: 259, est: 259, from: '2022', to: '2026', reason: [['人間関係', 151], ['帰国（本人の希望）', 59], ['賃金・収入', 49]] });
    // サーバー自身からの 公開: 鍵なし 401・外から（X-Forwarded-For）404・正しい鍵で 公開される
    assert.strictEqual((await call('/internal/tokutei/research/publish', { method: 'POST' })).status, 401);
    assert.strictEqual((await call('/internal/tokutei/research/publish', { method: 'POST', headers: { 'X-Library-Key': 'k'.repeat(40), 'X-Forwarded-For': '203.0.113.9' } })).status, 404);
    // 四半期ごとの 推移: 同じ 四半期に 2 回 公開しても 1 行（あとの 数字）
    const h1 = (await call('/api/public/tokutei/research')).json.history; assert.strictEqual(h1.length, 1); assert.strictEqual(h1[0].q, '2026-Q4'); assert.strictEqual(h1[0].workers, 218); assert.strictEqual(h1[0].median, 52);
    const ip = await call('/internal/tokutei/research/publish', { method: 'POST', headers: { 'X-Library-Key': 'k'.repeat(40) }, body: { by: 'test' } });
    const h2 = (await call('/api/public/tokutei/research')).json.history; assert.strictEqual(h2.length, 1); assert.strictEqual(h2[0].workers, 300);
    assert.strictEqual(ip.status, 200, ip.text); assert.strictEqual((await call('/api/public/tokutei/research')).json.data.active.workers, 300);
    assert.strictEqual((await call('/api/tokutei/research/publish', { method: 'DELETE', cookie: A })).status, 200);
    assert.strictEqual((await call('/api/public/tokutei/research')).json.data, null);
    crm2.close();
    srv.kill(); await new Promise(r => srv.on('exit', r)); await startServer();
  });

  console.log('\n2026-10-08 Turnstile bật (TURNSTILE_SECRET)');
  srv.kill(); await new Promise(r => srv.on('exit', r));
  // Khoá thử của Cloudflare: 1x…AA luôn đạt (cần mạng; mất mạng thì server cho qua — vẫn đạt).
  await startServer({ TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA' });
  await ok('form-config trả site key; thiếu token Turnstile → 400 code=turnstile, không lưu', async () => {
    assert.strictEqual((await call('/api/form-config')).json.turnstileSiteKey, '1x00000000000000000000AA');
    const r = await inq('192.0.2.30', { email: 'ts1@example.com', message: 'x', ft: FT });
    assert.strictEqual(r.status, 400); assert.strictEqual(r.json.code, 'turnstile');
    assert.strictEqual(await lastInq('ts1@example.com'), undefined);
  });
  await ok('có token (khoá thử luôn đạt) → lưu bình thường', async () => {
    const r = await inq('192.0.2.31', { email: 'ts2@example.com', message: '採用を検討しています', ft: FT, turnstile: 'XXXX.DUMMY.TOKEN.XXXX' });
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual((await lastInq('ts2@example.com')).spam, null);
  });

  console.log('\n' + (fail ? '✗' : '✓') + ' 通過 ' + pass + ' / 失敗 ' + fail);
  srv.kill(); smtp.close(); gas.close(); await pool.end();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); try { srv && srv.kill(); } catch (x) {} process.exit(1); });
