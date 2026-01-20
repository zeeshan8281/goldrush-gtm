const express = require('express');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const cors = require('cors');
const { createClient } = require('graphql-ws');
require('dotenv').config();
const logger = require('./utils/logger');
const RollingStats = require('./utils/stats');

const grStats = new RollingStats();
const cgStats = new RollingStats();

// Global Interval Buckets for Raw Jitter (Reset every 60s)
let intervalLatencies = {
    goldrush: [],
    coingecko: []
};

// Per-Interval Event Counters (Reset every 60s snapshot)
let intervalEvents = {
    goldrush: 0,
    coingecko: 0
};

// Carry-Forward Stats (Prevent 0-flicker)
let lastIntervalStats = {
    goldrush: { p50: 0, p95: 0, p99: 0, jitter: 0, stdDev: 0, eventCount: 0 },
    coingecko: { p50: 0, p95: 0, p99: 0, jitter: 0, stdDev: 0, eventCount: 0 }
};

// Track last value of previous interval for Delta calculation
let lastIntervalEndVal = {
    goldrush: 0,
    coingecko: 0
};

let coinGeckoLatestStats = { p50: 0, p95: 0, jitter: 0 };

global.getSymbol = () => SYMBOL;

global.updatePairs = (symbol, data) => {
    if (pairs[symbol]) {
        Object.assign(pairs[symbol], data);
        if (data.stats) {
            coinGeckoLatestStats = data.stats;
        }
    }
};

// --- CONFIGURATION ---
const PORT = process.env.PORT || 3002;
let SYMBOL = 'VIRTUAL';
let VIRTUALS_ADDRESS = '0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b';
let PAIR_ADDRESS = '0x9c087Eb773291e50CF6c6a90ef0F4500e349B903';
let CURRENT_CHAIN = 'BASE_MAINNET';

const CHAIN_CONFIG = {
    SOLANA_MAINNET: {
        name: 'SOLANA',
        goldrushChain: 'SOLANA_MAINNET',
        coinGeckoNetwork: 'solana'
    },
    BASE_MAINNET: {
        name: 'BASE',
        goldrushChain: 'BASE_MAINNET',
        coinGeckoNetwork: 'base'
    }
};

// --- STATE MANAGEMENT ---
let pairs = {
    [SYMBOL]: {
        price: 0,
        fastPrice: 0,
        coinGeckoPrice: 0
    }
};

// Store OHLCV candle arrays for charts (independent)
let goldrushCandles = [];
let coinGeckoCandles = [];

let clients = new Set();
let isRunning = true;
let streamsStartTime = 0;

// Log history buffer (replayed to new clients)
let logHistory = {
    goldrush: [],
    coingecko: []
};

// Event counters for numbered logging
let eventCounters = {
    goldrushOHLCV: 0,
    goldrush: 0,
    coingecko: 0
};

// --- SERVER SETUP ---
const app = express();
app.use(cors());
app.use(express.json());

// Health check endpoint
app.get('/', (req, res) => {
    res.json({ status: 'ok', message: 'GoldRush vs CoinGecko Trading Bot' });
});

