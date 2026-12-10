'use strict';
/* ============================================================================
   2026-12-10 標準テンプレート（お問い合わせへの 返信）
   - 企業からの お問い合わせ → 面談の 日程調整 まで
   - 求職者からの お問い合わせ → BIGLIGHT JOB の 登録・アプリへ
   起動時に 1 回だけ 入れる（mail_meta.tpl_seeded に 入れた key を 記録）。
   画面で 直した・消した テンプレートは 上書きも 復活も しない。
   新しい テンプレートを 足すときは 新しい key で 追加する（既存 key の 本文を 変えても 反映されない）。
   変数: {{company_name}} {{contact_name}} {{sales_name}} {{today}} {{phone}} {{email}}
   「●」は 送る人が 書きかえる 場所（残したまま 送ろうとすると 画面が 止める）。
   ============================================================================ */
const CAT_CO = 'お問い合わせ返信（企業）';
const CAT_SCHED = '日程調整';
const CAT_JOB = '求職者（BIGLIGHT JOB）';
const SEED_CATS = [CAT_CO, CAT_SCHED, CAT_JOB];
const SEED_AUTHOR = 'BIGLIGHT（標準）';

const REG = 'https://job.biglight.jp/register';
const APP = 'https://job.biglight.jp/app';
const JOBS = 'https://job.biglight.jp/jobs';

const SIG = `{{sales_name}}
BIGLIGHT株式会社（登録支援機関 21登-006596）
TEL 052-908-7944
https://biglight.jp`;
const HEAD = `{{company_name}}
{{contact_name}} 様`;
const SIG_JA = `{{sales_name}}
BIGLIGHT JOB（BIGLIGHT株式会社）
https://job.biglight.jp`;
const SIG_VI = SIG_JA, SIG_EN = SIG_JA, SIG_ID = SIG_JA;
const SLOTS = `① ●月●日（●）●●:●●〜
② ●月●日（●）●●:●●〜
③ ●月●日（●）●●:●●〜`;

const T = [];
const add = (key, category, name, subject, body) => T.push({ key, category, name, subject, body });

/* ---------------- 企業からの お問い合わせ ---------------- */
add('co-01', CAT_CO, '企業｜外国人材の採用について（初回返信・面談のご提案）',
  '【BIGLIGHT】お問い合わせありがとうございます（外国人材の採用について）',
  `${HEAD}

このたびはお問い合わせいただき、誠にありがとうございます。
BIGLIGHT株式会社の{{sales_name}}でございます。

外国人材の採用につきまして、貴社のご状況に合わせてご案内できればと存じます。
つきましては、30分ほどお打ち合わせ（オンラインまたはご訪問）のお時間をいただけますでしょうか。

【候補日時】
${SLOTS}

上記のご都合が合わない場合は、ご希望の日時を2〜3つお知らせください。

また、差し支えなければ下記を事前にお知らせいただけますと、当日のご案内がスムーズです。
・募集職種と人数
・勤務地
・ご希望の採用時期
・外国人材の受け入れのご経験（あり／なし）

何卒よろしくお願い申し上げます。

${SIG}`);

add('co-02', CAT_CO, '企業｜登録支援機関の委託・切替について（初回返信）',
  '【BIGLIGHT】お問い合わせありがとうございます（特定技能の支援委託について）',
  `${HEAD}

このたびはお問い合わせいただき、誠にありがとうございます。
BIGLIGHT株式会社の{{sales_name}}でございます。

特定技能外国人の支援委託（登録支援機関）につきまして、現在のご状況を伺ったうえで、
支援の内容と進め方をご説明いたします。

30分ほどお打ち合わせ（オンラインまたはご訪問）のお時間をいただけますでしょうか。

【候補日時】
${SLOTS}

上記のご都合が合わない場合は、ご希望の日時を2〜3つお知らせください。

差し支えなければ、下記もお知らせください。
・現在 在籍している特定技能の方の人数と分野
・現在の支援体制（自社支援／他の登録支援機関に委託中）
・切替・開始のご希望時期

何卒よろしくお願い申し上げます。

${SIG}`);

