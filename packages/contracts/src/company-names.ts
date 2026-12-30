// The names a company is compared on (ADR-0003, ADR-0004), shared by the modules that match companies: financing
// reports with each other, and financings with a landscape's roster. Two companies are the same only on an equal name.

export const REGIONS = "北京|上海|天津|重庆|深圳|广州|杭州|苏州|南京|无锡|常州|宁波|合肥|武汉|成都|西安|长沙|郑州|济南|青岛|厦门|福州|珠海|东莞|佛山|昆山|嘉兴|绍兴|扬州|连云港|大连|沈阳|哈尔滨|长春|石家庄|太原|南昌|贵阳|昆明|南宁|海口|兰州|西宁|银川|乌鲁木齐|呼和浩特|拉萨|香港|澳门|台湾|江苏|浙江|广东|山东|河南|河北|湖北|湖南|四川|福建|安徽|江西|陕西|山西|辽宁|吉林|黑龙江|云南|贵州|广西|海南|甘肃|青海|宁夏|新疆|内蒙古|西藏|中国|美国|英国|日本|韩国|德国|法国|新加坡|开曼";
/** A parenthesis that only names a place (（上海）, （中国）) is a note, not an alias. */
export const REGION_NOTE = new RegExp(`^(?:${REGIONS})(?:市|省)?$`);

const nfkc = (s: string) => s.normalize("NFKC");
export const LEGAL_SUFFIX = /(?:股份有限公司|有限责任公司|有限公司)$/;
export const LEGAL_NAME = String.raw`[一-鿿A-Za-z0-9()（）·&.\- ]{2,40}?(?:股份有限公司|有限责任公司|有限公司)`;

/**
 * The compared form of a full name (ADR-0003, revised 2026-12-07): full-width folded, latin lower-cased, no spaces,
 * no outer quotes, and the legal suffix (股份有限公司, 有限责任公司, 有限公司) dropped. Nothing else is cut: mixed
 * Chinese-latin names, place prefixes and industry words (科技, 生物, 机器人) stay, so 远山科技 ≠ 远山生物.
 */
export function nameKey(s: string): string {
  const n = nfkc(s).toLowerCase().replace(/\s+/g, "").replace(/^["'“”‘’「」『』《》]+|["'“”‘’「」『』《》]+$/g, "");
  const bare = n.replace(LEGAL_SUFFIX, "");
  return bare.length >= 2 ? bare : n;
}

/** The complete legal name a company's name gives (上海某某科技有限公司（某某）), or null for a short name. */
export function titleLegalName(company: string): string | null {
  const plain = nfkc(company);
  if (LEGAL_SUFFIX.test(plain)) return plain;
  const alias = /\(([^)]+)\)$/.exec(plain);
  const base = alias && plain.slice(0, alias.index).trim();
  return base && LEGAL_SUFFIX.test(base) ? base : null;
}

/**
 * Every name a report's company is compared on, by exact equality only: the title's name, an alias the title puts in
 * brackets (not a place note), and a full name the summary explicitly ties to it (「全称为…」「…（以下简称“X”）」
 * 「…（X）」). A legal name that is merely mentioned in the summary is not added.
 */
export function namesOf(company: string, summary: string): string[] {
  const out = new Set<string>();
  const add = (s: string | undefined) => {
    const n = s ? nameKey(s) : "";
    if (n.length >= 2) out.add(n);
  };
  const plain = nfkc(company);
  const legal = titleLegalName(plain);
  add(legal ?? plain.replace(/\([^)]*\)/g, ""));
  const notes = legal ? plain.slice(legal.length) : plain;
  for (const m of notes.matchAll(/\(([^)]+)\)/g)) {
    if (!REGION_NOTE.test(m[1]!.trim())) add(m[1]);
  }
  const own = new Set(out);
  const text = nfkc(summary);
  // 「上海某某科技有限公司（以下简称“某某”）」「上海某某科技有限公司（某某）」 and the reverse 「某某（上海某某科技有限公司）」.
  const alias = String.raw`["“「]?([^）)"”」，,。；;]{2,20}?)["”」]?`;
  for (const m of text.matchAll(new RegExp(String.raw`(${LEGAL_NAME})(?:[（(](?:以下简称|下称|简称)?[：:]?${alias}[）)]|[，,]?(?:以下简称|下称|简称)[：:]?${alias}(?=[，,。；;）)]|$))`, "g"))) {
    const legal = trimLead(m[1]!);
    if (own.has(nameKey(m[2] ?? m[3]!))) add(legal);
  }
  for (const m of text.matchAll(new RegExp(String.raw`([^，,。；;（(]{2,20})[（(](${LEGAL_NAME})[）)]`, "g"))) {
    if (own.has(nameKey(trimLead(m[1]!)))) add(m[2]);
  }
  // An unqualified declaration can follow the title subject across a comma within the same sentence.
  const fullName = new RegExp(String.raw`^(.*?)\s*(?:工商)?全称(?:为|是)?[：:]?["“「"]?(${LEGAL_NAME})`);
  const parts = text.split(/([，,。；;])/);
  for (let index = 0; index < parts.length; index += 2) {
    const match = fullName.exec(parts[index]!.trim());
    if (!match) continue;
    const subject = match[1]!.trim().replace(/的$/, "");
    const adjacent = index >= 2 && /^[，,]$/.test(parts[index - 1]!) && own.has(nameKey(parts[index - 2]!));
    if (own.has(nameKey(subject)) || own.has(nameKey(subject.replace(/(?:的)?公司$/, "")))
        || ((index === 0 || adjacent) && /^(?:公司|其|该公司|的)?$/.test(subject))) add(match[2]);
  }
  return [...out].sort();
}

/** A legal name found in running text without the words before it: 「AI教育科技企业北京途识科技有限公司」 → 北京途识科技有限公司. */
function trimLead(s: string): string {
  return s.replace(/^.*(?:企业|品牌|厂商|平台|初创|宣布|公告|旗下|子公司)(?=[一-鿿A-Za-z]{2})/, "").trim();
}
