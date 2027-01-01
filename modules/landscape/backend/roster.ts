// The landscapes and the companies each one lists (ADR-0004): versioned files, one per landscape, changed by review.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEGAL_NAME, nameKey, namesOf, titleLegalName } from "@aihot/contracts/company-names";
import { isValidDate } from "@aihot/contracts/time";
import { TOPIC_TAGS } from "@aihot/industry/taxonomy";

/** A place in the value chain. The id is stable: matches and operators' decisions refer to it. */
export interface Segment {
  id: string;
  name: string;
  /** What belongs here, and what does not: read by people and by the model that places a company. */
  includes: string;
  excludes: string;
}

export interface RosterCompany {
  id: string;
  shortName: string;
  /** The legal name as registered (…有限公司), the form fundings' are read in; null while no source gives it. */
  fullName: string | null;
  aliases: string[];
  /** The segment the company and its fundings are counted in. */
  primary: string;
  /** Other segments it can be found in, without being counted there. */
  related: string[];
  website: string | null;
  sources: string[];
  /** The day (Beijing) its segments were last checked against what it does. */
  reviewedOn?: string;
  /** 待查证: never checked; it sits in the segment the starting list gave it. */
  pending?: true;
  /** 垂类: robots for one trade only. */
  vertical?: true;
}

export interface Landscape {
  /** The topic page's slug. */
  slug: string;
  name: string;
  /** The day (Beijing) of the last change to this file, shown as the landscape's as-of date. */
  version: string;
  /** A funding with one of these sector tags belongs to the landscape; the tag says nothing of its segment. */
  sectors: string[];
  segments: Segment[];
  companies: RosterCompany[];
}

/** The names a company is matched on, as the fundings' are (contracts/company-names.ts). */
export function companyNames({ fullName, shortName, aliases }: RosterCompany): string[] {
  return [...new Set([fullName ?? "", shortName, ...aliases].flatMap((name) => namesOf(name, "")))];
}

/** Its full legal name as a funding's `legal` gives it, or null while the roster has none. */
export function companyLegal({ fullName }: RosterCompany): string | null {
  const legal = titleLegalName(fullName ?? "");
  return legal && nameKey(legal);
}

const repeated = (values: string[]) => [...new Set(values.filter((value, i) => values.indexOf(value) !== i))];

const ROSTERS = new URL("../rosters/", import.meta.url);

/** Every landscape in a folder, the site's own unless told otherwise, by file name. Throws with all that is wrong, so a broken roster is never used. */
export function loadRosters(dir = ROSTERS): Landscape[] {
  const folder = fileURLToPath(dir);
  const problems: string[] = [];
  const read = readdirSync(folder).filter((file) => file.endsWith(".json")).sort().flatMap((file) => {
    try {
      return [{ file, landscape: JSON.parse(readFileSync(path.join(folder, file), "utf8")) as Landscape }];
    } catch (err) {
      problems.push(`${file}: cannot be read as JSON: ${err instanceof Error ? err.message : err}`);
      return [];
    }
  });
  if (!read.length && !problems.length) problems.push(`no roster files (*.json) in ${folder}`);
  for (const { file, landscape } of read) {
    if (isId(landscape?.slug) && file !== `${landscape.slug}.json`) problems.push(`${file}: holds the landscape "${landscape.slug}", so it must be ${landscape.slug}.json`);
  }
  const landscapes = read.map(({ landscape }) => landscape);
  problems.push(...rosterProblems(landscapes, read.map(({ file }) => file)));
  if (problems.length) throw new Error(`The landscape rosters cannot be used:\n${problems.join("\n")}`);
  return landscapes;
}

/** What is wrong with the rosters, one line each; empty when they can be used. `files` names the ones whose slug cannot. */
export function rosterProblems(landscapes: Landscape[], files = landscapes.map((_, i) => `landscape ${i + 1}`)): string[] {
  const malformed = landscapes.flatMap((landscape, i) => shapeProblems(landscape, files[i]!));
  if (malformed.length) return malformed;
  return [
    ...repeated(landscapes.map((landscape) => landscape.slug)).map((slug) => `${slug}: the slug is used twice`),
    ...landscapes.flatMap(landscapeProblems),
    ...landscapes.flatMap((one, i) => landscapes.slice(i + 1).flatMap((other) => one.slug === other.slug ? [] : sharedCompanyProblems(one, other))),
  ];
}

const isObject = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown) => typeof value === "string" && value !== "" && value === value.trim();
const isLegalName = (value: unknown) => isText(value) && new RegExp(`^${LEGAL_NAME}$`).test((value as string).normalize("NFKC"));
const isId = (value: unknown) => typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isDay = (value: unknown) => typeof value === "string" && isValidDate(value);
const isUrl = (value: unknown) => typeof value === "string" && /^https?:\/\/\S+$/.test(value) && URL.canParse(value);
const orNull = (is: (value: unknown) => boolean) => (value: unknown) => value === null || is(value);
/** A field left out unless it says something: a mark is true or absent. */
const optional = (is: (value: unknown) => boolean) => (value: unknown) => value === undefined || is(value);
const isMark = optional((value) => value === true);
const listOf = (is: (value: unknown) => boolean) => (value: unknown) => Array.isArray(value) && value.every(is) && new Set(value).size === value.length;

