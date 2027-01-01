// BIGLIGHT Admin — backend (Express + PostgreSQL + Google login)
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const { OAuth2Client } = require('google-auth-library');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const crypto = require('crypto');
const news = require('./news');
const tkRebuild = require('./tokuteiRebuild');
// 2027-01-01: biglight.jp お知らせ — /news/ の HTML を 書き終えたら 公開サイト（deploy-new.yml）を 起動。鍵が 無ければ 従来どおり schedule 任せ
const corpRegen = why => news.regenerate(pool).then(n => { tkRebuild.corp.schedule(why); return n; });
const { normalizePostLinks, findBrokenPostLinks } = require('./postLinks');
const mountMcp = require('./mcp');
const { cleanHtml, safeUrl, safeUrlList } = require('./sanitize');
const spam = require('./spam');
const { leadChannel, leadChannelLabel } = require('./leadSource');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// ----- アップロード (アイキャッチ画像) -> /site/assets/uploads -> biglight.jp/assets/uploads -----
const UP_DIR = path.join(process.env.SITE_DIR || '/site', 'assets', 'uploads');
try { fs.mkdirSync(UP_DIR, { recursive: true }); } catch (e) {}
const upload = multer({
  storage: multer.diskStorage({
    destination: (_q, _f, cb) => cb(null, UP_DIR),
    filename: (_q, file, cb) => {
      let ext = (path.extname(file.originalname) || '').toLowerCase().replace(/[^.a-z0-9]/g, '');
      if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) ext = '.jpg';
      cb(null, 'img-' + Date.now().toString(36) + '-' + Math.round(Math.random() * 1e6).toString(36) + ext);
    }
  }),
  limits: { fileSize: 6 * 1024 * 1024 },   // 6MB
  fileFilter: (_q, file, cb) => {
    const ok = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype);
    cb(ok ? null : new Error('JPG / PNG / WEBP のみ対応しています'), ok);
  }
});
// ----- アップロード (資料ファイル PDF等) -> /site/assets/materials -> biglight.jp/assets/materials -----
const MAT_DIR = path.join(process.env.SITE_DIR || '/site', 'assets', 'materials');
try { fs.mkdirSync(MAT_DIR, { recursive: true }); } catch (e) {}
const MAT_EXT = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.csv', '.zip', '.txt', '.jpg', '.jpeg', '.png', '.webp'];
const matUpload = multer({
  storage: multer.diskStorage({
    destination: (_q, _f, cb) => cb(null, MAT_DIR),
    filename: (_q, file, cb) => cb(null, 'tmp-' + Date.now().toString(36) + '-' + Math.round(Math.random() * 1e6).toString(36))
  }),
  limits: { fileSize: 24 * 1024 * 1024 },   // 24MB (giới hạn đính kèm Gmail ~25MB)
  fileFilter: (_q, file, cb) => {
    const ext = (path.extname(file.originalname) || '').toLowerCase();
    cb(MAT_EXT.includes(ext) ? null : new Error('対応していないファイル形式です'), MAT_EXT.includes(ext));
  }
});
function matExt(orig) { const e = (path.extname(orig || '') || '').toLowerCase(); return MAT_EXT.includes(e) ? e : '.pdf'; }

function normTags(t) {
  const arr = Array.isArray(t) ? t : String(t || '').split(',');
  const out = arr.map(s => String(s).trim()).filter(Boolean).slice(0, 12);
  return out.length ? out.join(', ') : null;
}
// ----- posts: danh sách cột + builder giá trị (SEO標準エディタ) -----
// 2026-12-24: 管理画面の 公開日時（datetime-local）は「2026-10-13T09:00」のように 時差なしで 届く。
//   サーバー（UTC）が そのまま new Date() すると UTC 扱い → 保存の たびに +9 時間 ずれた（記事 id 24: 10/13 → 10/14）。
//   時差の ない 文字列は 日本時間（+09:00）として 読む。Z・±hh:mm 付き（API・MCP）は そのまま。
function jstDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return v;
  const t = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/.exec(t);
  if (m) return new Date(m[1] + 'T' + (m[2] || '00:00') + (m[2] && m[2].length > 5 ? '' : ':00') + '+09:00');
  return new Date(t);
}
/* 2027-01-01 公開の 関門（サーバー側。画面・MCP どちらも 通る）。下書き → 公開／予約 に 出す ときだけ 止める。
   すでに 公開中の 記事の 編集は 止めない（一覧の 12 本に 未記入メモが 残って いる ため、誤字の 修正まで 止めない）。 */
const NOTE_RE = /【[^】]*(?:担当者|記入|要確認)[^】]*】/;
function publishProblems(v) {
  const out = [];
  const faq = (() => { try { const j = typeof v.faq === 'string' ? JSON.parse(v.faq) : v.faq; return Array.isArray(j) ? j : []; } catch (e) { return []; } })();
  const texts = [v.title, v.seo_title, v.meta_description, v.excerpt, v.body].concat(faq.map(f => (f && (String(f.q || '') + ' ' + String(f.a || ''))) || ''));
  for (const t of texts) { const m = NOTE_RE.exec(String(t || '')); if (m) { out.push('未記入の メモが 残っています: ' + m[0].slice(0, 40)); break; } }
  if (!String(v.meta_description || '').trim() && !String(v.excerpt || '').trim()) out.push('メタディスクリプション（または 抜粋）を 入力してください');
  return out;
}
const faqKey = v => { try { const j = typeof v === 'string' ? JSON.parse(v) : v; return JSON.stringify((Array.isArray(j) ? j : []).map(f => [String((f && f.q) || ''), String((f && f.a) || '')])); } catch (e) { return '[]'; } };
const PCOLS = ['slug', 'title', 'category', 'subcategory', 'excerpt', 'body', 'cover_image', 'cover_alt', 'cover_caption', 'cover_title', 'lazy_load', 'meta_description', 'seo_title', 'focus_keyword', 'sub_keyword', 'related_keywords', 'canonical_url', 'robots_index', 'robots_follow', 'og_title', 'og_description', 'og_image', 'status', 'published_at', 'author', 'tags', 'faq', 'cta_blocks', 'jsonld_types', 'related_articles', 'related_category', 'download_pdf', 'consult_block', 'pinned', 'featured'];
function postVals(b, old, slug, status, pub) {
  const t = k => (b[k] != null ? b[k] : (old ? old[k] : null));
  const bl = (k, def) => (b[k] !== undefined ? !!b[k] : (old ? old[k] : def));
  const js = (k, def) => (b[k] !== undefined ? JSON.stringify(b[k]) : (old && old[k] != null ? JSON.stringify(old[k]) : JSON.stringify(def)));
  return [
    slug,
    String(t('title') || '').trim(),
    t('category') || 'news',
    t('subcategory') || null,
    t('excerpt') || null,
    t('body') || null,
    t('cover_image') || null,
    t('cover_alt') || null,
    t('cover_caption') || null,
    t('cover_title') || null,
    bl('lazy_load', true),
    t('meta_description') || null,
    t('seo_title') || null,
    (String(t('focus_keyword') || '').trim().slice(0, 120)) || null,
    t('sub_keyword') || null,
    t('related_keywords') || null,
    t('canonical_url') || null,
    bl('robots_index', true),
    bl('robots_follow', true),
    t('og_title') || null,
    t('og_description') || null,
    t('og_image') || null,
    status,
    pub,
    String(t('author') || 'BIGLIGHT編集部').trim().slice(0, 120),
    (b.tags != null ? normTags(b.tags) : (old ? old.tags : null)),
    js('faq', []),
    js('cta_blocks', []),
    js('jsonld_types', { article: true, breadcrumb: true, organization: true }),
    t('related_articles') || null,
    t('related_category') || null,
    t('download_pdf') || null,
    bl('consult_block', false),
    bl('pinned', false),
    bl('featured', false)
  ];
}
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const SITE_ORIGIN = process.env.SITE_ORIGIN || 'https://biglight.jp';
const oauth = new OAuth2Client(GOOGLE_CLIENT_ID);

// ----- Email tự động (Gmail/Workspace SMTP) -----
const nodemailer = require('nodemailer');
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const MAIL_FROM = process.env.MAIL_FROM || ('BIGLIGHT <' + SMTP_USER + '>');
const ADMIN_NOTIFY_TO = process.env.ADMIN_NOTIFY_TO || SMTP_USER;
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = parseInt(process.env.SMTP_PORT || '465', 10);
const SMTP_SECURE = process.env.SMTP_SECURE ? (process.env.SMTP_SECURE === 'true') : (SMTP_PORT === 465);
const SMTP_NOAUTH = process.env.SMTP_NOAUTH === 'true';   // true = SMTP relay xác thực bằng IP (không cần mật khẩu)
let transporter = null;
if (SMTP_HOST && (SMTP_PASS || SMTP_NOAUTH)) {
  const opt = { host: SMTP_HOST, port: SMTP_PORT, secure: SMTP_SECURE, family: 4, requireTLS: !SMTP_SECURE };
  if (SMTP_PASS) opt.auth = { user: SMTP_USER, pass: SMTP_PASS };
  transporter = nodemailer.createTransport(opt);
}
async function sendInquiryMails(q, opt) {
  if (!transporter) return;
  opt = opt || {};
  const sep = '\n――――――――――――――――――\n';
  const detail = `会社名：${q.company || '-'}\nお名前：${q.name}\nメール：${q.email}\n電話：${q.tel}\nお問い合わせ内容：\n${q.message}`;
  const greet = (q.company ? q.company + '\n' : '') + `${q.name} 様`;
  const autoReply = {
    from: MAIL_FROM, to: q.email,
    subject: '【BIGLIGHT株式会社】お問い合わせありがとうございます（自動返信）',
    text:
`${greet}

この度は、BIGLIGHT株式会社へお問い合わせいただき、誠にありがとうございます。
下記の内容にてお問い合わせを承りました。
内容を確認のうえ、担当者より3営業日以内にご連絡いたします。
今しばらくお待ちくださいますようお願い申し上げます。

──────────────────────────
■ お問い合わせ内容
会社名：${q.company || '（未入力）'}
お名前：${q.name}
メールアドレス：${q.email}
電話番号：${q.tel}
お問い合わせ内容：
${q.message}
──────────────────────────

※本メールは送信専用アドレスからの自動返信です。
※お心当たりのない場合は、お手数ですが本メールを破棄してください。
※3営業日を過ぎても返信がない場合は、誠に恐れ入りますが下記までお電話ください。

──────────────────────────
BIGLIGHT株式会社
〒462-0007 愛知県名古屋市北区如意一丁目112 A
TEL：052-908-7944 ／ FAX：052-908-7267
URL：https://biglight.jp
──────────────────────────`,
  };
  const notify = {
    from: MAIL_FROM, to: ADMIN_NOTIFY_TO, replyTo: q.email,
    subject: `【新規問い合わせ】${q.company || ''} ${q.name}`,
    text: `新しいお問い合わせが届きました。${sep}${detail}${sep}管理画面：https://admin.biglight.jp`,
  };
  // 2026-10-06 (audit #5): cùng một địa chỉ nhận tối đa 3 thư tự động / 24h — form không thành công cụ bắn mail vào hộp thư người khác.
  if (!opt.skipAutoReply) { try { await transporter.sendMail(autoReply); } catch (e) { console.error('mail autoReply:', e.message); } }
  try { await transporter.sendMail(notify); } catch (e) { console.error('mail notify:', e.message); }
}

// ---- メール送信: 各自の GAS(Gmail) を優先、なければ SMTP ----
const MIME_MAP = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', '.csv': 'text/csv', '.zip': 'application/zip', '.txt': 'text/plain', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
async function buildAttachments(materialIds) {
  const ids = (Array.isArray(materialIds) ? materialIds : []).map(x => parseInt(x, 10)).filter(Boolean);
  if (!ids.length) return [];
  const mats = (await pool.query('SELECT * FROM materials WHERE id = ANY($1::bigint[])', [ids])).rows;
  const atts = mats.filter(m => m.filename)
    .map(m => ({ name: (m.name || 'material') + matExt(m.filename), path: path.join(MAT_DIR, m.filename) }));
  // 添付したつもりで届かない事故を防ぐ: ファイルが無ければ送信しない
  const missing = atts.filter(a => { try { return !fs.existsSync(a.path); } catch (e) { return true; } });
  if (missing.length) throw new Error('添付ファイルが見つかりません: ' + missing.map(a => a.name).join(', '));
  const total = atts.reduce((s, a) => s + fs.statSync(a.path).size, 0);
  if (total > 24 * 1024 * 1024) throw new Error('添付ファイルの合計が24MBを超えています（リンク資料をご利用ください）');
  return atts;
}
const senderName = req => (req.session.user && (req.session.user.name || req.session.user.email)) || '';
// req から送信者を判定 → GAS 優先・SMTP フォールバック
async function sendMailSmart(req, opt) {
  const u = req.session.user;
  const prof = (await pool.query('SELECT gas_url, gas_secret FROM profiles WHERE email=$1', [u.email])).rows[0] || {};
  const gas = (prof.gas_url || u.gas_url || '').trim();
  const atts = await buildAttachments(opt.materialIds);
  if (gas) {
    const attachments = atts.map(a => ({ name: a.name, mimeType: MIME_MAP[path.extname(a.name).toLowerCase()] || 'application/octet-stream', dataBase64: fs.readFileSync(a.path).toString('base64') }));
    // senderName = đúng tên login (luật 2026-09-23, không thêm tiền tố công ty); GAS v3 dùng làm tên hiển thị
    // secret: GAS v4 từ chối mọi request không mang đúng khoá này (v3 bỏ qua trường lạ → vẫn chạy như cũ).
    const payload = { to: opt.to, subject: opt.subject, body: opt.body, cc: opt.cc || '', bcc: opt.bcc || '', senderName: senderName(req), attachments, secret: prof.gas_secret || '' };
    const resp = await fetch(gas, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const txt = await resp.text();
    // GAS mẫu admin trả {ok}, GAS v3 của CRM trả {success} → nhận cả 2, lỗi nào cũng không được ghi 送信
    let ok = resp.ok; try { const j = JSON.parse(txt); if (j && (j.ok === false || j.success === false)) ok = false; } catch (e) {}
    // Google のログインページが返る = デプロイの「アクセスできるユーザー」が全員になっていない（組織内限定 URL /a/macros/… も同じ）
    if (!ok && (resp.status === 401 || /ServiceLogin|Sign in - Google Accounts|ppConfig/.test(txt))) throw new Error("GASのアクセス設定が「全員」になっていません（URL に /a/macros/ が含まれる＝組織内限定、またはログインページが返っています）。GAS で「デプロイを管理」→ アクセスできるユーザー:「全員」→ 新バージョンでデプロイし、新しいURL（https://script.google.com/macros/s/…/exec）を登録してください");
    if (!ok && /forbidden_secret/.test(txt)) throw new Error('GAS の鍵が一致しません。「メール設定」で表示される最新の v4 スクリプトを貼り直して、新しいバージョンでデプロイしてください');
    if (!ok) throw new Error('GAS送信エラー: ' + txt.slice(0, 200));
    return { via: 'gas' };
  }
  if (transporter) {
    await transporter.sendMail({ from: MAIL_FROM, to: opt.to, cc: opt.cc || undefined, bcc: opt.bcc || undefined, replyTo: opt.replyTo || ADMIN_NOTIFY_TO, subject: opt.subject, text: opt.body, attachments: atts.map(a => ({ filename: a.name, path: a.path })) });
    return { via: 'smtp' };
  }
  throw new Error('メール送信手段がありません（GAS未登録・SMTP未設定）');
}

/* 2026-12-10 標準テンプレート（mailSeeds.js）を 1 回だけ 入れる。入れた key は mail_meta.tpl_seeded に 残すので、
   画面で 直した・消した ものを 再起動で 上書き・復活 させない。 */
async function seedMailTemplates() {
  const { SEED_TEMPLATES, SEED_CATS, SEED_AUTHOR } = require('./mailSeeds');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT pg_advisory_xact_lock(20261210)");
    const meta = {}; (await c.query("SELECT key,val FROM mail_meta WHERE key IN ('tpl_seeded','tpl_cats')")).rows.forEach(r => { meta[r.key] = r.val; });
    const done = new Set(Array.isArray(meta.tpl_seeded) ? meta.tpl_seeded : []);
    const todo = SEED_TEMPLATES.filter(t => !done.has(t.key));
    if (todo.length) {
      const cats = Array.isArray(meta.tpl_cats) ? meta.tpl_cats.slice() : ['その他'];
      SEED_CATS.filter(x => !cats.includes(x)).reverse().forEach(x => cats.unshift(x));
      for (const t of todo) {
        await c.query('INSERT INTO mail_templates(name,category,subject,body,attach_ids,created_by,updated_at) VALUES($1,$2,$3,$4,$5,$6,now())', [t.name, t.category, t.subject, t.body, '[]', SEED_AUTHOR]);
        done.add(t.key);
      }
      const up = 'INSERT INTO mail_meta(key,val) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET val=$2';
      await c.query(up, ['tpl_cats', JSON.stringify(cats)]);
      await c.query(up, ['tpl_seeded', JSON.stringify([...done])]);
      console.log('mail templates seeded: ' + todo.length);
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); console.error('seedMailTemplates:', e.message); }
  finally { c.release(); }
}

