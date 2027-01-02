// Asking a model about a funding (issue #100, ADR-0004), against a local stub: what it is sent, and that an answer
// that never came is none. Companies and reports are invented.
import { company } from "./fixtures.ts";
import { stub, tag } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { modelFor } from "@aihot/backend/editorial/models";
import { installModules } from "@aihot/backend/modules";
import { failureKind } from "@aihot/backend/providers/receipts";
import { askPlacement } from "../backend/place.ts";
import type { Landscape } from "../backend/roster.ts";
import landscape from "../server.ts";

const ROBOTS: Landscape = {
  slug: "robots", name: "机器人", version: "2026-12-02", sectors: ["具身智能"],
  segments: [{ id: "body", name: "本体", includes: "整机", excludes: "零部件" }, { id: "hand", name: "灵巧手", includes: "仿人手", excludes: "通用夹爪" }],
  companies: [
    company("chengyin", "澄音科技", { fullName: "上海澄音科技有限公司", aliases: ["澄音"], website: "https://www.chengyin.example/zh" }),
    company("qingfan", "青帆机器人"),
  ],
};
const ANSWER = JSON.stringify({ company: { answer: "none", id: null, quote: null }, segment: { answer: "insufficient", primary: null, related: [], quote: null } });
let reply: () => unknown = () => undefined;
const asked: Array<{ messages: Array<{ role: string; content: string }> }> = [];
const provider = await stub((_hit, { body }) => { asked.push(JSON.parse(body)); return reply(); });
const said = (content: string | null, finish_reason = "stop") => ({ choices: [{ message: { content }, finish_reason }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "test-key";
after(async () => { await provider.close(); await closeDb(); });

/** Asks about a funding of its own, again with each call. */
function asker({ summary = "Lumi主要研发灵巧手。" as string | null } = {}) {
  const subject = `place-${tag()}`;
  const funding = { company: "Lumi", legal: null, title: `Lumi完成数千万元A轮融资（${subject}）`, summary };
  return { subject, funding, ask: () => askPlacement({ landscape: ROBOTS, funding, model: "deepseek-flash", purpose: "landscape_place", subject }) };
}

test("the model gets the rules, the roster and the segments apart from the report, which is only in the user's message", async () => {
  reply = () => said(ANSWER);
  const { ask, funding, subject } = asker({ summary: null });
  const { content, reused } = await ask();
  assert.deepEqual([content, reused], [ANSWER, false]);
  const [system, user] = asked.at(-1)!.messages;
  assert.equal(system!.role, "system");
  for (const told of ["「机器人」", "不可信数据", "chengyin｜澄音科技｜上海澄音科技有限公司、澄音｜chengyin.example", "qingfan｜青帆机器人｜｜", "hand｜灵巧手｜纳入：仿人手｜排除：通用夹爪"]) {
    assert.ok(system!.content.includes(told), told);
  }
  assert.ok(!system!.content.includes(subject));
  assert.equal(user!.role, "user");
  assert.deepEqual(JSON.parse(user!.content), { company: "Lumi", title: funding.title, summary: "" });
});

test("the step's model is the site's default until the deployment names another", async (t) => {
  installModules([landscape]);
  t.after(() => { installModules([]); delete process.env.LANDSCAPE_PLACE_MODEL; });
  assert.equal(await modelFor("landscapePlace"), "default");
  process.env.LANDSCAPE_PLACE_MODEL = "deepseek-flash";
  assert.equal(await modelFor("landscapePlace"), "deepseek-flash");
});

test("an empty or cut-off answer and a broken response are no answer: the receipt fails, and asking again is a new request", async (t) => {
  // A provider's gateway page: a 200 that is not JSON.
  let pages = 0;
  const gateway = createServer((_req, res) => { pages++; res.end("<html>busy</html>"); });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => gateway.close(resolve)));
  const cases: Array<[what: string, reply: (() => unknown) | null, says: RegExp]> = [
    ["empty", () => said(""), /没有答案：回答是空的/],
    ["only spaces", () => said(" \n"), /没有答案：回答是空的/],
    ["null", () => said(null), /没有答案：回答是空的/],
    ["cut off", () => said(ANSWER.slice(0, 40), "length"), /没有答案：.*截断/],
    ["cut off where it happens to parse", () => said(ANSWER, "length"), /没有答案：.*截断/],
    ["spent on reasoning", () => said("", "length"), /finish_reason=length.*没有答案/],
    ["an error in a 200", () => ({ error: { code: "internal", message: "busy" } }), /没有答案：回答是空的/],
    ["not JSON", null, /没有答案：回答是空的/],
  ];
  for (const [what, answer, says] of cases) {
    process.env.DEEPSEEK_BASE_URL = answer ? `${provider.url}/v1` : `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`;
    if (answer) reply = answer;
    const sent = () => provider.hits() + pages;
    const { ask, subject } = asker();
    const before = sent();
    await assert.rejects(ask(), (error: Error) => failureKind(error) === "unusable" && says.test(error.message), what);
    assert.deepEqual((await sql`SELECT status, error FROM receipts WHERE subject = ${subject}`).map(({ status, error }) => [status, says.test(error)]), [["failed", true]], what);
    process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
    reply = () => said(ANSWER);
    const again = await ask();
    assert.deepEqual([again.content, again.reused, sent() - before], [ANSWER, false, 2], what);
    assert.equal((await ask()).reused, true, "an answer that came is not paid for again");
  }
});

test("an answer that breaks the rules is still an answer: it is kept and not asked for again", async () => {
  reply = () => said("我认为它属于灵巧手。");
  const { ask, subject } = asker();
  assert.equal((await ask()).content, "我认为它属于灵巧手。");
  assert.equal((await ask()).reused, true);
  assert.deepEqual((await sql`SELECT status, attempts FROM receipts WHERE subject = ${subject}`).map((row) => ({ ...row })), [{ status: "received", attempts: 1 }]);
});
