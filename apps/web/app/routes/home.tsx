import { redirect } from "react-router";
import type { Route } from "./+types/home";
import { pagePathname } from "../lib/api.server";
import { localeOf, localizePath } from "../lib/i18n";

// The site shows everything it collects and selects nothing (ADR-0002, #34): the front page is the whole feed,
// 全部动态. Filters and a search travel with the reader, so old links land on the same results.
export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  throw redirect(localizePath(`/all${url.search}`, localeOf(pagePathname(request))));
}
