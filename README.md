# Polymarket, Kalshi & Metaculus Prediction Markets MCP Server (`prediction-markets-intel-mcp`)

Stateless, zero-scraper **Apify Standby MCP Server** (`Streamable HTTP` at `/mcp`, Pay-Per-Event ready) giving AI agents and trading/research copilots live prediction-market intelligence, orderbook depth, Kelly sizing, cross-platform spread detection, and Open-Meteo Ensemble weather edge.

## Tools Exposed
1. **`search_prediction_markets`**: Unified search across **Polymarket Gamma**, **Kalshi Trade API v2** (filtering out zero-quote cross-category parlay spam and normalizing 2026 fixed-point dollar quotes), and **Metaculus**.
2. **`analyze_market_edge_and_kelly`**: Fetches live Polymarket CLOB or Kalshi `orderbook_fp`, computes executable best bid/ask, spread bps, top-5 depth, EV, and Full/Half/Quarter Kelly bet sizing.
3. **`find_cross_platform_divergences`**: Scans active Polymarket & Kalshi markets, pairs overlapping events, and ranks cross-market implied probability spreads.
4. **`analyze_weather_market_edge`**: Evaluates live Kalshi daily high-temperature bracket contracts (`NY`, `CHI`, `MIA`, `AUS`, `LAX`, `DEN`, `PHL`) against 31-member **Open-Meteo GFS Ensemble** temperature distributions.

## Pricing (Pay-Per-Event)
- `$0.05` per standard tool call (`tool-call`: market search, orderbook + Kelly edge) and `$0.15` per multi-market scan (`batch-analysis`: cross-platform divergences, 31-member weather ensemble brackets), configured in `.actor/pay_per_event.json`.

## Local Development & Verification
```bash
npm install
npm run build
npm test
npm run start:prod
```
Endpoint: `POST http://127.0.0.1:3000/mcp` (`Streamable HTTP`, stateless JSON-RPC).
