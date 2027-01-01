-- Database: biglight_web (PostgreSQL thuần, bảng quan hệ)

-- 問い合わせ (form liên hệ)
CREATE TABLE IF NOT EXISTS inquiries (
  id          BIGSERIAL PRIMARY KEY,
  company     TEXT,
  name        TEXT,
  email       TEXT,
  tel         TEXT,
  message     TEXT,
  status      TEXT NOT NULL DEFAULT 'new',   -- new | replied | done
  ip          TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_inq_created ON inquiries(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inq_status  ON inquiries(status);

-- 資料請求 (người tải tài liệu PDF)
CREATE TABLE IF NOT EXISTS downloads (
  id          BIGSERIAL PRIMARY KEY,
  company     TEXT,
  name        TEXT,
  email       TEXT,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_dl_created ON downloads(created_at DESC);
ALTER TABLE downloads ADD COLUMN IF NOT EXISTS interest TEXT;
ALTER TABLE downloads ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE downloads ADD COLUMN IF NOT EXISTS sent_at   TIMESTAMPTZ;   -- lần gần nhất gửi tài liệu qua mail
ALTER TABLE downloads ADD COLUMN IF NOT EXISTS sent_note TEXT;          -- tài liệu đã gửi (tên, phân cách bằng , )

-- 資料 (tài liệu đính kèm gửi cho khách 資料請求)
CREATE TABLE IF NOT EXISTS materials (
  id          BIGSERIAL PRIMARY KEY,
  category    TEXT,                          -- tên phân loại tài liệu
  name        TEXT NOT NULL,                 -- tên hiển thị tài liệu
  filename    TEXT,                          -- tên file thật trên đĩa (mat-<id>.<ext>)
  file_url    TEXT,                          -- link công khai biglight.jp/assets/materials/...
  link_url    TEXT,                          -- link ngoài (Google Drive, v.v.)
  size        BIGINT,                        -- dung lượng file (byte)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mat_created ON materials(created_at DESC);

-- ============ 営業メール管理 (Sales Email Center) ============
-- テンプレート
CREATE TABLE IF NOT EXISTS mail_templates (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  category     TEXT DEFAULT 'その他',
  subject      TEXT,
  body         TEXT,
  signature_id BIGINT,
  attach_ids   TEXT,                          -- JSON mảng id materials
  favorite     BOOLEAN NOT NULL DEFAULT false,
  created_by   TEXT,
  last_used    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 署名
CREATE TABLE IF NOT EXISTS mail_signatures (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  body       TEXT,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 送信履歴
CREATE TABLE IF NOT EXISTS mail_logs (
  id             BIGSERIAL PRIMARY KEY,
  sender         TEXT,
  to_email       TEXT,
  to_name        TEXT,
  recipient_kind TEXT,                         -- download | inquiry | manual
  recipient_id   BIGINT,
  subject        TEXT,
  template_id    BIGINT,
  template_name  TEXT,
  status         TEXT DEFAULT '送信',
  att            TEXT,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mlog_created ON mail_logs(created_at DESC);
-- 下書き
CREATE TABLE IF NOT EXISTS mail_drafts (
  id            BIGSERIAL PRIMARY KEY,
  recipient_key TEXT,                          -- "kind:id"
  subject       TEXT,
  body          TEXT,
  template_id   BIGINT,
  attach_ids    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- meta (danh mục template / danh mục tài liệu…)
CREATE TABLE IF NOT EXISTS mail_meta (
  key TEXT PRIMARY KEY,
  val JSONB
);
INSERT INTO mail_meta(key,val) VALUES
  ('tpl_cats','["新規営業","お礼メール","アポイント依頼","資料送付","見積送付","契約後フォロー","定期フォロー","その他"]'::jsonb),
  ('file_cats','["会社案内","候補者名簿","履歴書","営業資料","提案書","その他"]'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- 一括送信のまとまり (同じ batch_id = 1回の一括送信)
ALTER TABLE mail_logs ADD COLUMN IF NOT EXISTS sender_email TEXT;
ALTER TABLE mail_logs ADD COLUMN IF NOT EXISTS batch_id     TEXT;
CREATE INDEX IF NOT EXISTS idx_mlog_recip ON mail_logs(recipient_kind, recipient_id);
-- 2026-12-10: 送った 本文も 残す（送信履歴で 読み返せる）＋ 相手の メールアドレスで 引く
ALTER TABLE mail_logs ADD COLUMN IF NOT EXISTS body TEXT;
CREATE INDEX IF NOT EXISTS idx_mlog_to ON mail_logs(lower(btrim(to_email)));

-- ============ 監査ログ (誰が・いつ・何をしたか) ============
CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  actor_email TEXT,
  actor_name  TEXT,
  action      TEXT NOT NULL,                 -- login | create | update | delete | send | ...
  entity      TEXT NOT NULL,                 -- inquiry | download | post | template | material | ...
  entity_id   TEXT,
  summary     TEXT,
  detail      JSONB,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_entity  ON audit_logs(entity, entity_id);

-- ============ ユーザー管理 (profiles) + 権限 ============
CREATE TABLE IF NOT EXISTS profiles (
  email        TEXT PRIMARY KEY,
  name         TEXT,
  picture      TEXT,
  role         TEXT NOT NULL DEFAULT 'viewer',   -- admin | manager | staff | viewer
  status       TEXT NOT NULL DEFAULT 'pending',  -- pending | active | disabled
  mail_enabled BOOLEAN NOT NULL DEFAULT false,
  gas_url      TEXT,
  last_login   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- cấu hình chung (ma trận quyền theo role…)
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  val JSONB
);
-- ロール別 権限: {app:{create,edit,del}}. viewer=全false, admin=常に全true(コード側)
INSERT INTO app_meta(key,val) VALUES
  ('role_perms','{
    "manager":{"inquiries":{"create":true,"edit":true,"del":true},"downloads":{"create":true,"edit":true,"del":true},"posts":{"create":true,"edit":true,"del":true},"salesmail":{"create":true,"edit":true,"del":true}},
    "staff":{"inquiries":{"create":false,"edit":true,"del":false},"downloads":{"create":false,"edit":true,"del":false},"posts":{"create":true,"edit":true,"del":false},"salesmail":{"create":true,"edit":true,"del":true}},
    "viewer":{"inquiries":{"create":false,"edit":false,"del":false},"downloads":{"create":false,"edit":false,"del":false},"posts":{"create":false,"edit":false,"del":false},"salesmail":{"create":false,"edit":false,"del":false}}
  }'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ============ API・MCP連携 (khoá API cho AI) ============
CREATE TABLE IF NOT EXISTS api_keys (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,                 -- 12 ký tự đầu để nhận diện
  key_hash     TEXT NOT NULL UNIQUE,          -- sha256(khoá); khoá thật không lưu
  scopes       JSONB NOT NULL DEFAULT '["read"]',  -- read | write | publish | mail
  created_by   TEXT NOT NULL,                 -- email người tạo → AI hành động với quyền + GAS của người này
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  use_count    BIGINT NOT NULL DEFAULT 0,
  revoked_at   TIMESTAMPTZ
);

-- お知らせ・HR Magazine (bài viết)
CREATE TABLE IF NOT EXISTS posts (
  id               BIGSERIAL PRIMARY KEY,
  slug             TEXT UNIQUE NOT NULL,
  title            TEXT NOT NULL,
  category         TEXT NOT NULL DEFAULT 'news',   -- news | magazine | press
  excerpt          TEXT,
  body             TEXT,
  cover_image      TEXT,
  meta_description TEXT,
  status           TEXT NOT NULL DEFAULT 'draft',  -- draft | published
  published_at     TIMESTAMPTZ,
  author           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_posts_pub ON posts(status, published_at DESC);

-- News CMS 拡張 (tags / focus keyword / views)
ALTER TABLE posts ADD COLUMN IF NOT EXISTS tags          TEXT;   -- カンマ区切り
ALTER TABLE posts ADD COLUMN IF NOT EXISTS focus_keyword TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS views         BIGINT NOT NULL DEFAULT 0;
ALTER TABLE posts ALTER COLUMN author SET DEFAULT 'BIGLIGHT編集部';

-- SEO標準エディタ 拡張フィールド
ALTER TABLE posts ADD COLUMN IF NOT EXISTS seo_title        TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS subcategory      TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS sub_keyword      TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS related_keywords TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS canonical_url    TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS robots_index     BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS robots_follow    BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS cover_alt        TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS cover_caption    TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS cover_title      TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS lazy_load        BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS og_title         TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS og_description   TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS og_image         TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS faq              JSONB;   -- [{q,a}]
ALTER TABLE posts ADD COLUMN IF NOT EXISTS cta_blocks       JSONB;   -- [{type,label,url}]
ALTER TABLE posts ADD COLUMN IF NOT EXISTS jsonld_types     JSONB;   -- {article,faq,breadcrumb,organization,video,howto}
ALTER TABLE posts ADD COLUMN IF NOT EXISTS related_articles TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS related_category TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS download_pdf     TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS consult_block    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS pinned           BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS featured         BOOLEAN NOT NULL DEFAULT false;

-- カテゴリ (管理画面から追加可能)
CREATE TABLE IF NOT EXISTS categories (
  id         BIGSERIAL PRIMARY KEY,
  slug       TEXT UNIQUE NOT NULL,
  name       TEXT NOT NULL,
  sort       INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO categories(slug,name,sort) VALUES
  ('news','お知らせ',1),
  ('magazine','HR Magazine',2),
  ('seido','制度・法改正情報',3)
ON CONFLICT (slug) DO NOTHING;

-- 2026-10-06 (audit): GAS v4 — khoá bí mật riêng từng người. GAS kiểm khoá này; lộ URL thôi thì không gửi được mail.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS gas_secret TEXT;
-- 2026-10-06 (audit): nháp mail thuộc về người tạo (trước đây ai cũng đọc/ghi đè nháp của người khác theo id).
ALTER TABLE mail_drafts ADD COLUMN IF NOT EXISTS owner_email TEXT;

-- ============ 2026-10-08 chống bot + lọc 営業 (form công khai) ============
-- spam: NULL = bình thường | 'sales' = thư chào hàng (営業) | 'bot' = máy gửi. Không xoá — chỉ đưa sang tab 「営業・迷惑」.
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS kind        TEXT;   -- お問い合わせ種別 (người gửi tự chọn)
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS spam        TEXT;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS spam_reason TEXT;
ALTER TABLE downloads ADD COLUMN IF NOT EXISTS spam        TEXT;
ALTER TABLE downloads ADD COLUMN IF NOT EXISTS spam_reason TEXT;

-- 2026-12-12 特定技能ノート（tokutei.biglight.jp/admin）: 同じ 管理画面で 2 つのサイトの 記事を 書く。
--   corp = biglight.jp/news/（今までの 記事・既定）, tokutei = tokutei.biglight.jp/articles/（biglight.jp には 出さない）
ALTER TABLE posts ADD COLUMN IF NOT EXISTS site TEXT NOT NULL DEFAULT 'corp';
CREATE INDEX IF NOT EXISTS idx_posts_site ON posts(site, status, published_at DESC);

-- 2026-12-24: 問い合わせが どの ページ・記事・外部サイトから 来たか（個人情報なし: パスと ホスト名だけ）
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS src_page TEXT;   -- フォームの あった ページ（例 biglight.jp/contact/）
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS src_from TEXT;   -- 直前に 読んでいた ページ・記事（例 tokutei.biglight.jp/articles/xxx/）
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS src_ref  TEXT;   -- 外から 来たときの サイト（例 google.com・chatgpt.com）
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS src_utm  TEXT;   -- utm_source（SNS 投稿など）

-- 2027-01-01: 公開中の 記事の URL（スラッグ・掲載先）を 変えた とき、古い URL を 残す → 公開サイトが 301 を 出す
CREATE TABLE IF NOT EXISTS post_redirects (
  site       TEXT NOT NULL,
  old_slug   TEXT NOT NULL,
  post_id    BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (site, old_slug)
);
