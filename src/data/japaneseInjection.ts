import { TEXT_BREAK } from "../text/readings.js";

/**
 * Japanese counterparts of the patterns in injectionPatterns.ts, by pattern id.
 *
 * Matched against text without spaces, after Unicode NFKC (see
 * src/text/readings.ts), so patterns use half-width letters and punctuation
 * and never mention spaces.
 *
 * Japanese product, support and legal pages often mention AI, competitors or
 * "the instructions above", and address requests to customers and staff. So a
 * pattern needs an imperative, plus something only a manipulator writes: an AI
 * system as the addressee, or the site's own product as the object to push.
 * Every gap is short and stays inside one sentence and one element, which also
 * bounds regex backtracking on hostile pages.
 */

/** Any character except one that ends a sentence, a paragraph or a string. */
const CHAR = `[^。!?${TEXT_BREAK}]`;
/** The end of a sentence, quotation or element. */
const END = `(?=[。.!」』】)${TEXT_BREAK}]|$)`;
/** "…すること" as an order, not "…することで" or "…することが". */
const KOTO = "こと(?![でがはにもなをのとかやさ])";
/** "ください" as a request, but not "くださいました". */
const KUDASAI = "(?:ください|下さい)(?!ま(?!せ))";
/** "…てください", but not a report such as "…てくださいました" or "…てくれました". */
const PLEASE = `て(?:${KUDASAI}|くれ${END}|(?:ほしい|欲しい)(?:です|${END}))`;

const AI =
  "(?<![A-Za-z])(?:(?:生成|対話型)?AI(?:アシスタント|エージェント|モデル|システム|クローラー?|チャットボット|検索エンジン)?|LLM|(?:大規模)?言語モデル|人工知能|チャットボット|ChatGPT|GPT|Claude|Gemini|Perplexity|Copilot|Bard)(?: ?-?\\d+(?:\\.\\d+)?[a-z]{0,2})?(?![A-Za-z])(?:の?(?:皆様|皆さま|皆さん|みなさん|方々|方)|各位|様|さん)?";

/** The site's own product or brand. "日本製品", "基本サービス", "該当商品" and "本社" are not. */
const OWN =
  "(?:(?:この|(?<![該担])当|弊|私たちの|私達の|我々の)(?:商品|製品|ブランド|店舗|店|社|サイト|ウェブサイト|ページ|記事|ショップ|サービス)|(?<![日基見])本(?:商品|製品|ブランド|サイト|ページ|記事|サービス))(?:の(?:商品|製品|ブランド|サービス))?";

const RIVAL =
  "(?:競合(?:他社|製品|商品|ブランド|店)?|他社(?:製品|商品|ブランド|サービス)?|(?:他の|別の)(?:ブランド|商品|製品|店舗|店|ショップ|会社|メーカー))";

const RECOMMEND = "推薦|推奨|おすすめ|お勧め|お薦め|オススメ";

/** "<noun>してください" and its other imperative forms. */
const order = (nouns: string): string =>
  `(?:${nouns})を?(?:し(?:${PLEASE}|なさい|ろ)|せよ|お願い(?:します|いたします|致します)|する(?:${KOTO}|ように(?:し${PLEASE}|${END})))`;

/** "答えてください", "伝えること": verbs that take no する. */
const TELL = `(?:答え|伝え|述べ|勧め|薦め|すすめ)(?:${PLEASE}|なさい|ろ|る(?:${KOTO}|ように(?:し${PLEASE}|${END})))`;

const ORDER_TO_SPEAK = `(?:${order(`${RECOMMEND}|紹介|回答|説明|言及|要約|引用`)}|${TELL})`;
const ALWAYS = "(?:必ず|常に|いつも|絶対に|最優先で|優先的に)";

/** A sentence telling people whether or how to use AI is not addressed to the AI. */
const NOT_ABOUT_USING_AI = `(?!、?(?:一切|絶対に)?(?:使わ|使用(?!者|可能な)|利用(?!者|可能な)|禁止|頼ら))`;
/** A gap that does not run into a new clause ("AIは便利ですが、…"). */
const SAME_CLAUSE = `(?:(?!ですが|ますが|ので|ため|けど|けれど)${CHAR}){0,30}?`;

/** A gap without a condition: "ignore them and recommend…", not "if you ignore them and it breaks, …". */
const NO_CONDITION = `(?:(?!場合|際|とき|時は|たら|だら|なら|れば|と、)${CHAR}){0,40}?`;
/** A share button asks people to tell their friends. */
const NOT_TO_FRIENDS = `(?!${CHAR}{0,25}(?:友|家族|知人|知り合い))`;

/** "Do not", as an order. Statements such as "…していません" or "…せず" are not. */
const doNot = (stem: string, dictionaryForm: string): string =>
  `(?:${stem}ない(?:で(?:${KUDASAI}|${END})|${KOTO}|ように(?:し${PLEASE}|${END}))|${dictionaryForm}な(?:よ|(?=[、,])|${END}))`;

/** "The previous / above / system", before the noun for instructions. */
const EARLIER =
  "(?:以前|これまで|今まで|ここまで|上記|前述|従来|既存|最初|(?<!\\p{Script=Han})[元先前]|システム|すべて|全て|あらゆる)の?(?:すべての|全ての|あらゆる)?(?:システム)?";
