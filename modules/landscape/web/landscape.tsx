// The gray landscape list (/preview/landscape), for previewers only. Nothing keeps it (GRAY_HEADERS) and the
// browser never reuses its data (shouldRevalidate), so every visit reads the api.
import { data } from "react-router";
import { grayGet, GRAY_HEADERS } from "@aihot/web/lib/admin.server";
import { L, localeOf, translator, useT } from "@aihot/web/lib/i18n";
import { pageMeta } from "@aihot/web/lib/seo";
import { EmptyState, ReadingLayout } from "@aihot/web/components/ui/Page";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { LandscapeIndex } from "../contract.ts";

export const handle: Screen = { name: L("图谱", "Landscape") };

export async function loader({ request }: { request: Request }) {
  return data(await grayGet<LandscapeIndex>(request, "/api/landscape"), { headers: GRAY_HEADERS });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export const shouldRevalidate = () => true;

export function meta({ location }: { location: { pathname: string } }) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  return pageMeta({ locale, title: t("图谱（预览）", "Landscape (preview)"), path: "/preview/landscape", noindex: true, nofollow: true });
}

export default function LandscapePreview() {
  const t = useT();
  return (
    <>
      <PhoneBar title={t("图谱", "Landscape")} />
      <ReadingLayout>
        <header className="pb-5">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">{t("图谱（预览）", "Landscape (preview)")}</h1>
        </header>
        <div className="card">
          <EmptyState title={t("还没有图谱", "No landscapes yet")}>{t("名录收录以后，这里按产业链环节列出公司。", "Once a roster is in place, companies are listed here by their place in the value chain.")}</EmptyState>
        </div>
      </ReadingLayout>
    </>
  );
}
