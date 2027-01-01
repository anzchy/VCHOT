/** GET /api/landscape: the landscapes this site has. */
export interface LandscapeIndex {
  landscapes: LandscapeSummary[];
}

export interface LandscapeSummary {
  slug: string;
  name: string;
  /** The day (Beijing) of the roster's last change. */
  asOf: string;
  /** How many companies it lists. */
  companies: number;
}

/**
 * GET /api/landscape/<slug>: a landscape as it is now. Companies are counted each once and confirmed fundings each
 * once, in the company's primary segment only, so the segments add up to the totals.
 */
export interface LandscapeDetail {
  slug: string;
  name: string;
  asOf: string;
  /** The first and last day (Beijing, both included) of the fundings below, by disclosure: 30 days, the last one today. */
  window: { start: string; end: string };
  /** How many companies were last reviewed more than three months ago; those never reviewed (pending) are not among them. */
  overdue: number;
  totals: LandscapeCounts;
  /** In the roster's order, as are the companies. */
  segments: LandscapeSegment[];
  companies: LandscapeCompany[];
}

export interface LandscapeCounts {
  companies: number;
  /** Fundings confirmed for them. */
  confirmed: number;
}

export interface LandscapeSegment extends LandscapeCounts {
  id: string;
  name: string;
  includes: string;
  excludes: string;
}

export interface LandscapeCompany {
  id: string;
  shortName: string;
  fullName: string | null;
  aliases: string[];
  /** Segment ids: the one it is counted in, and the others it can be found in. */
  primary: string;
  related: string[];
  /** 待查证: its segments were never checked. */
  pending: boolean;
  /** 垂类: robots for one trade only. */
  vertical: boolean;
  /** The day its segments were last checked; null while pending. */
  reviewedOn: string | null;
  /** Newest first, each a round of its own; empty when it has none. */
  fundings: LandscapeCompanyFunding[];
}

export interface LandscapeCompanyFunding {
  tier: "confirmed";
  /** The round as its report writes it. */
  roundLabel: string;
  disclosedOn: string;
  /** The funding's item page on this site. */
  url: string;
}
