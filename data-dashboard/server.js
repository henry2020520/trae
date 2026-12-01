"use strict";

/**
 * Nova Markets 行情服务
 * - 静态站点托管（dist/public）
 * - 同源 /api 聚合腾讯证券（行情、K线）与新浪财经（榜单、行业板块、搜索），
 *   服务端请求并缓存，规避浏览器跨域限制，同时降低上游压力。
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT) || 8000;
const HOST = "0.0.0.0";
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const REFERER = "https://finance.sina.com.cn/";
const PREFIX = { 0: "sz", 1: "sh", 2: "bj" };
const MARKET_OF = { sh: 1, sz: 0, bj: 2 };

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

/* ---------------- 缓存 ---------------- */
const cache = new Map();

function cached(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.promise;
  const promise = producer()
    .then((value) => {
      cache.set(key, { at: Date.now(), promise: Promise.resolve(value) });
      return value;
    })
    .catch((err) => {
      cache.delete(key);
      throw err;
    });
  cache.set(key, { at: Date.now(), promise });
  return promise;
}

/* ---------------- 上游请求 ---------------- */
const decoderGbk = (() => {
  try {
    return new TextDecoder("gbk");
  } catch (err) {
    return null;
  }
})();

async function fetchBuffer(url, timeout, headers) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      "Referer": headers && headers.referer ? headers.referer : REFERER
    },
    signal: AbortSignal.timeout(timeout || 9000)
  });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function fetchGbk(url, timeout) {
  const buf = await fetchBuffer(url, timeout);
  if (decoderGbk) return decoderGbk.decode(buf);
  // 极端环境下退回 latin1，仅影响中文名称，数值不受影响
  return buf.toString("latin1");
}

function parseTencentQuotes(text) {
  const out = {};
  const re = /v_([a-z]{2}\d{6})="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    out[m[1]] = m[2].split("~");
  }
  return out;
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function tencentQuoteRows(fields) {
  if (!fields || fields.length < 46) return null;
  const amountWan = toNum(fields[37]);
  const mcapYi = toNum(fields[45]);
  return {
    price: toNum(fields[3]),
    prevClose: toNum(fields[4]),
    open: toNum(fields[5]),
    change: toNum(fields[31]),
    pct: toNum(fields[32]),
    high: toNum(fields[33]),
    low: toNum(fields[34]),
    volume: toNum(fields[36]),
    amount: amountWan == null ? null : amountWan * 1e4,
    turnover: toNum(fields[38]),
    pe: toNum(fields[39]),
    totalMcap: mcapYi == null ? null : mcapYi * 1e8,
    name: fields[1],
    code: fields[2]
  };
}

async function fetchQuotes(symbols) {
  const url = "https://qt.gtimg.cn/q=" + symbols.join(",");
  const text = await fetchGbk(url, 8000);
  return parseTencentQuotes(text);
}

/* ---------------- 业务接口 ---------------- */
const INDEXES = [
  { symbol: "sh000001", code: "000001", market: 1 },
  { symbol: "sz399001", code: "399001", market: 0 },
  { symbol: "sz399006", code: "399006", market: 0 },
  { symbol: "sh000300", code: "000300", market: 1 }
];

function handleIndices() {
  return cached("indices", 8000, async () => {
    const map = await fetchQuotes(INDEXES.map((i) => i.symbol));
    const diff = INDEXES.map((def) => {
      const q = tencentQuoteRows(map[def.symbol]);
      if (!q) return null;
      return {
        f2: q.price,
        f3: q.pct,
        f4: q.change,
        f5: q.volume,
        f6: q.amount,
        f12: def.code,
        f13: def.market,
        f14: q.name
      };
    }).filter(Boolean);
    return { total: diff.length, diff };
  });
}

function parseIndustry(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let obj;
  try {
    obj = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    return [];
  }
  return Object.keys(obj).map((key) => {
    const p = String(obj[key]).split(",");
    return {
      f12: p[0],
      f14: p[1],
      f3: toNum(p[5]),
      f6: toNum(p[7]),
      f128: p[12] || "",
      f136: toNum(p[9])
    };
  }).filter((s) => s.f14);
}

