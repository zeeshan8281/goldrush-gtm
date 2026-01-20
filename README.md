# ⚡️ GoldRush vs CoinGecko: Real-Time Data Benchmark

A high-performance benchmark tool comparing **GoldRush Streaming API** against **CoinGecko Onchain WebSocket** for live trading data. This project measures latency, throughput, and "Time to First Data" (TTFD) to determine the fastest data source for algorithmic trading on **Base** and **Solana**.

![Status](https://img.shields.io/badge/Status-Stable-green) ![Stack](https://img.shields.io/badge/Stack-Node.js_Vite-blue) ![License](https://img.shields.io/badge/License-MIT-purple)

## 🎯 Objective
To provide an **"apples-to-apples" comparison** of live market data streams by running identical listeners on both providers and clocking their performance in real-time.

**Key Comparisons:**
*   **GoldRush:** Uses `updatePairs` stream (Event-driven, Push-based).
*   **CoinGecko:** Uses `OnchainOHLCV` stream (1s Interval).

**Key Metrics Tracked:**
*   **Time to First Data (TTFD):** How fast does the stream deliver the first packet after connection?
*   **Latency:**
    *   *GoldRush:* Transport latency (Time of Event vs Arrival).
    *   *CoinGecko:* Age of Data (Time of Candle Open vs Arrival).
*   **Events per Interval:** Density of data (candles/ticks) received per minute.
*   **Jitter (Stability):** Variance in latency.

## 📊 Features
*   **Dual-Stream Architecture:** Simultaneous WebSocket connections to GoldRush and CoinGecko.
*   **Live Latency Charts:** Real-time visualization of performance delta.
*   **Split-View Dashboard:** Side-by-side terminal logs for direct feed comparison.
*   **Heads-Up Display (HUD):** Real-time stats for P50, P95, and Jitter.
*   **Multi-Chain Support:** Configured for **Base** (Virtual Protocol) and **Solana** (Bonk).

## 🏗️ Architecture

```mermaid
graph TD
    A[GoldRush API] -->|"WebSocket (updatePairs)"| C(Node.js Backend)
    B[CoinGecko API] -->|"WebSocket (OnchainOHLCV 1s)"| C
    C -->|Aggregated Metrics| D[React Frontend]
    C -->|Trade Simulation| D
    D -->|Charts & Logs| E(User Interface)
```

**Backend (`/backend`)**:
*   Node.js + `ws` + `graphql-ws`
*   Calculates rolling stats (P50, P95) and throughput (Hz).
*   Manages "Stopwatch" logic for TTFD measurement.

**Frontend (`/frontend`)**:
*   React + Vite (TailwindCSS)
*   `Recharts` for Metric History.
*   `Lightweight Charts` for Price Candles.
*   Real-time "Terminal" logs for debugging.

## 🚀 Quick Start

### Prerequisites
*   Node.js 18+
*   **GoldRush API Key** ([Sign up](https://goldrush.dev))
*   **CoinGecko API Key** ([Sign up](https://coingecko.com))

### 1. Installation

```bash
git clone https://github.com/zeeshan8281/goldrush-sales-tool.git
cd goldrush-sales-tool

# Install Backend
cd backend && npm install

# Install Frontend
cd ../frontend && npm install
```

### 2. Configuration (`backend/.env`)

Create a `.env` file in the `backend` directory:

```env
COVALENT_API_KEY=your_goldrush_key
COINGECKO_API_KEY=your_coingecko_key

# Default Token (Virtual Protocol on Base)
CURRENT_CHAIN=BASE_MAINNET
PAIR_ADDRESS=0x9c087Eb773291e50CF6c6a90ef0F4500e349B903
```

### 3. Running benchmark

**Terminal 1 (Backend):**
```bash
cd backend
node index.js
```

**Terminal 2 (Frontend):**
```bash
cd frontend
npm run dev
```

Open **http://localhost:5173** (or the port specified in terminal) to view the dashboard.

## 🤝 Contributing
PRs are welcome! Please ensure you:
1.  Run `node index.js` to verify backend streams.
2.  Check the "Stats" page for any rendering errors.

## 📝 License
MIT License. Built for the GoldRush community.
