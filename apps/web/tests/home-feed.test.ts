// The front page has no feed of its own since 精选 was removed (#34): it sends readers to the whole feed
// (全部动态), keeping the filters and a search, in every language. No setting changes this.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ENGLISH } from "@aihot/contracts/english";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

let web: WebServer;

before(async () => { web = await startWebServer(fakeApi(() => undefined)); });
after(async () => { await web.stop(); });

const manual = (path: string) => fetch(`${web.origin}${path}`, { redirect: "manual" });

test("the front page redirects to /all and keeps the filters and a search", async () => {
  for (const [from, to] of [["/", "/all"], ["/?channel=news&category=funding", "/all?channel=news&category=funding"], ["/?q=chip", "/all?q=chip"]]) {
    const res = await manual(from!);
    assert.equal(res.status, 302, `${from}: ${web.logs()}`);
    assert.equal(res.headers.get("location"), to, from);
  }
  if (ENGLISH) {
    const en = await manual("/en?category=funding");
    assert.equal(en.status, 302, web.logs());
    assert.equal(en.headers.get("location"), "/en/all?category=funding");
  }
});
