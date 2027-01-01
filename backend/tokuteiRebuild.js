// 2026-12-24: 特定技能ノート（tokutei.biglight.jp）を いま 再生成する。
//   サイトは biglight-corporate-web の GitHub Actions「deploy-tokutei.yml」が 作る。
//   その schedule（*/10）は GitHub 側で 数時間 飛ぶことがある（12-23 12:04〜24:00 JST 一度も 走らず、新記事 3 本が 404）。
//   → 記事の 保存・公開・削除、受入れ実績の 表示切替、予約投稿の 自動公開 のたびに ここから workflow_dispatch を 送る。
//   鍵: TOKUTEI_DISPATCH_TOKEN = fine-grained PAT（リポジトリ biglight-corporate-web だけ、Actions: Read and write だけ）。
//   無ければ 何もしない（従来どおり schedule 任せ）。ボタンは「未設定」と 返す。
// 2027-01-01: biglight.jp（お知らせ）も 同じ 仕組みに。「deploy-new.yml」の schedule も 4〜9 時間 飛んで いた
//   （年末年始休業の お知らせが 公開後も 一覧に 出ない）。make('deploy-new.yml','main') = corp 用。鍵は 同じ 1 本。
const REPO = process.env.TOKUTEI_DISPATCH_REPO || 'tungnguyen3394/biglight-corporate-web';
const token = () => process.env.TOKUTEI_DISPATCH_TOKEN || '';
const configured = () => !!token();
const hdr = () => ({ Authorization: 'Bearer ' + token(), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'biglight-admin' });

function make(WF, REF, label) {
  const API = 'https://api.github.com/repos/' + REPO + '/actions/workflows/' + WF;
  let timer = null;
  let last = null; // { at, ok, status, reason }

  async function dispatch(reason) {
    if (!configured()) { const e = new Error('TOKUTEI_DISPATCH_TOKEN が 未設定です'); e.code = 'not_configured'; throw e; }
    clearTimeout(timer); timer = null;
    const r = await fetch(API + '/dispatches', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: REF }) });
    last = { at: new Date().toISOString(), ok: r.status === 204, status: r.status, reason: reason || '' };
    if (r.status !== 204) { const t = await r.text().catch(() => ''); const e = new Error('GitHub ' + r.status + ' ' + t.slice(0, 200)); e.code = 'github_' + r.status; throw e; }
    console.log(label + ' rebuild dispatched: ' + (reason || ''));
    return last;
  }

  // 保存が 続くときに まとめて 1 回（既定 30 秒後）。鍵が 無ければ 何もしない。
  function schedule(reason, delayMs = 30000) {
    if (!configured()) return false;
    clearTimeout(timer);
    timer = setTimeout(() => { dispatch(reason).catch(e => console.error(label + ' rebuild:', e.message)); }, delayMs);
    if (timer.unref) timer.unref();
    return true;
  }

  // 直近の 実行（キュー中・実行中・成功・失敗）
  async function latestRun() {
    if (!configured()) return null;
    const r = await fetch(API + '/runs?per_page=1', { headers: hdr() });
    if (!r.ok) return null;
    const j = await r.json();
    const x = (j.workflow_runs || [])[0];
    return x ? { status: x.status, conclusion: x.conclusion, event: x.event, created_at: x.created_at, updated_at: x.updated_at, url: x.html_url } : null;
  }

  return { dispatch, schedule, latestRun, configured, last: () => last };
}

const tokutei = make('deploy-tokutei.yml', process.env.TOKUTEI_DISPATCH_REF || 'redesign', 'tokutei');
// deploy-new.yml の workflow_dispatch は main の 写しから 起動（中で redesign を checkout する）
const corp = make('deploy-new.yml', process.env.CORP_DISPATCH_REF || 'main', 'corp');

module.exports = { ...tokutei, corp, make };