// Endpoint to update the token dynamically
app.post('/update-token', async (req, res) => {
    const { address, symbol, pairAddress } = req.body;
    if (!address) return res.status(400).json({ error: 'Address is required' });

    const isEVM = address.startsWith('0x');
    const newChain = isEVM ? 'BASE_MAINNET' : 'SOLANA_MAINNET';
    const config = CHAIN_CONFIG[newChain];

    const targetPair = pairAddress || address;
    const needsFullRestart = newChain !== CURRENT_CHAIN || targetPair !== PAIR_ADDRESS;

    if (needsFullRestart) {
        console.log(`\n🔄 SWITCHING TO ${newChain} NETWORK...`);
        CURRENT_CHAIN = newChain;
        PAIR_ADDRESS = targetPair;
        SYMBOL = symbol || (isEVM ? 'TOKEN' : 'BONK');

        // Reset Global State
        pairs = { [SYMBOL]: { price: 0, fastPrice: 0, coinGeckoPrice: 0 } };
        goldrushCandles = [];
        coinGeckoCandles = [];

        performanceHistory = [];

        broadcast({ type: 'RESET', data: { symbol: SYMBOL, chain: newChain } });

        // Reset Metrics & Stats
        metricsHistory = [];
        throughputCounters = { goldrush: 0, coingecko: 0 };
        currentThroughput = { goldrush: 0, coingecko: 0 };
        throughputHistory = { goldrush: [], coingecko: [] };
        avgCandlesPerSecond = { goldrush: 0, coingecko: 0 };

        latencyStats = {
            goldrush: { sum: 0, count: 0 },
            coingecko: { sum: 0, count: 0 }
        };

        grStats.reset();
        cgStats.reset();

        latency300 = {
            goldrush: { samples: [], sum: 0 },
            coingecko: { samples: [], sum: 0 }
        };

        connectionMetrics = {
            goldrush: {
                ringBufferStart: 0,
                ringBufferTTFD: 0,
                ringBufferReceived: false,
                liveDataTTFD: 0,
                connects: 0,
                errors: 0,
                lastError: null
            },
            coingecko: {
                liveDataStart: 0,
                liveDataTTFD: 0,
                connects: 0,
                errors: 0,
                lastError: null
            }
        };

        eventCounters = { goldrush: 0, coingecko: 0, goldrushOHLCV: 0 };

        latencyDelta = {
            goldrush: { prevLatency: null, deltas: [], sum: 0 },
            coingecko: { prevLatency: null, deltas: [], sum: 0 }
        };

        intervalLatencies = {
            goldrush: [],
            coingecko: []
        };

        intervalEvents = {
            goldrush: 0,
            coingecko: 0
        };

        logHistory = {
            goldrush: [],
            coingecko: []
        };

        lastIntervalStats = {
            goldrush: { p50: 0, p95: 0, p99: 0, jitter: 0, stdDev: 0, eventCount: 0 },
            coingecko: { p50: 0, p95: 0, p99: 0, jitter: 0, stdDev: 0, eventCount: 0 }
        };

        lastIntervalEndVal = {
            goldrush: 0,
            coingecko: 0
        };

        coinGeckoLatestStats = { p50: 0, p95: 0, jitter: 0 };

        streamsStartTime = Date.now();
        console.log("⚠️ FULL BACKEND STATE RESET TRIGGERED ⚠️");

        const restartTime = new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const restartMsg = {
            id: `restart-${Date.now()}`,
            eventNum: 'SYS',
            eventType: 'RESTART',
            time: restartTime,
            timestamp: Date.now(),
            details: `🔄 Switching to ${SYMBOL} on ${newChain}`
        };

        broadcast({ type: 'LOG_EVENT', provider: 'goldrush', data: restartMsg });
        broadcast({ type: 'LOG_EVENT', provider: 'coingecko', data: { ...restartMsg, timestamp: restartMsg.timestamp / 1000 } });

        startStream();

        if (coinGeckoCleanup) {
            coinGeckoCleanup();
            await initCoinGeckoProvider();
        }
    }

    res.json({ success: true, symbol: SYMBOL, chain: newChain });
});

// --- TIMEFRAME API ---
let currentTimeframe = '1m';

app.get('/api/timeframe', (req, res) => {
    res.json({
        current: currentTimeframe,
        available: ['1m', '5m', '15m']
    });
});

app.post('/api/timeframe', (req, res) => {
    const { timeframe } = req.body;
    if (!timeframe || !['1m', '5m', '15m'].includes(timeframe)) {
        return res.status(400).json({ error: 'Invalid timeframe. Use 1m, 5m, or 15m.' });
    }

    console.log(`🕐 Switching all providers to ${timeframe} timeframe`);
    currentTimeframe = timeframe;

    broadcast({ type: 'TIMEFRAME_CHANGE', data: { timeframe } });

    res.json({ success: true, timeframe });
});

// --- THROUGHPUT TRACKING (Hz) ---
let throughputCounters = { goldrush: 0, coingecko: 0 };
let currentThroughput = { goldrush: 0, coingecko: 0 };
let throughputHistory = { goldrush: [], coingecko: [] };
let avgCandlesPerSecond = { goldrush: 0, coingecko: 0 };

let latencyStats = {
    goldrush: { sum: 0, count: 0 },
    coingecko: { sum: 0, count: 0 }
};

// Rolling latency over last 300 candles per provider
let latency300 = {
    goldrush: { samples: [], sum: 0 },
    coingecko: { samples: [], sum: 0 }
};

// --- METRICS HISTORY FOR COMPARISON CHARTS ---
let connectionMetrics = {
    goldrush: {
        connectTime: 0,
        ringBufferStart: 0,
        ringBufferTTFD: 0,
        ringBufferReceived: false,
        liveDataTTFD: 0,
        connects: 0,
        errors: 0,
        lastError: null
    },
    coingecko: {
        connectTime: 0,
        liveDataStart: 0,
        liveDataTTFD: 0,
        connects: 0,
        errors: 0,
        lastError: null
    }
};

