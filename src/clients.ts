import {
  roundTo,
  summarizeKalshiOrderbook,
  summarizePolymarketBook
} from "./analytics.js";
import type { OrderbookSummary, UnifiedMarket } from "./types.js";

const UA = "prediction-markets-intel-mcp/1.0 (+https://apify.com)";

export const KALSHI_WEATHER_CITIES: Record<
  string,
  { seriesTicker: string; city: string; latitude: number; longitude: number; timezone: string }
> = {
  NY: {
    seriesTicker: "KXHIGHNY",
    city: "New York (Central Park)",
    latitude: 40.7789,
    longitude: -73.9692,
    timezone: "America/New_York"
  },
  CHI: {
    seriesTicker: "KXHIGHCHI",
    city: "Chicago (Midway)",
    latitude: 41.7868,
    longitude: -87.7522,
    timezone: "America/Chicago"
  },
  MIA: {
    seriesTicker: "KXHIGHMIA",
    city: "Miami",
    latitude: 25.7959,
    longitude: -80.287,
    timezone: "America/New_York"
  },
  AUS: {
    seriesTicker: "KXHIGHAUS",
    city: "Austin",
    latitude: 30.1945,
    longitude: -97.6699,
    timezone: "America/Chicago"
  },
  LAX: {
    seriesTicker: "KXHIGHLAX",
    city: "Los Angeles",
    latitude: 33.9425,
    longitude: -118.4081,
    timezone: "America/Los_Angeles"
  },
  DEN: {
    seriesTicker: "KXHIGHDEN",
    city: "Denver",
    latitude: 39.8561,
    longitude: -104.6737,
    timezone: "America/Denver"
  },
  PHL: {
    seriesTicker: "KXHIGHPHIL",
    city: "Philadelphia",
    latitude: 39.8719,
    longitude: -75.2411,
    timezone: "America/New_York"
  }
};

async function fetchJson<T>(url: string, fetchImpl: typeof fetch = fetch): Promise<T> {
  const res = await fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": UA },
    signal: AbortSignal.timeout(14000)
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} on ${url}: ${body.slice(0, 180)}`);
  }
  return (await res.json()) as T;
}

export async function fetchPolymarketMarkets(
  query?: string,
  limit = 60,
  fetchImpl: typeof fetch = fetch
): Promise<UnifiedMarket[]> {
  const pageSize = 100;
  const wantPages = limit > 100 || Boolean(query?.trim()) ? 2 : 1;
  const pageReqs = Array.from({ length: wantPages }, (_, i) =>
    fetchJson<Array<Record<string, unknown>>>(
      `https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=${pageSize}&offset=${i * pageSize}&order=volume24hr&ascending=false`,
      fetchImpl
    ).catch(() => [])
  );
  const rows = (await Promise.all(pageReqs)).flat();

  const qLower = (query || "").trim().toLowerCase();
  const terms = qLower ? qLower.split(/\s+/).filter(Boolean) : [];
  const out: UnifiedMarket[] = [];
  const seenIds = new Set<string>();

  for (const r of Array.isArray(rows) ? rows : []) {
    const idStr = String(r.id || r.slug || "");
    if (!idStr || seenIds.has(idStr)) continue;
    seenIds.add(idStr);
    const title = String(r.question || "").trim();
    if (!title) continue;
    const cat = String(r.category || r.groupItemTitle || "General");
    if (terms.length > 0) {
      const hay = `${title} ${cat} ${String(r.slug || "")}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
    }

    let prices: unknown[] = [];
    if (typeof r.outcomePrices === "string") {
      try {
        prices = JSON.parse(r.outcomePrices);
      } catch {
        prices = [];
      }
    } else if (Array.isArray(r.outcomePrices)) {
      prices = r.outcomePrices;
    }

    let clobIds: string[] = [];
    if (typeof r.clobTokenIds === "string") {
      try {
        clobIds = JSON.parse(r.clobTokenIds);
      } catch {
        clobIds = [];
      }
    } else if (Array.isArray(r.clobTokenIds)) {
      clobIds = r.clobTokenIds.map(String);
    }

    const pYesRaw = prices.length > 0 ? Number(prices[0]) : NaN;
    const probYes = Number.isFinite(pYesRaw) && pYesRaw >= 0 && pYesRaw <= 1 ? roundTo(pYesRaw, 4) : null;
    const bestBid = r.bestBid != null ? Number(r.bestBid) : null;
    const bestAsk = r.bestAsk != null ? Number(r.bestAsk) : null;
    const spread =
      bestBid !== null && bestAsk !== null && Number.isFinite(bestBid) && Number.isFinite(bestAsk)
        ? roundTo(bestAsk - bestBid, 4)
        : null;
    const slug = String(r.slug || "");

    out.push({
      platform: "polymarket",
      id: String(r.id || slug),
      tickerOrSlug: slug || String(r.id || ""),
      title,
      category: cat,
      probabilityYes: probYes,
      yesBid: bestBid !== null && Number.isFinite(bestBid) ? roundTo(bestBid, 4) : null,
      yesAsk: bestAsk !== null && Number.isFinite(bestAsk) ? roundTo(bestAsk, 4) : null,
      spread,
      volume24hUsd: roundTo(Number(r.volume24hr || r.volumeNum || 0), 2),
      liquidityUsd: roundTo(Number(r.liquidityNum || r.liquidity || 0), 2),
      closeTime: r.endDate ? String(r.endDate) : null,
      url: slug ? `https://polymarket.com/event/${slug}` : "https://polymarket.com",
      clobTokenIdYes: clobIds[0]
    });

    if (out.length >= limit) break;
  }

  return out;
}

