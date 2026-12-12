import { describe, expect, it } from "vitest";
import {
  computeKellyAndEdge,
  evaluateWeatherBracket,
  summarizeKalshiOrderbook,
  summarizePolymarketBook,
  titleSimilarity
} from "../src/analytics.js";
import { fetchKalshiMarkets, fetchPolymarketMarkets } from "../src/clients.js";

describe("Orderbook normalization (2026 live API edge cases)", () => {
  it("picks true max bid and min ask on Polymarket CLOB rather than array index 0", () => {
    const summary = summarizePolymarketBook(
      [
        { price: "0.01", size: "50000" },
        { price: "0.42", size: "200" },
        { price: "0.44", size: "150" }
      ],
      [
        { price: "0.99", size: "50000" },
        { price: "0.47", size: "300" },
        { price: "0.46", size: "100" }
      ]
    );
    expect(summary.bestBid).toBe(0.44);
    expect(summary.bestAsk).toBe(0.46);
    expect(summary.midpoint).toBe(0.45);
    expect(summary.spread).toBe(0.02);
  });

  it("inverts Kalshi orderbook_fp NO bids into YES asks accurately", () => {
    const summary = summarizeKalshiOrderbook(
      [
        ["0.3000", "50.00"],
        ["0.6100", "25.00"]
      ],
      [
        ["0.0100", "1000.00"],
        ["0.3800", "40.00"]
      ]
    );
    expect(summary.bestBid).toBe(0.61);
    expect(summary.bestAsk).toBe(0.62);
    expect(summary.spread).toBe(0.01);
  });
});

describe("Kelly sizing, cross-platform matching & weather brackets", () => {
  it("computes positive YES Kelly sizing when model exceeds ask + fee", () => {
    const k = computeKellyAndEdge({
      modelProbYes: 0.65,
      yesBid: 0.48,
      yesAsk: 0.50,
      fallbackMid: 0.49,
      feeBps: 100
    });
    expect(k.recommendedSide).toBe("YES");
    expect(k.edge).toBeCloseTo(0.14, 3);
    expect(k.fullKellyFraction).toBeGreaterThan(0.25);
    expect(k.quarterKellyFraction).toBeCloseTo(k.fullKellyFraction * 0.25, 3);
  });

  it("recommends PASS when edge is below minimum threshold", () => {
    const k = computeKellyAndEdge({
      modelProbYes: 0.50,
      yesBid: 0.49,
      yesAsk: 0.51,
      fallbackMid: 0.50,
      feeBps: 100
    });
    expect(k.recommendedSide).toBe("PASS");
    expect(k.fullKellyFraction).toBe(0);
  });

  it("scores high similarity on matching events and rejects boilerplate-only false matches", () => {
    expect(
      titleSimilarity(
        "Will the Federal Reserve cut interest rates in January 2027?",
        "Fed interest rate cut in January 2027"
      )
    ).toBeGreaterThan(0.25);
    expect(
      titleSimilarity(
        "Will JB Pritzker win the 2028 US Presidential Election?",
        "When will Ukraine hold a presidential election?"
      )
    ).toBe(0);
    expect(
      titleSimilarity("Will Bitcoin reach $150k?", "Counter-Strike PGL Major Playoffs")
    ).toBeLessThan(0.15);
    expect(
      titleSimilarity(
        "Will OpenAI have the best AI model at the end of December 2026?",
        "Best LLM at the end of the decade? — OpenAI"
      )
    ).toBe(0);
    expect(
      titleSimilarity(
        "Will JD Vance win the 2028 US Presidential Election?",
        "Who will win the next presidential election? — JD Vance"
      )
    ).toBeGreaterThan(0.25);
    expect(
      titleSimilarity(
        "Will Chris Van Hollen win the 2028 US Presidential Election?",
        "Who will win the next presidential election? — Chris Murphy"
      )
    ).toBe(0);
    expect(
      titleSimilarity(
        "Trump out as President before 2027?",
        "Claudia Sheinbaum out as President of Mexico? — Before Jul 1, 2027"
      )
    ).toBe(0);
    expect(
      titleSimilarity(
        "Will Elissa Slotkin win the 2028 Democratic presidential nomination?",
        "Who will win the next presidential election? — Elissa Slotkin"
      )
    ).toBe(0);
  });

  it("evaluates Kalshi weather brackets as an exact probability partition summing to 1.0", () => {
    const temps = [46.2, 47.4, 48.8, 49.4, 49.8, 50.0, 50.3, 51.1, 52.8, 55.2];
    const bLow = evaluateWeatherBracket(temps, "less", null, 47, 0.05, 0.07); // < 46.5 (1/10)
    const b47 = evaluateWeatherBracket(temps, "between", 47, 48, 0.1, 0.12); // [46.5, 48.5) (1/10)
    const b49 = evaluateWeatherBracket(temps, "between", 49, 50, 0.22, 0.25); // [48.5, 50.5) (5/10)
    const b51 = evaluateWeatherBracket(temps, "between", 51, 52, 0.15, 0.18); // [50.5, 52.5) (1/10)
    const b53 = evaluateWeatherBracket(temps, "between", 53, 54, 0.08, 0.10); // [52.5, 54.5) (1/10)
    const bHigh = evaluateWeatherBracket(temps, "greater", 54, null, 0.05, 0.07); // >= 54.5 (1/10)

    expect(b49.ensembleProb).toBeCloseTo(0.5, 2);
    const totalEmp =
      bLow.ensembleProb + b47.ensembleProb + b49.ensembleProb + b51.ensembleProb + b53.ensembleProb + bHigh.ensembleProb;
    const totalGauss =
      bLow.gaussianSmoothedProb +
      b47.gaussianSmoothedProb +
      b49.gaussianSmoothedProb +
      b51.gaussianSmoothedProb +
      b53.gaussianSmoothedProb +
      bHigh.gaussianSmoothedProb;
    expect(totalEmp).toBeCloseTo(1.0, 3);
    expect(totalGauss).toBeCloseTo(1.0, 3);
    expect(b49.kellyAnalysis?.recommendedSide).toBe("YES");
  });
});

