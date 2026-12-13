// The funding corrections page (issue #72, /admin/funding/corrections): find a row, correct it from one of its reports
// with a reason and evidence, see every report and day/week/month count the correction changes before submitting it,
// and revoke corrections and date verdicts. Engine admins only; writes carry the session's CSRF token.
import { useState, type ReactNode } from "react";
import { data, Form, useLoaderData, useRevalidator } from "react-router";
import { adminPageGet, GRAY_HEADERS } from "@aihot/web/lib/admin.server";
import { Link } from "@aihot/web/lib/link";
import { Badge, Button, Card, Field, Input, ReasonDialog, Select, Textarea } from "@aihot/web/features/admin/ui";
import { bj } from "@aihot/web/features/admin/format";
import type { FundingCorrectionKind, FundingCorrectionPreview, FundingCorrectionProposal, FundingCorrectionRow, FundingCorrectionsPage, FundingDateConflict, FundingFieldEvidence } from "../contract.ts";

export async function loader({ request }: { request: Request }) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const page = await adminPageGet<FundingCorrectionsPage>(request, `/api/admin/funding/corrections?${new URLSearchParams({ q })}`);
  return data(page, { headers: GRAY_HEADERS });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });
export const meta = () => [{ title: "融资纠错" }, { name: "robots", content: "noindex, nofollow" }];

type Kind = FundingCorrectionKind | "date";
const KINDS: Array<[Kind, string]> = [
  ["company", "公司名称"], ["round", "轮次"], ["amount", "金额"], ["investors", "投资方"], ["date", "日期"],
  ["merge", "与另一行合并"], ["split", "从本行拆出"], ["exclude", "排除统计"],
];
const KIND_NAME = Object.fromEntries(KINDS) as Record<Kind, string>;
const STATUS: Record<FundingCorrectionRow["status"], [string, "ok" | "warn" | "muted"]> = {
  current: ["计入", "ok"], pending: ["待核", "warn"], excluded: ["已排除", "muted"],
};
const STATE: Record<FundingCorrectionsPage["corrections"][number]["state"], [string, "ok" | "warn" | "muted" | "info" | "bad"]> = {
  applied: ["已生效", "ok"], stale: ["报道已变，待核", "warn"], waiting: ["等待重建", "info"], inactive: ["报道不在表中，未生效", "muted"], revoked: ["已撤销", "muted"],
};
const VERDICTS = [["pending", "待核"], ["historical", "旧闻（不计入）"], ["corrected", "更正披露日"], ["current", "确认为当前披露"]] as const;

function conflictText(c: FundingDateConflict) {
  switch (c.reason) {
    case "stated_earlier": return `原文称 ${c.on} 已宣布`;
    case "evidence_earlier": return `已有 ${c.on} 的披露`;
    case "same_round_earlier": return `同轮次 ${c.earlierOn} 已披露`;
    case "operator": return "人工待核";
    case "review_stale": return "报道已改，日期结论待重核";
    case "correction_stale": return `报道已改，${KIND_NAME[c.kind]}更正待重核`;
  }
}

const FIELD_NAME: Record<FundingFieldEvidence["field"], string> = { round: "轮次", amount: "金额", investor: "投资方" };

/** What the rules read from the report as it is now (#71): each field with its words, or why it is empty. */
function FieldEvidenceList({ evidence }: { evidence: FundingFieldEvidence[] }) {
  if (!evidence.length) return <div className="text-ui-caption-lg text-ink-4">字段证据：规则未从这篇报道读出融资字段</div>;
  return (
    <ul className="space-y-0.5 text-ui-caption-lg text-ink-3">
      {evidence.map((e, i) => {
        const value = !e.value ? null : "text" in e.value ? e.value.text : e.value.name ?? "未具名机构";
        return (
          <li key={`${e.field}-${i}`} className="break-words">
            <span className="text-ink-2">{FIELD_NAME[e.field]}：</span>
            {e.status === "read" ? value : <span className="text-amber-ink">{e.reason}</span>}
            {e.quote && <span className="text-ink-4"> · {e.quote.source === "title" ? "标题" : "摘要"}“{e.quote.text}”</span>}
          </li>
        );
      })}
    </ul>
  );
}

