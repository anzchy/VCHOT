// What the site's modules add to the web pages (site/modules/index.ts).
import type { WebModule } from "@aihot/web/modules";
import funding from "@aihot/funding/web";
import landscape from "@aihot/landscape/web";

export const WEB_MODULES: readonly WebModule[] = [funding, landscape];
