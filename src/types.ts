export type PlatformName = "polymarket" | "kalshi" | "metaculus";

export interface UnifiedMarket {
  platform: PlatformName;
  id: string;
  tickerOrSlug: string;
  title: string;
  category: string;
  probabilityYes: number | null;
  yesBid: number | null;
  yesAsk: number | null;
  spread: number | null;
  volume24hUsd: number;
  liquidityUsd: number;
  closeTime: string | null;
  url: string;
  clobTokenIdYes?: string;
  strikeType?: "greater" | "less" | "between" | string;
  floorStrike?: number | null;
  capStrike?: number | null;
}

export interface OrderbookSummary {
  platform: "polymarket" | "kalshi";
  identifier: string;
  bestBid: number | null;
  bestAsk: number | null;
  midpoint: number | null;
  spread: number | null;
  spreadBps: number | null;
  bidDepthTop5Usd: number;
  askDepthTop5Usd: number;
}

export interface KellyEdgeAnalysis {
  modelProbYes: number;
  marketBuyYesPrice: number;
  marketBuyNoPrice: number;
  feeBps: number;
  recommendedSide: "YES" | "NO" | "PASS";
  edge: number;
  expectedValuePerDollar: number;
  fullKellyFraction: number;
  halfKellyFraction: number;
  quarterKellyFraction: number;
}

export interface CrossPlatformDivergence {
  similarityScore: number;
  absProbabilitySpread: number;
  marketA: UnifiedMarket;
  marketB: UnifiedMarket;
  consensusMid: number;
}

export interface WeatherBracketEvaluation {
  ticker: string;
  strikeType: string;
  floorStrike: number | null;
  capStrike: number | null;
  ensembleProb: number;
  gaussianSmoothedProb: number;
  blendedModelProb: number;
  marketYesBid: number | null;
  marketYesAsk: number | null;
  kellyAnalysis: KellyEdgeAnalysis | null;
}