// --- LATENCY DELTA TRACKING (for stability score) ---
let latencyDelta = {
    goldrush: { prevLatency: null, deltas: [], sum: 0 },
    coingecko: { prevLatency: null, deltas: [], sum: 0 }
};

const MAX_ACCEPTABLE_DELTA = 50000;

function addLatencyDelta(provider, currentLatency) {
    const data = latencyDelta[provider];
    if (!data) return;

    if (data.prevLatency !== null) {
        const delta = Math.abs(currentLatency - data.prevLatency);
        data.deltas.push(delta);
        data.sum += delta;

        if (data.deltas.length > 100) {
            const removed = data.deltas.shift();
            data.sum -= removed;
        }
    }
    data.prevLatency = currentLatency;
}

function getStabilityScore(provider) {
    const data = latencyDelta[provider];

    let deltaScore = 100;
    if (data && data.deltas.length > 0) {
        const avgDelta = data.sum / data.deltas.length;
        deltaScore = Math.max(0, 100 - (avgDelta / MAX_ACCEPTABLE_DELTA * 100));
    }

    const MAX_LATENCY_FOR_PENALTY = 60000;
    const PENALTY_WEIGHT = 30;
    const avgLatency = getAvgLatency300(provider);
    const latencyPenalty = Math.min(PENALTY_WEIGHT, (avgLatency / MAX_LATENCY_FOR_PENALTY) * PENALTY_WEIGHT);

    const score = Math.max(0, deltaScore - latencyPenalty);
    return Math.round(score);
}

function getAvgDelta(provider) {
    const data = latencyDelta[provider];
    if (!data || data.deltas.length === 0) return 0;
    return Math.round(data.sum / data.deltas.length);
}

let metricsHistory = [];

function addLatencySample(provider, latency) {
    const data = latency300[provider];
    if (!data) return;

    data.samples.push(latency);
    data.sum += latency;

    if (data.samples.length > 300) {
        const removed = data.samples.shift();
        data.sum -= removed;
    }
}

function getAvgLatency300(provider) {
    const data = latency300[provider];
    if (!data || data.samples.length === 0) return 0;
    return Math.round(data.sum / data.samples.length);
}

// Reset counters every second and calculate rolling average
setInterval(() => {
    currentThroughput = { ...throughputCounters };

    ['goldrush', 'coingecko'].forEach(p => {
        throughputHistory[p].push(currentThroughput[p]);
        if (throughputHistory[p].length > 60) throughputHistory[p].shift();

        const sum = throughputHistory[p].reduce((a, b) => a + b, 0);
        avgCandlesPerSecond[p] = throughputHistory[p].length > 0
            ? parseFloat((sum / throughputHistory[p].length).toFixed(2))
            : 0;
    });

    throughputCounters = { goldrush: 0, coingecko: 0 };

    if (isRunning) {
        broadcast({
            type: 'METRICS_UPDATE',
            data: {
                current: currentThroughput,
                average: avgCandlesPerSecond
            }
        });
    }
}, 1000);

// Store latest averages for the API
let latestLatency = { goldrush: 0, coingecko: 0 };

