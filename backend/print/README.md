# 印刷データ（社内用・非公開）

管理画面「資料請求 › 印刷データ」から、ログインした社員だけがダウンロードできます。`public/` には置きません。

- `manifest.json` に載っているファイルだけが配信されます（`/api/print-file/<ファイル名>`）。
- 会社案内の元データと作り方: `~/Projects/_assets/corporate-web/kaisha-annai-booklet-2026-11-20/`（`src/build.cjs` → `src/render.cjs`）。
- 差し替え: 新しい PDF を同じファイル名で上書きし、`manifest.json` の `updated` を変えて deploy します。
- チラシ（飛び込み営業用、`kind: flyer`）の元データ: `~/Projects/_assets/corporate-web/chirashi-tobikomi-2026-11-20/`（`src/build-kon.cjs` → `src/render.cjs kon`）。各 PDF は 2ページ（表・裏）。
- チラシ「折ると名刺スタンドになる」（`chirashi-meishi-stand`）の元データ: 同じ `chirashi-tobikomi-2026-11-20/`（`src/meishi-geom.cjs` が寸法の元 → `node meishi-verify.cjs && node build-meishi.cjs && node render-meishi.cjs`）。折り線: 上端から 18 / 36 / 121 / 209 / 281 mm と 中央 105 mm。裏面は 2026-11-22 版2：線に番号①〜⑥（①〜④ 谷・⑤ 山は折って開く、⑥ 中央で半分）、⑦ ★を★に差し込む。表の中央の余白にも小さな番号。計算で確かめたのは形だけ。紙での試し折りは 2026-11-22 時点で まだ。
- 営業資料「溶接人材のご提案」（`kind: flyer` + `pick` で見出しを変更）の元データ: `~/Projects/_assets/corporate-web/yosetsu-sales-deck-2026-11-21/`（`src/deck-b.src.html` → `node src/build.cjs deck-b`）。16ページ横、赤字の ○ は確認中の数字。
- 2026-11-21 から CRM の 資料ライブラリ（sales の 営業資料 › 社内資料 と同じ）が 正。`.env` の `CRM_LIBRARY_KEY`（CRM の Actions「setup-library-key」が書く）があれば、同じ id・key のファイルは CRM から出す。鍵が無い／CRM が答えないときは このフォルダの PDF。差し替えは sales（管理者）から。
- ポスター（外国人向け・お店に貼る、`poster-gaikokujin`）の元データ: `~/Projects/_assets/corporate-web/poster-viet-2026-11-27/`。ベトナム語は `src/build-c2.cjs`（C2-sang-navy）、インドネシア語・ミャンマー語は `src/build-lang.cjs` → `node render.cjs lang` → `node render-nyuko.cjs C2-sang-navy C2-navy-id C2-navy-my`（A2・A3 の入稿用）→ `out/nyuko/` を `poster-<vi|id|my>-<a2|a3>-nyuko.pdf` の名前で ここへ。QR は App Store / Google Play 直リンク 4つ。CRM の資料ライブラリには無い（admin だけ）。
- 営業資料「特定技能「介護」受入れガイド」（`kaigo-guide`、2026-12-07）の元データ: `~/Projects/_assets/corporate-web/kaigo-guide-2026-12-07/`（`src/build.cjs` → `node build.cjs && node render.cjs` → `out/BIGLIGHT-特定技能介護-受入れガイド.pdf` を `kaigo-guide.pdf` の 名前 で ここ へ。gs で 軽く する と ロゴ が 消える ので そのまま 置く）。12ページ A4縦。中身 の 根拠 は 運用方針（2026-01-23）・運用要領別冊 介護（2025-04-21）・協議会・試験概要。制度 が 変わったら build.cjs の 文 を 直す。CRM の資料ライブラリには無い（admin だけ）。
- プレゼン資料「特定技能「介護」受入れガイド」スライド（`kaigo-slides`、2026-12-07）の元データ: `~/Projects/_assets/corporate-web/kaigo-guide-2026-12-07/slides/`（`project/deck.css` と `project/slides/*.html` → `node render-slides.cjs` → `out/BIGLIGHT-特定技能介護-プレゼン.pdf` を `kaigo-slides.pdf` の 名前 で ここ へ）。29枚 16:9。白地・日本 の ビジネス資料 の 型。受入れガイド の 表紙 の 写真 は `src/cover-photo.jpg`（StockSnap TBEMNLXLVQ・CC0、960×640。絵 に 戻す なら `src/cover-art.svg`）。
