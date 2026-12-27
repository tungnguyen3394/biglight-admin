'use strict';
/* 2026-12-26: 問い合わせの 流入元 が AI アシスタント（ChatGPT・Perplexity・Claude など）か どうか を 見分ける。
   見るのは 保存済みの src_ref（外部サイトの ホスト名）と src_utm（utm_source）だけ。データベースは 変えない。 */
const AI_HOSTS = ['chatgpt.com', 'chat.openai.com', 'openai.com', 'perplexity.ai', 'claude.ai', 'copilot.microsoft.com', 'gemini.google.com', 'bard.google.com', 'you.com', 'phind.com'];
const AI_LABEL = 'AI検索';
// ホスト名の 末尾一致（chatgpt.com・www.chatgpt.com は 当たり、notchatgpt.com・chatgpt.com.evil.example は 外れ）
function isAiHost(v) {
  const h = String(v == null ? '' : v).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[\/?#:]/)[0].replace(/\.+$/, '');
  if (!h) return false;
  return AI_HOSTS.some(d => h === d || h.endsWith('.' + d));
}
// 行 { ref, utm } → 'ai'（AI アシスタント から）か ''（それ以外。今までどおり ref / utm を そのまま 見る）
function leadChannel(row) {
  const r = row || {};
  return isAiHost(r.ref) || isAiHost(r.utm) ? 'ai' : '';
}
const leadChannelLabel = ch => (ch === 'ai' ? AI_LABEL : '');
module.exports = { AI_HOSTS, AI_LABEL, isAiHost, leadChannel, leadChannelLabel };