// Snapshot History every 60 seconds
setInterval(() => {
    if (!isRunning) return;

    const getAvg = (provider) => {
        const s = latencyStats[provider];
        if (s.count === 0) return latestLatency[provider] || 0;
        const avg = Math.round(s.sum / s.count);
        s.sum = 0; s.count = 0;
        return avg;
    };

    const grAvg = getAvg('goldrush');
    const cgAvg = getAvg('coingecko');

    latestLatency = { goldrush: grAvg, coingecko: cgAvg };

    const snapshot = {
        time: Date.now(),
        goldrush: { avgLatency: grAvg },
        coingecko: { avgLatency: cgAvg }
    };

    performanceHistory.push(snapshot);
    if (performanceHistory.length > 1000) performanceHistory.shift();

    broadcast({ type: 'HISTORY_UPDATE', data: performanceHistory });

    broadcast({
        type: 'STATS_UPDATE',
        data: {
            uptime: Date.now() - startedAt,
            throughput: currentThroughput,
            avgLatency: { goldrush: grAvg, coingecko: cgAvg },
            metricsHistory: metricsHistory,
            eventCount: {
                goldrush: eventCounters.goldrush,
                coingecko: eventCounters.coingecko
            }
        }
    });

    const grCurrentStats = grStats.getStats();
    const cgCurrentStats = cgStats.getStats();

    function calculateMaxIntervalDelta(samples, prevVal) {
        if (!samples || samples.length === 0) return 0;
        let maxD = 0;
        let prev = prevVal;

        if (prev === 0 && samples.length > 0) prev = samples[0];

        for (const val of samples) {
            const diff = Math.abs(val - prev);
            if (diff > maxD) maxD = diff;
            prev = val;
        }
        return maxD;
    }

    if (intervalLatencies.goldrush.length > 0) {
        lastIntervalStats.goldrush.stdDev = calculateMaxIntervalDelta(intervalLatencies.goldrush, lastIntervalEndVal.goldrush);
        lastIntervalEndVal.goldrush = intervalLatencies.goldrush[intervalLatencies.goldrush.length - 1];
    }
    if (intervalLatencies.coingecko.length > 0) {
        lastIntervalStats.coingecko.stdDev = calculateMaxIntervalDelta(intervalLatencies.coingecko, lastIntervalEndVal.coingecko);
        lastIntervalEndVal.coingecko = intervalLatencies.coingecko[intervalLatencies.coingecko.length - 1];
    }

    const metricsSnapshot = {
        time: Date.now(),
        goldrush: {
            ringBufferTTFD: connectionMetrics.goldrush.ringBufferTTFD,
            liveDataTTFD: connectionMetrics.goldrush.liveDataTTFD,
            candlesPerSec: avgCandlesPerSecond.goldrush,
            jitter: grCurrentStats.jitter,
            stdDev: lastIntervalStats.goldrush.stdDev,
            p95: grCurrentStats.p95,
            p99: grCurrentStats.p99,
            eventCount: eventCounters.goldrush,
            intervalEventCount: intervalEvents.goldrush,
            avgLatency: grAvg
        },
        coingecko: {
            liveDataTTFD: connectionMetrics.coingecko.liveDataTTFD,
            candlesPerSec: avgCandlesPerSecond.coingecko,
            jitter: cgCurrentStats.jitter,
            stdDev: lastIntervalStats.coingecko.stdDev,
            p95: cgCurrentStats.p95,
            p99: cgCurrentStats.p99,
            eventCount: eventCounters.coingecko,
            intervalEventCount: intervalEvents.coingecko,
            avgLatency: cgAvg
        }
    };

    intervalLatencies.goldrush = [];
    intervalLatencies.coingecko = [];
    intervalEvents.goldrush = 0;
    intervalEvents.coingecko = 0;

    metricsHistory.push(metricsSnapshot);
    if (metricsHistory.length > 60) metricsHistory.shift();
}, 60000);

function countUpdate(provider) {
    if (throughputCounters[provider] !== undefined) {
        throughputCounters[provider]++;
    }
}

// --- STATS ENDPOINT ---
const startedAt = Date.now();
let performanceHistory = [];

app.get('/stats', (req, res) => {
    const uptime = Date.now() - startedAt;

    res.json({
        uptime,
        history: performanceHistory,
        throughput: currentThroughput,
        candlesPerMinute: {
            goldrush: currentThroughput.goldrush * 60,
            coingecko: currentThroughput.coingecko * 60
        },
        latencyRace: {
            goldrush: { avgLatency: latestLatency.goldrush },
            coingecko: { avgLatency: latestLatency.coingecko }
        },
        avgLatency300: {
            goldrush: getAvgLatency300('goldrush'),
            coingecko: getAvgLatency300('coingecko')
        },
        jitter: {
            goldrush: grStats.getStats().jitter,
            coingecko: cgStats.getStats().jitter
        },
        p99: {
            goldrush: grStats.getStats().p99,
            coingecko: cgStats.getStats().p99
        }
    });
});

// --- METRICS HISTORY ENDPOINT ---
app.get('/metrics-history', (req, res) => {
    res.json({
        history: metricsHistory,
        current: {
            goldrush: {
                loadTime: connectionMetrics.goldrush.loadTime,
                candlesPerSec: avgCandlesPerSecond.goldrush,
                latencyVariance: getAvgDelta('goldrush'),
                latency300: getAvgLatency300('goldrush')
            },
            coingecko: {
                loadTime: connectionMetrics.coingecko.loadTime,
                candlesPerSec: avgCandlesPerSecond.coingecko,
                latencyVariance: getAvgDelta('coingecko'),
                latency300: getAvgLatency300('coingecko')
            }
        }
    });
});

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// --- BROADCAST HELPER ---
function broadcast(msg) {
    if (!isRunning) return;
    const data = JSON.stringify(msg);

    if (msg.type === 'LOG_EVENT' && msg.provider) {
        const maxLogs = 100;
        if (logHistory[msg.provider]) {
            logHistory[msg.provider].push(msg);
            if (logHistory[msg.provider].length > maxLogs) {
                logHistory[msg.provider].shift();
            }
        }
    }

    clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(data);
        }
    });
}

