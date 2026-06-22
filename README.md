# Binance Trading Agent (MCP)

> A safety-first **Model Context Protocol (MCP) server** that connects any LLM client (Claude, Cursor, custom agents) to the **Binance Spot API** — with a hard focus on guardrails, testnet-first development, and auditable order flow.

<p>
  <img alt="status" src="https://img.shields.io/badge/status-WIP-yellow">
  <img alt="protocol" src="https://img.shields.io/badge/protocol-MCP-blue">
  <img alt="exchange" src="https://img.shields.io/badge/exchange-Binance%20Spot-f0b90b">
  <img alt="safety" src="https://img.shields.io/badge/mode-testnet--first-green">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-lightgrey">
</p>

---

## ✨ Why this project

There is **no official Binance MCP server**. This project implements a thin, well-tested MCP adapter on top of the official Binance REST/WebSocket API, so an LLM agent can read market data and (optionally) place orders **through a strict risk/policy layer** — never directly.

The goal of v1 is **safe infrastructure and analysis**, not a "money-printing robot." An LLM is not a trading strategy; the architecture is designed so strategy can be added, backtested, and gated behind explicit confirmation and limits.

## 🧱 Architecture

```mermaid
flowchart TD
    A["LLM client (agent / Claude / Cursor)"] -->|MCP (JSON-RPC)| B["MCP server"]
    B --> R["Risk / Policy layer<br/>allowlist · limits · confirm · kill switch"]
    R --> C["Domain services<br/>marketData · account · order"]
    C --> D["Binance client<br/>signing · timestamp · retries · error parsing"]
    D --> E["Binance REST / WebSocket API"]
```

**Layered design**

- **Layer 1 — Binance client:** request signing (Ed25519), `timestamp`/`recvWindow` handling, retry/backoff, request-weight accounting, error parsing.
- **Layer 2 — Domain services:** `marketDataService`, `accountService`, `orderService` (futures later).
- **Layer 3 — MCP tools:** each tool calls a domain service (never Binance directly) → easy to test and swap.
- **Cross-cutting — Risk/Policy layer:** symbol allowlist, per-order & daily notional limits, mandatory confirmation, full audit logging, kill switch.

## 🔐 Safety model (built in before any trading code)

- Two separate API keys: **read-only** and **trading-only**
- **Withdrawals disabled** at the Binance API level
- **IP allowlist** on keys; keys live server-side only, never in the MCP client
- **Symbol allowlist** (e.g. `BTCUSDT`, `ETHUSDT`, `BNBUSDT`)
- Per-order and per-day **notional limits**
- `dry_run=true` by default; **explicit confirmation** required for `place_order`
- Pre-trade validation against Binance exchange filters (`LOT_SIZE`, `MIN_NOTIONAL`, `PRICE_FILTER`, `STEP_SIZE`)
- Idempotency via `clientOrderId`
- Full audit log: who / when / which tool / params / Binance response
- **Kill switch** to halt trading instantly

## 🧰 MVP tools (Spot)

| Tool | Type | Input | Purpose |
|------|------|-------|---------|
| `get_spot_price` | read | symbol | price, 24h change, bid/ask |
| `get_klines` | read | symbol, interval, limit | candles |
| `get_order_book` | read | symbol, limit | order book |
| `get_symbol_rules` | read | symbol | minQty, stepSize, tickSize, minNotional |
| `get_account_balances` | read (private) | — | free/locked balances |
| `get_open_orders` | read (private) | symbol? | open orders |
| `get_trade_history` | read (private) | symbol?, limit | recent trades |
| `preview_spot_order` | dry-run | symbol, side, type, qty/quoteQty, price? | pre-trade calculation |
| `place_spot_order` | trade | symbol, side, type, qty, price?, tif | place order |
| `cancel_spot_order` | trade | symbol, orderId | cancel order |

**Not in v1:** futures, margin, OCO, user data stream, autonomous trading without confirmation.

## 🗺️ Roadmap

- [x] **Phase 0** — Spec, repo init, Binance Spot **Testnet** keys, language choice
- [ ] **Phase 1** — Binance client + read-only tools (prices, klines, order book, balances, open orders, trade history, symbol rules)
- [ ] **Phase 2** — Safe testnet trading: risk/policy layer, `preview`/`place`/`cancel`, full logging
- [ ] **Phase 3** — Strategy design + backtesting on historical klines + paper trading
- [ ] **Phase 4** — *(optional)* minimal real-money trading with strict limits
- [ ] **Phase 5** — *(optional)* futures support

## 🛠️ Tech stack

- **Language:** TypeScript (Node 20+) — Python alternative available
- **Protocol:** Model Context Protocol (MCP)
- **Exchange API:** Binance Spot REST + WebSocket
- **Tooling:** strict typing, unit tests for the client & risk layer, structured logging

## 🚀 Getting started

> Testnet-first. Do **not** point this at a real-money account until Phase 3+ is complete.

```bash
# 1. Clone
git clone https://github.com/<your-username>/binance-trading-agent-mcp.git
cd binance-trading-agent-mcp

# 2. Install
npm install

# 3. Configure (Binance Spot TESTNET keys)
cp .env.example .env
#   BINANCE_API_KEY=...        (testnet)
#   BINANCE_API_SECRET=...     (testnet)
#   BINANCE_BASE_URL=https://testnet.binance.vision
#   DRY_RUN=true

# 4. Run the MCP server
npm run dev
```

Then register the server in your MCP client (Claude Desktop / Cursor) and call the read-only tools first.

## ⚠️ Disclaimer

This is engineering infrastructure, **not financial advice**. Automated trading with real funds carries real risk of loss. Use the Binance **Testnet** and `dry_run` mode by default. You are solely responsible for any keys, funds, strategy, and regulatory compliance in your jurisdiction.

## 📄 License

MIT