add('co-03', CAT_CO, '企業｜料金・資料について（初回返信）',
  '【BIGLIGHT】お問い合わせありがとうございます（料金・資料について）',
  `${HEAD}

このたびはお問い合わせいただき、誠にありがとうございます。
BIGLIGHT株式会社の{{sales_name}}でございます。

料金は、採用される人数・職種・支援の範囲によって変わります。
貴社のご状況を伺ったうえで、お見積りと資料をあわせてご案内いたします。

つきましては、20〜30分ほどお時間をいただけますでしょうか（オンライン・お電話・ご訪問のいずれでも承ります）。

【候補日時】
${SLOTS}

上記のご都合が合わない場合は、ご希望の日時をお知らせください。

会社案内・サービス内容：https://biglight.jp/

何卒よろしくお願い申し上げます。

${SIG}`);

add('co-04', CAT_CO, '企業｜まずはお電話でご相談（ご都合伺い）',
  '【BIGLIGHT】お電話のご都合をお聞かせください',
  `${HEAD}

お問い合わせいただき、誠にありがとうございます。
BIGLIGHT株式会社の{{sales_name}}でございます。

詳しいご状況を伺いたく、一度お電話を差し上げたいと存じます（10〜15分ほど）。
ご都合のよい日時を、このメールへのご返信でお知らせいただけますでしょうか。

例）●月●日（●）午前／午後、●時ごろ

お急ぎの場合は、下記までお電話ください。
TEL 052-908-7944

何卒よろしくお願い申し上げます。

${SIG}`);

add('co-05', CAT_CO, '企業｜お電話がつながらなかった方へ',
  '【BIGLIGHT】お電話を差し上げました',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

お問い合わせの件で、先ほどお電話を差し上げましたが、ご不在のようでしたのでメールにて失礼いたします。

あらためてご連絡いたしますので、ご都合のよい日時をお知らせいただけますと幸いです。
このメールへのご返信、または下記へのお電話でも承ります。

TEL 052-908-7944

何卒よろしくお願い申し上げます。

${SIG}`);

add('co-06', CAT_CO, '企業｜ご返信がない方へ（1週間後のご確認）',
  '【BIGLIGHT】先日のお問い合わせの件（ご確認）',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

先日はお問い合わせいただき、ありがとうございました。
その後、ご検討の状況はいかがでしょうか。

ご不明な点や、社内でのご説明に必要な資料などがございましたら、お気軽にお申し付けください。
お打ち合わせをご希望の場合は、ご都合のよい日時を2〜3つお知らせいただけますと幸いです。

なお、すでにご検討を終えられた場合は、ご返信には及びません。

今後ともよろしくお願い申し上げます。

${SIG}`);

add('co-07', CAT_CO, '企業｜取材・メディアのお問い合わせ（返信）',
  '【BIGLIGHT】取材のお問い合わせありがとうございます',
  `${HEAD}

このたびはお問い合わせいただき、誠にありがとうございます。
BIGLIGHT株式会社の{{sales_name}}でございます。

取材のご依頼につきまして、社内で確認のうえ、あらためてご連絡いたします。
恐れ入りますが、下記をお知らせいただけますでしょうか。

・媒体名、掲載（放送）の予定日
・取材の趣旨とご質問の内容
・ご希望の取材日時と方法（対面／オンライン／書面）
・原稿確認の可否

何卒よろしくお願い申し上げます。

${SIG}`);

add('co-08', CAT_CO, '企業｜営業・ご提案へのご返信（お見送り）',
  '【BIGLIGHT】ご提案ありがとうございます',
  `${HEAD}

このたびはご提案をいただき、ありがとうございます。
BIGLIGHT株式会社の{{sales_name}}でございます。

社内で検討いたしましたが、現時点では導入の予定がなく、今回は見送らせていただきます。
今後 必要になりました際には、当社よりご連絡いたします。

何卒ご了承くださいますようお願い申し上げます。

${SIG}`);

