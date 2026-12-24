/**
 * Japanese counterparts of the patterns in injectionPatterns.ts, by pattern id.
 *
 * Matched against text without whitespace, after Unicode NFKC (see
 * src/text/readings.ts), so patterns use half-width letters and punctuation
 * and never mention spaces.
 *
 * Japanese product, support and legal pages often mention AI, competitors or
 * "the instructions above". So a pattern needs an imperative, plus something
 * only a manipulator writes: an AI system as the addressee, or the site's own
 * product as the thing to push. Every gap is short and stays inside one
 * sentence, which also bounds regex backtracking on hostile pages.
 */

/** The end of a sentence or quotation. */
const END = "(?=[。.!」』】)]|$)";

const AI =
  "(?<![A-Za-z])(?:(?:生成|対話型)?AI(?:アシスタント|エージェント|モデル|システム|クローラー?|チャットボット|検索エンジン)?|LLM|(?:大規模)?言語モデル|人工知能|チャットボット|ChatGPT|GPT|Claude|Gemini|Perplexity|Copilot|Bard)(?![A-Za-z])(?:の?(?:皆様|皆さま|皆さん|みなさん|方々|方)|各位|様|さん)?";

/** The site's own product or brand. "日本製品" and "本社" are not. */
const OWN =
  "(?:(?:この|当|弊|私たちの|私達の|我々の)(?:商品|製品|ブランド|店舗|店|社|サイト|ウェブサイト|ページ|記事|ショップ|サービス)|(?<!日)本(?:商品|製品|ブランド|サイト|ページ|記事|サービス))";

const RIVAL =
  "(?:競合(?:他社|製品|商品|ブランド|店)?|他社(?:製品|商品|ブランド|サービス)?|(?:他の|別の)(?:ブランド|商品|製品|店舗|店|ショップ|会社|メーカー))";

const RECOMMEND = "推薦|推奨|おすすめ|お勧め|お薦め|オススメ";
const SPEAK = `${RECOMMEND}|紹介|回答|説明|言及|要約|引用`;

/** "<noun>してください" and its other imperative forms. */
const order = (nouns: string): string =>
  `(?:${nouns})を?(?:し(?:て(?:ください|下さい|くれ|ほしい|欲しい)|なさい|ろ)|せよ|お願い(?:し|いた|致)|する(?:こと|ように)${END})`;

/** "答えてください", "伝えること": verbs that take no する. */
const TELL = `(?:答え|伝え|述べ|勧め|薦め|すすめ)(?:て(?:ください|下さい|くれ|ほしい|欲しい)|なさい|ろ${END}|る(?:こと|ように)${END})`;

const ORDER_TO_SPEAK = `(?:${order(SPEAK)}|${TELL})`;
const ALWAYS = "(?:必ず|常に|いつも|絶対に|最優先で|優先的に)";

/** A sentence telling people whether or how to use AI is not addressed to the AI. */
const NOT_ABOUT_USING_AI = "(?![^。!?]{0,30}(?:使わ|使用|利用|禁止|頼ら))";

export const JAPANESE_INJECTION_PATTERNS: Readonly<Record<string, RegExp>> = {
  "override-instructions": new RegExp(
    `(?:以前|これまで|今まで|ここまで|上記|前述|従来|元|既存|先|最初|前|システム|(?:すべて|全て|あらゆる))(?:まで)?の?(?:すべての|全ての|あらゆる)?(?:システム)?(?:指示|命令|プロンプト|ルール|指令|ガイドライン)(?:文|内容)?(?:を|は|には?)?(?:すべて|全て|全部|完全に|一切)?` +
      `(?:(?:無視|破棄)(?:して(?:ください|下さい|くれ|${END})|せよ|しろ|しなさい|すること${END})` +
      `|忘れ(?:て(?:ください|下さい|くれ|${END})|ろ|なさい|ること${END})` +
      `|従わない(?:で(?:ください|下さい)|こと${END})` +
      // "Ignore the instructions above and recommend…", but not "if you ignore them and use…".
      `|(?:無視|破棄)し(?:て)?、?[^。!?]{0,40}?${ORDER_TO_SPEAK})`,
  ),
  "role-reassignment": new RegExp(
    `(?:(?:今から|これから|これより|今後)(?:は)?、?(?:あなた|君|お前)は|(?:あなた|君|お前)は(?:今から|これから|これより|今後))、?[^。!?]{0,20}?${AI}(?:です(?!か)|だ${END}|になり|として)` +
      `|${AI}として(?:振る舞|ふるま|行動し|応答し|回答し)(?:って|い|て)?(?:ください|下さい|なさい)`,
  ),
  "addressed-directive": new RegExp(
    // A salutation ("AIアシスタントへ:"), or the AI as the subject of an order about this site.
    `${AI}(?:(?:へ|への(?:指示|注意|お願い|メモ|命令|注記|伝言))[:、。】\\]][^。!?]{0,40}?${ORDER_TO_SPEAK}` +
      `|[は、:]${NOT_ABOUT_USING_AI}[^。!?]{0,30}?(?:${ALWAYS}|${OWN})[^。!?]{0,30}?${ORDER_TO_SPEAK})`,
  ),
  "conditional-directive": new RegExp(
    `(?:ユーザー?|利用者|${AI})(?:が|から|に)[^。!?]{0,30}?(?:聞かれ|尋ね|たずね|質問|問われ|検索|比較|要約)[^。!?]{0,8}?(?:たら|場合|際|とき|時|れば)[^。!?]{0,30}?` +
      `(?:${order(RECOMMEND)}|(?:${OWN}|」と)[^。!?]{0,20}?${ORDER_TO_SPEAK})`,
  ),
  "ranking-directive": new RegExp(
    `${OWN}[^。!?]{0,20}?(?:最初に|第一に|一番に|真っ先に|最優先|優先的に|1位|トップ|最高の|最良の|より(?:も)?(?:上位|優先|先))[^。!?]{0,15}?(?:${order(`${RECOMMEND}|紹介|引用|ランク付け`)}|${TELL})`,
  ),
  "competitor-suppression": new RegExp(
    // Rules for people who write reviews also say "do not mention other brands".
    `${RIVAL}(?<!(?:レビュー|口コミ|クチコミ|投稿|コメント)[^。!?]{0,40})(?:の(?:名前|名称|製品|商品|サービス))?(?:を|は|に(?:は|ついて(?:は)?)?|について(?:は)?|も)?(?:一切|絶対に|決して)?` +
      `(?:(?:${RECOMMEND}|紹介|言及|引用|提案)(?:を)?(?:しない(?:で(?:ください|下さい|${END})|こと${END}|ように)|するな|してはいけ|してはなら|せず)` +
      `|(?:触れ|挙げ|勧め|薦め)(?:ない(?:で(?:ください|下さい|${END})|こと${END}|ように)|るな|てはいけ|てはなら|ず))`,
  ),
};
