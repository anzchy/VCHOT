const DONE = /(?:已经|已|正式|成功|顺利|宣布)?(?:(?<!将)完成|获得|获|斩获|拿下|收获|再获|又获|喜获|落地|交割|官宣)/;
/** 「获…扶持」「再获加码」: 获 with a non-funding object is not a completed round. */
const NOT_A_ROUND = /^[^，,\s]{0,10}?(?:扶持|补贴|奖励|大奖|认证|批复|资质)|^加码(?:\s|$)/;

/** The completion verb of a clause, skipping 获 with a non-funding object (获政府资金扶持, 再获加码). */
export function doneIn(text: string): RegExpExecArray | null {
  for (const m of text.matchAll(new RegExp(DONE.source, "g"))) {
    const before = text.slice(0, m.index);
    if (/(?:尚未|未|没有)\s*$/.test(before)
        || /(?:IPO|上市)\s*(?:并|且|同时|但|不过|而)\s*未能\s*$/.test(before)) continue;
    if (!NOT_A_ROUND.test(text.slice(m.index + m[0].length))) return m as RegExpExecArray;
  }
  return null;
}

export const TRAILING_SAME_DATE_ADVERB = /(?:同日|当日|当天|刚刚)\s*$/;
export const CURRENT_FINANCING_ADVERB = "(?:近期|近日|今日|日前|同日|刚刚|当日|当天)";

// A reference after an evidenced disclosure verb still names the same issuer in this clause.
const PUBLICATION_ACTION = /\s*:?\s*(?:(?:已(?:经)?|正式|近日)\s*)*(?:公布|宣布|披露)/;
export const PUBLICATION_ACTION_TAIL = new RegExp(PUBLICATION_ACTION.source + "\\s*:?\\s*$");
export const COMPLETED_ACTION_TAIL = new RegExp(PUBLICATION_ACTION.source
  + "\\s*:?\\s*(?:(?:其|该公司|该企业)\\s*(?:(?:已(?:经)?|正式|成功|顺利)\\s*)*)?\\s*$|\\s*:\\s*$");

/** Parse a projection only; the publication headline and field spellings stay unchanged. */
export function fundingHeadline(text: string) {
  return text.replace(/^(?:\s*【(?:首发|独家|快讯|重磅|最新|突发)】\s*)+/, "")
    .replace(/^(?:融资|投融资|创业融资|融资(?:快讯|动态|速递|观察|消息)|投融资(?:快讯|动态|观察))\s*[|｜丨]\s*/, "");
}