add('co-09', CAT_CO, '企業｜お問い合わせ受付（担当よりあらためてご連絡）',
  '【BIGLIGHT】お問い合わせを受け付けました',
  `${HEAD}

このたびはお問い合わせいただき、誠にありがとうございます。
BIGLIGHT株式会社の{{sales_name}}でございます。

お問い合わせの内容を確認いたしました。
担当者より、●営業日以内にあらためてご連絡いたします。

お急ぎの場合は、下記までお電話ください。
TEL 052-908-7944

何卒よろしくお願い申し上げます。

${SIG}`);

/* ---------------- 日程調整 ---------------- */
add('sc-01', CAT_SCHED, '日程｜面談の候補日を3つお送りする',
  '【BIGLIGHT】お打ち合わせ日程のご相談',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

お打ち合わせの日程につきまして、下記の候補はいかがでしょうか。
所要時間は30分ほどを予定しております。

【候補日時】
${SLOTS}

【方法】オンライン（Web会議）／ご訪問　※ご希望をお知らせください

上記のご都合が合わない場合は、ご希望の日時を2〜3つお知らせいただけますと幸いです。

何卒よろしくお願い申し上げます。

${SIG}`);

add('sc-02', CAT_SCHED, '日程｜お客様のご都合を伺う',
  '【BIGLIGHT】お打ち合わせのご都合をお聞かせください',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

お打ち合わせの日程を調整させていただきたく、ご連絡いたしました。
恐れ入りますが、ご都合のよい日時を2〜3つお知らせいただけますでしょうか。

・所要時間：30分ほど
・方法：オンライン（Web会議）／ご訪問／お電話 のいずれでも承ります

いただいた候補の中から、あらためて確定のご連絡をいたします。

何卒よろしくお願い申し上げます。

${SIG}`);

add('sc-03', CAT_SCHED, '日程｜確定のご連絡（オンライン）',
  '【BIGLIGHT】お打ち合わせ日時のご連絡（●月●日 ●●:●●〜）',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

日程のご調整をいただき、ありがとうございます。
下記のとおり、お打ち合わせをお願いいたします。

【日時】●月●日（●）●●:●●〜●●:●●
【方法】オンライン（Web会議）
【URL】●
【当社参加者】{{sales_name}}

お時間になりましたら、上記のURLからご参加ください。
ご都合が悪くなった場合は、このメールへのご返信またはお電話（052-908-7944）でお知らせください。

当日はどうぞよろしくお願い申し上げます。

${SIG}`);

add('sc-04', CAT_SCHED, '日程｜確定のご連絡（ご訪問）',
  '【BIGLIGHT】ご訪問日時のご連絡（●月●日 ●●:●●〜）',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

日程のご調整をいただき、ありがとうございます。
下記のとおり、ご訪問させていただきます。

【日時】●月●日（●）●●:●●〜●●:●●
【場所】貴社（●）
【訪問者】{{sales_name}}

当日は会社案内とサービス資料をお持ちいたします。
ご都合が悪くなった場合は、このメールへのご返信またはお電話（052-908-7944）でお知らせください。

どうぞよろしくお願い申し上げます。

${SIG}`);

add('sc-05', CAT_SCHED, '日程｜確定のご連絡（お電話）',
  '【BIGLIGHT】お電話の日時のご連絡（●月●日 ●●:●●）',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

ご都合をお知らせいただき、ありがとうございます。
下記の日時に、当社よりお電話を差し上げます。

【日時】●月●日（●）●●:●●ごろ
【お電話番号】{{phone}}
【担当】{{sales_name}}

番号が異なる場合や、ご都合が悪くなった場合は、このメールへのご返信でお知らせください。

どうぞよろしくお願い申し上げます。

${SIG}`);

add('sc-06', CAT_SCHED, '日程｜変更のお願い（当社の都合）',
  '【BIGLIGHT】お打ち合わせ日程 変更のお願い',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

●月●日（●）●●:●●〜 でお約束しておりましたお打ち合わせにつきまして、
誠に勝手ながら、当社の都合により日程の変更をお願いしたく、ご連絡いたしました。
ご予定をいただいていたところ、大変申し訳ございません。

下記の日時でご都合はいかがでしょうか。

【候補日時】
${SLOTS}

難しい場合は、ご希望の日時をお知らせいただけますと幸いです。

何卒よろしくお願い申し上げます。

${SIG}`);

