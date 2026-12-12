import express, { Request, Response } from "express";
import cors from "cors";
import { Actor, log } from "apify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as z from "zod";
import {
  computeKellyAndEdge,
  evaluateWeatherBracket,
  roundTo,
  titleSimilarity
} from "./analytics.js";
import {
  fetchKalshiMarkets,
  fetchKalshiOrderbook,
  fetchMetaculusMarkets,
  fetchOpenMeteoEnsembleDailyMax,
  fetchPolymarketMarkets,
  fetchPolymarketOrderbook,
  KALSHI_WEATHER_CITIES
} from "./clients.js";
import type { CrossPlatformDivergence, UnifiedMarket, WeatherBracketEvaluation } from "./types.js";

await Actor.init();

async function chargeToolCall(
  eventName: "tool-call" | "batch-analysis" = "tool-call",
  requestId?: string
): Promise<void> {
  if (Actor.isAtHome() || process.env.APIFY_TOKEN) {
    const result = await Actor.charge({
      eventName,
      ...(requestId ? { requestId, idempotencyKey: requestId } : {})
    });
    if (result && typeof result.chargedCount === "number" && result.chargedCount === 0) {
      throw new Error("Apify pay-per-event charge limit reached.");
    }
  }
}

export function createMcpServer(actorRequestId?: string): McpServer {
  const server = new McpServer(
    { name: "prediction-markets-intel-mcp", version: "1.0.0" },
    { capabilities: { logging: {} } }
  );

  server.registerTool(
    "search_prediction_markets",
    {
      description:
        "Search and normalize live open prediction markets across Polymarket, Kalshi (filtering out empty cross-category parlays), and Metaculus with implied probabilities, bid-ask spreads, 24h volume, liquidity, and market URLs.",
      inputSchema: {
        query: z.string().optional().describe("Optional search keywords, e.g. 'Fed', 'Bitcoin', 'tariff', 'Ukraine'"),
        platforms: z
          .array(z.enum(["polymarket", "kalshi", "metaculus"]))
          .optional()
          .describe("Platforms to query (defaults to ['polymarket', 'kalshi'])"),
        limitPerPlatform: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Max markets returned per platform (default 15)")
      }
    },
    async ({ query, platforms = ["polymarket", "kalshi"], limitPerPlatform = 15 }) => {
      const jobs: Array<Promise<UnifiedMarket[]>> = [];
      if (platforms.includes("polymarket")) {
        jobs.push(fetchPolymarketMarkets(query, limitPerPlatform).catch(() => []));
      }
      if (platforms.includes("kalshi")) {
        jobs.push(fetchKalshiMarkets({ query, limit: limitPerPlatform, includeCoreSeries: true }).catch(() => []));
      }
      if (platforms.includes("metaculus")) {
        jobs.push(fetchMetaculusMarkets(query, limitPerPlatform).catch(() => []));
      }

      const batches = await Promise.all(jobs);
      const markets = batches.flat().sort((a, b) => b.volume24hUsd - a.volume24hUsd);
      await chargeToolCall("tool-call", actorRequestId);

      const out = {
        query: query || null,
        platformsQueried: platforms,
        totalReturned: markets.length,
        markets
      };
      return {
        content: [
          {
            type: "text",
            text: `Returned ${markets.length} unified prediction markets across ${platforms.join(", ")}.`
          }
        ],
        structuredContent: out as unknown as Record<string, unknown>
      };
    }
  );

  server.registerTool(
    "analyze_market_edge_and_kelly",
    {
      description:
        "Fetch live Polymarket CLOB or Kalshi orderbook depth for a contract and compute executable bid/ask spread, spread bps, expected value, and Full/Half/Quarter Kelly sizing against your probability estimate.",
      inputSchema: {
        platform: z.enum(["polymarket", "kalshi"]).describe("Target market platform"),
        identifier: z
          .string()
          .describe("For Polymarket: CLOB Yes token_id. For Kalshi: market ticker e.g. KXHIGHNY-26DEC11-B49.5"),
        modelProbYes: z
          .number()
          .gt(0)
          .lt(1)
          .describe("Your estimated true probability of YES (0..1 exclusive)"),
        feeBps: z.number().min(0).max(500).optional().describe("Estimated fee/slippage buffer in bps (default 100)")
      }
    },
    async ({ platform, identifier, modelProbYes, feeBps = 100 }) => {
      const book =
        platform === "polymarket"
          ? await fetchPolymarketOrderbook(identifier)
          : await fetchKalshiOrderbook(identifier);

      const kelly = computeKellyAndEdge({
        modelProbYes,
        yesBid: book.bestBid,
        yesAsk: book.bestAsk,
        fallbackMid: book.midpoint,
        feeBps
      });
      await chargeToolCall("tool-call", actorRequestId);

      const out = { orderbook: book, kelly };
      return {
        content: [
          {
            type: "text",
            text: `${platform} ${identifier}: bid=${book.bestBid}, ask=${book.bestAsk}, rec=${kelly.recommendedSide} (edge=${kelly.edge}, quarterKelly=${kelly.quarterKellyFraction}).`
          }
        ],
        structuredContent: out as unknown as Record<string, unknown>
      };
    }
  );

  server.registerTool(
    "find_cross_platform_divergences",
    {
      description:
        "Scan live active Polymarket and Kalshi events (including major election, Fed, and macro series), pair overlapping contracts by semantic token similarity with horizon checks, and rank cross-platform implied probability divergences.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Optional topic filter e.g. 'president', 'Fed', 'recession'"),
        minSimilarity: z
          .number()
          .min(0.15)
          .max(0.95)
          .optional()
          .describe("Minimum Jaccard+entity similarity threshold (default 0.25)"),
        scanLimit: z.number().int().min(10).max(500).optional().describe("Max markets scanned per platform (default 250)")
      }
    },
    async ({ query, minSimilarity = 0.25, scanLimit = 250 }) => {
      const [poly, kalshi] = await Promise.all([
        fetchPolymarketMarkets(query, Math.min(200, scanLimit)),
        fetchKalshiMarkets({ query, limit: scanLimit, includeCoreSeries: true })
      ]);

      const pairs: CrossPlatformDivergence[] = [];
      for (const a of poly) {
        if (a.probabilityYes === null) continue;
        for (const b of kalshi) {
          if (b.probabilityYes === null) continue;
          const sim = titleSimilarity(a.title, b.title);
          if (sim >= minSimilarity) {
            pairs.push({
              similarityScore: sim,
              absProbabilitySpread: roundTo(Math.abs(a.probabilityYes - b.probabilityYes), 4),
              marketA: a,
              marketB: b,
              consensusMid: roundTo(0.5 * (a.probabilityYes + b.probabilityYes), 4)
            });
          }
        }
      }

      pairs.sort(
        (x, y) =>
          y.similarityScore * Math.max(0.005, y.absProbabilitySpread) -
          x.similarityScore * Math.max(0.005, x.absProbabilitySpread)
      );
      const topPairs = pairs.slice(0, 15);
      await chargeToolCall("batch-analysis", actorRequestId);

      const out = {
        polymarketScanned: poly.length,
        kalshiScanned: kalshi.length,
        matchedPairsCount: topPairs.length,
        divergences: topPairs
      };
      return {
        content: [
          {
            type: "text",
            text: `Scanned ${poly.length} Polymarket + ${kalshi.length} Kalshi contracts; found ${topPairs.length} candidate cross-platform pairs.`
          }
        ],
        structuredContent: out as unknown as Record<string, unknown>
      };
    }
  );

  server.registerTool(
    "analyze_weather_market_edge",
    {
      description:
        "Compare live Kalshi daily high-temperature bracket markets (NY, CHI, MIA, AUS, LAX, DEN, PHL) against Open-Meteo GFS Ensemble probabilities and compute bracket-level edge & Kelly sizing.",
      inputSchema: {
        cityCode: z
          .enum(["NY", "CHI", "MIA", "AUS", "LAX", "DEN", "PHL"])
          .describe("City preset matching Kalshi KXHIGH* series"),
        targetDate: z
          .string()
          .optional()
          .describe("Optional forecast date YYYY-MM-DD (defaults to earliest open Kalshi date / today)")
      }
    },
    async ({ cityCode, targetDate }) => {
      const cfg = KALSHI_WEATHER_CITIES[cityCode];
      const [ensemble, markets] = await Promise.all([
        fetchOpenMeteoEnsembleDailyMax(cfg.latitude, cfg.longitude, cfg.timezone, targetDate, "fahrenheit"),
        fetchKalshiMarkets({ seriesTicker: cfg.seriesTicker, limit: 40 })
      ]);

      const brackets: WeatherBracketEvaluation[] = [];
      for (const m of markets) {
        if (!m.strikeType) continue;
        const evalRes = evaluateWeatherBracket(
          ensemble.memberMaxTemps,
          m.strikeType,
          m.floorStrike ?? null,
          m.capStrike ?? null,
          m.yesBid,
          m.yesAsk
        );
        brackets.push({
          ticker: m.tickerOrSlug,
          strikeType: m.strikeType,
          floorStrike: m.floorStrike ?? null,
          capStrike: m.capStrike ?? null,
          ensembleProb: evalRes.ensembleProb,
          gaussianSmoothedProb: evalRes.gaussianSmoothedProb,
          blendedModelProb: evalRes.blendedModelProb,
          marketYesBid: m.yesBid,
          marketYesAsk: m.yesAsk,
          kellyAnalysis: evalRes.kellyAnalysis
        });
      }
      await chargeToolCall("batch-analysis", actorRequestId);

      const out = {
        city: cfg.city,
        seriesTicker: cfg.seriesTicker,
        forecastDate: ensemble.date,
        ensembleMembersCount: ensemble.memberMaxTemps.length,
        ensembleMeanF: roundTo(
          ensemble.memberMaxTemps.reduce((a, b) => a + b, 0) / ensemble.memberMaxTemps.length,
          2
        ),
        bracketsEvaluated: brackets.length,
        brackets
      };
      return {
        content: [
          {
            type: "text",
            text: `${cfg.city} (${cfg.seriesTicker}) ${ensemble.date}: ${ensemble.memberMaxTemps.length}-member GFS mean=${out.ensembleMeanF}F across ${brackets.length} open brackets.`
          }
        ],
        structuredContent: out as unknown as Record<string, unknown>
      };
    }
  );

  return server;
}