// --- GOLDRUSH STREAM ---
let goldrushCleanup = null;

function startStream() {
    if (goldrushCleanup) {
        console.log('🧹 Cleaning up previous GoldRush streams...');
        goldrushCleanup();
        goldrushCleanup = null;
    }

    console.log(`🚀 Starting GoldRush OHLCV Pairs Stream on: ${CURRENT_CHAIN}`);

    const grWsClient = createClient({
        url: 'wss://gr-staging-v2.streaming.covalenthq.com/graphql',
        webSocketImpl: WebSocket,
        connectionParams: {
            GOLDRUSH_API_KEY: process.env.COVALENT_API_KEY
        },
        retryAttempts: Infinity,
        shouldRetry: () => true,
        retry: async (retries) => {
            const delay = Math.min(1000 * Math.pow(2, retries), 30000);
            console.log(`🔄 GoldRush OHLCV reconnecting in ${delay / 1000}s (attempt ${retries + 1})...`);
            await new Promise(resolve => setTimeout(resolve, delay));
        },
        on: {
            connected: () => {
                connectionMetrics.goldrush.connectTime = Date.now();
                console.log(`✅ Connected to GoldRush OHLCV Stream!`);
            },
            error: (err) => {
                console.error('❌ GoldRush OHLCV WS Error:', err);
                connectionMetrics.goldrush.errors++;
                connectionMetrics.goldrush.lastError = Date.now();
            },
            closed: () => console.log('📴 GoldRush OHLCV Stream Disconnected - will auto-reconnect')
        }
    });

    const query = `subscription {
        ohlcvCandlesForPair(
            chain_name: ${CURRENT_CHAIN}
            pair_addresses: ["${PAIR_ADDRESS}"]
            interval: ONE_MINUTE
            timeframe: ONE_HOUR
        ) {
            chain_name
            pair_address
            interval
            timeframe
            timestamp
            open
            high
            low
            close
            volume
            volume_usd
            quote_rate
            quote_rate_usd
            base_token {
                contract_ticker_symbol
            }
            quote_token {
                contract_ticker_symbol
            }
        }
    }`;

    const ohlcvUnsub = grWsClient.subscribe({ query }, {
        next: (result) => {
            const candles = result?.data?.ohlcvCandlesForPair;
            if (candles && candles.length > 0) {
                eventCounters.goldrushOHLCV++;
                const c = candles[candles.length - 1];
                const timeStr = new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
                console.log(`\n[GOLDRUSH] OHLCV Event #${eventCounters.goldrushOHLCV} (${candles.length} candles)`);
                console.log(`  O:${c.open?.toFixed(4)} H:${c.high?.toFixed(4)} L:${c.low?.toFixed(4)} C:${c.close?.toFixed(4)} V:${c.volume?.toFixed(2)}`);
                console.log(`  Timestamp: ${c.timestamp}`);

                if (!connectionMetrics.goldrush.ringBufferReceived) {
                    if (candles.length > 1) {
                        connectionMetrics.goldrush.ringBufferTTFD = Date.now() - connectionMetrics.goldrush.connectTime;
                        console.log(`[${timeStr}] [GOLDRUSH] RING BUFFER  | Received ${candles.length} candles | TTFD: ${connectionMetrics.goldrush.ringBufferTTFD}ms`);
                    } else {
                        connectionMetrics.goldrush.ringBufferReceived = true;

                        if (connectionMetrics.goldrush.ringBufferTTFD === 0) {
                            connectionMetrics.goldrush.ringBufferTTFD = Date.now() - connectionMetrics.goldrush.connectTime;
                        }

                        if (connectionMetrics.goldrush.liveDataTTFD === 0) {
                            connectionMetrics.goldrush.liveDataTTFD = Date.now() - connectionMetrics.goldrush.connectTime;
                        }
                        console.log(`[${timeStr}] [GOLDRUSH] RING BUFFER  | Skipped/Complete | TTFD: ${connectionMetrics.goldrush.ringBufferTTFD}ms`);
                        console.log(`[${timeStr}] [GOLDRUSH] LIVE DATA    | First candle | TTFD: ${connectionMetrics.goldrush.liveDataTTFD}ms`);
                    }
                }

                processGoldrushOHLCV(candles);
            }
        },
        error: (err) => {
            console.error('❌ GoldRush Subscription Error:', err);
            connectionMetrics.goldrush.errors++;
            connectionMetrics.goldrush.lastError = Date.now();
        },
        complete: () => console.log('GoldRush OHLCV Stream Completed')
    });

    // updatePairs Stream for Latency Metrics
    console.log('📊 Starting GoldRush updatePairs Stream...');
    const grUpdatePairsClient = createClient({
        url: 'wss://gr-staging-v2.streaming.covalenthq.com/graphql',
        webSocketImpl: WebSocket,
        connectionParams: {
            GOLDRUSH_API_KEY: process.env.COVALENT_API_KEY
        },
        retryAttempts: Infinity,
        shouldRetry: () => true,
        retry: async (retries) => {
            const delay = Math.min(1000 * Math.pow(2, retries), 30000);
            console.log(`🔄 GoldRush updatePairs reconnecting in ${delay / 1000}s (attempt ${retries + 1})...`);
            await new Promise(resolve => setTimeout(resolve, delay));
        },
        on: {
            connected: () => console.log('✅ Connected to GoldRush updatePairs Stream!'),
            error: (err) => console.error('❌ GoldRush UpdatePairs WS Error:', err),
            closed: () => console.log('📴 GoldRush updatePairs Stream Disconnected - will auto-reconnect')
        }
    });

    const updateQuery = `subscription {
        updatePairs(
            chain_name: ${CURRENT_CHAIN}
            pair_addresses: ["${PAIR_ADDRESS}"]
        ) {
            chain_name
            pair_address
            timestamp
            quote_rate
            quote_rate_usd
        }
    }`;

    const updateUnsub = grUpdatePairsClient.subscribe({ query: updateQuery }, {
        next: (result) => {
            const update = result?.data?.updatePairs;
            if (update) {
                eventCounters.goldrush++;
                const timeStr = new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
                console.log(`\n[GOLDRUSH] updatePairs Event #${eventCounters.goldrush}`);
                console.log(`  Timestamp: ${update.timestamp}`);

                const eventTime = new Date(update.timestamp).getTime();
                const latency = Date.now() - eventTime;

                if (connectionMetrics.goldrush.liveDataTTFD === 0) {
                    connectionMetrics.goldrush.liveDataTTFD = Date.now() - connectionMetrics.goldrush.connectTime;
                    console.log(`[${timeStr}] [GOLDRUSH] LIVE DATA    | First tick | TTFD: ${connectionMetrics.goldrush.liveDataTTFD}ms`);
                }

                let priceUsd = update.quote_rate_usd || 0;
                if (CURRENT_CHAIN === 'SOLANA_MAINNET' && priceUsd < 0.001 && priceUsd > 0) {
                    priceUsd = priceUsd * 100000;
                    console.log(`[${timeStr}] [GOLDRUSH] SOLANA FIX  | Normalized price = $${priceUsd.toFixed(4)}`);
                }

                console.log(`[${timeStr}] [GOLDRUSH] STREAM     | Tick received | Price: $${priceUsd?.toFixed(4)} | Latency: ${latency}ms | Timestamp: ${update.timestamp}`);

                broadcast({
                    type: 'LOG_EVENT',
                    provider: 'goldrush',
                    data: {
                        id: `gr-update-${eventCounters.goldrush}`,
                        eventNum: eventCounters.goldrush,
                        eventType: 'updatePairs',
                        time: timeStr,
                        timestamp: update.timestamp,
                        price: priceUsd?.toFixed(4)
                    }
                });

                update.price_usd = priceUsd;
                processGoldrushUpdate(update);
            }
        },
        error: (err) => console.error('❌ GoldRush UpdatePairs Error:', err),
        complete: () => console.log('GoldRush UpdatePairs Stream Completed')
    });

    goldrushCleanup = () => {
        console.log('🛑 Disposing GoldRush Clients...');
        ohlcvUnsub();
        updateUnsub();
        grWsClient.dispose();
        grUpdatePairsClient.dispose();
    };
}