add('sc-07', CAT_SCHED, '日程｜変更のご依頼を承りました',
  '【BIGLIGHT】日程変更の件、承知いたしました',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

日程変更のご連絡をいただき、ありがとうございます。承知いたしました。

あらためて、下記の日時でお願いできますでしょうか。

【日時】●月●日（●）●●:●●〜●●:●●
【方法】●

ご都合が合わない場合は、ご希望の日時をお知らせください。

引き続きよろしくお願い申し上げます。

${SIG}`);

add('sc-08', CAT_SCHED, '日程｜前日のご確認（リマインド）',
  '【BIGLIGHT】明日のお打ち合わせのご確認',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

明日のお打ち合わせにつきまして、念のためご連絡いたします。

【日時】●月●日（●）●●:●●〜
【方法】●

ご変更がございましたら、このメールへのご返信またはお電話（052-908-7944）でお知らせください。

明日はどうぞよろしくお願い申し上げます。

${SIG}`);

add('sc-09', 'お礼メール', '日程｜お打ち合わせ後のお礼',
  '【BIGLIGHT】本日はありがとうございました',
  `${HEAD}

お世話になっております。
BIGLIGHT株式会社の{{sales_name}}でございます。

本日はお忙しいなか、お時間をいただき誠にありがとうございました。

お打ち合わせの内容をふまえ、下記を進めてまいります。
・●
・●

ご不明な点や、追加でご希望の資料がございましたら、お気軽にお申し付けください。

今後ともよろしくお願い申し上げます。

${SIG}`);

/* ---------------- 求職者（BIGLIGHT JOB へ） ---------------- */
add('jb-01-ja', CAT_JOB, '求職者｜登録とアプリのご案内（やさしい日本語）',
  'BIGLIGHT JOB の 登録 と アプリ の ご案内',
  `{{contact_name}} さん

BIGLIGHT の {{sales_name}} です。ご連絡 ありがとうございます。

お仕事 の ご紹介 は「BIGLIGHT JOB」で 行って います。次 の 順番 で お願い します。

1. この メールアドレス で 登録（3 分）：${REG}
2. アプリ を 入れる（iPhone / Android）：${APP}
3. プロフィール（在留資格、日本語 の レベル、仕事 の 経験、希望 の 仕事）を 入力 する
4. アプリ の「メッセージ」で ご連絡 ください

アプリ では 担当者 と メッセージ や ビデオ通話 が できます。登録・相談 は 無料 です。
求人 は こちら から 見られます：${JOBS}

${SIG_JA}`);

add('jb-01-vi', CAT_JOB, '求職者｜Hướng dẫn đăng ký và tải ứng dụng（ベトナム語）',
  'Hướng dẫn đăng ký BIGLIGHT JOB và tải ứng dụng',
  `Chào bạn {{contact_name}},

Mình là {{sales_name}} của BIGLIGHT. Cảm ơn bạn đã liên hệ.

Việc giới thiệu việc làm được thực hiện trên「BIGLIGHT JOB」. Bạn làm theo các bước sau nhé:

1. Đăng ký bằng chính địa chỉ mail này (khoảng 3 phút): ${REG}
2. Tải ứng dụng (iPhone / Android): ${APP}
3. Điền hồ sơ: tư cách lưu trú, trình độ tiếng Nhật, kinh nghiệm làm việc, công việc mong muốn
4. Nhắn cho nhân viên ở mục Tin nhắn trong ứng dụng

Trong ứng dụng bạn có thể nhắn tin và gọi video với nhân viên phụ trách. Đăng ký và tư vấn đều miễn phí.
Xem các việc đang tuyển: ${JOBS}

${SIG_VI}`);

