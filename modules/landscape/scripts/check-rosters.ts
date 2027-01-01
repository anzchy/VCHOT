// Check the landscapes' rosters and list what their companies still lack. Fails when a roster breaks a rule.
//   npm run check-rosters -w @aihot/landscape [-- <directory of roster files>]
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadRosters, type Landscape, type RosterCompany } from "../backend/roster.ts";

const LACKS: Array<[string, (company: RosterCompany) => boolean]> = [
  ["no source", (company) => !company.sources.length],
  ["no website", (company) => !company.website],
  ["no legal name", (company) => !company.fullName],
  ["never checked", (company) => !!company.pending],
];

function report({ slug, name, version, segments, companies }: Landscape): string {
  const counts = segments.map((segment) => `${segment.name} ${companies.filter((company) => company.primary === segment.id).length}`);
  return [
    `${slug} ${name}, version ${version}`,
    `  ${companies.length} companies: ${counts.join(", ")}`,
    ...LACKS.map(([what, lacks]) => {
      const names = companies.filter(lacks).map((company) => company.shortName);
      return `  ${what} (${names.length}): ${names.join("、") || "-"}`;
    }),
  ].join("\n");
}

// npm runs this in the module's folder; INIT_CWD is the one the command was typed in.
const typedIn = process.env.npm_lifecycle_event === "check-rosters" && process.env.INIT_CWD || process.cwd();
const [dir] = parseArgs({ allowPositionals: true }).positionals;
try {
  console.log(loadRosters(dir ? pathToFileURL(path.resolve(typedIn, dir)) : undefined).map(report).join("\n"));
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