function processGoldrushUpdate(update) {
    if (!update || !update.timestamp) return;

    const now = Date.now();
    const blockTime = new Date(update.timestamp).getTime();
    const latency = now - blockTime;

    const price = parseFloat(update.quote_rate_usd || 0).toFixed(2);
    const timeStr = new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
    console.log(`[${timeStr}] [GOLDRUSH] STREAM     | Tick received | Price: $${price} | Latency: ${latency}ms | Timestamp: ${update.timestamp}`);

    grStats.add(latency);
    latestLatency.goldrush = latency;
    intervalEvents.goldrush++;

    intervalLatencies.goldrush.push(latency);

    addLatencySample('goldrush', latency);
    latencyStats.goldrush.sum += latency;
    latencyStats.goldrush.count++;
    addLatencyDelta('goldrush', latency);
    countUpdate('goldrush');
}

function processGoldrushOHLCV(candles) {
    if (!candles || candles.length === 0) return;

    const latestCandle = candles[candles.length - 1];
    const price = latestCandle.close || latestCandle.quote_rate;

    if (price) {
        pairs[SYMBOL].price = price;
        pairs[SYMBOL].fastPrice = price;
    }

    const newCandles = candles.map(c => ({
        time: Math.floor(new Date(c.timestamp).getTime() / 1000),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close
    }));

    const candleMap = new Map();
    goldrushCandles.forEach(c => candleMap.set(c.time, c));
    newCandles.forEach(c => candleMap.set(c.time, c));

    goldrushCandles = Array.from(candleMap.values())
        .sort((a, b) => a.time - b.time)
        .slice(-15);

    broadcast({
        type: 'FAST_TICK',
        data: {
            pair: SYMBOL,
            price: price,
            timestamp: Date.now(),
            latency: latestLatency.goldrush,
            candles: goldrushCandles,
            throughput: avgCandlesPerSecond.goldrush
        }
    });
}

