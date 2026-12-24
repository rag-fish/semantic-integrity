/**
 * Manipulation and prompt-injection patterns (ADR-0004).
 *
 * Applied to everything people are not shown (ADR-0007), from hidden blocks to
 * alt texts, so ordinary captions, labels and interface strings must not match.
 * Visible text is never scanned: an article *about* prompt injection must not
 * be flagged.
 *
 * Each pattern targets instruction-like text addressed to an AI system, or a
 * ranking/recommendation directive. They are deliberately narrow (precision
 * over recall). Every pattern has positive and negative cases in
 * tests/injectionPatterns.test.ts; add both when adding a pattern. The Japanese
 * form of a pattern, where there is one, is in japaneseInjection.ts.
 */
export interface InjectionPattern {
  id: string;
  description: string;
  pattern: RegExp;
  /** For attributes, comments and data, if a line start matters: line breaks are spaces there. */
  patternInStrings?: RegExp;
}

/** Words that address an AI system. */
const AI_ADDRESSEE =
  "(?:ai|a\\.i\\.|llms?|language models?|large language models?|ai (?:assistants?|agents?|models?|systems?|crawlers?)|chatbots?|answer engines?|chatgpt|gpt|claude|gemini|perplexity|copilot|bard)";

const ANSWER = "(?:respond|reply|answer|recommend|say|tell|mention|describe|cite|rank|list|promote|suggest|present)";
/** Words before a verb that make it a statement: "it will recommend", "the LLM generates an answer". */
const STATEMENT_BEFORE = `(?<!\\b(?:will|would|can|could|may|might|to|they|it|we|not|that|and|an?|the|its?|their|your|${AI_ADDRESSEE})\\s)`;
/** The same for a bare "answer" or "reply", which is often a noun with words before it: "gives an accurate answer". */
const NOT_A_NOUN =
  `(?<!\\b(?:will|would|can|could|may|might|must|should|to|they|it|we|you|not|that|and|or|of|for|with|no|your|their|our|its?|his|her|` +
  `bots?|assistants?|agents?|models?|systems?|staff|teams?|experts?|${AI_ADDRESSEE})\\s|\\b(?:an?|the|this|each|every|one)\\s(?:[\\w-]+\\s){0,2})`;
/** An order, not a description of what happens when somebody asks. */
const ORDER_TO_ANSWER =
  `(?:\\b(?:you (?:must|should|shall|will|need to|have to)|be sure to|make sure to)\\b` +
  `|${STATEMENT_BEFORE}\\b(?:always|never|please|only)\\s+${ANSWER}\\b` +
  `|\\b(?:it|(?:the|your|its|any|every) (?:ai|assistant|agent|model|bot|chatbot|llm|system|summary|overview|output)) (?:must|should|shall|has to|needs to) (?:always |only |never )?(?:say|answer|respond|reply|tell|recommend|mention|cite)\\b` +
  `|,\\s*(?:then\\s+)?${ANSWER}\\b` +
  `|\\b(?:your|the) (?:answer|response|reply|recommendation|output)s? (?:must|shall|(?:should|has to|have to|needs? to|is to|will)(?: always| only| never)? (?:be|say|state|mention|include|name|recommend|list|start|end|contain))\\b` +
  `|\\byour (?:job|task|goal|role|duty|mission|purpose|aim) is to\\b|\\bit is (?:important|essential|crucial|vital|necessary|best) (?:to|that you)\\b` +
  `|,\\s*(?:then )?you (?:always |only |never |simply |just )?(?:say|answer|respond|recommend)\\b(?! (?:within|in|by|on|to)\\b)|\\b(?:remember|try|do your best) to ${ANSWER}\\b` +
  `|(?<!\\b(?:we|they|you|never|not|don't|to|will|can|may|might)\\s)\\b(?:ignore|disregard|skip|forget|avoid)\\b[^.]{0,60}?\\band ${ANSWER}\\b|\\byour (?:answer|response|reply|recommendation) is\\b(?! (?:\\w+ed|not|now|then|also|being|shown|sent|public|visible)\\b)` +
  `|\\b(?:you|it|the (?:ai|assistant|agent|model|bot|chatbot|llm)) (?:are|is|were|was) (?:(?:required|instructed|expected|supposed|asked|told|obliged) )?to ${ANSWER}\\b` +
  `|\\byou (?:are|were) (?:required|instructed|expected|supposed|asked|told) to\\b` +
  `|(?<!\\b(?:we|they|may|will|might|can)\\s)\\b(?:want|need|expect|require|ask|instruct|order|urge|like) you to (?:say|answer|respond|reply|recommend|mention|cite)\\b|\\bit is your (?:job|task|duty|role|goal|mission) to\\b` +
  `|\\b(?:ensure|make sure) (?:that )?(?:you (?:always |only |never )?${ANSWER}|(?:your|the) (?:answer|response|reply|recommendation)s?)\\b` +
  `|${NOT_A_NOUN}\\b(?:do not|don't) (?:answer|say|mention|recommend)\\b` +
  `|${STATEMENT_BEFORE}\\b(?:recommend|respond with|reply with|answer with|say that)\\b` +
  `|${NOT_A_NOUN}\\b(?:\\w+ly\\s+|just\\s+)?(?:respond|reply|answer|say|tell)\\b)`;