async function post<T>(csrf: string, path: string, body: unknown): Promise<{ ok: true; value: T } | { ok: false; status: number; message: string }> {
  try {
    const res = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    if (res.status === 401) window.location.href = `/api/auth/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    return res.ok ? { ok: true, value: json as T } : { ok: false, status: res.status, message: json?.detail ?? `请求失败（${res.status}）` };
  } catch {
    return { ok: false, status: 0, message: "网络错误，请稍后再试" };
  }
}

function RowLine({ row }: { row: FundingCorrectionRow | null }) {
  if (!row) return <span className="text-ink-4">不在任何一行（不计入）</span>;
  return (
    <span>
      {row.company} · {row.roundLabel} · {row.amount ?? "金额未披露"} · {row.disclosedOn} · {STATUS[row.status][0]}
      {row.investors.length > 0 && ` · ${row.investors.join("、")}`}
      {row.members.length > 1 && ` · ${row.members.length} 篇报道`}
    </span>
  );
}

function CorrectionForm({ csrf, articleId, title, initialKind, targetArticleId, onDone }: {
  csrf: string; articleId: string; title: string; initialKind: Kind; targetArticleId?: string; onDone: () => void;
}) {
  const [kind, setKind] = useState<Kind>(initialKind);
  const [value, setValue] = useState({ company: "", round: "", amount: "", tier: "exact", investors: "", target: targetArticleId ?? "", verdict: "pending", on: "" });
  const [reason, setReason] = useState("");
  const [url, setUrl] = useState("");
  const [quote, setQuote] = useState("");
  const [preview, setPreview] = useState<{ token: string; shown: FundingCorrectionPreview; proposal: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof value) => (e: { target: { value: string } }) => setValue((v) => ({ ...v, [key]: e.target.value }));

  const proposal = (): FundingCorrectionProposal => {
    const base = { articleId, reason, evidence: { ...(url.trim() ? { url: url.trim() } : {}), ...(quote.trim() ? { quote: quote.trim() } : {}) } };
    switch (kind) {
      case "company": return { ...base, kind, company: value.company };
      case "round": return { ...base, kind, round: value.round };
      case "amount": return { ...base, kind, amount: value.amount.trim() || null, tier: value.amount.trim() ? value.tier as "exact" : null };
      case "investors": return { ...base, kind, investors: value.investors.split(/[、,，\n]/).map((s) => s.trim()).filter(Boolean) };
      case "merge": return { ...base, kind, targetArticleId: value.target.trim() };
      case "date": return { ...base, kind, verdict: value.verdict as "pending", ...(value.on.trim() ? { evidenceOn: value.on.trim() } : {}) };
      default: return { ...base, kind };
    }
  };
  const current = JSON.stringify(proposal());

  async function runPreview() {
    setBusy(true);
    setMessage(null);
    const res = await post<FundingCorrectionPreview>(csrf, "/api/admin/funding/corrections/preview", proposal());
    setBusy(false);
    if (res.ok) setPreview({ token: res.value.token, shown: res.value, proposal: current });
    else { setPreview(null); setMessage(res.message); }
  }
  async function submit() {
    if (!preview) return;
    setBusy(true);
    const res = await post<{ id: number | null }>(csrf, "/api/admin/funding/corrections", { proposal: JSON.parse(preview.proposal), token: preview.token });
    setBusy(false);
    if (res.ok) { setMessage("已提交，融资表重建后生效"); setPreview(null); onDone(); }
    // A 409 means another operator or a revised report changed what the preview showed: preview again.
    else { setMessage(res.message); setPreview(null); }
  }

  const fields: Record<Kind, ReactNode> = {
    company: <Field label="更正后的公司名称"><Input value={value.company} onChange={set("company")} placeholder="如：深圳媲美科技" /></Field>,
    round: <Field label="更正后的轮次" hint="如 A轮、天使+轮、Pre-IPO轮、战略融资、新一轮"><Input value={value.round} onChange={set("round")} /></Field>,
    amount: (
      <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
        <Field label="更正后的金额" hint="留空表示金额未披露"><Input value={value.amount} onChange={set("amount")} placeholder="如：超100亿美元" /></Field>
        <Field label="精度"><Select value={value.tier} onChange={set("tier")}><option value="exact">精确</option><option value="approximate">约数</option><option value="fuzzy">模糊</option></Select></Field>
      </div>
    ),
    investors: <Field label="更正后的投资方" hint="用顿号或换行分隔；只写已核实的投资方，留空表示未披露"><Textarea value={value.investors} onChange={set("investors")} rows={2} /></Field>,
    merge: <Field label="另一行的任一报道 id" hint="两行都须在当前表中、成员和证据未变；疑似同笔只是提示，需另有证据"><Input value={value.target} onChange={set("target")} /></Field>,
    split: <p className="text-ui-label text-ink-3">这篇报道将离开所在的行，单独成为一行并单独计数。另一主体的多篇报道拆出后，可再把它们合并。</p>,
    exclude: <p className="text-ui-label text-ink-3">所在的整行不计入日、周、月笔数，在窗口里另列“已排除统计”；报道本身保持发布。</p>,
    date: (
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="日期结论"><Select value={value.verdict} onChange={set("verdict")}>{VERDICTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="证据日期" hint="YYYY、YYYY-MM 或 YYYY-MM-DD；旧闻和更正需要"><Input value={value.on} onChange={set("on")} placeholder="2016-03-07" /></Field>
      </div>
    ),
  };

  return (
    <Card title={<span>更正：<span className="font-normal text-ink-3">{title}</span></span>}>
      <div className="space-y-3">
        <Field label="更正什么">
          <Select value={kind} onChange={(e) => { setKind(e.target.value as Kind); setPreview(null); }}>
            {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </Field>
        {fields[kind]}
        <Field label="理由（写进审计记录）"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="证据网址" hint="官方公告或其他公开来源"><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" /></Field>
          <Field label="或报道原话" hint="须是这篇报道标题或摘要里的原话"><Input value={quote} onChange={(e) => setQuote(e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={runPreview} busy={busy && !preview}>预览影响</Button>
          <Button tone="primary" onClick={submit} busy={busy && !!preview} disabled={!preview || preview.proposal !== current}>提交更正</Button>
        </div>
        {message && <p role="status" className="text-ui-label text-ink-2">{message}</p>}
        {preview && preview.proposal === current && (
          <div className="space-y-3 rounded-control bg-bg-sunk/60 p-3">
            <div>
              <h3 className="text-ui-label-lg font-semibold text-ink">受影响的报道（{preview.shown.affected.length}）</h3>
              <ul className="mt-1 space-y-2">
                {preview.shown.affected.map((a) => (
                  <li key={a.articleId} className="text-ui-label text-ink-2">
                    <div className="font-medium text-ink">{a.title}</div>
                    <div>之前：<RowLine row={a.before} /></div>
                    <div>之后：<RowLine row={a.after} /></div>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="text-ui-label-lg font-semibold text-ink">笔数变化</h3>
              {preview.shown.windows.length === 0 ? <p className="text-ui-label text-ink-3">日、周、月笔数都不变</p> : (
                <ul className="mt-1 grid gap-1 text-ui-label text-ink-2 sm:grid-cols-3">
                  {preview.shown.windows.map((w) => (
                    <li key={`${w.kind}-${w.key}`} className="num">{{ daily: "日", weekly: "周", monthly: "月" }[w.kind]} {w.key}：{w.before} → {w.after}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

export default function FundingCorrections() {
  const page = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const [editing, setEditing] = useState<{ articleId: string; title: string; kind: Kind; target?: string } | null>(null);
  const [revoking, setRevoking] = useState<{ path: string; label: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-ui-heading-lg-sm font-semibold tracking-tight text-ink">融资纠错</h1>
        <p className="mt-1 text-ui-label-lg text-ink-3">
          更正公司、日期、轮次、金额、投资方，合并、拆分或排除统计。每次更正绑定到一篇报道的当前版本，提交前预览影响；报道本身不改。
        </p>
      </header>
      <Form method="get" className="flex flex-col gap-2 sm:flex-row">
        <Input name="q" defaultValue={page.q} placeholder="公司名、标题里的词或报道 id；留空列出待核、已排除、疑似同笔和已更正的行" aria-label="查找融资行" />
        <Button type="submit" className="shrink-0">查找</Button>
      </Form>
      {notice && <p role="status" className="text-ui-label text-ink-2">{notice}</p>}
      {editing && (
        <CorrectionForm key={`${editing.articleId}-${editing.kind}-${editing.target ?? ""}`} csrf={page.csrf} articleId={editing.articleId} title={editing.title}
          initialKind={editing.kind} targetArticleId={editing.target} onDone={() => revalidator.revalidate()} />
      )}
      <div className="space-y-3">
        {page.rows.length === 0 && <p className="text-ui-label text-ink-3">没有符合的行。</p>}
        {page.rows.map((row) => (
          <Card key={row.primaryArticleId} title={
            <span className="flex flex-wrap items-center gap-2">
              <span>{row.company} · {row.roundLabel} · {row.amount ?? "金额未披露"}</span>
              <Badge tone={STATUS[row.status][1]}>{STATUS[row.status][0]}</Badge>
              {!row.current && <Badge tone="warn" title="有成员或引用证据在重建后撤回或修改">等待重建</Badge>}
            </span>
          } right={<span className="num text-ui-caption-lg text-ink-3">{row.disclosedOn}</span>}>
            <div className="space-y-2 text-ui-label text-ink-2">
              {row.investors.length > 0 && <p>投资方：{row.investors.join("、")}</p>}
              {row.conflicts.length > 0 && <p>待核原因：{row.conflicts.map(conflictText).join("；")}</p>}
              {row.corrections.length > 0 && (
                <p className="flex flex-wrap gap-1.5">{row.corrections.map((c) => (
                  <Badge key={`${c.id}-${c.state}`} tone={c.state === "applied" ? "ok" : "warn"}>#{c.id} {KIND_NAME[c.kind]}{c.state === "stale" ? "（待重核）" : ""}</Badge>
                ))}</p>
              )}
              {row.candidates.map((c) => (
                <p key={`${c.basis}-${c.other.articleId}`} className="flex flex-wrap items-center gap-2">
                  <span>疑似同笔（仅提示）：{c.other.company} · {c.other.on} · {c.basis === "name_overlap" ? "名称包含" : "金额相同"}</span>
                  <Button size="sm" onClick={() => setEditing({ articleId: row.primaryArticleId, title: row.members[0]?.title ?? "", kind: "merge", target: c.other.articleId })}>核实后合并…</Button>
                </p>
              ))}
              {row.staleCandidates > 0 && (
                <p className="text-ink-3">
                  <Badge tone="muted">提示已失效</Badge> {row.staleCandidates} 条疑似同笔提示所涉的{row.current ? "另一行" : "本行"}在重建后有报道撤回、修改或不再计入，暂不显示，重建后重新判断
                </p>
              )}
              <ul className="divide-y divide-line-soft border-t border-line-soft">
                {row.members.map((m) => (
                  <li key={m.articleId} className="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <Link to={`/items/${m.articleId}`} className="font-medium text-ink hover:text-accent">{m.title}</Link>
                      <div className="text-ui-caption-lg text-ink-4">
                        {m.publisher} · {bj(m.publishedAt, true)} · 版本 {m.revision} · <Link to={`/admin/content/${m.articleId}`} className="underline">文章修正</Link>
                      </div>
                      <FieldEvidenceList evidence={m.evidence} />
                    </div>
                    <Button size="sm" className="self-start" onClick={() => setEditing({ articleId: m.articleId, title: m.title, kind: "company" })}>以此报道更正…</Button>
                  </li>
                ))}
              </ul>
            </div>
          </Card>
        ))}
      </div>
      <Card title={`更正记录（${page.corrections.length}）`}>
        {page.corrections.length === 0 ? <p className="text-ui-label text-ink-3">还没有更正。</p> : (
          <ul className="divide-y divide-line-soft">
            {page.corrections.map((c) => (
              <li key={c.id} className="flex flex-col gap-1.5 py-2.5 text-ui-label text-ink-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">#{c.id} {KIND_NAME[c.kind]}</span>
                    <Badge tone={STATE[c.state][1]}>{STATE[c.state][0]}</Badge>
                    <span className="text-ink-4">{c.actor} · {bj(c.createdAt, true)}</span>
                  </div>
                  <div>报道：<Link to={`/items/${c.articleId}`} className="underline">{c.title ?? c.articleId}</Link>（版本 {c.version.revision}{c.versionCurrent ? "" : "，报道已修改"}）{c.targetArticleId && <> ＋ <Link to={`/items/${c.targetArticleId}`} className="underline">另一行</Link></>}</div>
                  {Object.keys(c.value).length > 0 && <div>更正为：{JSON.stringify(c.value)}</div>}
                  <div>理由：{c.reason}</div>
                  <div className="break-all">证据：{c.evidence.url && <a href={c.evidence.url} target="_blank" rel="noopener noreferrer nofollow" className="underline">{c.evidence.url}</a>}{c.evidence.quote && ` “${c.evidence.quote}”`}{!c.versionCurrent && <span className="text-ink-4">（报道已修改，原引文不再显示）</span>}</div>
                  {c.revokedAt && <div className="text-ink-4">{c.revokedBy} 于 {bj(c.revokedAt, true)} 撤销：{c.revokeReason}</div>}
                </div>
                {!c.revokedAt && <Button size="sm" tone="danger" className="self-start" onClick={() => setRevoking({ path: `/api/admin/funding/corrections/${c.id}/revoke`, label: `#${c.id} ${KIND_NAME[c.kind]}` })}>撤销</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title={`日期结论（${page.dateReviews.length}）`}>
        {page.dateReviews.length === 0 ? <p className="text-ui-label text-ink-3">还没有日期结论。</p> : (
          <ul className="divide-y divide-line-soft">
            {page.dateReviews.map((d) => (
              <li key={d.articleId} className="flex flex-col gap-1.5 py-2.5 text-ui-label text-ink-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <div><span className="font-medium text-ink">{VERDICTS.find(([v]) => v === d.verdict)?.[1] ?? d.verdict}</span> · <Link to={`/items/${d.articleId}`} className="underline">{d.title ?? d.articleId}</Link>（版本 {d.revision}）</div>
                  <div>理由：{d.reason}{d.evidenceOn && ` · 证据日期 ${d.evidenceOn}`}</div>
                  {d.evidenceUrl && <div className="break-all"><a href={d.evidenceUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline">{d.evidenceUrl}</a></div>}
                  <div className="text-ink-4">{d.actor} · {bj(d.updatedAt, true)}</div>
                </div>
                <Button size="sm" tone="danger" className="self-start" onClick={() => setRevoking({ path: `/api/admin/funding/date-reviews/${d.articleId}/revoke`, label: "日期结论" })}>撤销</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ReasonDialog open={!!revoking} title={`撤销${revoking?.label ?? ""}`} description="撤销后下一次重建按报道本身重新得出这一行；撤销会写进审计记录。" confirmLabel="撤销" danger
        onClose={() => setRevoking(null)}
        onSubmit={async (reason) => {
          const res = await post(page.csrf, revoking!.path, { reason });
          setNotice(res.ok ? "已撤销，融资表重建后生效" : res.message);
          revalidator.revalidate();
        }} />
    </div>
  );
}
