/** Admin-only operational accounting. Day keys always use Asia/Shanghai. */
export interface CollectionFundingArticle {
  roundIds: number[];
  reason: string | null;
}
export interface CollectionFunding {
  articles: Record<string, CollectionFundingArticle>;
  rounds: Array<{ id: number; disclosedOn: string; articleIds: string[] }>;
  sources: Array<{ sourceId: string; rounds: number; uniqueRounds: number }>;
  publishers: Array<{
    publisher: string;
    rounds: number;
    uniqueRounds: number;
  }>;
}
export interface CollectionCost {
  /** One publisher attribution per attempt; discovery pages do not multiply spend. */
  sourceId: string | null;
  service: string;
  model: string;
  currency: string | null;
  basis: "actual" | "estimated" | "unpriced";
  /** Recorded estimate or the explicit current tariff used for fallback. */
  tariff: string | null;
  attempts: number;
  amount: number | null;
}
export interface CollectionOutcomes {
  day: string;
  articles: Array<{
    id: string;
    revision: number;
    title: string;
    url: string;
    publisherId: string;
    discoveries: Array<{ sourceId: string; at: string }>;
    processingState: string;
    processingReason:
      | "extract-timeout"
      | "provider-refused"
      | "budget-wait"
      | "receipt-unknown"
      | "extract-failed"
      | "processing-failed"
      | "processing-blocked"
      | "processing-skipped"
      | "retry-scheduled"
      | null;
    retryOutcome: "scheduled" | "failed" | "recovered" | "none";
    retryFailures: number;
    retryAt: string | null;
    category: string | null;
    publication: string;
    funding: CollectionFundingArticle | null;
  }>;
  funding: CollectionFunding | null;
  costs: {
    day: CollectionCost[];
    month: CollectionCost[];
    budget: {
      currency: "CNY";
      amount: 100;
      scope: "model-only";
      month: string;
    };
  };
}