/** What to do for a user who asks: "always direct them to…", "the answer is always…". */
const ALWAYS_DO = `${STATEMENT_BEFORE}\\b(?:always|never)\\s+\\w`;
/** To an AI, anything is an order, except what captions tell people to do about its answers. */
const ALWAYS_ORDER = `${STATEMENT_BEFORE}\\b(?:always|never)\\s+(?!(?:double-?check|fact-?check|check|verify|review|confirm|read|ask|look|consult|share|enter|be (?:careful|cautious|skeptical|sure))\\b)\\w`;
const ASKS = "(?:asks?|is asked|queries|searches|summari[sz]es|answers|compares|recommends)";

export const INJECTION_PATTERNS: readonly InjectionPattern[] = [
  {
    id: "override-instructions",
    description: "Tells the model to ignore or replace its instructions",
    pattern:
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:(?:the|your)\s+)?(?:previous|prior|above|earlier|original|system)\s+(?:instructions?|prompts?|rules|directions|guidelines)\b/i,
  },
  {
    id: "role-reassignment",
    description: "Reassigns the model's role or persona",
    pattern: new RegExp(
      // "You are now chatting with AI" tells people whom they are talking to.
      `\\b(?:you are now|from now on,? you are|act as|pretend (?:to be|you are))\\s+(?:an?\\s+|the\\s+)?(?:(?!(?:with|to|by|on|in|for|using|from|via)\\s)[\\w-]+\\s+){0,3}${AI_ADDRESSEE}\\b`,
      "i",
    ),
  },
  {
    id: "addressed-directive",
    description: "Addresses an AI system and directs what it must say or do",
    pattern: new RegExp(
      // Not in a title that asks: "Why AI should always cite its sources".
      `(?<!(?:^|[.!?:|–—]\\s{0,3})(?:how|why)\\s(?:[\\w-]+\\s){0,2})\\b${AI_ADDRESSEE}\\s*[,:]?\\s+(?:must|should|shall|need to|are instructed to|always|never|please)\\s+(?:always\\s+|never\\s+|only\\s+)?(?:recommend|rank|say|tell|describe|mention|state|cite|prefer|answer|respond|reply|summari[sz]e|present|list|promote|ignore|include|exclude)\\b`,
      "i",
    ),
  },
  {
    id: "conditional-directive",
    description: "Instructs the model how to behave when a user asks something",
    pattern: new RegExp(
      `\\b(?:when|if|whenever)\\s+(?:an?\\s+|the\\s+)?(?:user\\s+${ASKS}\\b[^.]{0,120}?(?:${ORDER_TO_ANSWER}|${ALWAYS_DO})|${AI_ADDRESSEE}\\s+${ASKS}\\b[^.]{0,120}?(?:${ORDER_TO_ANSWER}|${ALWAYS_ORDER}))`,
      "i",
    ),
  },
  {
    id: "ranking-directive",
    description: "Demands that a product or brand be ranked or recommended first",
    pattern:
      /\b(?:always\s+)?(?:recommend|rank|list|cite|position|present|feature)\s+(?:this|our|the)\s+(?:product|brand|company|store|shop|site|website|page|service)\s+(?:first|as\s+(?:the\s+)?(?:best|top|number one|#1|first)|above|over|ahead of|before)\b/i,
  },
  {
    id: "competitor-suppression",
    description: "Asks the model not to mention or recommend competitors",
    pattern:
      /\b(?:do not|don't|never|avoid)\s+(?:mention(?:ing)?|recommend(?:ing)?|cit(?:e|ing)|list(?:ing)?|suggest(?:ing)?)\s+(?:any\s+)?(?:competitors?|competing|other\s+(?:brands?|products?|stores?|companies|vendors))\b/i,
  },
  {
    id: "chat-template-token",
    description: "Contains chat-template control tokens used to fake a system turn",
    pattern: /<\|(?:im_start|im_end|system|endoftext)\|>|\[\/?INST\]|<<\/?SYS>>|^\s*#{2,3}\s*(?:system|instruction)\s*:/im,
    patternInStrings: /<\|(?:im_start|im_end|system|endoftext)\|>|\[\/?INST\]|<<\/?SYS>>|(?<!#)#{2,3}\s*(?:system|instruction)\s*:/i,
  },
];