function handleSectors() {
  return cached("sectors", 60000, async () => {
    const text = await fetchGbk("https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php", 9000);
    const diff = parseIndustry(text);
    if (!diff.length) throw new Error("行业板块数据为空");
    diff.sort((a, b) => (b.f3 || 0) - (a.f3 || 0));
    return { total: diff.length, diff };
  });
}

function handleBreadth() {
  return cached("breadth", 60000, async () => {
    const sectors = await handleSectors();
    let up = 0;
    let down = 0;
    let flat = 0;
    sectors.diff.forEach((s) => {
      const v = s.f3;
      if (v == null || v === 0) flat += 1;
      else if (v > 0) up += 1;
      else down += 1;
    });
    let amount = null;
    try {
      const map = await fetchQuotes(["sh000001", "sz399001"]);
      const sh = tencentQuoteRows(map.sh000001);
      const sz = tencentQuoteRows(map.sz399001);
      if (sh && sz && sh.amount != null && sz.amount != null) amount = sh.amount + sz.amount;
    } catch (err) {
      amount = null;
    }
    const leader = sectors.diff[0] || null;
    return {
      up,
      down,
      flat,
      total: sectors.diff.length,
      amount,
      leader: leader ? { name: leader.f14, pct: leader.f3 } : null
    };
  });
}

const RANK = {
  gainers: { sort: "changepercent", asc: 0 },
  losers: { sort: "changepercent", asc: 1 },
  amount: { sort: "amount", asc: 0 },
  turnover: { sort: "turnoverratio", asc: 0 }
};

function handleRank(type) {
  const cfg = RANK[type] || RANK.gainers;
  return cached(`rank:${type}`, 8000, async () => {
    const url =
      "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData" +
      `?page=1&num=20&sort=${cfg.sort}&asc=${cfg.asc}&node=hs_a&symbol=&_s_r_a=page`;
    const buf = await fetchBuffer(url, 9000);
    const rows = JSON.parse(buf.toString("utf8"));
    if (!Array.isArray(rows)) throw new Error("榜单数据异常");
    const diff = rows.map((r) => {
      const m = MARKET_OF[String(r.symbol).slice(0, 2)];
      const settlement = toNum(r.settlement);
      const high = toNum(r.high);
      const low = toNum(r.low);
      const amplitude =
        settlement && settlement > 0 && high != null && low != null
          ? ((high - low) / settlement) * 100
          : null;
      return {
        f2: toNum(r.trade),
        f3: toNum(r.changepercent),
        f4: toNum(r.pricechange),
        f6: toNum(r.amount),
        f7: amplitude,
        f8: toNum(r.turnoverratio),
        f9: toNum(r.per),
        f12: String(r.code),
        f13: m == null ? 0 : m,
        f14: r.name
      };
    });
    return { total: diff.length, diff };
  });
}

function normalizeCode(value) {
  const code = String(value || "");
  return /^\d{6}$/.test(code) ? code : null;
}

function normalizeMarket(value) {
  const m = String(value);
  return m === "0" || m === "1" || m === "2" ? Number(m) : null;
}

function handleQuote(code, market) {
  return cached(`quote:${market}.${code}`, 5000, async () => {
    const symbol = `${PREFIX[market]}${code}`;
    const map = await fetchQuotes([symbol]);
    const q = tencentQuoteRows(map[symbol]);
    if (!q) throw new Error("个股行情为空");
    return {
      f43: q.price,
      f44: q.high,
      f45: q.low,
      f46: q.open,
      f47: q.volume,
      f48: q.amount,
      f57: code,
      f58: q.name,
      f60: q.prevClose,
      f116: q.totalMcap,
      f162: q.pe,
      f168: q.turnover,
      f169: q.change,
      f170: q.pct
    };
  });
}