export async function fetchKalshiMarkets(
  options: { query?: string; seriesTicker?: string; limit?: number; includeCoreSeries?: boolean } = {},
  fetchImpl: typeof fetch = fetch
): Promise<UnifiedMarket[]> {
  const limit = options.limit ?? 50;
  const qLower = (options.query || "").trim().toLowerCase();
  const terms = qLower ? qLower.split(/\s+/).filter(Boolean) : [];
  const out: UnifiedMarket[] = [];
  const seenTickers = new Set<string>();

  const pushKalshiMarket = (m: Record<string, unknown>, category: string, customTitle?: string) => {
    const ticker = String(m.ticker || "");
    if (!ticker || seenTickers.has(ticker)) return;
    const rawTitle = customTitle || String(m.title || m.subtitle || ticker);
    const sub = String(m.yes_sub_title || m.subtitle || "");
    const title = customTitle
      ? customTitle
      : sub && !rawTitle.includes(sub)
      ? `${rawTitle} — ${sub}`
      : rawTitle;

    if (terms.length > 0) {
      const hay = `${title} ${category} ${ticker}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) return;
    }

    const yesBid = m.yes_bid_dollars != null ? Number(m.yes_bid_dollars) : null;
    const yesAsk = m.yes_ask_dollars != null ? Number(m.yes_ask_dollars) : null;
    const last = m.last_price_dollars != null ? Number(m.last_price_dollars) : null;
    const mid =
      yesBid !== null && yesAsk !== null && yesAsk > 0
        ? roundTo(0.5 * (yesBid + yesAsk), 4)
        : last !== null
        ? roundTo(last, 4)
        : null;

    seenTickers.add(ticker);
    out.push({
      platform: "kalshi",
      id: ticker,
      tickerOrSlug: ticker,
      title,
      category,
      probabilityYes: mid,
      yesBid,
      yesAsk,
      spread: yesBid !== null && yesAsk !== null ? roundTo(yesAsk - yesBid, 4) : null,
      volume24hUsd: roundTo(Number(m.volume_24h_fp || m.volume_24h || 0), 2),
      liquidityUsd: roundTo(Number(m.liquidity_dollars || 0), 2),
      closeTime: m.close_time ? String(m.close_time) : null,
      url: `https://kalshi.com/markets/${ticker}`,
      strikeType: m.strike_type ? String(m.strike_type) : undefined,
      floorStrike: m.floor_strike != null ? Number(m.floor_strike) : null,
      capStrike: m.cap_strike != null ? Number(m.cap_strike) : null
    });
  };

  if (options.seriesTicker) {
    const data = await fetchJson<{ markets?: Array<Record<string, unknown>> }>(
      `https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=${encodeURIComponent(options.seriesTicker)}&status=open&limit=${Math.min(100, limit)}`,
      fetchImpl
    );
    for (const m of data.markets || []) {
      const rawTitle = String(m.title || m.subtitle || m.ticker || "");
      const sub = m.yes_sub_title || m.subtitle ? String(m.yes_sub_title || m.subtitle) : "";
      const title = sub && !rawTitle.includes(sub) ? `${rawTitle} (${sub})` : rawTitle;
      pushKalshiMarket(m, String(options.seriesTicker), title);
    }
    return out;
  }

  // Optionally supplement /events scan with high-liquidity macro & election series often buried past page 2
  if (options.includeCoreSeries) {
    const coreSeries = ["KXPRESPERSON", "KXRECSSNBER", "KXFEDDECISION", "KXFED", "KXGDP", "KXCPI"];
    const batches = await Promise.allSettled(
      coreSeries.map((st) =>
        fetchJson<{ markets?: Array<Record<string, unknown>> }>(
          `https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=${st}&status=open&limit=100`,
          fetchImpl
        ).then((d) => ({ st, markets: d.markets || [] }))
      )
    );
    for (const b of batches) {
      if (b.status !== "fulfilled") continue;
      for (const m of b.value.markets) {
        pushKalshiMarket(m, b.value.st);
        if (out.length >= limit) return out;
      }
    }
  }

  // Use /events with nested markets (up to 2 pages = 400 events) to avoid parlay spam
  const allEvents: Array<Record<string, unknown>> = [];
  let cursor = "";
  const pages = limit > 80 ? 2 : 1;
  for (let p = 0; p < pages; p++) {
    const cursorParam = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    const data = await fetchJson<{ events?: Array<Record<string, unknown>>; cursor?: string }>(
      `https://api.elections.kalshi.com/trade-api/v2/events?status=open&limit=200&with_nested_markets=true${cursorParam}`,
      fetchImpl
    );
    allEvents.push(...(data.events || []));
    cursor = data.cursor || "";
    if (!cursor) break;
  }

  for (const ev of allEvents) {
    const evTitle = String(ev.title || "");
    const cat = String(ev.category || "General");
    const markets = Array.isArray(ev.markets) ? (ev.markets as Array<Record<string, unknown>>) : [];
    for (const m of markets.slice(0, 12)) {
      const sub = String(m.yes_sub_title || m.subtitle || "");
      const title = sub && !evTitle.includes(sub) ? `${evTitle} — ${sub}` : evTitle;
      pushKalshiMarket(m, cat, title);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export async function fetchMetaculusMarkets(
  query?: string,
  limit = 20,
  fetchImpl: typeof fetch = fetch
): Promise<UnifiedMarket[]> {
  try {
    const params = new URLSearchParams({
      statuses: "open",
      limit: String(Math.min(40, limit)),
      order_by: "-published_at"
    });
    if (query && query.trim()) {
      params.set("search", query.trim());
    }
    const data = await fetchJson<{ results?: Array<Record<string, unknown>> }>(
      `https://www.metaculus.com/api/posts/?${params.toString()}`,
      fetchImpl
    );
    const out: UnifiedMarket[] = [];
    for (const p of data.results || []) {
      const q = (p.question || {}) as Record<string, unknown>;
      const pid = String(p.id || "");
      const aggs = (q.aggregations || {}) as Record<string, unknown>;
      const rw = (aggs.recency_weighted || {}) as Record<string, unknown>;
      const latest = (rw.latest || {}) as Record<string, unknown>;
      const centers = Array.isArray(latest.centers) ? latest.centers : null;
      const prob =
        q.type === "binary" && centers && centers.length > 0 && Number.isFinite(Number(centers[0]))
          ? roundTo(Number(centers[0]), 4)
          : null;

      out.push({
        platform: "metaculus",
        id: pid,
        tickerOrSlug: String(p.slug || pid),
        title: String(p.title || ""),
        category: String(q.type || "forecast"),
        probabilityYes: prob,
        yesBid: null,
        yesAsk: null,
        spread: null,
        volume24hUsd: Number(p.forecasts_count || 0),
        liquidityUsd: 0,
        closeTime: p.scheduled_close_time ? String(p.scheduled_close_time) : null,
        url: `https://www.metaculus.com/questions/${pid}/`
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchPolymarketOrderbook(
  tokenId: string,
  fetchImpl: typeof fetch = fetch
): Promise<OrderbookSummary> {
  const book = await fetchJson<{
    bids?: Array<{ price: string; size: string }>;
    asks?: Array<{ price: string; size: string }>;
  }>(`https://clob.polymarket.com/book?token_id=${encodeURIComponent(tokenId)}`, fetchImpl);

  const summary = summarizePolymarketBook(book.bids || [], book.asks || []);
  return {
    platform: "polymarket",
    identifier: tokenId,
    ...summary
  };
}

export async function fetchKalshiOrderbook(
  ticker: string,
  fetchImpl: typeof fetch = fetch
): Promise<OrderbookSummary> {
  const resp = await fetchJson<{
    orderbook_fp?: {
      yes_dollars?: Array<[string, string]>;
      no_dollars?: Array<[string, string]>;
    };
  }>(`https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(ticker)}/orderbook`, fetchImpl);

  const ob = resp.orderbook_fp || {};
  const summary = summarizeKalshiOrderbook(ob.yes_dollars, ob.no_dollars);
  return {
    platform: "kalshi",
    identifier: ticker,
    ...summary
  };
}

export async function fetchOpenMeteoEnsembleDailyMax(
  latitude: number,
  longitude: number,
  timezone: string,
  targetDate?: string,
  unit: "fahrenheit" | "celsius" = "fahrenheit",
  fetchImpl: typeof fetch = fetch
): Promise<{ date: string; memberMaxTemps: number[] }> {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    daily: "temperature_2m_max",
    temperature_unit: unit,
    timezone,
    forecast_days: "5",
    models: "gfs_seamless"
  });
  const data = await fetchJson<{ daily?: Record<string, unknown> }>(
    `https://ensemble-api.open-meteo.com/v1/ensemble?${params.toString()}`,
    fetchImpl
  );
  const daily = data.daily || {};
  const times = Array.isArray(daily.time) ? (daily.time as string[]) : [];
  if (times.length === 0) {
    throw new Error("Open-Meteo Ensemble returned no daily timestamps.");
  }

  let dateIdx = targetDate ? times.indexOf(targetDate) : 0;
  if (dateIdx < 0) dateIdx = 0;

  const members: number[] = [];
  for (const [key, val] of Object.entries(daily)) {
    if (key.startsWith("temperature_2m_max") && Array.isArray(val)) {
      const num = Number(val[dateIdx]);
      if (Number.isFinite(num)) members.push(num);
    }
  }
  if (members.length === 0) {
    throw new Error("Open-Meteo Ensemble returned zero temperature_2m_max values.");
  }

  return { date: times[dateIdx], memberMaxTemps: members };
}