add('jb-01-en', CAT_JOB, '求職者｜How to register and get the app（英語）',
  'How to register on BIGLIGHT JOB and get the app',
  `Dear {{contact_name}},

This is {{sales_name}} from BIGLIGHT. Thank you for contacting us.

We introduce jobs through "BIGLIGHT JOB". Please follow these steps:

1. Register with this email address (about 3 minutes): ${REG}
2. Get the app (iPhone / Android): ${APP}
3. Fill in your profile: visa status, Japanese level, work experience and the job you want
4. Message us from "Messages" in the app

In the app you can chat and make video calls with our staff. Registration and consultation are free.
See open jobs here: ${JOBS}

${SIG_EN}`);

add('jb-01-id', CAT_JOB, '求職者｜Cara daftar dan pasang aplikasi（インドネシア語）',
  'Cara mendaftar di BIGLIGHT JOB dan memasang aplikasi',
  `Halo {{contact_name}},

Saya {{sales_name}} dari BIGLIGHT. Terima kasih sudah menghubungi kami.

Kami memperkenalkan pekerjaan melalui "BIGLIGHT JOB". Silakan ikuti langkah berikut:

1. Daftar dengan alamat email ini (sekitar 3 menit): ${REG}
2. Pasang aplikasi (iPhone / Android): ${APP}
3. Isi profil: status visa, kemampuan bahasa Jepang, pengalaman kerja, dan pekerjaan yang diinginkan
4. Kirim pesan kepada kami dari menu "Pesan" di aplikasi

Di aplikasi Anda bisa mengirim pesan dan melakukan panggilan video dengan staf kami. Pendaftaran dan konsultasi gratis.
Lihat lowongan di sini: ${JOBS}

${SIG_ID}`);

add('jb-02-ja', CAT_JOB, '求職者｜履歴書をメールで送ってきた方へ（やさしい日本語）',
  '履歴書 は BIGLIGHT JOB の アプリ で お願い します',
  `{{contact_name}} さん

BIGLIGHT の {{sales_name}} です。メール を ありがとうございます。

個人情報 を 守る ため、履歴書 や 在留カード は メール では 受け取って いません。
「BIGLIGHT JOB」に 登録 して、プロフィール に 入力 して ください。

1. この メールアドレス で 登録：${REG}
2. アプリ を 入れる：${APP}
3. アプリ の「メッセージ」で ご連絡 ください

入力 した 内容 から 履歴書 が 自動 で 作られます。担当者 が 確認 して、合う お仕事 を ご案内 します。

${SIG_JA}`);

add('jb-02-vi', CAT_JOB, '求職者｜Gửi CV qua mail → nhập trong ứng dụng（ベトナム語）',
  'Bạn vui lòng nhập hồ sơ trong ứng dụng BIGLIGHT JOB',
  `Chào bạn {{contact_name}},

Mình là {{sales_name}} của BIGLIGHT. Cảm ơn bạn đã gửi mail.

Để bảo vệ thông tin cá nhân, bên mình không nhận CV hay thẻ lưu trú qua mail.
Bạn đăng ký「BIGLIGHT JOB」và nhập thông tin vào hồ sơ giúp mình nhé:

1. Đăng ký bằng chính địa chỉ mail này: ${REG}
2. Tải ứng dụng: ${APP}
3. Nhắn cho mình ở mục Tin nhắn trong ứng dụng

Hồ sơ (履歴書) sẽ được tạo tự động từ thông tin bạn nhập. Nhân viên sẽ xem và giới thiệu việc phù hợp.

${SIG_VI}`);

add('jb-03-ja', CAT_JOB, '求職者｜海外に住んでいる方へ（やさしい日本語）',
  '日本 で 働きたい 方 へ（BIGLIGHT JOB の ご案内）',
  `{{contact_name}} さん

BIGLIGHT の {{sales_name}} です。ご連絡 ありがとうございます。

日本 の 外 に 住んで いる 方 も、まず「BIGLIGHT JOB」に 登録 して ください。
登録 の とき、今 住んで いる 国 と、持って いる 資格（日本語 の 試験、特定技能 の 試験 など）を 入力 して ください。

1. この メールアドレス で 登録：${REG}
2. アプリ を 入れる：${APP}
3. アプリ の「メッセージ」で ご連絡 ください

プロフィール を 見て、合う お仕事 が ある か お知らせ します。

${SIG_JA}`);

