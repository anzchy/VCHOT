// HOME_IS_ALL=true makes the front page a redirect to the whole feed (全部动态) that keeps the filters; without
// it the front page is the selection as before, and only a search is sent to /all.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

const timeline = { cards: [], nextCursor: null, dayCounts: {}, hot: [], filters: { category: null, channel: null, tag: null } };
let all: WebServer;
let selection: WebServer;

before(async () => {
  all = await startWebServer(fakeApi((url) => (url.pathname === "/api/site/timeline" ? timeline : undefined)), { HOME_IS_ALL: "true" });
  selection = await startWebServer(fakeApi((url) => (url.pathname === "/api/site/timeline" ? timeline : undefined)), { HOME_IS_ALL: "false" });
});
after(async () => { await all.stop(); await selection.stop(); });

const manual = (web: WebServer, path: string) => fetch(`${web.origin}${path}`, { redirect: "manual" });

test("with HOME_IS_ALL=true the front page redirects to /all and keeps the filters", async () => {
  const filtered = await manual(all, "/?channel=news&category=funding");
  assert.equal(filtered.status, 302, all.logs());
  assert.equal(filtered.headers.get("location"), "/all?channel=news&category=funding");
  const bare = await manual(all, "/");
  assert.equal(bare.status, 302);
  assert.equal(bare.headers.get("location"), "/all");
});

test("without it the front page is the selection, and only a search is sent to /all", async () => {
  const home = await manual(selection, "/?channel=news");
  assert.equal(home.status, 200, selection.logs());
  const search = await manual(selection, "/?q=chip");
  assert.equal(search.status, 302);
  assert.equal(search.headers.get("location"), "/all?q=chip");
});
