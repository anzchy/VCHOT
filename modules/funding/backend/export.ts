// The funding windows as a CSV file (issue #85). Rounds are worded as the page words them (web/Cards.tsx).
import { siteUrl } from "@aihot/backend/publication/links";
import type { FundingWindowRow } from "../contract.ts";

const HEADER = ["披露日期", "公司", "轮次标签", "筛选档位", "金额", "金额精度", "金额口径", "投资方", "赛道", "状态", "补充日期", "报道媒体", "标题", "摘要", "链接"];
const TIER = { exact: "确切", approximate: "约", fuzzy: "模糊" } as const;
const STATUS = { current: "已计入", pending: "日期待核", excluded: "已排除统计" } as const;

/**
 * Spreadsheets run a cell that starts with one of these as a formula, after any leading whitespace; TAB, CR and LF
 * count as leaders wherever they come first. A single quote in front keeps it text, in every column alike.
 */
const FORMULA = /^\s*[=+\-@＝＋－＠\t\r\n]/;

function cell(value: string): string {
  return `"${(FORMULA.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;
}

function line(row: FundingWindowRow): string[] {
  // An unspecified last round is worded apart from the label the model gave, as on the page.
  const unspecified = row.roundKey === "未标注";
  return [
    row.disclosedOn,
    row.company,
    unspecified ? "轮次未标注" : row.roundLabel,
    unspecified && row.filterBucket !== "未标注" ? `${row.filterBucket}（标签来自模型）` : row.filterBucket,
    row.amount ?? "",
    row.amountTier ? TIER[row.amountTier] : "",
    row.amountDisclosures.length > 0 ? "多源口径不一" : "",
    row.investors.join(" | "),
    row.sectors.join(" | "),
    STATUS[row.dateStatus],
    row.supplementedOn ?? "",
    row.publishers.join(" | "),
    row.title,
    row.summary ?? "",
    siteUrl(`/items/${row.id}`),
  ];
}

/** UTF-8 with a BOM so Excel reads the Chinese, CRLF lines, every cell quoted. Chinese only until `/en` is on (`lang` later). */
export function fundingCsv(rows: FundingWindowRow[]): string {
  return `\uFEFF${[HEADER, ...rows.map(line)].map((cells) => cells.map(cell).join(",")).join("\r\n")}\r\n`;
}