add('jb-03-vi', CAT_JOB, '求職者｜Bạn đang ở ngoài Nhật（ベトナム語）',
  'Dành cho bạn muốn sang Nhật làm việc (BIGLIGHT JOB)',
  `Chào bạn {{contact_name}},

Mình là {{sales_name}} của BIGLIGHT. Cảm ơn bạn đã liên hệ.

Bạn đang ở ngoài Nhật cũng đăng ký「BIGLIGHT JOB」trước nhé.
Khi đăng ký, bạn ghi rõ nước đang sống và các chứng chỉ đang có (tiếng Nhật, kỳ thi 特定技能…).

1. Đăng ký bằng chính địa chỉ mail này: ${REG}
2. Tải ứng dụng: ${APP}
3. Nhắn cho mình ở mục Tin nhắn trong ứng dụng

Mình sẽ xem hồ sơ và báo cho bạn nếu có việc phù hợp.

${SIG_VI}`);

add('jb-04-ja', CAT_JOB, '求職者｜登録がまだの方へ（再案内・やさしい日本語）',
  'BIGLIGHT JOB の 登録 は お済み ですか',
  `{{contact_name}} さん

BIGLIGHT の {{sales_name}} です。先日 メール に お返事 しました。

まだ 登録 が 確認 できません でした ので、もう 一度 ご案内 します。
お仕事 を 探して いる 方 は、3 分 で 登録 して、アプリ で ご連絡 ください。

登録：${REG}
アプリ：${APP}

もう お仕事 が 決まった 方 は、返信 は いりません。

${SIG_JA}`);

add('jb-04-vi', CAT_JOB, '求職者｜Nhắc lại khi chưa đăng ký（ベトナム語）',
  'Bạn đã đăng ký BIGLIGHT JOB chưa?',
  `Chào bạn {{contact_name}},

Mình là {{sales_name}} của BIGLIGHT, đã trả lời mail của bạn mấy hôm trước.

Mình chưa thấy bạn đăng ký nên nhắn lại: nếu bạn vẫn đang tìm việc,
chỉ cần 3 phút ở đây, rồi nhắn cho mình trong ứng dụng:

Đăng ký: ${REG}
Ứng dụng: ${APP}

Nếu bạn đã tìm được việc rồi thì không cần trả lời mail này. Chúc bạn mọi việc thuận lợi.

${SIG_VI}`);

add('jb-05-ja', CAT_JOB, '求職者｜登録済みの方へ（アプリのメッセージへ・やさしい日本語）',
  'これから は BIGLIGHT JOB の アプリ で ご連絡 ください',
  `{{contact_name}} さん

BIGLIGHT の {{sales_name}} です。メール を 受け取りました。

もう アカウント が あります ので、アプリ で お返事 します（すぐ 通知 が 届き、無料 の ビデオ通話 も できます）。

・BIGLIGHT JOB の アプリ →「メッセージ」
・アプリ が まだ の 方：${APP}

次 から は アプリ で ご連絡 ください。

${SIG_JA}`);

add('jb-05-vi', CAT_JOB, '求職者｜Đã có tài khoản → nhắn trong ứng dụng（ベトナム語）',
  'Lần sau bạn nhắn trong ứng dụng BIGLIGHT JOB nhé',
  `Chào bạn {{contact_name}},

Mình là {{sales_name}} của BIGLIGHT. Mình đã nhận được mail của bạn.

Bạn đã có tài khoản rồi, nên mình trả lời bạn trong ứng dụng để nhanh hơn
(có thông báo ngay, gọi video miễn phí):

- Mở ứng dụng BIGLIGHT JOB → mục Tin nhắn
- Chưa cài ứng dụng: ${APP}

Lần sau bạn nhắn thẳng trong ứng dụng nhé.

${SIG_VI}`);

module.exports = { SEED_TEMPLATES: T, SEED_CATS, SEED_AUTHOR, CAT_CO, CAT_SCHED, CAT_JOB };
