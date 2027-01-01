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