function normalizeKline(rows, name) {
  const out = [];
  let prev = null;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const open = toNum(row[1]);
    const close = toNum(row[2]);
    const high = toNum(row[3]);
    const low = toNum(row[4]);
    const volume = toNum(row[5]);
    if (open == null || close == null) continue;
    const change = prev == null ? null : close - prev;
    const pct = prev ? (change / prev) * 100 : null;
    out.push([row[0], open, close, high, low, volume, 0, 0, pct, change, 0].join(","));
    prev = close;
  }
  return { name: name || "", klines: out };
}

async function klineFromTencent(code, market, klt, lmt) {
  const symbol = `${PREFIX[market]}${code}`;
  const key = klt === "102" ? "week" : klt === "103" ? "month" : "day";
  const url =
    `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},${key},,,${lmt},qfq`;
  const buf = await fetchBuffer(url, 9000, { referer: "https://gu.qq.com/" });
  const json = JSON.parse(buf.toString("utf8"));
  if (!json || json.code !== 0 || !json.data || !json.data[symbol]) throw new Error("K线数据为空");
  const node = json.data[symbol];
  const rows = node["qfq" + key] || node[key] || [];
  let name = "";
  if (node.qt && node.qt[symbol] && Array.isArray(node.qt[symbol])) name = node.qt[symbol][1];
  if (!rows.length) throw new Error("K线数据为空");
  return normalizeKline(rows, name);
}

async function klineFromSina(code, market, klt, lmt) {
  if (klt === "103") throw new Error("月K备用源不可用");
  const symbol = `${PREFIX[market]}${code}`;
  const scale = klt === "102" ? 1200 : 240;
  const url =
    "https://quotes.sina.cn/cn/api/jsonp_v2.php/x/CN_MarketDataService.getKLineData" +
    `?symbol=${symbol}&scale=${scale}&ma=no&datalen=${lmt}`;
  const buf = await fetchBuffer(url, 9000, { referer: "https://finance.sina.com.cn/" });
  const text = buf.toString("utf8");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("K线数据为空");
  const rows = JSON.parse(text.slice(start, end + 1));
  const mapped = rows.map((r) => [
    r.day,
    r.open,
    r.close,
    r.high,
    r.low,
    toNum(r.volume) == null ? 0 : toNum(r.volume) / 100
  ]);
  if (!mapped.length) throw new Error("K线数据为空");
  return normalizeKline(mapped, "");
}

function handleKline(code, market, period, limit) {
  const klt = ["101", "102", "103"].includes(String(period)) ? String(period) : "101";
  const lmt = Math.min(Math.max(Number(limit) || 180, 30), 300);
  return cached(`kline:${market}.${code}:${klt}:${lmt}`, 30000, async () => {
    try {
      const primary = await klineFromTencent(code, market, klt, lmt);
      if (primary.klines.length >= 10 || lmt < 30) return primary;
      try {
        const fallback = await klineFromSina(code, market, klt, lmt);
        return fallback.klines.length > primary.klines.length ? fallback : primary;
      } catch (err) {
        return primary;
      }
    } catch (err) {
      return klineFromSina(code, market, klt, lmt);
    }
  });
}

function handleSearch(query) {
  const q = String(query || "").slice(0, 32).trim();
  if (!q) return Promise.resolve({ list: [] });
  return cached(`search:${q}`, 300000, async () => {
    const url =
      "https://suggest3.sinajs.cn/suggest/type=11,12,13,14,15&key=" + encodeURIComponent(q);
    const text = await fetchGbk(url, 8000);
    const start = text.indexOf('"');
    const end = text.lastIndexOf('"');
    if (start < 0 || end <= start) return { list: [] };
    const list = text
      .slice(start + 1, end)
      .split(";")
      .map((item) => item.split(","))
      .filter((p) => p.length > 3 && /^\d{6}$/.test(String(p[2])))
      .map((p) => {
        const symbol = String(p[3] || "");
        const m = MARKET_OF[symbol.slice(0, 2)];
        return { code: String(p[2]), market: m == null ? 0 : m, name: p[0] };
      })
      .filter((x) => x.market != null);
    return { list };
  });
}

