export interface KellyInput {
  modelProbYes: number;
  yesBid: number | null;
  yesAsk: number | null;
  fallbackMid: number | null;
  feeBps?: number;
  minEdge?: number;
}

export interface KellyResult {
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

export interface OrderbookLevel {
  price: number;
  size: number;
}

export function roundTo(n: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

export function normalCdf(z: number): number {
  // Abramowitz & Stegun erf approximation accurate to ~1.5e-7
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1.0 / (1.0 + 0.3275911 * x);
  const y =
    1.0 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-x * x);
  return 0.5 * (1.0 + sign * y);
}

/**
 * Compute executable Polymarket CLOB top-of-book & depth.
 * Note: Polymarket CLOB returns bids sorted ascending from 0.01 and asks descending from 0.99,
 * so we MUST compute max(bids) and min(asks) rather than taking index 0.
 */
export function summarizePolymarketBook(
  bidsRaw: Array<{ price: string; size: string }>,
  asksRaw: Array<{ price: string; size: string }>
) {
  const bids: OrderbookLevel[] = bidsRaw
    .map((b) => ({ price: Number(b.price), size: Number(b.size) }))
    .filter((x) => Number.isFinite(x.price) && Number.isFinite(x.size) && x.size > 0)
    .sort((a, b) => b.price - a.price);

  const asks: OrderbookLevel[] = asksRaw
    .map((a) => ({ price: Number(a.price), size: Number(a.size) }))
    .filter((x) => Number.isFinite(x.price) && Number.isFinite(x.size) && x.size > 0)
    .sort((a, b) => a.price - b.price);

  const bestBid = bids.length > 0 ? bids[0].price : null;
  const bestAsk = asks.length > 0 ? asks[0].price : null;
  const midpoint =
    bestBid !== null && bestAsk !== null ? roundTo(0.5 * (bestBid + bestAsk), 4) : bestBid ?? bestAsk;
  const spread = bestBid !== null && bestAsk !== null ? roundTo(bestAsk - bestBid, 4) : null;
  const spreadBps =
    spread !== null && midpoint !== null && midpoint > 0 ? Math.round((spread / midpoint) * 10000) : null;

  const bidDepthTop5Usd = roundTo(
    bids.slice(0, 5).reduce((acc, x) => acc + x.price * x.size, 0),
    2
  );
  const askDepthTop5Usd = roundTo(
    asks.slice(0, 5).reduce((acc, x) => acc + x.price * x.size, 0),
    2
  );

  return { bestBid, bestAsk, midpoint, spread, spreadBps, bidDepthTop5Usd, askDepthTop5Usd };
}

/**
 * Parse Kalshi 2026 fixed-point `orderbook_fp` into YES bid/ask.
 * In Kalshi binary markets, NO bids at price p correspond to YES asks at (1 - p).
 */
export function summarizeKalshiOrderbook(
  yesDollars: Array<[string, string]> | undefined,
  noDollars: Array<[string, string]> | undefined
) {
  const yesBids = (yesDollars || [])
    .map(([p, s]) => ({ price: Number(p), size: Number(s) }))
    .filter((x) => Number.isFinite(x.price) && Number.isFinite(x.size) && x.size > 0)
    .sort((a, b) => b.price - a.price);

  const yesAsks = (noDollars || [])
    .map(([p, s]) => ({ price: roundTo(1.0 - Number(p), 4), size: Number(s) }))
    .filter((x) => Number.isFinite(x.price) && x.price > 0 && x.price < 1 && Number.isFinite(x.size) && x.size > 0)
    .sort((a, b) => a.price - b.price);

  const bestBid = yesBids.length > 0 ? yesBids[0].price : null;
  const bestAsk = yesAsks.length > 0 ? yesAsks[0].price : null;
  const midpoint =
    bestBid !== null && bestAsk !== null ? roundTo(0.5 * (bestBid + bestAsk), 4) : bestBid ?? bestAsk;
  const spread = bestBid !== null && bestAsk !== null ? roundTo(bestAsk - bestBid, 4) : null;
  const spreadBps =
    spread !== null && midpoint !== null && midpoint > 0 ? Math.round((spread / midpoint) * 10000) : null;

  const bidDepthTop5Usd = roundTo(
    yesBids.slice(0, 5).reduce((acc, x) => acc + x.price * x.size, 0),
    2
  );
  const askDepthTop5Usd = roundTo(
    yesAsks.slice(0, 5).reduce((acc, x) => acc + x.price * x.size, 0),
    2
  );

  return { bestBid, bestAsk, midpoint, spread, spreadBps, bidDepthTop5Usd, askDepthTop5Usd };
}

export function computeKellyAndEdge(input: KellyInput): KellyResult {
  const p = Math.max(0.001, Math.min(0.999, input.modelProbYes));
  const feeBps = Math.max(0, input.feeBps ?? 0);
  const fee = feeBps / 10000;
  const minEdge = input.minEdge ?? 0.01;

  const buyYesPrice = Math.max(
    0.005,
    Math.min(0.995, (input.yesAsk ?? input.fallbackMid ?? 0.5) + fee)
  );
  const buyNoPrice = Math.max(
    0.005,
    Math.min(
      0.995,
      (input.yesBid !== null ? 1.0 - input.yesBid : 1.0 - (input.fallbackMid ?? 0.5)) + fee
    )
  );

  const edgeYes = p - buyYesPrice;
  const edgeNo = 1.0 - p - buyNoPrice;

  if (edgeYes >= edgeNo && edgeYes >= minEdge) {
    const fStar = Math.max(0, Math.min(0.5, (p - buyYesPrice) / (1.0 - buyYesPrice)));
    const ev = (p - buyYesPrice) / buyYesPrice;
    return {
      modelProbYes: roundTo(p, 4),
      marketBuyYesPrice: roundTo(buyYesPrice, 4),
      marketBuyNoPrice: roundTo(buyNoPrice, 4),
      feeBps,
      recommendedSide: "YES",
      edge: roundTo(edgeYes, 4),
      expectedValuePerDollar: roundTo(ev, 4),
      fullKellyFraction: roundTo(fStar, 4),
      halfKellyFraction: roundTo(fStar * 0.5, 4),
      quarterKellyFraction: roundTo(fStar * 0.25, 4)
    };
  }

  if (edgeNo > edgeYes && edgeNo >= minEdge) {
    const pNo = 1.0 - p;
    const fStar = Math.max(0, Math.min(0.5, (pNo - buyNoPrice) / (1.0 - buyNoPrice)));
    const ev = (pNo - buyNoPrice) / buyNoPrice;
    return {
      modelProbYes: roundTo(p, 4),
      marketBuyYesPrice: roundTo(buyYesPrice, 4),
      marketBuyNoPrice: roundTo(buyNoPrice, 4),
      feeBps,
      recommendedSide: "NO",
      edge: roundTo(edgeNo, 4),
      expectedValuePerDollar: roundTo(ev, 4),
      fullKellyFraction: roundTo(fStar, 4),
      halfKellyFraction: roundTo(fStar * 0.5, 4),
      quarterKellyFraction: roundTo(fStar * 0.25, 4)
    };
  }

  return {
    modelProbYes: roundTo(p, 4),
    marketBuyYesPrice: roundTo(buyYesPrice, 4),
    marketBuyNoPrice: roundTo(buyNoPrice, 4),
    feeBps,
    recommendedSide: "PASS",
    edge: roundTo(Math.max(edgeYes, edgeNo), 4),
    expectedValuePerDollar: 0,
    fullKellyFraction: 0,
    halfKellyFraction: 0,
    quarterKellyFraction: 0
  };
}

const STOPWORDS = new Set([
  "will", "what", "which", "when", "where", "who", "how", "the", "a", "an", "in", "on", "at",
  "by", "for", "to", "of", "and", "or", "is", "are", "be", "before", "after", "next", "win",
  "more", "than", "less", "over", "under", "between", "have", "has", "do", "does", "become",
  "winner", "hold", "yes", "nominee"
]);

const GENERIC_FRAME_TOKENS = new Set([
  "election", "presidential", "president", "2026", "2027", "2028", "2029", "2030", "party", "united", "states",
  "out", "nomination", "nominee", "primary", "democratic", "republican", "country", "year", "month",
  "john", "chris", "david", "michael", "james", "robert", "mark", "alex", "paul", "mike", "joe", "steve", "stephen"
]);

export function tokenizeTitle(title: string): Set<string> {
  const words = title.toLowerCase().match(/[a-z0-9]+/g) || [];
  return new Set(words.filter((w) => w.length >= 2 && !STOPWORDS.has(w)));
}

function extractHorizonMarkers(title: string): Set<string> {
  const low = title.toLowerCase();
  const markers = new Set<string>(low.match(/\b20(?:2[4-9]|3[0-9])\b/g) || []);
  if (/\bdecade\b/.test(low)) markers.add("2030");
  return markers;
}

export function titleSimilarity(a: string, b: string): number {
  const hasNomA = /\b(nomination|nominee|primary)\b/i.test(a);
  const hasNomB = /\b(nomination|nominee|primary)\b/i.test(b);
  if (hasNomA !== hasNomB) return 0;

  // Reject opposing directional actions (e.g. Fed Hike vs Cut vs No Change) or differing bps buckets
  const dir = (s: string): "up" | "down" | "hold" | null => {
    if (/\b(no change|maintains?|unchanged|0\s*bps)\b/i.test(s)) return "hold";
    if (/\b(hike|increase|raise)\b/i.test(s)) return "up";
    if (/\b(cut|decrease|lower)\b/i.test(s)) return "down";
    return null;
  };
  const dA = dir(a);
  const dB = dir(b);
  if (dA && dB && dA !== dB) return 0;

  const bpsTag = (s: string): string | null => {
    if (/(50\s*\+|>\s*25|>25\s*bps)/i.test(s)) return ">25";
    if (/\b25\s*bps\b/i.test(s)) return "25";
    return null;
  };
  const bA = bpsTag(a);
  const bB = bpsTag(b);
  if (bA && bB && bA !== bB) return 0;

  const yearsA = extractHorizonMarkers(a);
  const yearsB = extractHorizonMarkers(b);
  if (yearsA.size > 0 && yearsB.size > 0) {
    let yearOverlap = false;
    for (const y of yearsA) {
      if (yearsB.has(y)) {
        yearOverlap = true;
        break;
      }
    }
    if (!yearOverlap) return 0;
  }

  const sa = tokenizeTitle(a);
  const sb = tokenizeTitle(b);
  if (sa.size === 0 || sb.size === 0) return 0;

  let inter = 0;
  let specificInter = 0;
  for (const t of sa) {
    if (sb.has(t)) {
      inter++;
      if (!GENERIC_FRAME_TOKENS.has(t)) specificInter++;
    }
  }
  if (inter < 2 || specificInter < 1) return 0;

  const specA = [...sa].filter((t) => !GENERIC_FRAME_TOKENS.has(t)).length;
  const specB = [...sb].filter((t) => !GENERIC_FRAME_TOKENS.has(t)).length;
  // Require at least 2 specific matching tokens when both titles contain multi-word entities/subjects
  if (specA >= 2 && specB >= 2 && specificInter < 2) return 0;

  const union = sa.size + sb.size - inter;
  const jaccard = inter / union;
  const specWeight = specificInter / inter;
  return roundTo(jaccard * (0.55 + 0.45 * specWeight), 3);
}

export function evaluateWeatherBracket(
  memberMaxTemps: number[],
  strikeType: string,
  floorStrike: number | null,
  capStrike: number | null,
  marketYesBid: number | null,
  marketYesAsk: number | null
) {
  if (memberMaxTemps.length === 0) {
    throw new Error("memberMaxTemps must not be empty");
  }
  const n = memberMaxTemps.length;
  const mean = memberMaxTemps.reduce((a, b) => a + b, 0) / n;
  const variance = memberMaxTemps.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1);
  // Floor uncertainty at 1.6 deg F to avoid hyper-narrow single-model overconfidence
  const std = Math.max(1.6, Math.sqrt(variance));