describe("External JSON normalization resilience", () => {
  it("parses mocked Polymarket & Kalshi payloads cleanly", async () => {
    const polyMock = async () =>
      new Response(
        JSON.stringify([
          {
            id: "123",
            question: "Will US CPI exceed 3.0%?",
            slug: "us-cpi-3pct",
            outcomePrices: '["0.38", "0.62"]',
            clobTokenIds: '["tok_yes", "tok_no"]',
            volume24hr: 42000,
            liquidityNum: 15000,
            bestBid: 0.37,
            bestAsk: 0.39
          }
        ]),
        { status: 200 }
      );
    const pm = await fetchPolymarketMarkets("CPI", 5, polyMock as typeof fetch);
    expect(pm).toHaveLength(1);
    expect(pm[0].probabilityYes).toBe(0.38);
    expect(pm[0].clobTokenIdYes).toBe("tok_yes");

    const kalshiMock = async () =>
      new Response(
        JSON.stringify({
          markets: [
            {
              ticker: "KXHIGHNY-26DEC11-B49.5",
              title: "Highest temp in NYC",
              subtitle: "49 to 50",
              yes_bid_dollars: "0.6100",
              yes_ask_dollars: "0.6200",
              last_price_dollars: "0.6100",
              volume_24h_fp: "812.00",
              strike_type: "between",
              floor_strike: 49,
              cap_strike: 50
            }
          ]
        }),
        { status: 200 }
      );
    const km = await fetchKalshiMarkets({ seriesTicker: "KXHIGHNY", limit: 5 }, kalshiMock as typeof fetch);
    expect(km).toHaveLength(1);
    expect(km[0].probabilityYes).toBe(0.615);
    expect(km[0].floorStrike).toBe(49);
    expect(km[0].capStrike).toBe(50);
  });
});
