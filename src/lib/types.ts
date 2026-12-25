export type TransactionType = "BUY" | "SELL" | "DEPOSIT" | "WITHDRAW";

export type AssetType = "STOCK" | "ETF" | "BOND" | "MUTUAL_FUND" | "CRYPTO";

export interface PortfolioValuationPoint {
  date: string;
  totalMarketValue: number;
  totalCostBasis: number;
  unrealizedPnL: number;
  // Everything bought (with fees) and received for sales (after fees) from the
  // first trade up to this point.
  purchasesToDate: number;
  proceedsToDate: number;
}

export interface TransactionRecord {
  id: string;
  executedAt: string;
  ticker: string;
  assetName: string;
  type: TransactionType;
  // In today's shares.
  quantity: number;
  pricePerShare: number;
  // As stored, before the splits after the trade. An edit starts from these.
  asTraded: { quantity: number; pricePerShare: number };
  grossValue: number;
  totalFees: number;
  netValue: number;
  currency: string;
}

// A trade as it was entered, in the shares of its own day.
export interface TradeDetails {
  ticker: string;
  assetName: string;
  currency: string;
  type: TransactionType;
  date: string;
  quantity: number;
  pricePerShare: number;
  fee: number;
}

// "3 new shares for 1 old". It counts until it is removed.
export interface SplitDetails {
  id: string;
  ticker: string;
  assetName: string;
  newShares: number;
  oldShares: number;
  effectiveDate: string;
  counts: boolean;
}

// What the forms need to know of a split that counts.
export type RecordedSplit = Pick<SplitDetails, "ticker" | "newShares" | "oldShares" | "effectiveDate">;

export type LedgerChange = { id: string; changedAt: string } & (
  | { kind: "edited"; before: TradeDetails; after: TradeDetails }
  | { kind: "removed"; before: TradeDetails }
  | { kind: "split recorded" | "split removed"; split: SplitDetails }
);

export interface TopTradedAsset {
  ticker: string;
  name: string;
  totalVolume: number;
  tradeCount: number;
  lastPrice: number;
  // Null when there is no live quote.
  changePercent: number | null;
  currency: string;
}

export interface PortfolioSummary {
  totalValue: number;
  totalCostBasis: number;
  unrealizedPnL: number;
  realizedPnL: number;
  lifetimePnL: number;
  lifetimeReturnPct: number;
  holdingsCount: number;
  currency: string;
  // Rupiah for one dollar, or null when nothing had to be converted.
  exchangeRate: number | null;
}