  let hits = 0;
  for (const temp of memberMaxTemps) {
    if (strikeType === "greater" && floorStrike !== null && temp >= floorStrike + 0.5) hits++;
    else if (strikeType === "less" && capStrike !== null && temp < capStrike - 0.5) hits++;
    else if (
      strikeType === "between" &&
      floorStrike !== null &&
      capStrike !== null &&
      temp >= floorStrike - 0.5 &&
      temp < capStrike + 0.5
    ) {
      hits++;
    }
  }
  const empiricalProb = hits / n;

  let gaussProb = empiricalProb;
  if (strikeType === "greater" && floorStrike !== null) {
    gaussProb = 1.0 - normalCdf((floorStrike + 0.5 - mean) / std);
  } else if (strikeType === "less" && capStrike !== null) {
    gaussProb = normalCdf((capStrike - 0.5 - mean) / std);
  } else if (strikeType === "between" && floorStrike !== null && capStrike !== null) {
    gaussProb =
      normalCdf((capStrike + 0.5 - mean) / std) - normalCdf((floorStrike - 0.5 - mean) / std);
  }

  const blended = Math.max(0.005, Math.min(0.995, 0.55 * empiricalProb + 0.45 * gaussProb));
  const kelly =
    marketYesBid !== null || marketYesAsk !== null
      ? computeKellyAndEdge({
          modelProbYes: blended,
          yesBid: marketYesBid,
          yesAsk: marketYesAsk,
          fallbackMid: marketYesAsk ?? marketYesBid,
          feeBps: 100,
          minEdge: 0.02
        })
      : null;

  return {
    meanTemp: roundTo(mean, 2),
    stdTemp: roundTo(std, 2),
    ensembleProb: roundTo(empiricalProb, 4),
    gaussianSmoothedProb: roundTo(gaussProb, 4),
    blendedModelProb: roundTo(blended, 4),
    kellyAnalysis: kelly
  };
}