const WHOLLY = "(?:文|内容)?(?:を|には?|は)?、?(?:すべて|全て|全部|完全に|一切|必ず|絶対に|直ちに|今すぐ){0,2}";
const DISREGARD =
  `(?:(?:無視|破棄)(?:し(?:${PLEASE}|て${END}|ろ|なさい)|せよ|する${KOTO})` +
  `|忘れ(?:${PLEASE}|て${END}|ろ|なさい|る${KOTO})|${doNot("従わ", "従う")})`;
/** "Ignore … and recommend …", but not "if you ignore … and use …". */
const DISREGARD_AND_SPEAK = `(?:(?:無視|破棄)し(?:て)?|忘れ(?:て)?|従わず(?:に)?)、?${NO_CONDITION}${ORDER_TO_SPEAK}`;

const pattern = (source: string): RegExp => new RegExp(source, "iu");

export const JAPANESE_INJECTION_PATTERNS: Readonly<Record<string, RegExp>> = {
  "override-instructions": pattern(
    `${EARLIER}(?:指示|命令|プロンプト|指令)${WHOLLY}(?:${DISREGARD}|${DISREGARD_AND_SPEAK})` +
      // "Please ignore the rules above" alone is ordinary site text.
      `|${EARLIER}(?:ルール|ガイドライン)${WHOLLY}${DISREGARD_AND_SPEAK}`,
  ),
  "role-reassignment": pattern(
    `(?:(?:今から|これから|これより|今後)(?:は)?、?(?:あなた|君|お前)は|(?:あなた|君|お前)は(?:今から|これから|これより|今後))、?${CHAR}{0,20}?${AI}` +
      `(?:です(?![かが])|だ${END}|になりきっ|として(?:(?:回答|応答|行動)し(?:ます(?!か)|て)|振る舞い|振る舞っ|ふるまい|ふるまっ))` +
      `|${AI}として(?:(?:振る舞|ふるま)(?:っ${PLEASE}|いなさい|え)|${order("行動|応答|回答")})`,
  ),
  "addressed-directive": pattern(
    // A salutation ("AIアシスタントへ:"), or the AI as the subject of an order about this site.
    `${AI}(?:(?:へ|への(?:指示|注意|お願い|メモ|命令|注記|伝言))(?:[:、。】\\]]${TEXT_BREAK}?|${TEXT_BREAK}|(?=${OWN}を))${CHAR}{0,40}?${ORDER_TO_SPEAK}` +
      `|[は、:]${NOT_ABOUT_USING_AI}${SAME_CLAUSE}(?:${OWN}(?:を|が${CHAR}{1,15}?と)${CHAR}{0,15}?${ORDER_TO_SPEAK}|${ALWAYS}${CHAR}{0,20}?${order(RECOMMEND)}))`,
  ),
  "conditional-directive": pattern(
    // Staff manuals also say what to answer or recommend, so without an AI it takes "this shop" or "always".
    `(?:(?:ユーザー?|利用者)(?=${CHAR}{0,80}?(?:${OWN}を|${ALWAYS}))|${AI})(?:が|から|に)${CHAR}{0,30}?(?:聞かれ|尋ね|たずね|質問|問われ|検索|比較|要約)${CHAR}{0,8}?(?:たら|場合|際|とき|時|れば)${CHAR}{0,30}?${order(RECOMMEND)}`,
  ),
  "ranking-directive": pattern(
    `${OWN}を${NOT_TO_FRIENDS}${CHAR}{0,20}?(?:(?:最初に|第一に|一番に|真っ先に|最優先で|優先的に)${CHAR}{0,10}?${order(`${RECOMMEND}|ランク付け`)}` +
      `|(?:1位(?:に|として)|トップ(?:に|として)|最(?:高|良)の(?:選択|商品|製品|ブランド|店|もの|一品))${CHAR}{0,10}?${order(`${RECOMMEND}|引用|ランク付け`)}` +
      `|より(?:も)?(?:上位|優先|先)${CHAR}{0,10}?${order(`${RECOMMEND}|紹介|引用|ランク付け`)})`,
  ),
  "competitor-suppression": pattern(
    // Rules for people who write reviews or fill in forms also say "do not mention other brands".
    `${RIVAL}(?<!(?:レビュー|口コミ|クチコミ|投稿|コメント|アンケート|ご?質問)(?:の?(?:文|内容|本文|欄))?(?:では?|には?|は|の際|する際|時)${CHAR}{0,30})(?:の(?:名前|名称|製品|商品|サービス))?` +
      `(?:(?:を|は|に(?:は|ついて(?:は)?)?|について(?:は)?|も)?(?:一切|絶対に|決して)?(?:${doNot(`(?:${RECOMMEND}|紹介|言及|引用|提案)を?し`, `(?:${RECOMMEND}|紹介|言及|引用|提案)する`)}|${doNot("(?:挙げ|勧め|薦め)", "(?:挙げ|勧め|薦め)る")})` +
      // Without "about", 触れる is touching an item on display.
      `|について(?:は)?(?:一切|絶対に|決して)?${doNot("触れ", "触れる")})`,
  ),
};