async function init() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
  await seedMailTemplates();
}

const app = express();
/* 2026-10-06 (audit): Express 4 không bắt lỗi của handler async. Nhiều route không có try/catch → một lỗi SQL
   (vd. PATCH /api/inquiries/abc → "invalid input syntax for type bigint") thành unhandled rejection, và Node 22
   tắt cả tiến trình. Bọc mọi handler: lỗi → next(err) → bộ xử lý lỗi cuối file trả 500 chung. */
['get', 'post', 'put', 'patch', 'delete', 'options'].forEach(m => {
  const orig = app[m].bind(app);
  app[m] = function (path, ...fns) {
    if (m === 'get' && fns.length === 0) return orig(path);   // app.get('setting')
    return orig(path, ...fns.map(fn => (typeof fn === 'function' && fn.length < 4)
      ? function (req, res, next) { try { const r = fn(req, res, next); if (r && typeof r.catch === 'function') r.catch(next); } catch (e) { next(e); } }
      : fn));
  };
});
app.set('trust proxy', 1);                 // chạy sau Caddy (HTTPS)
app.disable('x-powered-by');
/* 2026-12-12 (2) Một admin cho cả hai trang: admin.biglight.jp. Bài viết có cột site ('tokutei' | 'corp'), chọn ở ô 「掲載先」.
   tokutei.biglight.jp/admin… (cửa cũ, Caddy vẫn chuyển về tiến trình này) → 302 sang đúng màn ở admin.biglight.jp. */
const TOKUTEI_HOST = (process.env.TOKUTEI_HOST || 'tokutei.biglight.jp').toLowerCase();
const ADMIN_HOME = String(process.env.ADMIN_ORIGIN || 'https://admin.biglight.jp').replace(/\/+$/, '');
app.use((req, res, next) => {
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  if (host !== TOKUTEI_HOST) return next();
  const m = String(req.url).match(/^\/admin(\/(?:posts|jisseki)(?:\/[A-Za-z0-9_-]+)?)?\/?(?:\?.*)?$/);
  if (m) return res.redirect(302, ADMIN_HOME + (m[1] || '/posts'));
  if (/^\/admin(?:[/?]|$)/.test(req.url)) return res.redirect(302, ADMIN_HOME + '/');
  res.status(404).end();
});
const POST_SITES = ['tokutei', 'corp'];
// 2026-10-24: trình duyệt không được đoán kiểu file (MIME sniffing) — mọi phản hồi.
app.use((_req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });
app.use(express.json({ limit: '4mb' }));
// 2026-10-06 (audit #11): không còn giá trị mặc định 'change-me' — không chạy production với khoá đoán được.
const SESSION_SECRET = process.env.SESSION_SECRET || '';
// Dừng khi THIẾU hẳn hoặc còn giá trị mẫu. Ngắn hơn 32 ký tự thì chỉ cảnh báo (không làm sập production đang chạy).
if (!SESSION_SECRET || /THAY_BANG|change-me/i.test(SESSION_SECRET)) {
  if (process.env.NODE_ENV === 'production') { console.error('SESSION_SECRET thiếu hoặc còn giá trị mẫu — dừng. Tạo bằng: openssl rand -hex 32'); process.exit(1); }
  console.warn('[dev] SESSION_SECRET chưa đặt — chỉ chấp nhận ngoài production');
} else if (SESSION_SECRET.length < 32) console.warn('⚠ SESSION_SECRET ngắn hơn 32 ký tự — nên thay bằng: openssl rand -hex 32');
app.use(session({
  store: new PgSession({ pool, tableName: 'admin_session', createTableIfMissing: true }),
  secret: SESSION_SECRET || 'dev-only-secret-not-for-production-use',
  resave: false,
  saveUninitialized: false,
  rolling: true,                           // 7 ngày KHÔNG dùng thì hết phiên (trước: 14 ngày cố định)
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 24 * 7,
  },
}));
/* 2026-10-06 (audit #3): trước đây role/status/quyền mail chép vào session lúc đăng nhập và giữ nguyên tới khi hết
   phiên → đặt 無効・xoá・hạ quyền không có tác dụng. Nay mỗi request có phiên đọc lại profiles (cache 20 giây):
   không còn / không active → huỷ phiên ngay; còn thì làm mới role・mail_enabled・gas_url trong phiên. */
const PROF_CACHE = new Map(), PROF_TTL = 20 * 1000;
function profCacheDrop(email) { PROF_CACHE.delete(String(email || '').toLowerCase()); }
async function profFresh(email) {
  const k = String(email || '').toLowerCase(), hit = PROF_CACHE.get(k);
  if (hit && Date.now() - hit.t < PROF_TTL) return hit.p;
  const p = (await pool.query('SELECT * FROM profiles WHERE email=$1', [k])).rows[0] || null;
  PROF_CACHE.set(k, { t: Date.now(), p });
  return p;
}
app.use(async (req, res, next) => {
  const u = req.session && req.session.user;
  if (!u) return next();
  try {
    const p = await profFresh(u.email);
    const boot = ADMIN_EMAILS.includes(String(u.email || '').toLowerCase());
    if (!p || (p.status !== 'active' && !boot)) {
      return req.session.destroy(() => {
        if (req.path.startsWith('/api/') && req.path !== '/api/me') return res.status(401).json({ error: 'unauthorized' });
        next();
      });
    }
    req.session.user = sessionUser(boot ? { ...p, role: 'admin', status: 'active' } : p);
    next();
  } catch (e) { console.error('session refresh:', e.message); res.status(503).json({ error: 'サーバーが混み合っています。少し待って再度お試しください' }); }
});
/** 500 の詳細（SQL エラー文など）は クライアントに 出さない。ログにだけ残す。 */
function serverErr(res, e, where) { console.error((where || 'error') + ':', e && e.message); if (!res.headersSent) res.status(500).json({ error: 'サーバーエラーが発生しました' }); }

// ================= PUBLIC: nhận form 問い合わせ từ website =================
/* 2026-12-12 特定技能ノート（tokutei.biglight.jp）の 資料請求 も 同じ 口を 使う。許す 元は この一覧だけ（ほかは biglight.jp を 返す＝ブラウザが 止める） */
const FORM_ORIGINS = [SITE_ORIGIN].concat(String(process.env.FORM_EXTRA_ORIGINS || 'https://tokutei.biglight.jp').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean));
/* 特定技能ノートから 来た 請求は ここにも 知らせる（CEO 2026-12-12: n-tung@biglight.jp）。資料請求の設定の 通知先 とは 別に 足す */
const TOKUTEI_NOTIFY = String(process.env.TOKUTEI_NOTIFY || 'n-tung@biglight.jp').split(',').map(s => s.trim()).filter(s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
function setCors(res) {
  const o = String((res.req && res.req.headers && res.req.headers.origin) || '');
  res.set('Access-Control-Allow-Origin', FORM_ORIGINS.includes(o) ? o : SITE_ORIGIN);
  res.set('Vary', 'Origin');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
}
app.options('/api/inquiry', (_q, res) => { setCors(res); res.sendStatus(204); });

const rl = new Map();                      // chống spam đơn giản theo IP (key có tiền tố để tách từng loại)
function rateOk(ip, max = 8, win = 10 * 60 * 1000) {
  const now = Date.now();
  const arr = (rl.get(ip) || []).filter(t => now - t < win);
  if (arr.length >= max) { rl.set(ip, arr); return false; }
  arr.push(now); rl.set(ip, arr); return true;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of rl) if (!a.length || now - a[a.length - 1] > 60 * 60 * 1000) rl.delete(k); }, 30 * 60 * 1000).unref();

/* 2026-10-08 chống bot (A + D): Turnstile của Cloudflare + mã thời gian ký bằng khoá server.
   TURNSTILE_SITE_KEY / TURNSTILE_SECRET chưa đặt → bỏ qua Turnstile (form vẫn chạy như cũ). */
const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || '';
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || '';
const FORM_SECRET = crypto.createHmac('sha256', SESSION_SECRET || 'dev-only-secret-not-for-production-use').update('public-form-token').digest('hex');
app.options('/api/form-config', (_q, res) => { setCors(res); res.set('Access-Control-Allow-Methods', 'GET, OPTIONS'); res.sendStatus(204); });
app.get('/api/form-config', (_q, res) => {
  setCors(res);
  res.set('Cache-Control', 'no-store');
  res.json({ turnstileSiteKey: TURNSTILE_SITE_KEY || null, ft: spam.makeFormToken(FORM_SECRET) });
});
/** Đánh giá chung cho 2 form → { turnstileFail: lý do | null, bot: lý do gắn cờ | null } */
async function judgeForm(b, ip) {
  const ts = await spam.verifyTurnstile(TURNSTILE_SECRET, b.turnstile, ip);
  return { turnstileFail: ts.ok ? null : ts.reason, bot: spam.checkFormToken(FORM_SECRET, b.ft) };
}