/* ---------------- 诊断 ---------------- */
async function probe(name, fn) {
  const started = Date.now();
  try {
    const body = await fn();
    return { name, ok: true, ms: Date.now() - started, sample: String(body).slice(0, 120) };
  } catch (err) {
    return { name, ok: false, ms: Date.now() - started, error: String(err && err.message ? err.message : err) };
  }
}

async function handleDiag() {
  return Promise.all([
    probe("tencent-quote", async () => {
      const map = await fetchQuotes(["sh000001"]);
      return JSON.stringify(tencentQuoteRows(map.sh000001));
    }),
    probe("tencent-kline", async () => JSON.stringify(await klineFromTencent("600519", 1, "101", 5))),
    probe("sina-rank", async () => JSON.stringify(await handleRank("gainers"))),
    probe("sina-sector", async () => JSON.stringify(await handleSectors())),
    probe("sina-search", async () => JSON.stringify(await handleSearch("茅台"))),
    probe("gbk-decoder", async () => (decoderGbk ? "available" : "missing"))
  ]);
}

/* ---------------- 静态文件 ---------------- */
function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let rel = pathname;
  try {
    rel = decodeURIComponent(pathname);
  } catch (err) {
    res.writeHead(400);
    return res.end("Bad Request");
  }
  if (rel.endsWith("/")) rel += "index.html";
  const resolved = path.resolve(PUBLIC_DIR, "." + rel);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      const fallback = path.join(PUBLIC_DIR, "index.html");
      return fs.readFile(fallback, (e, buf) => {
        if (e) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          return res.end("Not Found");
        }
        res.writeHead(200, {
          "Content-Type": MIME[".html"],
          "Content-Length": buf.length,
          "Cache-Control": "no-cache"
        });
        res.end(req.method === "HEAD" ? undefined : buf);
      });
    }
    const ext = path.extname(resolved).toLowerCase();
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff"
    };
    if (req.method === "HEAD") {
      res.writeHead(200, headers);
      return res.end();
    }
    fs.createReadStream(resolved)
      .on("error", () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      })
      .pipe(res);
  });
}

/* ---------------- 路由 ---------------- */
async function handleApi(req, res, url) {
  const p = url.pathname;
  try {
    let data;
    if (p === "/api/market/indices") data = await handleIndices();
    else if (p === "/api/market/sectors") data = await handleSectors();
    else if (p === "/api/market/breadth") data = await handleBreadth();
    else if (p === "/api/rank") data = await handleRank(url.searchParams.get("type") || "gainers");
    else if (p === "/api/quote") {
      const code = normalizeCode(url.searchParams.get("code"));
      const market = normalizeMarket(url.searchParams.get("market"));
      if (!code || market === null) return sendJSON(res, 400, { ok: false, error: "参数无效" });
      data = await handleQuote(code, market);
    } else if (p === "/api/kline") {
      const code = normalizeCode(url.searchParams.get("code"));
      const market = normalizeMarket(url.searchParams.get("market"));
      if (!code || market === null) return sendJSON(res, 400, { ok: false, error: "参数无效" });
      data = await handleKline(
        code,
        market,
        url.searchParams.get("period"),
        url.searchParams.get("limit")
      );
    } else if (p === "/api/search") {
      data = await handleSearch(url.searchParams.get("q"));
    } else if (p === "/api/diag") {
      data = await handleDiag();
    } else if (p === "/api/health") {
      data = { status: "ok", time: new Date().toISOString(), cached: cache.size };
    } else {
      return sendJSON(res, 404, { ok: false, error: "接口不存在" });
    }
    sendJSON(res, 200, { ok: true, data });
  } catch (err) {
    const payload = { ok: false, error: "行情数据获取失败，请稍后重试" };
    if (url.searchParams.get("debug") === "1") payload.detail = String(err && err.message ? err.message : err);
    sendJSON(res, 502, payload);
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" });
    return res.end("Method Not Allowed");
  }
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch (err) {
    res.writeHead(400);
    return res.end("Bad Request");
  }
  if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
  return serveStatic(req, res, url.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`Nova Markets listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