/** Every field there is, and what it must be; a field not named here is a misspelt one. */
type Shape<T> = { [field in keyof T]-?: (value: unknown) => boolean };
const SEGMENT: Shape<Segment> = { id: isId, name: isText, includes: isText, excludes: isText };
const COMPANY: Shape<RosterCompany> = {
  id: isId, shortName: isText, fullName: orNull(isLegalName), aliases: listOf(isText), primary: isText, related: listOf(isText), website: orNull(isUrl), sources: listOf(isUrl),
  reviewedOn: optional(isDay), pending: isMark, vertical: isMark,
};
const isFilled = (value: unknown) => Array.isArray(value) && value.length > 0;
const LANDSCAPE: Shape<Landscape> = {
  slug: isId, name: isText, version: isDay, sectors: (value) => isFilled(value) && listOf(isText)(value), segments: isFilled, companies: isFilled,
};

/** The fields a file lacks or misspells, before anything reads them. An unknown fact is written as null or [], not left out. */
function shapeProblems(landscape: Landscape, file: string): string[] {
  const check = <T extends object>(at: string, item: T, shape: Shape<T>) => !isObject(item) ? [`${at}: is not an object: ${JSON.stringify(item)}`] : [
    ...Object.entries(shape as Record<string, (value: unknown) => boolean>).flatMap(([field, is]) => {
      const value = (item as Record<string, unknown>)[field];
      return is(value) ? [] : [`${at}: ${field} is missing or malformed: ${JSON.stringify(value)}`];
    }),
    ...Object.keys(item).filter((field) => !Object.hasOwn(shape, field)).map((field) => `${at}: there is no field "${field}"`),
  ];
  const slug = isId(landscape?.slug) ? landscape.slug : file;
  const own = check(slug, landscape, LANDSCAPE);
  return own.length ? own : [
    ...landscape.segments.flatMap((segment, i) => check(`${slug}, segment ${isId(segment?.id) ? segment.id : i + 1}`, segment, SEGMENT)),
    ...landscape.companies.flatMap((company, i) => check(isId(company?.id) ? `${slug}/${company.id}` : `${slug}, company ${i + 1}`, company, COMPANY)),
  ];
}

/** The tags a funding's sectors are taken from. */
const TAGS = new Set<string>(TOPIC_TAGS);

function landscapeProblems({ slug, version, sectors, segments, companies }: Landscape): string[] {
  const problems: string[] = [];
  for (const sector of sectors) if (!TAGS.has(sector)) problems.push(`${slug}: sector "${sector}" is not a tag of industry/taxonomy.ts, so no funding has it`);
  for (const name of repeated(segments.map((segment) => segment.name))) problems.push(`${slug}: two segments are named "${name}"`);
  const known = new Set(segments.map((segment) => segment.id));
  for (const id of repeated(segments.map((segment) => segment.id))) problems.push(`${slug}: segment "${id}" is listed twice`);
  for (const id of repeated(companies.map((company) => company.id))) problems.push(`${slug}/${id}: the id is used twice`);
  for (const { id, shortName, aliases, primary, related, reviewedOn, pending, sources } of companies) {
    const at = `${slug}/${id}`;
    for (const name of [shortName, ...aliases]) {
      if (!namesOf(name, "").length) problems.push(`${at}: no funding can be matched on the name "${name}"`);
    }
    if (!known.has(primary)) problems.push(`${at}: primary segment "${primary}" is not in this landscape`);
    for (const segment of related) {
      if (!known.has(segment)) problems.push(`${at}: related segment "${segment}" is not in this landscape`);
      else if (segment === primary) problems.push(`${at}: "${segment}" is both primary and related`);
    }
    if (!reviewedOn === !pending) problems.push(`${at}: needs either reviewedOn or pending, not ${pending ? "both" : "neither"}`);
    else if (reviewedOn) {
      if (reviewedOn > version) problems.push(`${at}: reviewedOn ${reviewedOn} is after the file's version ${version}`);
      // Only the starting list's unchecked companies may still lack one (docs/landscape-plan.md).
      if (!sources.length) problems.push(`${at}: a reviewed company needs a source`);
    }
  }
  const named = new Map<string, string>();
  for (const company of companies) for (const name of companyNames(company)) {
    const other = named.get(name);
    if (other) problems.push(`${slug}/${company.id}: shares the name "${name}" with ${other}`);
    else named.set(name, company.id);
  }
  return problems;
}

/** What a company is, wherever it is listed; its segments and review day are each landscape's own. */
const FACTS = ["shortName", "fullName", "aliases", "website", "sources"] as const;

/** A company may be listed once in each landscape: under one id, with the same facts. */
function sharedCompanyProblems(one: Landscape, other: Landscape): string[] {
  const comparable = (value: string | string[] | null) => JSON.stringify(Array.isArray(value) ? value.toSorted() : value);
  return one.companies.flatMap((a) => other.companies.flatMap((b) => {
    const pair = `${one.slug}/${a.id} and ${other.slug}/${b.id}`;
    if (a.id === b.id) {
      return FACTS.filter((field) => comparable(a[field]) !== comparable(b[field])).map((field) => `${pair}: ${field} differs`);
    }
    const names = companyNames(b);
    const shared = companyNames(a).filter((name) => names.includes(name));
    // Different legal names make two companies, whatever short name they share (ADR-0004).
    const [legalA, legalB] = [companyLegal(a), companyLegal(b)];
    if (!shared.length || (legalA && legalB && legalA !== legalB)) return [];
    return [`${pair}: share the name "${shared.join('", "')}"; one company has one id in every landscape`];
  }));
}