// 2026-12-24: 流入元（どの 記事・サイトから 来たか）。パスと ホスト名だけを 受け取り、形が 違えば 捨てる
function cleanSrc(v) {
  const o = v && typeof v === 'object' ? v : {};
  const pg = x => { const t = String(x || '').trim().toLowerCase().replace(/^https?:\/\//, '').split(/[?#]/)[0].slice(0, 160); return /^([a-z0-9-]+\.)*biglight\.jp\/[a-z0-9\-_\/.%]*$/.test(t) ? t : null; };
  const host = x => { const t = String(x || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[\/?#]/)[0].slice(0, 80); return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(t) && !/(^|\.)biglight\.jp$/.test(t) ? t : null; };
  const utm = x => { const t = String(x || '').trim().toLowerCase().slice(0, 40); return /^[a-z0-9_.\-]+$/.test(t) ? t : null; };
  return { page: pg(o.page), from: pg(o.from), ref: host(o.ref), utm: utm(o.utm) };
}
const srcLabel = s => [s.from && '読んでいたページ：https://' + s.from, s.ref && '流入元サイト：' + s.ref, s.utm && 'utm_source：' + s.utm, s.page && 'フォーム：https://' + s.page].filter(Boolean).join('\n');
app.post('/api/inquiry', async (req, res) => {
  setCors(res);
  try {
    const b = req.body || {};
    if (b.website) return res.json({ ok: true });           // honeypot: bot điền -> giả thành công
    const company = String(b.company || '').trim().slice(0, 200);
    const name = String(b.name || '').trim().slice(0, 120);
    const email = String(b.email || '').trim().slice(0, 200);
    const tel = String(b.tel || '').trim().slice(0, 60);
    const message = String(b.message || '').trim().slice(0, 5000);
    const kind = String(b.kind || '').trim().slice(0, 60) || null;
    if (!name || !email || !tel || !message) return res.status(400).json({ error: '必須項目が未入力です' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'メールアドレスが不正です' });
    const ip = clientIp(req);
    if (!rateOk('inq:' + ip)) return res.status(429).json({ error: 'しばらくしてから再度お試しください' });
    // Cùng một địa chỉ mail: tối đa 5 lần / 24 giờ (đổi IP cũng không vượt được).
    const recent = (await pool.query("SELECT count(*)::int n FROM inquiries WHERE lower(email)=lower($1) AND created_at > now() - interval '24 hours'", [email])).rows[0].n;
    if (recent >= 5) return res.status(429).json({ error: '同じメールアドレスからの送信が多すぎます。お急ぎの場合はお電話（052-908-7944）でご連絡ください。' });
    const j = await judgeForm(b, ip);
    if (j.turnstileFail) {
      console.warn('inquiry rejected:', j.turnstileFail, ip);
      return res.status(400).json({ error: '送信の確認に失敗しました。ページを再読み込みして、もう一度お試しください。', code: 'turnstile' });
    }
    let flag = null, reason = null;
    if (j.bot) { flag = 'bot'; reason = j.bot; }
    else { const s = spam.classifySales({ kind, company, message }); if (s) { flag = 'sales'; reason = s; } }
    const src = cleanSrc(b.src);
    await pool.query(
      'INSERT INTO inquiries(company,name,email,tel,message,ip,user_agent,kind,spam,spam_reason,src_page,src_from,src_ref,src_utm) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [company, name, email, tel, message, ip, String(req.headers['user-agent'] || '').slice(0, 300), kind, flag, reason, src.page, src.from, src.ref, src.utm]
    );
    res.json({ ok: true });
    // 営業・迷惑: không gửi thông báo, không tự động trả lời (vẫn xem được ở tab 「営業・迷惑」).
    /* 営業・迷惑（flag）: 自動返信も 通知も しない（一覧の「営業・迷惑」タブで 見られる）。
       2026-11-01 お客様への お礼と 担当者への 通知は CRM の 口で 送る（info@ から・admin に SMTP が 無くても 届く） */
    if (flag) return;
    const ms = await materialSettings();
    const auto = /^資料請求（自動送付/.test(kind || '');   // CRM が リンクつきの メールを 送り済み（特定技能ノートは「資料請求（自動送付・特定技能ノート）」）
    const fromNote = /特定技能ノート/.test(kind || '');
    if (!auto && recent < 3) relayMail({ to: [email], subject: ms.inquirySubject, text: inquiryThanks(ms, { company, name, email, tel, kind, message }) }).catch(e => console.error('inquiry thanks:', e.message));
    const tag = kind && kind.startsWith('資料請求') ? '資料請求' : /無料相談|採用について$/.test(kind || '') && !/求職者/.test(kind || '') ? '採用のご相談' : 'お問い合わせ';
    const body = `${kind ? '種別：' + kind + '\n' : ''}会社名：${company || '-'}\nお名前：${name}\nメール：${email}\n電話：${tel}\n\n${message}\n\n${srcLabel(src) ? '――流入元――\n' + srcLabel(src) + '\n\n' : ''}管理画面：https://admin.biglight.jp${tag === '資料請求' ? '/downloads' : '/inquiries'}`;
    const to = ms.notifyTo.concat(fromNote ? TOKUTEI_NOTIFY.filter(a => !ms.notifyTo.some(b => b.toLowerCase() === a.toLowerCase())) : []);
    const subj = `【${tag}${fromNote ? '・特定技能ノート' : ''}】${company || ''} ${name}`;
    if (to.length) relayMail({ to, replyTo: email, subject: subj, text: body }).catch(e => console.error('inquiry notify:', e.message));
    if (!ms.notifyTo.length) sendInquiryMails({ company, name, email, tel, message: kind ? '【種別】' + kind + '\n' + message : message }, { skipAutoReply: true }).catch(() => {});
  } catch (e) {
    console.error('POST /api/inquiry:', e.message);
    res.status(500).json({ error: 'server error' });
  }
});

// ----- public: 資料ダウンロード lead -----
app.options('/api/download', (_q, res) => { setCors(res); res.sendStatus(204); });
app.post('/api/download', async (req, res) => {
  setCors(res);
  try {
    const b = req.body || {};
    if (b.website) return res.json({ ok: true });
    const company = String(b.company || '').trim().slice(0, 200);
    const name = String(b.name || '').trim().slice(0, 120);
    const email = String(b.email || '').trim().slice(0, 200);
    if (!name || !email) return res.status(400).json({ error: '必須項目が未入力です' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'メールアドレスが不正です' });
    const ip = clientIp(req);
    if (!rateOk('dl:' + ip)) return res.status(429).json({ error: 'しばらくしてから再度お試しください' });
    const interest = (Array.isArray(b.interest) ? b.interest.join(' / ') : String(b.interest || '')).slice(0, 500);
    const note = String(b.note || '').trim().slice(0, 2000);
    // PDF đã tải ở trình duyệt trước khi gửi (PDF công khai) → không từ chối, chỉ gắn cờ 迷惑 để danh sách khách sạch.
    const j = await judgeForm(b, ip);
    const reason = j.turnstileFail || j.bot;
    await pool.query('INSERT INTO downloads(company,name,email,interest,note,ip,spam,spam_reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [company, name, email, interest, note, ip, reason ? 'bot' : null, reason || null]);
    res.json({ ok: true });
  } catch (e) {
    console.error('POST /api/download:', e.message);
    res.status(500).json({ error: 'server error' });
  }
});

// ----- public: đếm lượt xem bài viết (beacon từ trang /news/<slug>/) -----
app.options('/api/posts/:id/view', (_q, res) => { setCors(res); res.sendStatus(204); });
app.post('/api/posts/:id/view', async (req, res) => {
  setCors(res);
  if (!rateOk('view:' + clientIp(req), 120)) return res.json({ ok: false });   // bot không thổi phồng lượt xem
  try { await pool.query('UPDATE posts SET views = views + 1 WHERE id=$1', [req.params.id]); res.json({ ok: true }); }
  catch (e) { res.json({ ok: false }); }
});
// public: bài viết mới nhất cho khối news trang chủ
app.options('/api/posts/latest', (_q, res) => { setCors(res); res.sendStatus(204); });
app.get('/api/posts/latest', async (_q, res) => {
  setCors(res);
  try { const r = await pool.query("SELECT slug,title,category,published_at FROM posts WHERE status='published' AND site='corp' ORDER BY published_at DESC NULLS LAST, created_at DESC LIMIT 5"); res.json({ items: r.rows }); }
  catch (e) { res.json({ items: [] }); }
});

/* 2026-10-06 (audit #2/#6): lọc body + kiểm URL trước khi lưu. URL sai → 400 nói rõ ô nào (không lặng lẽ xoá). */
const POST_URL_FIELDS = { cover_image: '画像URL', og_image: 'OG 画像URL', canonical_url: 'Canonical URL' };
function cleanPostInput(b) {
  const out = { ...b }, bad = [];
  if (typeof out.body === 'string') out.body = cleanHtml(out.body);
  for (const [k, label] of Object.entries(POST_URL_FIELDS)) {
    if (out[k] == null || String(out[k]).trim() === '') continue;
    const v = safeUrl(out[k]); if (v) out[k] = v; else bad.push(label);
  }
  if (out.download_pdf != null && String(out.download_pdf).trim()) {
    const v = safeUrlList(out.download_pdf); if (v) out.download_pdf = v; else bad.push('ダウンロード資料 URL');
  }
  if (Array.isArray(out.cta_blocks)) out.cta_blocks = out.cta_blocks.map((c, i) => {
    if (!c || typeof c !== 'object' || !c.url || !String(c.url).trim()) return c;
    const v = safeUrl(c.url); if (!v) bad.push('CTA ' + (i + 1) + ' のリンクURL'); return { ...c, url: v || '' };
  });
  return { b: out, bad };
}
function slugify(s) {
  return String(s || '').trim().toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9぀-ヿ一-鿿-]+/g, '')
    .replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

// ================= AUTH =================
app.get('/healthz', (_q, res) => res.json({ ok: true }));
app.get('/api/config', (req, res) => res.json({ googleClientId: GOOGLE_CLIENT_ID, site: 'corp' }));
app.get('/api/me', (req, res) => res.json({ user: (req.session && req.session.user) || null }));

function sessionUser(prof) {
  return { email: prof.email, name: prof.name || prof.email, picture: prof.picture || '', role: prof.role, mail_enabled: !!prof.mail_enabled, gas_url: prof.gas_url || '', status: prof.status };
}
app.post('/auth/google', async (req, res) => {
  try {
    // 2026-10-08 (G): tối đa 20 lần thử / 10 phút / IP.
    if (!rateOk('auth:' + clientIp(req), 20)) return res.status(429).json({ error: 'ログインの試行が多すぎます。10分ほど待ってから再度お試しください。' });
    const { credential } = req.body || {};
    if (!credential) return res.status(400).json({ error: 'no credential' });
    const ticket = await oauth.verifyIdToken({ idToken: credential, audience: GOOGLE_CLIENT_ID });
    const p = ticket.getPayload();
    const email = (p.email || '').toLowerCase();
    if (!p.email_verified) return res.status(403).json({ error: 'メールが確認されていません' });
    const boot = ADMIN_EMAILS.includes(email);
    const existing = (await pool.query('SELECT * FROM profiles WHERE email=$1', [email])).rows[0];
    /* 2026-10-08 (G): trước đây BẤT KỲ tài khoản Google nào cũng tạo được dòng 「承認待ち」 → bot làm đầy danh sách.
       Nay chỉ email admin đã thêm trước ở ユーザー管理 (hoặc ADMIN_EMAILS) mới đăng nhập được; người lạ không tạo dòng nào. */
    if (!existing && !boot) {
      audit(req, 'login_denied', 'auth', email, 'ログイン拒否（未登録）', null, { email, name: p.name || email });
      return res.status(403).json({ error: 'このアカウントは登録されていません。管理者にユーザー追加を依頼してください。' });
    }
    let prof;
    if (!existing) {
      prof = (await pool.query(
        'INSERT INTO profiles(email,name,picture,role,status,mail_enabled,last_login) VALUES($1,$2,$3,$4,$5,$6,now()) RETURNING *',
        [email, p.name || email, p.picture || '', boot ? 'admin' : 'viewer', boot ? 'active' : 'pending', boot])).rows[0];
    } else {
      prof = (await pool.query(
        `UPDATE profiles SET name=$2, picture=$3, last_login=now()${boot ? ", role='admin', status='active'" : ''} WHERE email=$1 RETURNING *`,
        [email, p.name || existing.name || email, p.picture || existing.picture || ''])).rows[0];
    }
    if (prof.status !== 'active' && !boot) {
      audit(req, 'login_denied', 'auth', email, 'ログイン拒否（' + prof.status + '）', null, { email, name: prof.name });
      return res.status(403).json({ error: prof.status === 'disabled' ? 'このアカウントは無効化されています。' : '承認待ちです。管理者の承認をお待ちください。' });
    }
    profCacheDrop(email);
    // Phiên MỚI mỗi lần đăng nhập (chống session fixation).
    await new Promise((ok, ng) => req.session.regenerate(err => err ? ng(err) : ok()));
    req.session.user = sessionUser(prof);
    audit(req, 'login', 'auth', email, 'ログイン');
    res.json({ ok: true, user: req.session.user });
  } catch (e) {
    console.error('auth/google:', e.message);
    res.status(401).json({ error: 'invalid token' });
  }
});
app.post('/api/logout', async (req, res) => {
  if (req.session && req.session.user) await audit(req, 'logout', 'auth', req.session.user.email, 'ログアウト');
  req.session.destroy(() => res.json({ ok: true }));
});

function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  res.status(401).json({ error: 'unauthorized' });
}
function isAdmin(req) { const u = req.session && req.session.user; return !!u && (u.role === 'admin' || ADMIN_EMAILS.includes(u.email)); }
function requireAdmin(req, res, next) { if (isAdmin(req)) return next(); res.status(403).json({ error: '管理者権限が必要です' }); }
let ROLE_PERMS = {};
async function loadPerms() { try { const r = await pool.query("SELECT val FROM app_meta WHERE key='role_perms'"); ROLE_PERMS = (r.rows[0] && r.rows[0].val) || {}; } catch (e) { ROLE_PERMS = {}; } }
function can(req, appKey, action) { if (isAdmin(req)) return true; const u = req.session && req.session.user; if (!u) return false; const rp = ROLE_PERMS[u.role]; return !!(rp && rp[appKey] && rp[appKey][action]); }
function requirePerm(appKey, action) { return (req, res, next) => can(req, appKey, action) ? next() : res.status(403).json({ error: '権限がありません' }); }
function requireMail(req, res, next) { const u = req.session && req.session.user; if (u && (u.mail_enabled || isAdmin(req))) return next(); res.status(403).json({ error: 'メール送信の権限がありません（管理者に許可を依頼してください）' }); }

// ---- 監査ログ: 失敗しても本処理は止めない ----
/* 2026-10-06 (audit #5): lấy IP bằng req.ip (trust proxy = 1 → địa chỉ do Caddy ghi), KHÔNG đọc phần tử đầu của
   X-Forwarded-For — phần đó khách tự đặt được → né hạn mức chống spam và giả IP trong 監査ログ. */
function clientIp(req) { return String(req.ip || '').replace(/^::ffff:/, ''); }
async function audit(req, action, entity, entityId, summary, detail, actor) {
  let u = actor || (req.session && req.session.user) || {};
  if (!actor && req.apiKey) u = { email: u.email, name: 'API:' + req.apiKey.name + '／' + (u.name || '') };
  try {
    await pool.query(
      'INSERT INTO audit_logs(actor_email,actor_name,action,entity,entity_id,summary,detail,ip) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [u.email || null, u.name || null, action, entity, entityId == null ? null : String(entityId),
       summary ? String(summary).slice(0, 500) : null, detail ? JSON.stringify(detail) : null, clientIp(req)]);
  } catch (e) { console.error('audit:', e.message); }
}
// 変更前後の差分（長文は切り詰め）
function diffOf(before, after, keys) {
  const cut = v => (typeof v === 'string' && v.length > 200 ? v.slice(0, 200) + '…' : v);
  const out = {};
  for (const k of keys) {
    const a = before ? before[k] : undefined, b = after ? after[k] : undefined;
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = { from: cut(a), to: cut(b) };
  }
  return out;
}

// ---- ユーザー管理 (admin) ----
app.get('/api/profiles', requireAuth, requireAdmin, async (_q, res) => {
  // URL GAS = quyền gửi Gmail của người đó → không trả về cho người khác, chỉ cho biết có/không.
  const r = await pool.query('SELECT email,name,picture,role,status,mail_enabled,(gas_url IS NOT NULL AND gas_url<>\'\') AS gas_set,last_login,created_at FROM profiles ORDER BY (status=\'pending\') DESC, last_login DESC NULLS LAST');
  res.json({ items: r.rows });
});
// 2026-10-08 (G): admin thêm người dùng trước (đăng nhập Google lần đầu là dùng được ngay).
app.post('/api/profiles', requireAuth, requireAdmin, async (req, res) => {
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return res.status(400).json({ error: 'メールアドレスが不正です' });
  const role = ['admin', 'manager', 'staff', 'viewer'].includes(b.role) ? b.role : 'viewer';
  const mail = !!b.mail_enabled;
  const r = await pool.query(
    "INSERT INTO profiles(email,name,role,status,mail_enabled) VALUES($1,$1,$2,'active',$3) ON CONFLICT (email) DO NOTHING RETURNING email,name,role,status,mail_enabled,created_at",
    [email, role, mail]);
  if (!r.rows[0]) return res.status(409).json({ error: 'このメールアドレスは既に登録されています' });
  profCacheDrop(email);
  audit(req, 'create', 'user', email, 'ユーザーを追加: ' + email, { role, mail_enabled: mail });
  res.json({ item: r.rows[0] });
});
app.put('/api/profiles/:email', requireAuth, requireAdmin, async (req, res) => {
  try {
    const email = String(req.params.email || '').toLowerCase();
    const cur = (await pool.query('SELECT * FROM profiles WHERE email=$1', [email])).rows[0];
    if (!cur) return res.status(404).json({ error: 'not found' });
    const b = req.body || {};
    const role = ['admin', 'manager', 'staff', 'viewer'].includes(b.role) ? b.role : cur.role;
    const status = ['pending', 'active', 'disabled'].includes(b.status) ? b.status : cur.status;
    const mail = b.mail_enabled !== undefined ? !!b.mail_enabled : cur.mail_enabled;
    const r = await pool.query('UPDATE profiles SET role=$1,status=$2,mail_enabled=$3 WHERE email=$4 RETURNING email,name,picture,role,status,mail_enabled,last_login,created_at', [role, status, mail, email]);
    profCacheDrop(email);
    if (status !== 'active') await pool.query("DELETE FROM admin_session WHERE sess->'user'->>'email' = $1", [email]).catch(() => {});
    const d = diffOf(cur, r.rows[0], ['role', 'status', 'mail_enabled']);
    if (Object.keys(d).length) audit(req, 'update', 'user', email, 'ユーザー権限を変更: ' + email, d);
    res.json({ item: r.rows[0] });
  } catch (e) { serverErr(res, e); }
});
app.delete('/api/profiles/:email', requireAuth, requireAdmin, async (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  if (ADMIN_EMAILS.includes(email)) return res.status(400).json({ error: 'このアカウントは削除できません（管理者）' });
  await pool.query('DELETE FROM profiles WHERE email=$1', [email]);
  profCacheDrop(email);
  // Đăng xuất ngay mọi phiên của người này (bảng admin_session của connect-pg-simple).
  await pool.query("DELETE FROM admin_session WHERE sess->'user'->>'email' = $1", [email]).catch(() => {});
  audit(req, 'delete', 'user', email, 'ユーザーを削除: ' + email);
  res.json({ ok: true });
});
// ---- 権限マトリクス ----
app.get('/api/perms', requireAuth, async (req, res) => {
  const u = req.session.user;
  res.json({ role: u.role, isAdmin: isAdmin(req), mail_enabled: !!u.mail_enabled, gas_set: !!u.gas_url, gas_url: u.gas_url || '', rolePerms: ROLE_PERMS });
});
app.put('/api/perms', requireAuth, requireAdmin, async (req, res) => {
  const val = (req.body || {}).rolePerms || {};
  audit(req, 'update', 'perms', null, 'ロール別権限を変更', { from: ROLE_PERMS, to: val });
  await pool.query("INSERT INTO app_meta(key,val) VALUES('role_perms',$1) ON CONFLICT(key) DO UPDATE SET val=$1", [JSON.stringify(val)]);
  await loadPerms();
  res.json({ ok: true });
});
// ---- 自分の GAS 設定 ----
app.post('/api/me/gas', requireAuth, async (req, res) => {
  const url = String((req.body || {}).gas_url || '').trim();
  if (url && !/^https:\/\/script\.google\.com\//.test(url)) return res.status(400).json({ error: 'GAS の URL 形式が正しくありません' });
  if (url && /\/a\/macros\//.test(url)) return res.status(400).json({ error: 'この URL は組織内限定（/a/macros/biglight.jp/）のため、サーバーから呼べません。GAS のデプロイで「アクセスできるユーザー: 全員」を選び、https://script.google.com/macros/s/…/exec 形式の URL を登録してください' });
  await pool.query('UPDATE profiles SET gas_url=$1 WHERE email=$2', [url || null, req.session.user.email]);
  req.session.user.gas_url = url;
  audit(req, 'update', 'gas', req.session.user.email, url ? 'GAS送信URLを登録' : 'GAS送信URLを削除');
  res.json({ ok: true });
});

// GAS v4 の鍵（本人だけ）: 無ければ作る。スクリプトに埋め込んで 貼ってもらう。
app.get('/api/me/gas-secret', requireAuth, async (req, res) => {
  const email = req.session.user.email;
  let row = (await pool.query('SELECT gas_secret FROM profiles WHERE email=$1', [email])).rows[0];
  if (!row) return res.status(404).json({ error: 'not found' });
  if (!row.gas_secret) {
    const sec = crypto.randomBytes(24).toString('base64url');
    row = (await pool.query('UPDATE profiles SET gas_secret=COALESCE(gas_secret,$1) WHERE email=$2 RETURNING gas_secret', [sec, email])).rows[0];
    audit(req, 'create', 'gas', email, 'GAS v4 の鍵を発行');
  }
  res.set('Cache-Control', 'no-store');
  res.json({ secret: row.gas_secret });
});
// GAS のバージョン確認: GAS の doGet を GET して「v3」が含まれるか（自分 or 管理者が他人を）
app.post('/api/gas/check', requireAuth, async (req, res) => {
  const email = String((req.body || {}).email || req.session.user.email).toLowerCase();
  if (email !== req.session.user.email && !isAdmin(req)) return res.status(403).json({ error: '管理者権限が必要です' });
  const prof = (await pool.query('SELECT gas_url FROM profiles WHERE email=$1', [email])).rows[0];
  const gas = (prof && prof.gas_url || '').trim();
  if (!gas) return res.json({ version: 'none', label: 'GAS未登録' });
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch(gas, { signal: ctl.signal }); clearTimeout(t);
    const txt = (await r.text()).slice(0, 2000);
    if (/BIGLIGHT mail GAS v4/.test(txt)) return res.json({ version: 'v4', label: 'v4（鍵つき・安全）' });
    if (/BIGLIGHT mail GAS v3/.test(txt)) return res.json({ version: 'v3', label: 'v3（鍵なし: URL が漏れると誰でも送信可）— v4 に更新してください' });
    if (/\/a\/macros\//.test(gas) || /ServiceLogin|Sign in - Google Accounts/.test(txt) || /accounts\.google\.com|ServiceLogin/.test(r.url || '')) return res.json({ version: 'access', label: 'アクセス設定エラー: 「全員」になっていません（組織内限定 URL）。デプロイを「全員」で作り直して新 URL を登録' });
    if (/<html/i.test(txt) && /google/i.test(txt)) return res.json({ version: 'old', label: '旧版（doGet なし・差出人名が固定）— v3 を貼り直してください' });
    return res.json({ version: 'old', label: '旧版 — v3 を貼り直してください' });
  } catch (e) { return res.json({ version: 'error', label: '確認できません（URL・デプロイを確認）' }); }
});

// ================= ADMIN API =================
/* 2026-11-01 資料一覧: 顧客へ送る資料（会社案内など）を 管理画面から そのまま開く。元データは biglight.jp のビルドが 出す materials.json */
let MATERIALS_CACHE = { at: 0, items: null };
app.get('/api/shiryo-list', requireAuth, async (_q, res) => {
  if (MATERIALS_CACHE.items && Date.now() - MATERIALS_CACHE.at < 5 * 60 * 1000) return res.json({ items: MATERIALS_CACHE.items });
  try {
    const r = await fetch('https://biglight.jp/materials.json', { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'biglight-admin' } });
    if (!r.ok) throw new Error('status ' + r.status);
    const ok = u => /^https:\/\/biglight\.jp\//.test(String(u || ''));
    const items = (await r.json()).filter(x => ok(x.url) && ok(x.pdf) && ok(x.thumb));
    MATERIALS_CACHE = { at: Date.now(), items };
    res.json({ items });
  } catch (e) {
    console.error('materials:', e.message);
    if (MATERIALS_CACHE.items) return res.json({ items: MATERIALS_CACHE.items });
    res.status(502).json({ error: '資料一覧を読み込めませんでした' });
  }
});

/* 2026-11-20 印刷データ: 会社案内（中綴じ冊子）などの 入稿用 PDF。ログインした 社員だけが 取り出せる（public/ には 置かない）。
   配るのは print/manifest.json に 載っている ファイルだけ。PDF の ダウンロードは 監査ログに 残す */
const PRINT_DIR = path.join(__dirname, 'print');
function printManifest() { try { const m = JSON.parse(fs.readFileSync(path.join(PRINT_DIR, 'manifest.json'), 'utf8')); return Array.isArray(m.items) ? m.items : []; } catch (e) { return []; } }
/* 2026-11-21 Đợt 3: CRM の 資料ライブラリ（sales の 営業資料 › 社内資料 と 同じ もの）を 正 に する。
   ・鍵 CRM_LIBRARY_KEY（CRM の setup-library-key.yml が 書く）が 無い／CRM が 答えない 間は 手元の print/ を 出す（止まらない）
   ・同じ id の 資料: key が 同じ ファイル は CRM を 出す（名前・説明は admin の まま）。入稿用 など CRM に 無い key は 手元 */
const CRM_LIB_BASE = String(process.env.CRM_LIBRARY_URL || 'https://api-crm.biglight.jp').replace(/\/+$/, '');
let CRM_LIB = { at: 0, items: null };
async function crmLibrary() {
  const k = String(process.env.CRM_LIBRARY_KEY || ''); if (k.length < 32) return null;
  if (Date.now() - CRM_LIB.at < 60000) return CRM_LIB.items;
  try {
    const r = await fetch(CRM_LIB_BASE + '/library', { headers: { 'X-Library-Key': k }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(); CRM_LIB = { at: Date.now(), items: Array.isArray(j.items) ? j.items : [] };
  } catch (e) { console.warn('crm library:', e.message); CRM_LIB.at = Date.now(); }
  return CRM_LIB.items;
}
async function printItems() {
  const size = f => { try { return fs.statSync(path.join(PRINT_DIR, f)).size; } catch (e) { return 0; } };
  const out = printManifest().map(it => ({ id: it.id, kind: it.kind || 'booklet', name: it.name, meta: it.meta, note: it.note || '', pick: it.pick || '', updated: it.updated, thumb: it.thumb, src: 'local',
    files: (it.files || []).map(f => ({ key: f.key, file: f.file, save: f.save || f.file, label: f.label || '', desc: f.desc || '', size: size(f.file) })) }));
  const crm = await crmLibrary();
  for (const c of (crm || [])) {
    const day = String(c.updated || '').slice(0, 10);
    const cf = (c.files || []).map(f => ({ key: f.key, file: 'crm:' + f.id, save: f.save || f.id, label: f.label || '', desc: f.desc || '', size: Number(f.size) || 0 }));
    let it = out.find(x => x.id === c.id);
    if (!it) { out.push({ id: c.id, kind: 'flyer', name: c.name, meta: c.meta || '', note: c.note || '', pick: c.pick || 'ダウンロード', updated: day, thumb: c.thumb ? 'crm:' + c.thumb : '', src: 'crm', files: cf }); continue; }
    it.src = 'crm';
    if (c.thumb) it.thumb = 'crm:' + c.thumb;
    if (day && day > String(it.updated || '')) it.updated = day;
    for (const f of cf) { const l = it.files.find(x => x.key === f.key); if (l) { l.file = f.file; l.size = f.size; } else it.files.push(f); }
  }
  return out;
}
app.get('/api/print-list', requireAuth, async (_q, res) => {
  const items = await printItems();
  res.json({ items: items.map(it => ({ id: it.id, kind: it.kind, name: it.name, meta: it.meta, note: it.note, pick: it.pick, updated: it.updated, thumb: it.thumb, src: it.src, files: it.files.map(f => ({ key: f.key, file: f.file, label: f.label, desc: f.desc, size: f.size })) })) });
});
app.get('/api/print-file/:name', requireAuth, async (req, res) => {
  const items = await printItems(); const name = String(req.params.name || '');
  res.set('Cache-Control', 'private, no-store');
  const isThumb = items.some(it => it.thumb === name);
  const f = isThumb ? null : items.flatMap(it => it.files || []).find(x => x.file === name);
  if (!isThumb && !f) return res.status(404).json({ error: 'ファイルがありません' });
  if (name.startsWith('crm:')) {
    try {
      const u = (req.session && req.session.user) || {};
      const r = await fetch(CRM_LIB_BASE + '/library/file/' + encodeURIComponent(name.slice(4)), { headers: { 'X-Library-Key': String(process.env.CRM_LIBRARY_KEY || ''), 'X-Acting-User': String(u.email || '') }, signal: AbortSignal.timeout(60000) });
      if (!r.ok) return res.status(502).json({ error: 'CRM からファイルを読めませんでした' });
      const buf = Buffer.from(await r.arrayBuffer());
      if (!isThumb) await audit(req, 'export', 'print', name, '印刷データをダウンロード: ' + f.save);
      res.type(r.headers.get('content-type') || 'application/octet-stream');
      if (isThumb) return res.send(buf);
      res.attachment(f.save); return res.send(buf);
    } catch (e) { return res.status(502).json({ error: 'CRM からファイルを読めませんでした' }); }
  }
  if (isThumb) return res.sendFile(path.join(PRINT_DIR, path.basename(name)));
  if (!fs.existsSync(path.join(PRINT_DIR, f.file))) return res.status(404).json({ error: 'ファイルがありません' });
  await audit(req, 'export', 'print', f.file, '印刷データをダウンロード: ' + f.save);
  res.download(path.join(PRINT_DIR, f.file), f.save);
});

/* 2026-11-01 資料請求の設定: 差出人・返信先・通知先・テンプレート・リンクの期限。CRM が 公開 API で 読む（通知先は 出さない）。
   差出人は Google で 別名登録した @biglight.jp だけ（未登録だと Google が marketing@ に書き換える） */
const MAT_BODY = '{{会社名}}\n{{お名前}} 様\n\n資料のご請求ありがとうございます。\n下記のリンクからご覧いただけます。\n\n{{資料リンク}}\n\nご不明な点がございましたら、お気軽にご連絡ください。\n\n※お心当たりのない場合は、本メールを破棄してください。\n\n{{連絡先}}';
const INQ_BODY = '{{会社名}}\n{{お名前}} 様\n\nこの度は、BIGLIGHT株式会社へお問い合わせいただき、誠にありがとうございます。\n下記の内容で承りました。\n内容を確認のうえ、担当者より3営業日以内にご連絡いたします。\n\n{{お問い合わせ内容}}\n\n※3営業日を過ぎても連絡がない場合は、お手数ですがお電話ください。\n※お心当たりのない場合は、本メールを破棄してください。\n\n{{連絡先}}';
const DOC_KEYS = ['profile', 'guide', 'preparation', 'field'], DAY_OK = [14, 30, 90, 365];
const MAT_CONTACT = 'BIGLIGHT株式会社\n〒462-0007 愛知県名古屋市北区如意一丁目112 A\nTEL 052-908-7944（平日 9:00–18:00）\nhttps://biglight.jp';
const MAT_DEF = { fromName: 'BIGLIGHT株式会社', fromAddr: '', replyTo: '', notifyTo: [], subject: '【BIGLIGHT】資料のご案内', body: MAT_BODY, days: 90, docDays: {}, inquirySubject: '【BIGLIGHT株式会社】お問い合わせありがとうございます', inquiryBody: INQ_BODY };
/* お問い合わせの 自動返信を 作る。本文に 長文を そのまま 返すと 踏み台に なるので 内容は 2000 字まで、参照記事の行は 落とす */
function inquiryThanks(ms, q) {
  const msg = String(q.message || '').split('\n\n――')[0].slice(0, 2000);
  const block = `■ お問い合わせ内容\n会社名：${q.company || '（未入力）'}\nお名前：${q.name}\nメールアドレス：${q.email}\n電話番号：${q.tel}\n${q.kind ? '種別：' + q.kind + '\n' : ''}内容：\n${msg}`;
  return ms.inquiryBody.split('{{会社名}}').join(q.company || '').split('{{お名前}}').join(q.name).split('{{お問い合わせ内容}}').join(block).split('{{連絡先}}').join(MAT_CONTACT).replace(/^\n+/, '');
}
async function materialSettings() { const r = await pool.query("SELECT val FROM app_meta WHERE key='material_settings'"); return Object.assign({}, MAT_DEF, (r.rows[0] && r.rows[0].val) || {}); }
const MAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
app.get('/api/public/material-settings', async (_q, res) => {
  try { const { notifyTo, inquirySubject, inquiryBody, ...pub } = await materialSettings(); res.set('Cache-Control', 'no-store'); res.json(pub); } catch (e) { serverErr(res, e); }
});
app.get('/api/material-settings', requireAuth, requireAdmin, async (_q, res) => { try { res.json({ settings: await materialSettings(), defaults: MAT_DEF, me: _q.session.user.email }); } catch (e) { serverErr(res, e); } });
app.put('/api/material-settings', requireAuth, requireAdmin, async (req, res) => {
  const b = req.body || {}, S = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const v = { fromName: S(b.fromName, 60).replace(/["<>\r\n]/g, '') || MAT_DEF.fromName, fromAddr: S(b.fromAddr, 120), replyTo: S(b.replyTo, 120), notifyTo: [...new Set((Array.isArray(b.notifyTo) ? b.notifyTo : String(b.notifyTo || '').split(/[,、\s]+/)).map(x => S(x, 120)).filter(Boolean))].slice(0, 10), subject: S(b.subject, 150), body: String(b.body == null ? '' : b.body).slice(0, 4000), days: Number(b.days), docDays: {}, inquirySubject: S(b.inquirySubject, 150), inquiryBody: String(b.inquiryBody == null ? '' : b.inquiryBody).slice(0, 4000) };
  for (const k of DOC_KEYS) { const d = Number(b.docDays && b.docDays[k]); if (!DAY_OK.includes(d)) return res.status(400).json({ error: 'リンクの期限を選んでください' }); v.docDays[k] = d; }
  if (v.fromAddr && !/^[a-z0-9._+-]+@biglight\.jp$/i.test(v.fromAddr)) return res.status(400).json({ error: '送信元は @biglight.jp のアドレスだけ設定できます' });
  if (v.replyTo && !MAIL_RE.test(v.replyTo)) return res.status(400).json({ error: '返信先のメールアドレスが正しくありません' });
  if (v.notifyTo.some(x => !MAIL_RE.test(x))) return res.status(400).json({ error: '通知先のメールアドレスが正しくありません' });
  if (!v.subject) return res.status(400).json({ error: '件名を入力してください' });
  if (!v.body.includes('{{資料リンク}}')) return res.status(400).json({ error: '本文に {{資料リンク}} を入れてください' });
  if (!DAY_OK.includes(v.days)) return res.status(400).json({ error: 'リンクの期限を選んでください' });
  if (!v.inquirySubject) return res.status(400).json({ error: 'お問い合わせの件名を入力してください' });
  if (!v.inquiryBody.includes('{{お問い合わせ内容}}')) return res.status(400).json({ error: 'お問い合わせの本文に {{お問い合わせ内容}} を入れてください' });
  try {
    const cur = await materialSettings();
    await pool.query("INSERT INTO app_meta(key,val) VALUES('material_settings',$1) ON CONFLICT(key) DO UPDATE SET val=$1", [JSON.stringify(v)]);
    audit(req, 'update', 'material_settings', null, '資料請求の設定を変更', { from: cur, to: v });
    res.json({ settings: v });
  } catch (e) { serverErr(res, e); }
});
/* CRM の SMTP を 借りる: 1 回限りの 券を 作り、CRM が それを 取りに来る（2 台に 鍵を 置かない） */
const mailTickets = new Map();
async function relayMail(m) {
  const t = crypto.randomBytes(24).toString('hex');
  mailTickets.set(t, { m, at: Date.now() });
  setTimeout(() => mailTickets.delete(t), 120000).unref();
  const r = await fetch(process.env.CRM_RELAY_URL || 'https://api-crm.biglight.jp/materials/relay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: t }), signal: AbortSignal.timeout(20000) });
  return r.json().catch(() => ({ ok: false }));
}
/* 請求一覧: だれに どの資料を 送り、開いたか。実データは CRM（share_links）。券で 1 回だけ 取りに行く */
let STATUS_CACHE = { at: 0, items: null };
app.get('/api/material-requests', requireAuth, async (_q, res) => {
  if (STATUS_CACHE.items && Date.now() - STATUS_CACHE.at < 30000) return res.json({ items: STATUS_CACHE.items });
  try {
    const t = crypto.randomBytes(24).toString('hex');
    mailTickets.set(t, { m: { purpose: 'status' }, at: Date.now() });
    setTimeout(() => mailTickets.delete(t), 120000).unref();
    const r = await fetch((process.env.CRM_RELAY_URL || 'https://api-crm.biglight.jp/materials/relay').replace(/relay$/, 'status'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: t }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('status ' + r.status);
    const items = (await r.json()).items || [];
    STATUS_CACHE = { at: Date.now(), items };
    res.json({ items });
  } catch (e) { console.error('material-requests:', e.message); res.status(502).json({ error: '送信状況を読み込めませんでした', items: STATUS_CACHE.items || [] }); }
});
app.get('/api/public/mail-ticket/:t', (req, res) => { const x = mailTickets.get(String(req.params.t)); mailTickets.delete(String(req.params.t)); res.set('Cache-Control', 'no-store'); if (!x) return res.status(404).json({ error: 'not-found' }); res.json(x.m); });
app.post('/api/material-settings/test', requireAuth, requireAdmin, async (req, res) => {
  try {
    const ms = await materialSettings(), to = req.session.user.email;
    if ((req.body || {}).type === 'inquiry') {
      const o = await relayMail({ to: [to], subject: '【テスト】' + ms.inquirySubject, text: '【テスト送信】\n\n' + inquiryThanks(ms, { company: '株式会社テスト', name: '山田 太郎', email: to, tel: '052-000-0000', kind: '無料相談（採用について）', message: '特定技能の採用について相談したいです。' }), fresh: true });
      audit(req, 'send', 'material_settings', null, 'テスト送信（問い合わせ）: ' + to, { ok: !!o.ok });
      return res.json({ ok: !!o.ok, to, reason: o.reason || '' });
    }
    const text = '【テスト送信】\n\n' + ms.body.split('{{会社名}}').join('株式会社テスト').split('{{お名前}}').join('山田 太郎').split('{{資料リンク}}').join('■ 会社案内\nWebで見る: https://biglight.jp/\nPDFで保存: https://biglight.jp/\nリンクの期限: （期限の日付）').split('{{連絡先}}').join('BIGLIGHT株式会社\nTEL 052-908-7944');
    const o = await relayMail({ to: [to], subject: '【テスト】' + ms.subject, text, fresh: true });
    audit(req, 'send', 'material_settings', null, 'テスト送信: ' + to, { ok: !!o.ok });
    res.json({ ok: !!o.ok, to, reason: o.reason || '' });
  } catch (e) { serverErr(res, e); }
});

app.get('/api/stats', requireAuth, async (_q, res) => {
  try {
    // 営業・迷惑 (spam) không tính vào 未対応 / 合計 — chúng chỉ nằm ở tab riêng.
    const a = await pool.query("SELECT COUNT(*)::int n FROM inquiries WHERE status='new' AND spam IS NULL");
    const b = await pool.query("SELECT COUNT(*)::int n FROM inquiries WHERE spam IS NULL");
    const sp = await pool.query("SELECT COUNT(*)::int n FROM inquiries WHERE spam IS NOT NULL AND created_at > now() - interval '30 days'");
    const c = await pool.query("SELECT COUNT(*)::int n FROM posts WHERE status='published'");
    const d = await pool.query("SELECT COUNT(*)::int n FROM posts");
    const dr = await pool.query("SELECT COUNT(*)::int n FROM posts WHERE status='draft'");
    const e2 = await pool.query("SELECT COUNT(*)::int n FROM downloads WHERE spam IS NULL");
    const top = await pool.query("SELECT id,slug,title,views,status,site FROM posts ORDER BY views DESC, created_at DESC LIMIT 10");
    // 2026-12-24: 30 日の 問い合わせ（営業・迷惑を 除く）が どこから 来たか
    const ls = await pool.query("SELECT COALESCE(src_from,'') AS \"from\", COALESCE(src_ref,'') AS ref, COALESCE(src_utm,'') AS utm, COUNT(*)::int n FROM inquiries WHERE spam IS NULL AND created_at > now() - interval '30 days' GROUP BY 1,2,3 ORDER BY n DESC");
    // 2026-12-26: AI アシスタント（ChatGPT・Perplexity など）から 来た 行に 印（channel='ai'・「AI検索」）。件数は 上位 30 行 で 切る 前に 数える
    const lsAll = ls.rows.map(x => { const ch = leadChannel(x); return { ...x, channel: ch, channelLabel: leadChannelLabel(ch) }; });
    const lsAi = lsAll.reduce((s, x) => s + (x.channel === 'ai' ? x.n : 0), 0);
    ls.rows = lsAll.slice(0, 30);
    res.json({ inquiriesNew: a.rows[0].n, inquiriesTotal: b.rows[0].n, postsPublished: c.rows[0].n, postsTotal: d.rows[0].n, postsDraft: dr.rows[0].n, downloadsTotal: e2.rows[0].n, inquiriesSpam30d: sp.rows[0].n, topPosts: top.rows, leadSources30d: ls.rows, leadSourcesAi30d: lsAi });
  } catch (e) { serverErr(res, e); }
});

// 一覧に「最後に送ったメール」と送信回数を付ける
const LAST_MAIL = kind => `(SELECT max(created_at) FROM mail_logs ml WHERE ml.recipient_kind='${kind}' AND ml.recipient_id=t.id) AS last_mail_at,
  (SELECT count(*)::int FROM mail_logs ml WHERE ml.recipient_kind='${kind}' AND ml.recipient_id=t.id) AS mail_count`;
/* 2026-10-06 (audit #9): trước đây cắt cứng 500 dòng, im lặng — bản ghi cũ biến mất khỏi màn hình và MCP.
   Nay limit (mặc định 2000, tối đa 10000) + total để màn hình nói rõ khi chưa hiện hết. */
const listLimit = q => Math.max(1, Math.min(10000, toInt(q.limit) || 2000));
app.get('/api/inquiries', requireAuth, async (req, res) => {
  const lim = listLimit(req.query || {});
  /* 2026-11-01 ?shiryo=1: 資料請求だけ（form từ 10-10 ghi vào inquiries, kind 資料請求…） */
  const where = req.query && req.query.shiryo ? "WHERE t.kind LIKE '資料請求%'" : '';
  const r = await pool.query(`SELECT t.*, ${LAST_MAIL('inquiry')} FROM inquiries t ${where} ORDER BY t.created_at DESC LIMIT ${lim}`);
  const total = (await pool.query(`SELECT count(*)::int n FROM inquiries t ${where}`)).rows[0].n;
  res.json({ items: r.rows, total });
});
/* 2026-10-08: đổi cờ 営業・迷惑 bằng tay (bộ lọc nhận nhầm → 「営業ではない」). body {spam: null | 'sales' | 'bot'} */
function spamPatch(table, entity, label) {
  return async (req, res) => {
    const v = req.body.spam == null || req.body.spam === '' ? null : String(req.body.spam);
    if (v !== null && !['sales', 'bot'].includes(v)) return res.status(400).json({ error: 'bad spam' });
    const cur = (await pool.query(`SELECT spam,company,name FROM ${table} WHERE id=$1`, [toInt(req.params.id)])).rows[0];
    if (!cur) return res.status(404).json({ error: 'not found' });
    await pool.query(`UPDATE ${table} SET spam=$1, spam_reason=$2 WHERE id=$3`, [v, v ? '手動' : null, toInt(req.params.id)]);
    if (cur.spam !== v) audit(req, 'update', entity, req.params.id, `${label}の分類を変更: ${cur.company || ''} ${cur.name || ''}`.trim(), { spam: { from: cur.spam, to: v } });
    res.json({ ok: true });
  };
}
const inqSpamPatch = spamPatch('inquiries', 'inquiry', '問い合わせ'), dlSpamPatch = spamPatch('downloads', 'download', '資料請求');
app.patch('/api/downloads/:id', requireAuth, requirePerm('downloads', 'edit'), (req, res) => {
  if (!req.body || !('spam' in req.body)) return res.status(400).json({ error: 'bad request' });
  return dlSpamPatch(req, res);
});
app.patch('/api/inquiries/:id', requireAuth, requirePerm('inquiries', 'edit'), async (req, res) => {
  if (req.body && 'spam' in req.body) return inqSpamPatch(req, res);
  const st = String((req.body || {}).status || '').trim();
  if (!['new', 'replied', 'done'].includes(st)) return res.status(400).json({ error: 'bad status' });
  const cur = (await pool.query('SELECT status,company,name FROM inquiries WHERE id=$1', [req.params.id])).rows[0];
  if (!cur) return res.status(404).json({ error: 'not found' });
  await pool.query('UPDATE inquiries SET status=$1 WHERE id=$2', [st, req.params.id]);
  if (cur.status !== st) audit(req, 'update', 'inquiry', req.params.id, `問い合わせの状態を変更: ${cur.company || ''} ${cur.name || ''}`.trim(), { status: { from: cur.status, to: st } });
  res.json({ ok: true });
});
app.delete('/api/inquiries/:id', requireAuth, requirePerm('inquiries', 'del'), async (req, res) => {
  const r = await pool.query('DELETE FROM inquiries WHERE id=$1 RETURNING company,name,email,tel,message,created_at', [req.params.id]);
  if (r.rows[0]) audit(req, 'delete', 'inquiry', req.params.id, `問い合わせを削除: ${r.rows[0].company || ''} ${r.rows[0].name || ''}`.trim(), r.rows[0]);
  res.json({ ok: true });
});

app.get('/api/downloads', requireAuth, async (req, res) => {
  const lim = listLimit(req.query || {});
  const r = await pool.query(`SELECT t.*, ${LAST_MAIL('download')} FROM downloads t ORDER BY t.created_at DESC LIMIT ${lim}`);
  const total = (await pool.query('SELECT count(*)::int n FROM downloads')).rows[0].n;
  res.json({ items: r.rows, total });
});
app.delete('/api/downloads/:id', requireAuth, requirePerm('downloads', 'del'), async (req, res) => {
  const r = await pool.query('DELETE FROM downloads WHERE id=$1 RETURNING company,name,email,interest,note,created_at', [req.params.id]);
  if (r.rows[0]) audit(req, 'delete', 'download', req.params.id, `資料請求を削除: ${r.rows[0].company || ''} ${r.rows[0].name || ''}`.trim(), r.rows[0]);
  res.json({ ok: true });
});

// ================= 資料 (materials) =================
app.get('/api/materials', requireAuth, async (_q, res) => {
  const r = await pool.query('SELECT * FROM materials ORDER BY category NULLS LAST, created_at DESC');
  res.json({ items: r.rows });
});
// tạo/sửa: multipart (name, category, link_url + file tùy chọn)
// Tên file = mat-<id>-<16 ký tự ngẫu nhiên>.<ext>: URL công khai nhưng không đoán được
// (資料 có thể là 候補者名簿・履歴書). Khi thay file thì URL cũng đổi → file cũ bị xoá theo DB.
function matFileName(id, ext) { return 'mat-' + id + '-' + crypto.randomBytes(12).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 16) + ext; }
function saveMatFile(id, file, oldFilename) {
  const ext = matExt(file.originalname);
  const finalName = matFileName(id, ext);
  fs.renameSync(file.path, path.join(MAT_DIR, finalName));
  if (oldFilename && oldFilename !== finalName) try { fs.unlinkSync(path.join(MAT_DIR, oldFilename)); } catch (e) {}
  return { filename: finalName, file_url: SITE_ORIGIN + '/assets/materials/' + finalName, size: file.size };
}
// File cũ đặt tên mat-<id>.<ext> (đoán được) → đổi sang tên ngẫu nhiên 1 lần khi khởi động
async function migrateMaterialNames() {
  const rows = (await pool.query("SELECT id,filename FROM materials WHERE filename ~ '^mat-[0-9]+\\.[a-z0-9]+$'")).rows;
  for (const m of rows) {
    const from = path.join(MAT_DIR, m.filename);
    if (!fs.existsSync(from)) continue;
    const to = matFileName(m.id, path.extname(m.filename).toLowerCase());
    try {
      fs.renameSync(from, path.join(MAT_DIR, to));
      await pool.query('UPDATE materials SET filename=$1,file_url=$2,updated_at=now() WHERE id=$3', [to, SITE_ORIGIN + '/assets/materials/' + to, m.id]);
      console.log('material renamed: ' + m.filename + ' -> ' + to);
    } catch (e) { console.error('material rename ' + m.filename + ':', e.message); }
  }
}
app.post('/api/materials', requireAuth, requirePerm('salesmail', 'create'), (req, res) => {
  matUpload.single('file')(req, res, async err => {
    if (err) return res.status(400).json({ error: err.message });
    try {
      const name = String((req.body || {}).name || '').trim();
      if (!name) { if (req.file) try { fs.unlinkSync(req.file.path); } catch (e) {} return res.status(400).json({ error: '資料名は必須です' }); }
      const category = String((req.body || {}).category || '').trim() || null;
      const link_url = String((req.body || {}).link_url || '').trim() || null;
      const ins = await pool.query('INSERT INTO materials(category,name,link_url) VALUES($1,$2,$3) RETURNING *', [category, name, link_url]);
      let row = ins.rows[0];
      if (req.file) {
        const f = saveMatFile(row.id, req.file);
        row = (await pool.query('UPDATE materials SET filename=$1,file_url=$2,size=$3,updated_at=now() WHERE id=$4 RETURNING *', [f.filename, f.file_url, f.size, row.id])).rows[0];
      }
      audit(req, 'create', 'material', row.id, '資料を登録: ' + row.name, { category: row.category, file: req.file ? req.file.originalname : null, link_url: row.link_url });
      res.json({ item: row });
    } catch (e) { serverErr(res, e, 'POST /api/materials'); }
  });
});
app.put('/api/materials/:id', requireAuth, requirePerm('salesmail', 'edit'), (req, res) => {
  matUpload.single('file')(req, res, async err => {
    if (err) return res.status(400).json({ error: err.message });
    try {
      const cur = (await pool.query('SELECT * FROM materials WHERE id=$1', [req.params.id])).rows[0];
      if (!cur) { if (req.file) try { fs.unlinkSync(req.file.path); } catch (e) {} return res.status(404).json({ error: 'not found' }); }
      const b = req.body || {};
      const name = b.name != null ? String(b.name).trim() : cur.name;
      const category = b.category != null ? (String(b.category).trim() || null) : cur.category;
      const link_url = b.link_url != null ? (String(b.link_url).trim() || null) : cur.link_url;
      let filename = cur.filename, file_url = cur.file_url, size = cur.size;
      if (req.file) { const f = saveMatFile(cur.id, req.file, cur.filename); filename = f.filename; file_url = f.file_url; size = f.size; }
      const row = (await pool.query('UPDATE materials SET name=$1,category=$2,link_url=$3,filename=$4,file_url=$5,size=$6,updated_at=now() WHERE id=$7 RETURNING *',
        [name, category, link_url, filename, file_url, size, cur.id])).rows[0];
      const d = diffOf(cur, row, ['name', 'category', 'link_url']);
      if (req.file) d.file = { to: req.file.originalname };
      audit(req, req.file ? 'replace' : 'update', 'material', cur.id, (req.file ? '資料ファイルを差し替え: ' : '資料を編集: ') + row.name, d);
      res.json({ item: row });
    } catch (e) { serverErr(res, e, 'PUT /api/materials'); }
  });
});
app.delete('/api/materials/:id', requireAuth, requirePerm('salesmail', 'del'), async (req, res) => {
  const cur = (await pool.query('SELECT filename,name,category FROM materials WHERE id=$1', [req.params.id])).rows[0];
  await pool.query('DELETE FROM materials WHERE id=$1', [req.params.id]);
  if (cur) audit(req, 'delete', 'material', req.params.id, '資料を削除: ' + cur.name, cur);
  if (cur && cur.filename) try { fs.unlinkSync(path.join(MAT_DIR, cur.filename)); } catch (e) {}
  res.json({ ok: true });
});

// ================= 営業メール管理 (Sales Email Center) =================
const jparse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };
const toInt = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };
// 宛先候補: 資料請求 + お問い合わせ を統合
app.get('/api/recipients', requireAuth, async (_q, res) => {
  try {
    const d = await pool.query("SELECT id,company,name,email,interest,created_at FROM downloads WHERE email IS NOT NULL AND email<>'' ORDER BY created_at DESC LIMIT 1000");
    const i = await pool.query("SELECT id,company,name,email,tel,created_at FROM inquiries WHERE email IS NOT NULL AND email<>'' ORDER BY created_at DESC LIMIT 1000");
    const items = [
      ...d.rows.map(r => ({ key: 'download:' + r.id, kind: 'download', id: r.id, company: r.company || '', name: r.name || '', email: r.email, tel: '', industry: r.interest || '', address: '', created_at: r.created_at })),
      ...i.rows.map(r => ({ key: 'inquiry:' + r.id, kind: 'inquiry', id: r.id, company: r.company || '', name: r.name || '', email: r.email, tel: r.tel || '', industry: '', address: '', created_at: r.created_at })),
    ];
    res.json({ items });
  } catch (e) { serverErr(res, e); }
});

// ----- テンプレート -----
app.get('/api/mail/templates', requireAuth, async (_q, res) => {
  const r = await pool.query('SELECT * FROM mail_templates ORDER BY favorite DESC, last_used DESC NULLS LAST, name');
  res.json({ items: r.rows.map(t => ({ ...t, attach_ids: jparse(t.attach_ids, []) })) });
});
app.post('/api/mail/templates', requireAuth, requirePerm('salesmail', 'create'), async (req, res) => {
  try {
    const b = req.body || {}; const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'テンプレート名は必須です' });
    const r = await pool.query(
      `INSERT INTO mail_templates(name,category,subject,body,signature_id,attach_ids,favorite,created_by,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()) RETURNING *`,
      [name, b.category || 'その他', b.subject || '', b.body || '', toInt(b.signature_id), JSON.stringify(b.attach_ids || []), !!b.favorite, senderName(req)]);
    audit(req, 'create', 'template', r.rows[0].id, 'テンプレートを作成: ' + name, { category: r.rows[0].category, subject: r.rows[0].subject });
    res.json({ item: { ...r.rows[0], attach_ids: jparse(r.rows[0].attach_ids, []) } });
  } catch (e) { serverErr(res, e); }
});
app.put('/api/mail/templates/:id', requireAuth, requirePerm('salesmail', 'edit'), async (req, res) => {
  try {
    const cur = (await pool.query('SELECT * FROM mail_templates WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'not found' });
    const b = req.body || {};
    const f = (k, def) => b[k] != null ? b[k] : def;
    const r = await pool.query(
      `UPDATE mail_templates SET name=$1,category=$2,subject=$3,body=$4,signature_id=$5,attach_ids=$6,favorite=$7,last_used=$8,updated_at=now() WHERE id=$9 RETURNING *`,
      [String(f('name', cur.name)).trim(), f('category', cur.category), f('subject', cur.subject), f('body', cur.body),
       b.signature_id !== undefined ? toInt(b.signature_id) : cur.signature_id,
       b.attach_ids !== undefined ? JSON.stringify(b.attach_ids || []) : cur.attach_ids,
       b.favorite !== undefined ? !!b.favorite : cur.favorite,
       b.last_used ? new Date() : cur.last_used, req.params.id]);
    const d = diffOf(cur, r.rows[0], ['name', 'category', 'subject', 'body', 'signature_id', 'attach_ids', 'favorite']);
    if (Object.keys(d).length) audit(req, 'update', 'template', cur.id, 'テンプレートを編集: ' + r.rows[0].name, d);
    res.json({ item: { ...r.rows[0], attach_ids: jparse(r.rows[0].attach_ids, []) } });
  } catch (e) { serverErr(res, e); }
});
app.delete('/api/mail/templates/:id', requireAuth, requirePerm('salesmail', 'del'), async (req, res) => {
  const r = await pool.query('DELETE FROM mail_templates WHERE id=$1 RETURNING name,category,subject,body', [req.params.id]);
  if (r.rows[0]) audit(req, 'delete', 'template', req.params.id, 'テンプレートを削除: ' + r.rows[0].name, r.rows[0]);
  res.json({ ok: true });
});

// ----- 署名 -----
app.get('/api/mail/signatures', requireAuth, async (_q, res) => {
  const r = await pool.query('SELECT * FROM mail_signatures ORDER BY is_default DESC, id');
  res.json({ items: r.rows });
});
app.post('/api/mail/signatures', requireAuth, requirePerm('salesmail', 'create'), async (req, res) => {
  try {
    const b = req.body || {}; const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: '署名名は必須です' });
    if (b.is_default) await pool.query('UPDATE mail_signatures SET is_default=false');
    const r = await pool.query('INSERT INTO mail_signatures(name,body,is_default) VALUES($1,$2,$3) RETURNING *', [name, b.body || '', !!b.is_default]);
    audit(req, 'create', 'signature', r.rows[0].id, '署名を作成: ' + name);
    res.json({ item: r.rows[0] });
  } catch (e) { serverErr(res, e); }
});
app.put('/api/mail/signatures/:id', requireAuth, requirePerm('salesmail', 'edit'), async (req, res) => {
  try {
    const cur = (await pool.query('SELECT * FROM mail_signatures WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'not found' });
    const b = req.body || {};
    if (b.is_default) await pool.query('UPDATE mail_signatures SET is_default=false');
    const r = await pool.query('UPDATE mail_signatures SET name=$1,body=$2,is_default=$3 WHERE id=$4 RETURNING *',
      [b.name != null ? String(b.name).trim() : cur.name, b.body != null ? b.body : cur.body, b.is_default !== undefined ? !!b.is_default : cur.is_default, req.params.id]);
    const d = diffOf(cur, r.rows[0], ['name', 'body', 'is_default']);
    if (Object.keys(d).length) audit(req, 'update', 'signature', cur.id, '署名を編集: ' + r.rows[0].name, d);
    res.json({ item: r.rows[0] });
  } catch (e) { serverErr(res, e); }
});
app.delete('/api/mail/signatures/:id', requireAuth, requirePerm('salesmail', 'del'), async (req, res) => {
  const r = await pool.query('DELETE FROM mail_signatures WHERE id=$1 RETURNING name,body', [req.params.id]);
  if (r.rows[0]) audit(req, 'delete', 'signature', req.params.id, '署名を削除: ' + r.rows[0].name, r.rows[0]);
  res.json({ ok: true });
});

// ----- 送信履歴 -----
/* 2026-12-10: 本文も 残す（mail_logs.body）。一覧は 本文なし（has_body だけ）、1 件・相手ごとは 本文つき。 */
const MLOG_COLS = "id,sender,sender_email,to_email,to_name,recipient_kind,recipient_id,subject,template_id,template_name,status,att,note,batch_id,created_at,(body IS NOT NULL AND body<>'') AS has_body";
app.get('/api/mail/logs', requireAuth, async (req, res) => {
  const kind = String(req.query.kind || ''), rid = toInt(req.query.id);
  const r = (kind && rid)
    ? await pool.query('SELECT * FROM mail_logs WHERE recipient_kind=$1 AND recipient_id=$2 ORDER BY created_at DESC', [kind, rid])
    : await pool.query(`SELECT ${MLOG_COLS} FROM mail_logs ORDER BY created_at DESC LIMIT 1000`);
  res.json({ items: r.rows });
});
/* 翻訳: 問い合わせ本文を Google 翻訳（gtx）で 日本語 / ベトナム語 などに。サーバー経由（CSP の connect-src を広げない）。
   本文は保存しない。同じ文はメモリに 1 時間だけ持つ。 */
const TR_LANGS = new Set(['ja', 'vi', 'en', 'id', 'my', 'ne', 'zh-CN', 'ko', 'th', 'tl']);
const TR_CACHE = new Map();
async function googleTranslate(text, to) {
  const key = to + '\u0000' + text;
  const hit = TR_CACHE.get(key);
  if (hit && Date.now() - hit.at < 3600e3) return hit.v;
  const parts = []; let src = '';
  // gtx は 1 回 ~5000 字まで → 段落ごとにまとめて 4500 字以内で送る
  const chunks = []; let buf = '';
  for (const line of text.split('\n')) { if (buf && (buf.length + line.length + 1) > 4500) { chunks.push(buf); buf = ''; } buf += (buf ? '\n' : '') + line; }
  if (buf) chunks.push(buf);
  for (const c of chunks) {
    const u = 'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=auto&tl=' + encodeURIComponent(to) + '&q=' + encodeURIComponent(c);
    const r = await fetch(u, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) throw new Error('translate http ' + r.status);
    const j = await r.json();
    parts.push((j[0] || []).map(s => s && s[0] || '').join(''));
    if (!src && j[2]) src = j[2];
  }
  const v = { text: parts.join('\n'), src };
  if (TR_CACHE.size > 500) TR_CACHE.clear();
  TR_CACHE.set(key, { at: Date.now(), v });
  return v;
}
app.post('/api/translate', requireAuth, async (req, res) => {
  const text = String((req.body && req.body.text) || '').slice(0, 20000);
  const to = String((req.body && req.body.to) || 'ja');
  if (!text.trim()) return res.json({ text: '', src: '' });
  if (!TR_LANGS.has(to)) return res.status(400).json({ error: '対応していない言語です' });
  try { res.json(await googleTranslate(text, to)); }
  catch (e) { console.error('[translate]', e.message); res.status(502).json({ error: '翻訳できませんでした。「Google 翻訳で開く」をお試しください' }); }
});

/* 相手（メールアドレス）ごとの やり取り: 受け取った 問い合わせ・資料請求 ＋ こちらから 送った メール（本文つき）、新しい順 */
app.get('/api/mail/thread', requireAuth, async (req, res) => {
  const email = String(req.query.email || '').trim().toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return res.json({ items: [] });
  const [m, i, d] = await Promise.all([
    pool.query('SELECT * FROM mail_logs WHERE lower(btrim(to_email))=$1 ORDER BY created_at DESC LIMIT 200', [email]),
    pool.query('SELECT id,created_at,kind,message,status,spam FROM inquiries WHERE lower(btrim(email))=$1 ORDER BY created_at DESC LIMIT 100', [email]),
    pool.query('SELECT id,created_at,interest FROM downloads WHERE lower(btrim(email))=$1 ORDER BY created_at DESC LIMIT 100', [email]),
  ]);
  const items = [
    ...m.rows.map(x => ({ type: 'sent', ...x })),
    ...i.rows.map(x => ({ type: 'inquiry', ...x })),
    ...d.rows.map(x => ({ type: 'download', ...x })),
  ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  res.json({ items });
});
app.get('/api/mail/logs/:id', requireAuth, async (req, res) => {
  const id = toInt(req.params.id); if (!id) return res.status(404).json({ error: 'not found' });
  const r = await pool.query('SELECT * FROM mail_logs WHERE id=$1', [id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
  res.json({ item: r.rows[0] });
});
// 送信履歴は 証跡 → 削除は 管理者だけ（2026-10-06 audit: staff 既定で 消せた）
app.delete('/api/mail/logs/:id', requireAuth, requireAdmin, async (req, res) => {
  const r = await pool.query('DELETE FROM mail_logs WHERE id=$1 RETURNING to_email,subject,created_at', [req.params.id]);
  if (r.rows[0]) audit(req, 'delete', 'mail_log', req.params.id, '送信履歴を削除: ' + r.rows[0].to_email, r.rows[0]);
  res.json({ ok: true });
});

// ----- 下書き -----
app.get('/api/mail/drafts', requireAuth, async (req, res) => {
  const r = await pool.query('SELECT * FROM mail_drafts WHERE owner_email=$1 ORDER BY updated_at DESC', [req.session.user.email]);
  res.json({ items: r.rows.map(d => ({ ...d, attach_ids: jparse(d.attach_ids, []) })) });
});
app.post('/api/mail/drafts', requireAuth, requireMail, async (req, res) => {   // upsert
  try {
    const b = req.body || {};
    if (b.id) {
      const r = await pool.query('UPDATE mail_drafts SET recipient_key=$1,subject=$2,body=$3,template_id=$4,attach_ids=$5,updated_at=now() WHERE id=$6 AND owner_email=$7 RETURNING *',
        [b.recipient_key || '', b.subject || '', b.body || '', toInt(b.template_id), JSON.stringify(b.attach_ids || []), toInt(b.id), req.session.user.email]);
      if (r.rows[0]) return res.json({ item: { ...r.rows[0], attach_ids: jparse(r.rows[0].attach_ids, []) } });
    }
    const r = await pool.query('INSERT INTO mail_drafts(recipient_key,subject,body,template_id,attach_ids,owner_email) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
      [b.recipient_key || '', b.subject || '', b.body || '', toInt(b.template_id), JSON.stringify(b.attach_ids || []), req.session.user.email]);
    res.json({ item: { ...r.rows[0], attach_ids: jparse(r.rows[0].attach_ids, []) } });
  } catch (e) { serverErr(res, e); }
});
app.delete('/api/mail/drafts/:id', requireAuth, requireMail, async (req, res) => {
  await pool.query('DELETE FROM mail_drafts WHERE id=$1 AND owner_email=$2', [toInt(req.params.id), req.session.user.email]); res.json({ ok: true });
});

// ----- meta (カテゴリ) -----
app.get('/api/mail/meta', requireAuth, async (_q, res) => {
  const r = await pool.query("SELECT key,val FROM mail_meta WHERE key IN ('tpl_cats','file_cats')");
  const o = { tpl_cats: [], file_cats: [] }; r.rows.forEach(x => { o[x.key] = x.val || []; }); res.json(o);
});
app.put('/api/mail/meta/:key', requireAuth, requirePerm('salesmail', 'edit'), async (req, res) => {
  const key = req.params.key;
  if (!['tpl_cats', 'file_cats'].includes(key)) return res.status(400).json({ error: 'bad key' });
  const val = (req.body || {}).val || [];
  await pool.query('INSERT INTO mail_meta(key,val) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET val=$2', [key, JSON.stringify(val)]);
  audit(req, 'update', 'mail_meta', key, (key === 'tpl_cats' ? 'テンプレートカテゴリ' : '資料カテゴリ') + 'を変更', { to: val });
  res.json({ ok: true });
});

// ----- 送信 (GAS優先・SMTPフォールバック) — 一括送信も1件ずつこのAPIを呼ぶ -----
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
function mailList(v) {   // "a@x, b@y" → 検証済み "a@x, b@y"（不正があれば null）
  const arr = String(v || '').split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  if (arr.some(a => !EMAIL_RE.test(a))) return null;
  return arr.join(', ');
}
app.post('/api/mail/send', requireAuth, requireMail, async (req, res) => {
  const b = req.body || {};
  const to = String(b.to || '').trim();
  const cc = mailList(b.cc), bcc = mailList(b.bcc);
  const subject = String(b.subject || '').trim();
  const body = String(b.body || '');
  const attachIds = (Array.isArray(b.attachIds) ? b.attachIds : []).map(x => parseInt(x, 10)).filter(Boolean);
  let rk = null, rid = null;
  if (b.recipientKey && String(b.recipientKey).indexOf(':') > 0) {
    const a = String(b.recipientKey).split(':');
    if (['download', 'inquiry'].includes(a[0])) { rk = a[0]; rid = toInt(a[1]); }
  }
  if (!to) return res.status(400).json({ error: '宛先メールがありません' });
  if (!EMAIL_RE.test(to)) return res.status(400).json({ error: '宛先メールが不正です' });
  if (cc === null || bcc === null) return res.status(400).json({ error: 'CC / BCC のメールアドレスが不正です' });
  if (!subject || !body.trim()) return res.status(400).json({ error: '件名・本文は必須です' });
  const u = req.session.user;
  const auditDetail = { to, cc, bcc, subject, template: b.templateName || null, att: b.att || null, batch: b.batchId || null };
  try {
    const result = await sendMailSmart(req, { to, cc, bcc, subject, body, materialIds: attachIds });
    await pool.query(
      `INSERT INTO mail_logs(sender,sender_email,to_email,to_name,recipient_kind,recipient_id,subject,template_id,template_name,status,att,note,batch_id,body)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'送信',$10,$11,$12,$13)`,
      [senderName(req), u.email, to, String(b.toName || '').slice(0, 200), rk, rid, subject, toInt(b.templateId), b.templateName || '', b.att || '',
       [b.note || '', cc ? 'CC: ' + cc : '', bcc ? 'BCC: ' + bcc : ''].filter(Boolean).join(' / '), b.batchId ? String(b.batchId).slice(0, 60) : null, body.slice(0, 100000)]);
    if (rk === 'download') await pool.query('UPDATE downloads SET sent_at=now(), sent_note=$1 WHERE id=$2', [b.att || subject, rid]);
    if (toInt(b.templateId)) { try { await pool.query('UPDATE mail_templates SET last_used=now() WHERE id=$1', [toInt(b.templateId)]); } catch (e) {} }
    audit(req, 'send', rk || 'mail', rid, `メール送信: ${to}「${subject}」`, { ...auditDetail, via: result.via });
    res.json({ ok: true, via: result.via });
  } catch (e) {
    console.error('POST /api/mail/send:', e.message);
    audit(req, 'send_failed', rk || 'mail', rid, `メール送信失敗: ${to}`, { ...auditDetail, error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// ----- posts CRUD -----
app.get('/api/posts', requireAuth, async (req, res) => {
  // ?site=tokutei|corp → một trang; không ghi → cả hai (mỗi dòng có site)
  const S = POST_SITES.includes(String(req.query.site || '')) ? String(req.query.site) : null;
  const r = await pool.query('SELECT id,slug,title,category,status,published_at,updated_at,views,author,tags,site FROM posts' + (S ? ' WHERE site=$1' : '') + ' ORDER BY created_at DESC', S ? [S] : []);
  res.json({ items: r.rows });
});
app.get('/api/posts/:id', requireAuth, async (req, res) => {
  const r = await pool.query('SELECT * FROM posts WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
  // Bài cũ lưu trước khi có bộ lọc cũng KHÔNG được chạy script trong trình duyệt admin.
  res.json({ item: { ...r.rows[0], body: cleanHtml(r.rows[0].body) } });
});
app.post('/api/posts', requireAuth, requirePerm('posts', 'create'), async (req, res) => {
  try {
    const cp = cleanPostInput(normalizePostLinks(req.body || {}));
    if (cp.bad.length) return res.status(400).json({ error: 'URL が不正です（http(s):// または / から始まる形式のみ）: ' + cp.bad.join('、') });
    const b = cp.b;
    const title = String(b.title || '').trim();
    if (!title) return res.status(400).json({ error: 'タイトルは必須です' });
    let slug = slugify(b.slug) || ('post-' + Date.now());
    const ex = await pool.query('SELECT 1 FROM posts WHERE slug=$1', [slug]);
    if (ex.rows[0]) return res.status(400).json({ error: 'このスラッグ（URL）は すでに 使われています: ' + slug });
    const status = b.status === 'published' ? 'published' : (b.status === 'scheduled' ? 'scheduled' : 'draft');
    if (status !== 'draft') { const pp = publishProblems(b); if (pp.length) return res.status(400).json({ error: pp.join(' / '), gate: true }); }
    const broken = await findBrokenPostLinks(pool, b, { selfSlug: slug, selfPublished: status === 'published' });
    if (broken.length) return res.status(400).json({ error: '内部リンクに無効なリンクがあります（admin.biglight.jp・localhost・存在しない記事など）', links: broken.slice(0, 3) });
    const pub = (status === 'published' || status === 'scheduled') ? (b.published_at ? jstDate(b.published_at) : new Date()) : (b.published_at ? jstDate(b.published_at) : null);
    const ps = await postSite(b, null);
    if (ps.error) return res.status(400).json({ error: ps.error });
    b.category = ps.category;
    const vals = postVals(b, null, slug, status, pub);
    const r = await pool.query(
      `INSERT INTO posts(${PCOLS.join(',')},site,updated_at) VALUES(${PCOLS.map((_, i) => '$' + (i + 1)).join(',')},$${PCOLS.length + 1},now()) RETURNING *`, [...vals, ps.site]);
    await pool.query('DELETE FROM post_redirects WHERE site=$1 AND old_slug=$2', [ps.site, slug]);
    audit(req, 'create', 'post', r.rows[0].id, '記事を作成: ' + r.rows[0].title, { slug: r.rows[0].slug, status: r.rows[0].status, site: ps.site });
    res.json({ item: r.rows[0] });
    if (ps.site === 'corp') corpRegen('お知らせ 作成 id ' + r.rows[0].id).catch(() => {});
    if (ps.site === 'tokutei' && r.rows[0].status === 'published') tkRebuild.schedule('記事作成 id ' + r.rows[0].id);
  } catch (e) { serverErr(res, e, 'POST /api/posts'); }
});
app.put('/api/posts/:id', requireAuth, requirePerm('posts', 'edit'), async (req, res) => {
  try {
    const cp = cleanPostInput(normalizePostLinks(req.body || {}));
    if (cp.bad.length) return res.status(400).json({ error: 'URL が不正です（http(s):// または / から始まる形式のみ）: ' + cp.bad.join('、') });
    const b = cp.b;
    const cur = await pool.query('SELECT * FROM posts WHERE id=$1', [req.params.id]);
    if (!cur.rows[0]) return res.status(404).json({ error: 'not found' });
    const old = cur.rows[0];
    const ps = await postSite(b, old);
    if (ps.error) return res.status(400).json({ error: ps.error });
    if (b.category != null || ps.site !== old.site) b.category = ps.category;
    const title = String(b.title != null ? b.title : old.title).trim();
    let slug = b.slug != null ? (slugify(b.slug) || old.slug) : old.slug;
    if (slug !== old.slug) {
      const ex = await pool.query('SELECT 1 FROM posts WHERE slug=$1 AND id<>$2', [slug, req.params.id]);
      if (ex.rows[0]) return res.status(400).json({ error: 'このスラッグ（URL）は すでに 使われています: ' + slug });
    }
    const status = b.status != null ? (b.status === 'published' ? 'published' : (b.status === 'scheduled' ? 'scheduled' : 'draft')) : old.status;
    const broken = await findBrokenPostLinks(pool, b, { selfSlug: slug, selfPublished: status === 'published' });
    if (broken.length) return res.status(400).json({ error: '内部リンクに無効なリンクがあります（admin.biglight.jp・localhost・存在しない記事など）', links: broken.slice(0, 3) });
    let pub = old.published_at;
    if ((status === 'published' || status === 'scheduled') && !old.published_at) pub = b.published_at ? jstDate(b.published_at) : new Date();
    if ((status === 'published' || status === 'scheduled') && b.published_at) pub = jstDate(b.published_at);
    if (status === 'draft') pub = null;
    const vals = postVals(b, old, slug, status, pub);
    const nv = Object.fromEntries(PCOLS.map((c, i) => [c, vals[i]]));
    if (status !== 'draft' && old.status === 'draft') { const pp = publishProblems(nv); if (pp.length) return res.status(400).json({ error: pp.join(' / '), gate: true }); }
    /* 更新日（サイトの「更新」・dateModified・sitemap の lastmod）は 中身が 変わった ときだけ 進める。
       「更新日時」欄を 手で 変えた ときは その 日時。保存を 押した だけ では 変えない（2026-12-24 に 25 本 すべてが 同じ 更新日に なった）。 */
    const sameTxt = k => String(nv[k] || '') === String(old[k] || '');
    const contentChanged = !(sameTxt('title') && sameTxt('body') && sameTxt('excerpt') && sameTxt('meta_description') && faqKey(nv.faq) === faqKey(old.faq));
    const askedUpd = b.updated_at ? jstDate(b.updated_at) : null;
    const updAt = askedUpd && !isNaN(askedUpd) && Math.abs(askedUpd - new Date(old.updated_at)) >= 60000 ? askedUpd : (contentChanged ? new Date() : old.updated_at);
    const r = await pool.query(
      `UPDATE posts SET ${PCOLS.map((c, i) => c + '=$' + (i + 1)).join(',')},site=$${PCOLS.length + 2},updated_at=$${PCOLS.length + 3} WHERE id=$${PCOLS.length + 1} RETURNING *`,
      [...vals, req.params.id, ps.site, updAt]);
    // 公開中の URL が 変わった → 古い URL を 残す（公開サイトが 301）。いまの URL に 向いた 古い 行は 消す（輪に ならない ように）
    if (old.status === 'published' && (old.slug !== slug || old.site !== ps.site))
      await pool.query('INSERT INTO post_redirects(site,old_slug,post_id) VALUES($1,$2,$3) ON CONFLICT(site,old_slug) DO UPDATE SET post_id=$3, created_at=now()', [old.site, old.slug, old.id]);
    await pool.query('DELETE FROM post_redirects WHERE site=$1 AND old_slug=$2', [ps.site, slug]);
    const d = diffOf(old, r.rows[0], ['title', 'slug', 'category', 'status', 'published_at', 'author', 'tags', 'seo_title', 'meta_description', 'focus_keyword', 'cover_image', 'canonical_url', 'robots_index', 'robots_follow', 'pinned', 'featured', 'site', 'cover_alt']);
    if (old.body !== r.rows[0].body) d.body = { changed: true };
    if (Object.keys(d).length) audit(req, 'update', 'post', old.id, '記事を編集: ' + r.rows[0].title, d);
    res.json({ item: r.rows[0] });
    if (old.site === 'corp' || ps.site === 'corp') {
      if (old.site === 'corp' && (old.slug !== slug || ps.site !== 'corp')) news.removeSlug(old.slug);
      if (ps.site === 'corp' && r.rows[0].status !== 'published') news.removeSlug(slug);
      corpRegen('お知らせ 編集 id ' + old.id).catch(() => {});
    }
    if ((old.site === 'tokutei' && old.status === 'published') || (ps.site === 'tokutei' && r.rows[0].status === 'published')) tkRebuild.schedule('記事編集 id ' + old.id);
  } catch (e) { serverErr(res, e, 'PUT /api/posts'); }
});
app.delete('/api/posts/:id', requireAuth, requirePerm('posts', 'del'), async (req, res) => {
  const c = await pool.query('SELECT slug,title,status,site FROM posts WHERE id=$1', [req.params.id]);
  if (!c.rows[0]) return res.status(404).json({ error: 'not found' });
  await pool.query('DELETE FROM posts WHERE id=$1', [req.params.id]);
  await pool.query('DELETE FROM post_redirects WHERE post_id=$1', [req.params.id]).catch(() => {});
  if (c.rows[0]) audit(req, 'delete', 'post', req.params.id, '記事を削除: ' + c.rows[0].title, c.rows[0]);
  res.json({ ok: true });
  if (c.rows[0].site === 'corp') { news.removeSlug(c.rows[0].slug); corpRegen('お知らせ 削除 id ' + req.params.id).catch(() => {}); }
  if (c.rows[0].site === 'tokutei' && c.rows[0].status === 'published') tkRebuild.schedule('記事削除 id ' + req.params.id);
});
// 2026-12-24: 特定技能ノート を いま 再生成（GitHub Actions deploy-tokutei.yml を 起動。2〜3 分で 反映）
app.get('/api/tokutei/rebuild', requireAuth, requirePerm('posts', 'edit'), async (_req, res) => {
  try { res.json({ configured: tkRebuild.configured(), last: tkRebuild.last(), run: await tkRebuild.latestRun().catch(() => null) }); }
  catch (e) { serverErr(res, e); }
});
app.post('/api/tokutei/rebuild', requireAuth, requirePerm('posts', 'edit'), async (req, res) => {
  try {
    if (!tkRebuild.configured()) return res.status(503).json({ error: '再生成の 鍵（TOKUTEI_DISPATCH_TOKEN）が サーバーに 未設定です。約10分ごとの 自動更新を お待ちください。' });
    const d = await tkRebuild.dispatch('手動: ' + ((req.session.user && req.session.user.email) || 'api'));
    audit(req, 'regenerate', 'post', null, '特定技能ノート を 再生成（GitHub Actions 起動）');
    res.json({ ok: true, at: d.at });
  } catch (e) { if (/^github_/.test(e.code || '')) return res.status(502).json({ error: '再生成の 起動に 失敗: ' + e.message }); serverErr(res, e); }
});
app.post('/api/news/regenerate', requireAuth, requirePerm('posts', 'edit'), async (req, res) => {
  try {
    const n = await news.regenerate(pool);
    // 2027-01-01: 一覧・トップに 出すには 公開サイトの 組み立て（GitHub Actions）も 要る。鍵が あれば いま 起動（2〜3 分で 反映）
    let site = 'not_configured';
    if (tkRebuild.corp.configured()) { try { await tkRebuild.corp.dispatch('手動: ' + ((req.session.user && req.session.user.email) || 'api')); site = 'started'; } catch (e) { console.error('corp rebuild:', e.message); site = 'failed'; } }
    audit(req, 'regenerate', 'post', null, '公開サイトを再生成（' + n + '記事）');
    res.json({ ok: true, count: n, site });
  }
  catch (e) { serverErr(res, e); }
});

// ----- アップロード画像 -----
app.post('/api/upload', requireAuth, requirePerm('posts', 'edit'), (req, res) => {
  upload.single('file')(req, res, err => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'ファイルが選択されていません' });
    res.json({ url: SITE_ORIGIN + '/assets/uploads/' + req.file.filename });
  });
});

// ----- カテゴリ -----
/* 特定技能ノート のカテゴリは サイト側（tokutei/build.cjs の CATS）と 同じ 5 つで 固定（管理画面で 増やさない） */
const TOKUTEI_CATS = [['tokutei', '特定技能'], ['ikusei', '育成就労'], ['seido', '制度改正'], ['teichaku', '定着・労務'], ['bunya', '分野別']].map(([slug, name], i) => ({ id: 'tk-' + slug, slug, name, sort: i + 1, fixed: true }));
const TOKUTEI_CAT_IDS = TOKUTEI_CATS.map(c => c.slug);
/* 2026-12-12 CEO «nâng cấp đi»: bài HR Magazine (đang ghi là bài của biglight.jp) → site='tokutei', MỘT LẦN (app_meta 'posts_magazine_moved').
   Chuyên mục mới = mục đầu khớp tiêu đề + tag, cùng luật với tokutei/build.cjs (CATS) để bài vẫn nằm đúng danh mục như trước.
   Không đổi slug, ngày đăng, ngày sửa, nội dung. Trang cũ ở web gốc /news/<bài>/ bị gỡ (biglight.jp đã 301 sang tokutei). */
const MAG_CAT_RULES = [['seido', /改正|必須に|停止|新設|運用要領|手数料|閣議|上限|見込数/], ['ikusei', /育成就労|技能実習/], ['teichaku', /定着|離職|届出|面接|賃金|雇用管理|辞める/], ['bunya', /建設|製造|外食|介護|物流|運送|溶接|宿泊|農業/]];
async function moveMagazineOnce() {
  try {
    if ((await pool.query("SELECT 1 FROM app_meta WHERE key='posts_magazine_moved'")).rows[0]) return;
    const r = await pool.query("SELECT p.id,p.slug,p.title,p.tags,p.category FROM posts p WHERE p.site='corp' AND (p.category='magazine' OR p.category IN (SELECT slug FROM categories WHERE name ~* 'HR\\s*Magazine'))");
    for (const p of r.rows) {
      const text = p.title + ' ' + String(p.tags || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 8).join(' ');
      const cat = (MAG_CAT_RULES.find(([, re]) => re.test(text)) || ['tokutei'])[0];
      await pool.query("UPDATE posts SET site='tokutei', category=$2 WHERE id=$1", [p.id, cat]);
      news.removeSlug(p.slug);
    }
    await pool.query("INSERT INTO app_meta(key,val) VALUES('posts_magazine_moved',$1) ON CONFLICT(key) DO NOTHING", [JSON.stringify({ at: new Date().toISOString(), n: r.rows.length, slugs: r.rows.map(x => x.slug) })]);
    if (r.rows.length) { console.log('HR Magazine → 特定技能ノート: ' + r.rows.length + ' bài'); await news.regenerate(pool).catch(e => console.error('regenerate:', e.message)); }
  } catch (e) { console.error('moveMagazineOnce:', e.message); }
}
/* HR Magazine = bài của 特定技能ノート (CEO 2026-12-12: biglight.jp chỉ còn お知らせ). Dòng 'magazine' vẫn ở bảng categories
   (bài cũ, công cụ cũ còn gửi) nhưng không còn là chuyên mục chọn được của biglight.jp. */
const isMagazineCat = async (slug) => {
  if (!slug) return false;
  if (slug === 'magazine') return true;
  try { const r = await pool.query('SELECT name FROM categories WHERE slug=$1', [slug]); return !!(r.rows[0] && /HR\s*Magazine/i.test(r.rows[0].name)); } catch (e) { return false; }
};
/* Nơi đăng + chuyên mục của một bài.
   - b.site ghi rõ ('tokutei' | 'corp') → theo đó. Không ghi: bài đang sửa giữ nguyên; bài mới → お知らせ/プレス (news, press) = biglight.jp, còn lại = 特定技能ノート.
   - 特定技能ノート: chuyên mục là 1 trong 5 mục cố định (khác → 'tokutei').
   - biglight.jp: không nhận HR Magazine. */
async function postSite(b, old) {
  const want = b.site != null ? String(b.site) : null;
  if (want != null && !POST_SITES.includes(want)) return { error: '掲載先が正しくありません（tokutei / corp）' };
  let cat = b.category != null ? String(b.category) : (old ? old.category : '');
  const site = want || (old ? old.site : (['news', 'press'].includes(cat) ? 'corp' : 'tokutei'));
  if (site === 'tokutei') { if (!TOKUTEI_CAT_IDS.includes(cat)) cat = 'tokutei'; }
  else {
    if (TOKUTEI_CAT_IDS.includes(cat) && !(await pool.query('SELECT 1 FROM categories WHERE slug=$1', [cat])).rows[0]) cat = 'news';
    if (await isMagazineCat(cat)) return { error: 'HR Magazine の記事は 特定技能ノート に掲載します（掲載先を 特定技能ノート に してください）' };
    if (!cat) cat = 'news';
  }
  return { site, category: cat };
}
app.get('/api/categories', requireAuth, async (req, res) => {
  if (String(req.query.site || '') === 'tokutei') return res.json({ items: TOKUTEI_CATS });
  const r = await pool.query('SELECT * FROM categories ORDER BY sort, id');
  res.json({ items: String(req.query.site || '') === 'corp' ? r.rows.filter(c => c.slug !== 'magazine' && !/HR\s*Magazine/i.test(c.name)) : r.rows });
});
app.post('/api/categories', requireAuth, requirePerm('posts', 'edit'), async (req, res) => {
  try {
    const name = String((req.body || {}).name || '').trim();
    if (!name) return res.status(400).json({ error: 'カテゴリ名は必須です' });
    let slug = slugify((req.body || {}).slug || name) || ('cat-' + Date.now().toString(36));
    const ex = await pool.query('SELECT 1 FROM categories WHERE slug=$1', [slug]);
    if (ex.rows[0]) slug = slug + '-' + Date.now().toString(36);
    const r = await pool.query('INSERT INTO categories(slug,name,sort) VALUES($1,$2,$3) RETURNING *', [slug, name, parseInt((req.body || {}).sort, 10) || 99]);
    audit(req, 'create', 'category', r.rows[0].id, 'カテゴリを追加: ' + name, { slug });
    res.json({ item: r.rows[0] });
  } catch (e) { serverErr(res, e); }
});
app.delete('/api/categories/:id', requireAuth, requirePerm('posts', 'del'), async (req, res) => {
  const r = await pool.query('DELETE FROM categories WHERE id=$1 RETURNING slug,name', [req.params.id]);
  if (r.rows[0]) audit(req, 'delete', 'category', req.params.id, 'カテゴリを削除: ' + r.rows[0].name, r.rows[0]);
  res.json({ ok: true });
});

// ================= 監査ログ =================
// 画面側の操作（CSV出力など、サーバーを通らないもの）を記録
const CLIENT_EVENTS = { export: true };
const EXPORT_LABEL = { inquiry: '問い合わせ', download: '資料請求', posts: '記事', audit: '監査ログ' };
app.post('/api/audit/event', requireAuth, async (req, res) => {
  const b = req.body || {};
  if (!CLIENT_EVENTS[b.action]) return res.status(400).json({ error: 'bad action' });
  const entity = String(b.entity || '').replace(/[^a-z_]/g, '').slice(0, 30) || 'other';
  const count = toInt(b.count) || 0;
  await audit(req, b.action, entity, null, `CSV出力: ${EXPORT_LABEL[entity] || entity}（${count}件）`, { count, file: String(b.file || '').slice(0, 100) });
  res.json({ ok: true });
});
app.get('/api/audit', requireAuth, requireAdmin, async (req, res) => {
  try {
    const q = req.query, where = [], args = [];
    const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
    if (q.entity) add('entity = ?', String(q.entity));
    if (q.action) add('action = ?', String(q.action));
    if (q.actor) add('actor_email = ?', String(q.actor).toLowerCase());
    if (q.from) add("created_at >= (?::date AT TIME ZONE 'Asia/Tokyo')", String(q.from));
    if (q.to) add("created_at < ((?::date + 1) AT TIME ZONE 'Asia/Tokyo')", String(q.to));
    if (q.q) {
      args.push('%' + String(q.q) + '%', String(q.q));
      const like = '$' + (args.length - 1), exact = '$' + args.length;
      where.push(`(summary ILIKE ${like} OR actor_email ILIKE ${like} OR actor_name ILIKE ${like} OR detail::text ILIKE ${like} OR entity_id = ${exact})`);
    }
    const limit = Math.min(toInt(q.limit) || 200, 1000), offset = Math.max(toInt(q.offset) || 0, 0);
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = (await pool.query(`SELECT count(*)::int n FROM audit_logs ${w}`, args)).rows[0].n;
    const items = (await pool.query(`SELECT * FROM audit_logs ${w} ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`, args)).rows;
    const actors = (await pool.query('SELECT actor_email, max(actor_name) AS actor_name FROM audit_logs WHERE actor_email IS NOT NULL GROUP BY actor_email ORDER BY actor_email')).rows;
    res.json({ total, items, actors });
  } catch (e) { serverErr(res, e, 'GET /api/audit'); }
});

// ================= 特定技能ノート（tokutei.biglight.jp）: 受入れ実績・公開 API =================
require('./tokutei')(app, { pool, requireAuth, requirePerm, audit, publicBody: news.publicBody });

// ================= API・MCP連携 =================
const ADMIN_ORIGIN = process.env.ADMIN_ORIGIN || 'https://admin.biglight.jp';
mountMcp(app, { pool, sessionUser, audit, clientIp, requireAuth, requireAdmin, SITE_ORIGIN, ADMIN_ORIGIN,
  isAdminUser: u => !!u && (u.role === 'admin' || ADMIN_EMAILS.includes(u.email)), canUser: (u, a, x) => { if (!u) return false; if (u.role === 'admin' || ADMIN_EMAILS.includes(u.email)) return true; const rp = ROLE_PERMS[u.role]; return !!(rp && rp[a] && rp[a][x]); } });

// ================= admin UI (tĩnh) =================
/* 2026-10-06 (audit #7): CSP cho trang quản trị. Trang dùng script/onclick nội tuyến nên còn 'unsafe-inline',
   nhưng chặn được: tải script từ tên miền lạ, gửi dữ liệu (fetch) ra ngoài, nhúng trang vào iframe, <base>/<object>.
   Quill nay tự lưu ở /vendor (trước tải từ cdn.quilljs.com — tên miền đó đã chuyển hướng 301). */
const ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://accounts.google.com/gsi/",
  "frame-src https://accounts.google.com/gsi/ https://www.youtube.com https://www.youtube-nocookie.com",
  "font-src 'self' data:",
  "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');
function adminHtmlHeaders(res) {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.setHeader('Content-Security-Policy', ADMIN_CSP);
  res.setHeader('Referrer-Policy', 'same-origin');
}
// SPA: đường dẫn màn hình (/inquiries/12 …) trả index.html; JS phía client tự mở đúng trang
const INDEX_HTML = path.join(__dirname, 'public', 'index.html');
function sendIndex(req, res) { adminHtmlHeaders(res); res.sendFile(INDEX_HTML); }
app.get(/^\/(inquiries|downloads|materials|posts|mail|users|audit|integrations|jisseki)(\/[A-Za-z0-9_-]+)?\/?$/, sendIndex);
app.get(['/', '/index.html'], sendIndex);
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, p) => { if (p.endsWith('.html')) adminHtmlHeaders(res); }
}));

// Bộ xử lý lỗi cuối cùng (handler async ném lỗi → next(err) ở lớp bọc đầu file).
app.use((err, req, res, _next) => {
  if (err && (err.type === 'entity.parse.failed' || err.status === 400)) return res.status(400).json({ error: 'リクエストが不正です' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'データが大きすぎます' });
  serverErr(res, err, req.method + ' ' + req.path);
});
process.on('unhandledRejection', e => console.error('unhandledRejection:', e && e.message));

const PORT = process.env.PORT || 3000;
async function publishDue() {
  try {
    const r = await pool.query("UPDATE posts SET status='published' WHERE status='scheduled' AND published_at<=now() RETURNING id");
    if (r.rowCount) { console.log('auto-published ' + r.rowCount + ' scheduled post(s)'); corpRegen('予約投稿の 自動公開').catch(() => {}); tkRebuild.schedule('予約投稿の 自動公開', 5000); }
  } catch (e) { console.error('publishDue:', e.message); }
}
init()
  .then(async () => {
    await loadPerms();
    await moveMagazineOnce();
    await migrateMaterialNames().catch(e => console.error('migrateMaterialNames:', e.message));
    app.listen(PORT, () => console.log('BIGLIGHT admin listening on ' + PORT));
    publishDue();
    setInterval(publishDue, 5 * 60 * 1000);   // 予約投稿の自動公開（5分毎）
    news.regenerate(pool).then(n => console.log('news regenerated: ' + n)).catch(e => console.error('news regen:', e.message));
  })
  .catch(e => { console.error('init failed:', e); process.exit(1); });