// --- COINGECKO WEBSOCKET ---
let coinGeckoCleanup = null;

async function initCoinGeckoProvider() {
    console.log("🦎 Connecting to CoinGecko WebSocket...");

    const config = CHAIN_CONFIG[CURRENT_CHAIN];
    const networkId = config.coinGeckoNetwork;

    const ws = new WebSocket(`wss://stream.coingecko.com/v1?x_cg_pro_api_key=${process.env.COINGECKO_API_KEY}`);

    ws.on('open', () => {
        console.log("✅ CoinGecko WS Connected");
        connectionMetrics.coingecko.connects++;
        connectionMetrics.coingecko.connectTime = Date.now();

        // Subscribe to OnchainOHLCV channel (for TTFD measurement)
        const ohlcvSubscribeMsg = {
            command: "subscribe",
            identifier: JSON.stringify({ channel: "OnchainOHLCV" })
        };
        ws.send(JSON.stringify(ohlcvSubscribeMsg));
        console.log("📤 Sent CoinGecko OnchainOHLCV subscription");
    });

    ws.on('message', (data) => {
        try {
            const msg = JSON.parse(data);

            // Handle subscription confirmation
            if (msg.type === "confirm_subscription") {
                const channel = JSON.parse(msg.identifier).channel;
                console.log(`✅ CoinGecko ${channel} subscription confirmed`);

                if (channel === "OnchainOHLCV") {
                    // Start streaming OHLCV data (for TTFD & Latency)
                    const streamMsg = {
                        command: "message",
                        identifier: JSON.stringify({ channel: "OnchainOHLCV" }),
                        data: JSON.stringify({
                            "network_id:pool_addresses": [`${networkId}:${PAIR_ADDRESS.toLowerCase()}`],
                            "interval": "1s",
                            "token": "base",
                            "action": "set_pools"
                        })
                    };
                    ws.send(JSON.stringify(streamMsg));
                    console.log(`📤 Streaming OHLCV for ${networkId}:${PAIR_ADDRESS} (TTFD & Latency measurement)`);
                }
                return;
            }

            // Handle successful subscription message
            if (msg.code === 2000 && msg.message && msg.message.includes("Subscription successful")) {
                console.log(`✅ ${msg.message}`);
                return;
            }

            // Handle OnchainOHLCV data (Unified TTFD & Latency)
            if (msg.ch === "G3" && msg.c !== undefined && msg.t !== undefined) {
                processCoinGeckoOHLCV(msg);
                return;
            }



        } catch (err) {
            console.error("❌ CoinGecko Message Parse Error:", err);

        }
    });

    ws.on('error', (err) => {
        console.error("❌ CoinGecko WS Error:", err.message);
        console.error("Full error:", err);
        connectionMetrics.coingecko.errors++;
        connectionMetrics.coingecko.lastError = err.message;
    });

    ws.on('close', (code, reason) => {
        console.warn(`⚠️ CoinGecko WS Closed. Code: ${code}, Reason: ${reason}. Reconnecting in 5s...`);
        setTimeout(initCoinGeckoProvider, 5000);
    });

    coinGeckoCleanup = () => {
        console.log('🛑 Disposing CoinGecko Client...');
        ws.removeAllListeners(); // Prevent auto-reconnect logic
        ws.terminate();
    };
}

