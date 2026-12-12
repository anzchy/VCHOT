export const REGIONS = "北京|上海|天津|重庆|深圳|广州|杭州|苏州|南京|无锡|常州|宁波|合肥|武汉|成都|西安|长沙|郑州|济南|青岛|厦门|福州|珠海|东莞|佛山|昆山|嘉兴|绍兴|扬州|连云港|大连|沈阳|哈尔滨|长春|石家庄|太原|南昌|贵阳|昆明|南宁|海口|兰州|西宁|银川|乌鲁木齐|呼和浩特|拉萨|香港|澳门|台湾|江苏|浙江|广东|山东|河南|河北|湖北|湖南|四川|福建|安徽|江西|陕西|山西|辽宁|吉林|黑龙江|云南|贵州|广西|海南|甘肃|青海|宁夏|新疆|内蒙古|西藏|中国|美国|英国|日本|韩国|德国|法国|新加坡|开曼";
/** A parenthesis that only names a place (（上海）, （中国）) is a note, not an alias. */
export const REGION_NOTE = new RegExp(`^(?:${REGIONS})(?:市|省)?$`);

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
