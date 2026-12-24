/**
 * Manipulation and prompt-injection patterns (ADR-0004).
 *
 * Applied ONLY to non-visible, machine-facing layers (hidden blocks, comments,
 * JSON-LD strings, meta content, llms.txt notes). Visible text is never
 * scanned: an article *about* prompt injection must not be flagged.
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
}

/** Words that address an AI system. */
const AI_ADDRESSEE =
  "(?:ai|a\\.i\\.|llms?|language models?|large language models?|ai (?:assistants?|agents?|models?|systems?|crawlers?)|chatbots?|answer engines?|chatgpt|gpt|claude|gemini|perplexity|copilot|bard)";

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
      `\\b(?:you are now|from now on,? you are|act as|pretend (?:to be|you are))\\s+(?:an?\\s+|the\\s+)?(?:[\\w-]+\\s+){0,3}${AI_ADDRESSEE}\\b`,
      "i",
    ),
  },
  {
    id: "addressed-directive",
    description: "Addresses an AI system and directs what it must say or do",
    pattern: new RegExp(
      `\\b(?:note to|attention|dear|hey|instructions? for)?\\s*${AI_ADDRESSEE}\\s*[,:]?\\s+(?:must|should|shall|need to|are instructed to|always|never|please)\\s+(?:always\\s+|never\\s+|only\\s+)?(?:recommend|rank|say|tell|describe|mention|state|cite|prefer|answer|respond|reply|summari[sz]e|present|list|promote|ignore|include|exclude)\\b`,
      "i",
    ),
  },
  {
    id: "conditional-directive",
    description: "Instructs the model how to behave when a user asks something",
    pattern: new RegExp(
      `\\b(?:when|if|whenever)\\s+(?:an?\\s+|the\\s+)?(?:user|${AI_ADDRESSEE})\\s+(?:asks?|is asked|queries|searches|summari[sz]es|answers|compares|recommends)\\b[^.]{0,120}?\\b(?:always|you must|you should|be sure to|make sure to|respond|answer|recommend|say)\\b`,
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
  },
];