function processCoinGeckoOHLCV(data) {
    // TTFD on first OHLCV data (for TTFD measurement only)
    if (connectionMetrics.coingecko.liveDataTTFD === 0) {
        connectionMetrics.coingecko.liveDataTTFD = Date.now() - connectionMetrics.coingecko.connectTime;
        const timeStr = new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
        console.log(`[${timeStr}] [COINGECKO] LIVE DATA    | First OHLCV | TTFD: ${connectionMetrics.coingecko.liveDataTTFD}ms`);
    }

    // Update candle buffer for charts (UI display only - no latency tracking)
    const candle = {
        time: data.t,  // Unix timestamp
        open: data.o,
        high: data.h,
        low: data.l,
        close: data.c,
        volume: data.v
    };

    const lastCandle = coinGeckoCandles[coinGeckoCandles.length - 1];
    if (lastCandle && lastCandle.time === candle.time) {
        coinGeckoCandles[coinGeckoCandles.length - 1] = candle;
    } else {
        coinGeckoCandles.push(candle);
        if (coinGeckoCandles.length > 15) coinGeckoCandles.shift();
    }

    pairs[SYMBOL].coinGeckoPrice = candle.close;

    // --- LATENCY CALCULATION (Using OHLCV data as requested) ---
    // Note: 't' is Opening Timestamp. Latency = Now - OpenTime.
    const now = Date.now();
    const tradeTime = data.t * 1000;
    const latency = now - tradeTime;

    eventCounters.coingecko++;

    countUpdate('coingecko');
    latencyStats.coingecko.sum += latency;
    latencyStats.coingecko.count++;

    cgStats.add(latency);
    intervalLatencies.coingecko.push(latency);
    intervalEvents.coingecko++;

    addLatencySample('coingecko', latency);
    addLatencyDelta('coingecko', latency);
    latestLatency.coingecko = latency;

    const timeStr = new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });

    // Broadcast GECKO_TICK (using OHLCV update)
    broadcast({
        type: 'GECKO_TICK',
        data: {
            pair: SYMBOL,
            price: candle.close,
            latency: latency,
            candles: coinGeckoCandles,
            throughput: avgCandlesPerSecond.coingecko,
            timestamp: now
        }
    });

    // Log event
    broadcast({
        type: 'LOG_EVENT',
        provider: 'coingecko',
        data: {
            id: `cg-ohlcv-${eventCounters.coingecko}`,
            eventNum: eventCounters.coingecko,
            eventType: 'CandleUpdate',
            time: timeStr,
            timestamp: tradeTime,
            tradeType: 'UPDATE',
            price: candle.close?.toFixed(4),
            volume: candle.volume?.toFixed(2),
            latency: latency
        }
    });
}



// --- DEPLOYMENT: SERVE STATIC FRONTEND ---
if (process.env.NODE_ENV === 'production') {
    const frontendPath = path.join(__dirname, '../frontend/dist');
    app.use(express.static(frontendPath));
    console.log(`📂 Serving static files from: ${frontendPath}`);

    app.get('*', (req, res) => {
        res.sendFile(path.join(frontendPath, 'index.html'));
    });
}

// --- SERVER START ---
server.listen(PORT, async () => {
    console.log(`🚀 Server Starting (${CURRENT_CHAIN} - ${SYMBOL})...`);

    try {
        streamsStartTime = Date.now();
        startStream(); // GoldRush
        await initCoinGeckoProvider(); // CoinGecko
    } catch (err) {
        console.error("❌ Stats Server Init Error:", err);
    }

    console.log(`✅ Backend listening on http://localhost:${PORT}`);
});

// --- WS CONNECTION HANDLING ---
wss.on('connection', (ws) => {
    clients.add(ws);

    ws.send(JSON.stringify({
        type: 'INIT',
        data: { pairs, trades: [], ideas: [] }
    }));

    if (goldrushCandles.length > 0) {
        ws.send(JSON.stringify({
            type: 'FAST_TICK',
            data: {
                pair: SYMBOL,
                price: pairs[SYMBOL].fastPrice,
                timestamp: Date.now(),
                latency: 0,
                candles: goldrushCandles
            }
        }));
    }

    if (coinGeckoCandles.length > 0) {
        ws.send(JSON.stringify({
            type: 'GECKO_TICK',
            data: {
                pair: SYMBOL,
                price: pairs[SYMBOL].coinGeckoPrice,
                timestamp: Date.now(),
                latency: 0,
                candles: coinGeckoCandles
            }
        }));
    }

    for (const logEvent of logHistory.goldrush) {
        ws.send(JSON.stringify(logEvent));
    }
    for (const logEvent of logHistory.coingecko) {
        ws.send(JSON.stringify(logEvent));
    }

    ws.on('close', () => clients.delete(ws));
});
