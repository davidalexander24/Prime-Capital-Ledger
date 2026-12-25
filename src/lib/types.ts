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
  quantity: number;
  pricePerShare: number;
  grossValue: number;
  totalFees: number;
  netValue: number;
  currency: string;
}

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