export function createApp() {
  const app = express();
  app.use(express.json());
  app.use(
    cors({
      origin: "*",
      exposedHeaders: ["Mcp-Session-Id"]
    })
  );

  app.get("/", (req: Request, res: Response) => {
    if (req.headers["x-apify-container-server-readiness-probe"]) {
      res.status(200).end("ok\n");
      return;
    }
    res.json({
      name: "prediction-markets-intel-mcp",
      status: "ready",
      mcpPath: "/mcp"
    });
  });

  app.post("/mcp", async (req: Request, res: Response) => {
    const rawReqId = req.headers["x-actor-request-id"];
    const actorRequestId = typeof rawReqId === "string" ? rawReqId : undefined;
    const server = createMcpServer(actorRequestId);
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        transport.close();
        server.close();
      });
    } catch (error) {
      log.error("Error handling MCP request", { error: String(error) });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null
        });
      }
    }
  });

  app.get("/mcp", (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null
    });
  });

  app.delete("/mcp", (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null
    });
  });

  return app;
}

const isDirectEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("main.ts") || process.argv[1].endsWith("main.js"));

if (isDirectEntry) {
  if (Actor.isAtHome() && process.env.APIFY_META_ORIGIN !== "STANDBY") {
    log.info("Actor launched outside Standby mode; writing MCP instructions to OUTPUT and exiting cleanly.");
    await Actor.setValue("OUTPUT", {
      status: "Standby MCP Server Ready",
      mcpPath: "/mcp",
      note: "Connect via Apify Standby Streamable HTTP MCP URL."
    });
    await Actor.exit();
  } else {
    const PORT = process.env.APIFY_CONTAINER_PORT ? parseInt(process.env.APIFY_CONTAINER_PORT, 10) : 3000;
    const app = createApp();
    app.listen(PORT, () => {
      log.info(`Prediction Markets Intel MCP Server listening on port ${PORT}`);
    });
  }
}
