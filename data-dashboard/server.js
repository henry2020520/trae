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

function strategyKey(base, shard, of) {
  return of > 1 ? base + "-" + shard + "of" + of : base;
}

function shardRows(rows, shard, of) {
  if (!of || of <= 1) return rows;
  return rows.filter((_, i) => i % of === shard);
}

/* ---------------- 缓存 ---------------- */
const cache = new Map();
let lastGoodStats = null;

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
    code: fields[2],
    time: fields[30] || ""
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
  { symbol: "sh000688", code: "000688", market: 1 },
  { symbol: "bj899050", code: "899050", market: 2 }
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

function handleConcepts() {
  return cached("concepts", 60000, async () => {
    const text = await fetchGbk("https://vip.stock.finance.sina.com.cn/q/view/newFLJK.php?param=class", 9000);
    const diff = parseIndustry(text);
    if (!diff.length) throw new Error("概念板块数据为空");
    diff.sort((a, b) => (b.f3 || 0) - (a.f3 || 0));
    return { total: diff.length, diff };
  });
}

/* ---------------- 全市场统计 ---------------- */
function pad2(n) {
  return String(n).padStart(2, "0");
}

function shanghaiNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(new Date());
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  const hour = Number(get("hour")) % 24;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: hour * 60 + Number(get("minute"))
  };
}

function limitRatio(code, market, name) {
  if (/^(30|68)/.test(code)) return 0.2;
  if (market === 2) return 0.3;
  if (/ST/i.test(name || "")) return 0.05;
  return 0.1;
}

function limitUpPrice(prevClose, ratio) {
  return Math.round(prevClose * (1 + ratio) * 100) / 100;
}

function limitDownPrice(prevClose, ratio) {
  return Math.round(prevClose * (1 - ratio) * 100) / 100;
}

async function fetchRankPage(page) {
  const url =
    "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData" +
    `?page=${page}&num=100&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=page`;
  const buf = await fetchBuffer(url, 15000);
  const rows = JSON.parse(buf.toString("utf8"));
  if (!Array.isArray(rows)) throw new Error("全市场数据异常");
  return rows;
}

function scanMarket() {
  return cached("scan", 120000, async () => {
    const BATCH = 8;
    let all = [];
    for (let start = 1; start <= 60; start += BATCH) {
      const pages = [];
      for (let p = start; p < start + BATCH && p <= 60; p += 1) pages.push(p);
      const results = await Promise.all(pages.map((p) => fetchRankPage(p).catch(() => null)));
      let empty = 0;
      results.forEach((rows) => {
        if (!rows || !rows.length) {
          empty += 1;
          return;
        }
        all = all.concat(rows);
      });
      if (empty === pages.length) break;
      if (all.length >= 6200) break;
    }
    if (all.length < 1000) throw new Error("全市场数据获取失败");
    return all;
  });
}

async function fetchSina5(symbol) {
  const url =
    "https://quotes.sina.cn/cn/api/jsonp_v2.php/x/CN_MarketDataService.getKLineData" +
    `?symbol=${symbol}&scale=5&ma=no&datalen=200`;
  const text = (await fetchBuffer(url, 12000)).toString("utf8");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("分时数据为空");
  return JSON.parse(text.slice(start, end + 1)).map((b) => ({
    day: b.day,
    amount: toNum(b.amount) || 0
  }));
}

function marketMainInflow() {
  return cached("mainInflow", 60000, async () => {
    const path =
      "/api/qt/ulist.np/get?fltt=2&invt=2&secids=1.000001,0.399001&fields=f12,f14,f62" +
      "&ut=b2884a393a59ad64002292a3e90d46a5";
    const hosts = [
      "https://push2.eastmoney.com",
      "https://push2delay.eastmoney.com",
      "https://82.push2.eastmoney.com",
      "https://91.push2.eastmoney.com",
      "https://17.push2.eastmoney.com"
    ];
    const attempt = async (host) => {
      const buf = await fetchBuffer(host + path, 8000, { referer: "https://quote.eastmoney.com/" });
      const json = JSON.parse(buf.toString("utf8"));
      const list = (json && json.data && json.data.diff) || [];
      const values = list.map((x) => toNum(x.f62)).filter((v) => v != null);
      if (values.length < 2) throw new Error("资金流数据缺失");
      return values.reduce((s, v) => s + v, 0);
    };
    for (const host of hosts) {
      for (let i = 0; i < 2; i += 1) {
        try {
          return await attempt(host);
        } catch (err) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    }
    throw new Error("主力净流入获取失败");
  });
}

function computeStats() {
  return cached("stats", 60000, async () => {
    const rows = await scanMarket();
    const now = shanghaiNow();
    let up = 0;
    let down = 0;
    let flat = 0;
    let suspended = 0;
    let limitUp = 0;
    let limitDown = 0;
    let broken = 0;
    const limitUps = [];

    rows.forEach((r) => {
      const code = String(r.code || "");
      const price = toNum(r.trade);
      const prev = toNum(r.settlement);
      const prefix = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      const market = prefix == null ? 0 : prefix;
      if (!price || !prev) {
        suspended += 1;
        return;
      }
      const pct = toNum(r.changepercent) || 0;
      if (pct > 0) up += 1;
      else if (pct < 0) down += 1;
      else flat += 1;

      const ratio = limitRatio(code, market, r.name);
      const upPrice = limitUpPrice(prev, ratio);
      const downPrice = limitDownPrice(prev, ratio);
      const high = toNum(r.high);

      if (price >= upPrice - 0.005) {
        limitUp += 1;
        limitUps.push({ code, market, name: r.name || code, pct, ratio });
      } else {
        if (price <= downPrice + 0.005) limitDown += 1;
        if (high != null && high >= upPrice - 0.005) broken += 1;
      }
    });

    let amount = null;
    let sessionDate = now.date;
    let quoteMinutes = now.minutes;
    try {
      const map = await fetchQuotes(["sh000001", "sz399001"]);
      const sh = tencentQuoteRows(map.sh000001);
      const sz = tencentQuoteRows(map.sz399001);
      if (sh && sz && sh.amount != null && sz.amount != null) amount = sh.amount + sz.amount;
      const raw = sh && sh.time ? sh.time : "";
      if (/^\d{14}$/.test(raw)) {
        sessionDate = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
        quoteMinutes = Number(raw.slice(8, 10)) * 60 + Number(raw.slice(10, 12));
      }
    } catch (err) {
      amount = null;
    }

    let prevAmount = null;
    let prevDate = null;
    try {
      const bars = await Promise.all(["sh000001", "sz399106"].map((s) => fetchSina5(s)));
      const byDay = {};
      bars[0].concat(bars[1]).forEach((b) => {
        const d = String(b.day).slice(0, 10);
        if (!byDay[d]) byDay[d] = [];
        byDay[d].push(b);
      });
      const days = Object.keys(byDay).sort();
      const idx = days.indexOf(sessionDate);
      const target = idx > 0 ? days[idx - 1] : idx === -1 ? days[days.length - 1] : null;
      if (target) {
        prevDate = target;
        const partial = sessionDate === now.date && quoteMinutes < 900;
        prevAmount = byDay[target]
          .filter((b) => {
            if (!partial) return true;
            const hm = String(b.day).slice(11, 16).split(":");
            return Number(hm[0]) * 60 + Number(hm[1]) <= quoteMinutes;
          })
          .reduce((a, b) => a + b.amount, 0);
      }
    } catch (err) {
      prevAmount = null;
    }

    const delta = amount != null && prevAmount != null ? amount - prevAmount : null;
    let mainInflow = null;
    try {
      mainInflow = await marketMainInflow();
    } catch (err) {
      mainInflow = null;
    }
    limitUps.sort((a, b) => b.pct - a.pct);

    const result = {
      up,
      down,
      flat,
      suspended,
      total: rows.length,
      limitUp,
      limitDown,
      broken,
      amount,
      prevAmount,
      prevDate,
      delta,
      mainInflow,
      deltaPct: delta != null && prevAmount ? (delta / prevAmount) * 100 : null,
      compareMode: sessionDate === now.date && quoteMinutes < 900 ? "intraday" : "session",
      sessionDate,
      asOf: `${pad2(Math.floor(quoteMinutes / 60))}:${pad2(quoteMinutes % 60)}`,
      limitUps
    };

    const live = result.up + result.down + result.flat;
    if (live < 100) {
      result.stale = true;
      try {
        const counts = await Promise.all([
          emPoolCount("ZT", sessionDate),
          emPoolCount("DT", sessionDate),
          emPoolCount("ZB", sessionDate)
        ]);
        if (counts[0] != null) result.limitUp = counts[0];
        if (counts[1] != null) result.limitDown = counts[1];
        if (counts[2] != null) result.broken = counts[2];
      } catch (err) {
        /* 保持原值 */
      }
      if (lastGoodStats) return Object.assign({}, lastGoodStats, { stale: true });
      return result;
    }
    lastGoodStats = result;
    return result;
  });
}

/* ---------------- 战法1：涨停后缩量回踩 ---------------- */
function parseBars(klines) {
  return klines
    .map((line) => String(line).split(","))
    .filter((p) => p.length > 5)
    .map((p) => ({
      date: p[0],
      open: toNum(p[1]),
      close: toNum(p[2]),
      high: toNum(p[3]),
      low: toNum(p[4]),
      volume: toNum(p[5])
    }))
    .filter((b) => b.close != null && b.low != null && b.volume != null);
}

function snapshotRows(rows) {
  const map = new Map();
  rows.forEach((r) => {
    const code = String(r.code || "");
    if (code) map.set(code, r);
  });
  return map;
}

async function liveTradeDate() {
  try {
    const map = await fetchQuotes(["sh000001"]);
    const q = tencentQuoteRows(map.sh000001);
    const raw = q && q.time ? String(q.time) : "";
    if (!/^\d{14}$/.test(raw)) return null;
    const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    if (date !== shanghaiNow().date) return null;
    const minutes = Number(raw.slice(8, 10)) * 60 + Number(raw.slice(10, 12));
    if (!(q.price > 0) || minutes < 565) return null;
    return date;
  } catch (err) {
    return null;
  }
}

function appendLiveBar(bars, row, signalDate) {
  if (!row || !bars.length) return bars;
  if (bars[bars.length - 1].date >= signalDate) return bars;
  const price = toNum(row.trade);
  const open = toNum(row.open);
  const high = toNum(row.high);
  const low = toNum(row.low);
  const volume = toNum(row.volume);
  if (!price || !open || !high || !low || !volume) return bars;
  bars.push({
    date: signalDate,
    open,
    close: price,
    high: Math.max(high, price),
    low: Math.min(low, price),
    volume: volume / 100
  });
  return bars;
}

const ETF_FLOW_SETS = [
  {
    cat: "broad",
    codes: ["510300", "510310", "510330", "159919", "510050", "510500", "159922", "512100",
      "159845", "563300", "588000", "588080", "159915", "159949", "159901", "159593", "512050"]
  },
  {
    cat: "industry",
    codes: ["512480", "159995", "512010", "512170", "512880", "512070", "512800", "512660",
      "512710", "515790", "516160", "515030", "512400", "516150", "562800", "515220", "515210",
      "159870", "515170", "512690", "159825", "159865", "512200", "159745", "516970", "512980",
      "159869", "516010", "515880", "512720", "159852", "562500", "516110", "561560", "512580",
      "159766", "159928", "159996", "560080"]
  },
  {
    cat: "strategy",
    codes: ["510880", "512890", "512040", "515180", "159967"]
  },
  {
    cat: "gold",
    codes: ["518880", "159934", "518800", "159937"]
  }
];
const ETF_FLOW_CAT = new Map();
ETF_FLOW_SETS.forEach((s) => s.codes.forEach((c) => ETF_FLOW_CAT.set(c, s.cat)));
const ETF_FLOW_CORE = ["510300", "510500", "512100", "588000", "159915", "510050",
  "512480", "512010", "512880", "512660", "515790", "512690", "512800", "512400",
  "510880", "512890", "518880", "159934"];

function sinaSymbol(code) {
  return (/^(5|6)/.test(code) ? "sh" : "sz") + code;
}

async function fetchSinaDailyFlow(code) {
  const url =
    "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_zjlrqs" +
    "?page=1&num=61&sort=opendate&asc=0&daima=" + sinaSymbol(code);
  const buf = await fetchBuffer(url, 12000, { referer: "https://finance.sina.com.cn/" });
  const rows = JSON.parse(buf.toString("utf8")) || [];
  return rows
    .map((r) => ({ t: r.opendate, v: toNum(r.netamount) }))
    .filter((x) => x.t && x.v != null)
    .sort((a, b) => (a.t < b.t ? -1 : 1));
}

async function fetchSinaMinuteFlow(code) {
  const url =
    "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=" +
    sinaSymbol(code) + "&scale=5&ma=no&datalen=80";
  const buf = await fetchBuffer(url, 12000, { referer: "https://finance.sina.com.cn/" });
  const rows = JSON.parse(buf.toString("utf8")) || [];
  const today = shanghaiNow().date;
  let cum = 0;
  const out = [];
  rows.forEach((r) => {
    if (!r.day || r.day.slice(0, 10) !== today) return;
    const amt = toNum(r.amount);
    const c = toNum(r.close);
    const o = toNum(r.open);
    if (amt == null || c == null || o == null) return;
    cum += c >= o ? amt : -amt;
    out.push({ t: r.day.slice(11, 16), v: cum });
  });
  return out;
}

function aggregateEtfFlow(items) {
  const times = new Set();
  items.forEach((it) => it.rows.forEach((x) => times.add(x.t)));
  const axis = Array.from(times).sort();
  const acc = { all: {}, broad: {}, industry: {}, gold: {}, strategy: {} };
  items.forEach((it) => {
    const cat = ETF_FLOW_CAT.get(it.code);
    it.rows.forEach((x) => {
      acc.all[x.t] = (acc.all[x.t] || 0) + x.v;
      acc[cat][x.t] = (acc[cat][x.t] || 0) + x.v;
    });
  });
  const series = {};
  Object.keys(acc).forEach((k) => {
    series[k] = axis.map((t) => (acc[k][t] || 0) / 1e8);
  });
  return { axis, series };
}

async function etfMinuteFlow() {
  return cached("etf:minute", 120000, async () => {
    const codes = ETF_FLOW_CORE;
    const items = [];
    await mapLimit(codes, 4, async (code) => {
      try {
        items.push({ code, rows: await fetchSinaMinuteFlow(code) });
      } catch (err) {
        items.push({ code, rows: [], err: String((err && err.message) || err) });
      }
    });
    const agg = aggregateEtfFlow(items);
    const last = {};
    Object.keys(agg.series).forEach((k) => {
      const s = agg.series[k];
      last[k] = s.length ? s[s.length - 1] : null;
    });
    const errSample = (items.find((x) => x.err) || {}).err || null;
    return { axis: agg.axis, series: agg.series, last, ok: items.filter((x) => x.rows.length).length, total: codes.length, err: errSample };
  });
}

async function etfDailyFlow() {
  return cached("etf:daily", 300000, async () => {
    const codes = ETF_FLOW_CORE;
    const items = [];
    await mapLimit(codes, 4, async (code) => {
      try {
        items.push({ code, rows: await fetchSinaDailyFlow(code) });
      } catch (err) {
        items.push({ code, rows: [], err: String((err && err.message) || err) });
      }
    });
    const agg = aggregateEtfFlow(items);
    return { axis: agg.axis, series: agg.series, ok: items.filter((x) => x.rows.length).length, total: codes.length };
  });
}

async function etfFlow() {
  const [minute, daily] = await Promise.all([
    etfMinuteFlow().catch((err) => {
      console.error("etf minute failed:", err && err.message);
      return null;
    }),
    etfDailyFlow().catch((err) => {
      console.error("etf daily failed:", err && err.message);
      return null;
    })
  ]);
  const today = {};
  if (daily) {
    Object.keys(daily.series).forEach((k) => {
      const s = daily.series[k];
      today[k] = s.length ? s[s.length - 1] : null;
    });
  }
  if (minute && daily) {
    Object.keys(minute.series).forEach((k) => {
      const s = minute.series[k];
      const est = s.length ? s[s.length - 1] : 0;
      const target = today[k];
      if (est && target != null && isFinite(target)) {
        const factor = target / est;
        minute.series[k] = s.map((v) => v * factor);
        minute.last[k] = target;
      }
    });
  }
  const now = shanghaiNow();
  const hh = String(Math.floor(now.minutes / 60)).padStart(2, "0");
  const mm = String(now.minutes % 60).padStart(2, "0");
  return { minute, daily, today, asOf: hh + ":" + mm, etfCount: ETF_FLOW_CAT.size };
}

async function emPoolCount(kind, date) {
  const day = String(date).replace(/-/g, "");
  return cached(`pool:cnt:${kind}:${day}`, 3600000, async () => {
    const url =
      `https://push2ex.eastmoney.com/getTopic${kind}Pool?ut=7eea3edcaed734bea9cbfc24409ed989` +
      `&dpt=wz.ztzt&Pageindex=0&pagesize=1&sort=fbt:asc&date=${day}`;
    const buf = await fetchBuffer(url, 10000, { referer: "https://quote.eastmoney.com/" });
    const json = JSON.parse(buf.toString("utf8"));
    if (!json || !json.data) return null;
    return typeof json.data.tc === "number" ? json.data.tc : null;
  });
}

async function fetchEmPool(date) {
  const day = String(date).replace(/-/g, "");
  return cached(`pool:em:${day}`, 3600000, async () => {
    const url =
      "https://push2ex.eastmoney.com/getTopicZTPool?ut=7eea3edcaed734bea9cbfc24409ed989" +
      `&dpt=wz.ztzt&Pageindex=0&pagesize=500&sort=fbt:asc&date=${day}`;
    const buf = await fetchBuffer(url, 12000, { referer: "https://quote.eastmoney.com/" });
    const json = JSON.parse(buf.toString("utf8"));
    const pool = (json && json.data && json.data.pool) || [];
    return pool.map((x) => ({ code: String(x.c), name: x.n }));
  });
}

async function fetchThsPool(date) {  const day = String(date).replace(/-/g, "");
  return cached(`pool:ths:${day}`, 3600000, async () => {
    const url =
      "https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=500" +
      "&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004" +
      `&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=${day}`;
    const buf = await fetchBuffer(url, 12000, {
      referer: "https://data.10jqka.com.cn/datacenterph/limitup/limtupInfo.html"
    });
    const json = JSON.parse(buf.toString("utf8"));
    const info = (json && json.data && json.data.info) || [];
    return info.map((x) => ({ code: String(x.code), name: x.name }));
  });
}

// 候选池合并东财与同花顺涨停数据（按代码去重，保留东财名称）
async function fetchPoolMerged(date) {
  const [em, ths] = await Promise.all([
    fetchEmPool(date).catch(() => []),
    fetchThsPool(date).catch(() => [])
  ]);
  const map = new Map();
  em.forEach((x) => map.set(String(x.code), x.name));
  ths.forEach((x) => {
    const code = String(x.code);
    if (!map.has(code)) map.set(code, x.name);
  });
  return Array.from(map, ([code, name]) => ({ code, name }));
}

async function fetchEmZtStreaks(date) {
  const day = String(date).replace(/-/g, "");
  return cached(`pool:ztlbc:${day}`, 60000, async () => {
    const url =
      "https://push2ex.eastmoney.com/getTopicZTPool?ut=7eea3edcaed734bea9cbfc24409ed989" +
      `&dpt=wz.ztzt&Pageindex=0&pagesize=1000&sort=fbt:asc&date=${day}`;
    const buf = await fetchBuffer(url, 12000, { referer: "https://quote.eastmoney.com/" });
    const json = JSON.parse(buf.toString("utf8"));
    const pool = (json && json.data && json.data.pool) || [];
    const map = new Map();
    pool.forEach((x) => {
      const lbc = toNum(x && x.lbc);
      if (x && x.c != null && lbc != null) map.set(String(x.c), lbc);
    });
    return map;
  });
}

function isBoardExcluded(code, name) {
  if (/^(4|8|9)/.test(code)) return true;
  if (/ST|退/i.test(name || "")) return true;
  return false;
}

// 各板块涨跌幅限制：北交所 30%、创业板/科创板 20%、主板 10%
function boardRatio(code) {
  if (/^(4|8)/.test(code)) return 0.3;
  if (/^(30|68)/.test(code)) return 0.2;
  return 0.1;
}

// 收盘涨停：以前收盘价计算涨停价（四舍五入到分），要求收盘价封在涨停价上
function isLimitUpBar(bars, i, code) {
  if (i < 1 || i >= bars.length) return false;
  const prev = bars[i - 1].close;
  const close = bars[i].close;
  if (!(prev > 0) || !(close > 0)) return false;
  const limit = Math.round(prev * (1 + boardRatio(code)) * 100) / 100;
  return close >= limit - 0.008;
}

function strategy1() {
  return cached("strategy1", 180000, async () => {
    const stats = await computeStats();
    const snapshot = new Map();
    const rows = await scanMarket();
    const barMap = snapshotRows(rows);
    let liveRows = 0;
    rows.forEach((r) => {
      if (toNum(r.trade)) liveRows += 1;
      const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      snapshot.set(String(r.code), {
        name: r.name,
        pct: toNum(r.changepercent),
        price: toNum(r.trade),
        market: m == null ? 0 : m
      });
    });
    const snapshotValid = liveRows > 100;

    const indexK = await klineFromTencent("000001", 1, "101", 25).catch(() =>
      klineFromSina("000001", 1, "101", 25)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    if (liveDate && dates[dates.length - 1] !== liveDate) dates.push(liveDate);
    const signalIdx = dates.length - 1;
    const signalDate = dates[signalIdx];
    const windowDates = dates.slice(Math.max(0, signalIdx - 8), signalIdx);
    const winSet = new Set(windowDates);

    let poolSource = "东财+同花顺";
    let pool = new Map();
    const poolSets = await Promise.all(windowDates.map((d) => fetchPoolMerged(d).catch(() => [])));
    poolSets.forEach((list) => list.forEach((x) => pool.set(String(x.code), x.name)));

    let candidates = [];
    if (pool.size >= 30) {
      pool.forEach((name, code) => {
        const snap = snapshot.get(code);
        const cleanName = (snap && snap.name) || name;
        if (isBoardExcluded(code, cleanName)) return;
        if (snapshotValid && snap && snap.pct != null && snap.pct >= 0) return;
        const market = /^6/.test(code) ? 1 : snap && snap.market != null ? snap.market : 0;
        candidates.push({ code, name: cleanName, market, pct: snap ? snap.pct : null });
      });
    } else {
      if (!snapshotValid) throw new Error("涨停池数据暂不可用，请稍后重试");
      poolSource = "snapshot";
      rows.forEach((r) => {
        const code = String(r.code || "");
        const pct = toNum(r.changepercent);
        const amount = toNum(r.amount);
        const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
        if (pct == null || pct >= 0) return;
        if (isBoardExcluded(code, r.name)) return;
        if (!amount || amount < 1e7) return;
        candidates.push({ code, name: r.name, market: m == null ? 0 : m, pct });
      });
      candidates = candidates.slice(0, 500);
    }

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};

    await mapLimit(candidates, 8, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 25);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      if (bars.length < 3) return;
      const last = bars[bars.length - 1];
      if (last.date !== signalDate) {
        reasonStats["停牌/无最新行情"] = (reasonStats["停牌/无最新行情"] || 0) + 1;
        return;
      }
      const sigPct = (last.close / bars[bars.length - 2].close - 1) * 100;
      if (!(sigPct < 0)) {
        reasonStats["当日未收阴"] = (reasonStats["当日未收阴"] || 0) + 1;
        return;
      }
      let baseIdx = -1;
      for (let i = 1; i < bars.length; i += 1) {
        if (!winSet.has(bars[i].date)) continue;
        if (isLimitUpBar(bars, i, c.code)) baseIdx = i;
      }
      if (baseIdx < 0) {
        reasonStats["窗口内无涨停"] = (reasonStats["窗口内无涨停"] || 0) + 1;
        return;
      }
      if (!(last.close < bars[baseIdx].close)) {
        reasonStats["未回调"] = (reasonStats["未回调"] || 0) + 1;
        diagnostics.push({ code: c.code, name: c.name, reason: "未回调", pct: sigPct });
        return;
      }
      let minLow = Infinity;
      for (let i = baseIdx + 1; i < bars.length; i += 1) {
        if (bars[i].low < minLow) minLow = bars[i].low;
      }
      if (!(minLow > bars[baseIdx].low)) {
        reasonStats["跌破涨停日低点"] = (reasonStats["跌破涨停日低点"] || 0) + 1;
        diagnostics.push({ code: c.code, name: c.name, reason: "跌破涨停日低点", pct: sigPct });
        return;
      }
      const vol = last.volume;
      const prev = bars[bars.length - 2].volume;
      const avg = (n) => {
        let sum = 0;
        let cnt = 0;
        for (let i = bars.length - 1 - n; i <= bars.length - 2; i += 1) {
          if (i >= 0) {
            sum += bars[i].volume;
            cnt += 1;
          }
        }
        return cnt ? sum / cnt : 0;
      };
      const modes = [];
      if (prev > 0 && vol <= prev * 0.5) modes.push(1);
      if (avg(4) > 0 && vol <= avg(4) * 0.5) modes.push(2);
      if (prev > 0 && vol <= prev * 0.6) modes.push(3);
      if (avg(2) > 0 && vol <= avg(2) * 0.5) modes.push(4);
      if (!modes.length) {
        reasonStats["缩量不达标"] = (reasonStats["缩量不达标"] || 0) + 1;
        diagnostics.push({
          code: c.code,
          name: c.name,
          reason: "缩量不达标",
          pct: sigPct,
          volRatio: prev > 0 ? (vol / prev) * 100 : null
        });
        return;
      }
      hits.push({
        code: c.code,
        market: c.market,
        name: c.name,
        pct: sigPct,
        close: last.close,
        volume: vol,
        volRatio: prev > 0 ? (vol / prev) * 100 : null,
        baseDate: bars[baseIdx].date,
        baseClose: bars[baseIdx].close,
        modes
      });
    });

    hits.sort((a, b) => b.modes.length - a.modes.length || (a.volRatio || 999) - (b.volRatio || 999));
    diagnostics.sort((a, b) => (a.volRatio || 999) - (b.volRatio || 999));

    return {
      signalDate,
      windowDates,
      poolSource,
      candidates: candidates.length,
      hits: hits.slice(0, 120),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10),
      updatedAt: stats.asOf
    };
  });
}


function avgVol(bars, endExclusive, count) {
  let sum = 0;
  let cnt = 0;
  for (let i = endExclusive - count; i < endExclusive; i += 1) {
    if (i >= 0) {
      sum += bars[i].volume;
      cnt += 1;
    }
  }
  return cnt ? sum / cnt : 0;
}

function strategy2() {
  return cached("strategy2", 180000, async () => {
    const stats = await computeStats();
    const rows = await scanMarket();
    const barMap = snapshotRows(rows);
    const snapshotValid = rows.filter((r) => toNum(r.trade)).length > 100;

    const indexK = await klineFromTencent("000001", 1, "101", 35).catch(() =>
      klineFromSina("000001", 1, "101", 35)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);

    let universeSource = "全市场涨幅≥3%";
    const candidates = [];
    if (snapshotValid) {
      rows.forEach((r) => {
        const code = String(r.code || "");
        const pct = toNum(r.changepercent);
        const amount = toNum(r.amount);
        if (pct == null || pct < 3) return;
        if (isBoardExcluded(code, r.name)) return;
        if (!amount || amount < 2e7) return;
        const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
        candidates.push({ code, name: r.name, market: m == null ? 0 : m });
      });
      candidates.sort((a, b) => b.pct - a.pct);
      candidates.length = Math.min(candidates.length, 500);
    } else {
      universeSource = "涨停池（开盘前，东财+同花顺）";
      const list = await fetchPoolMerged(signalDate).catch(() => []);
      const seen = new Set();
      list.forEach((x) => {
        const code = String(x.code);
        if (seen.has(code)) return;
        seen.add(code);
        if (isBoardExcluded(code, x.name)) return;
        const market = /^6/.test(code) ? 1 : /^(0|3)/.test(code) ? 0 : 2;
        candidates.push({ code, name: x.name, market });
      });
    }

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};
    const bump = (key) => {
      reasonStats[key] = (reasonStats[key] || 0) + 1;
    };
    const diag = (c, reason, extra) =>
      diagnostics.push(Object.assign({ code: c.code, name: c.name, reason, pct: c.pct }, extra || {}));

    await mapLimit(candidates, 8, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 45);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 15) return;
      const last = bars[n - 1];
      if (last.date !== signalDate) {
        bump("停牌/无最新行情");
        return;
      }
      const sigPct = (last.close / bars[n - 2].close - 1) * 100;
      const volRatio = avgVol(bars, n - 1, 5) > 0 ? last.volume / avgVol(bars, n - 1, 5) : 0;
      const isYang = last.close > last.open || isLimitUpBar(bars, n - 1, c.code);

      let boardIdx = -1;
      for (let i = n - 2; i >= Math.max(1, n - 9); i -= 1) {
        if (!isLimitUpBar(bars, i, c.code)) continue;
        const amp = bars[i - 1].close > 0 ? ((bars[i].high - bars[i].low) / bars[i - 1].close) * 100 : 0;
        const pre5 = avgVol(bars, i, 5);
        const volOk = pre5 > 0 && bars[i].volume >= pre5 * 1.4;
        const prevIsLimit = i >= 2 && isLimitUpBar(bars, i - 1, c.code);
        if (amp >= 1 && volOk && !prevIsLimit) {
          boardIdx = i;
          break;
        }
      }
      if (boardIdx < 0) {
        bump("近8日无合格首板");
        return;
      }
      const b = bars[boardIdx];
      const pullbackDays = n - 1 - boardIdx - 1;
      if (pullbackDays < 1) {
        bump("无回调");
        return;
      }
      if (pullbackDays > 7) {
        bump("回调超过7日");
        return;
      }

      let brokeLow = false;
      let maxDayRatio = 0;
      let sumVol = 0;
      let restart = false;
      for (let i = boardIdx + 1; i < n - 1; i += 1) {
        if (bars[i].close < b.low) brokeLow = true;
        if (isLimitUpBar(bars, i, c.code)) restart = true;
        const ratio = b.volume > 0 ? bars[i].volume / b.volume : 0;
        if (ratio > maxDayRatio) maxDayRatio = ratio;
        sumVol += bars[i].volume;
      }
      const shrinkRatio = b.volume > 0 ? sumVol / pullbackDays / b.volume : 1;
      if (restart) {
        bump("回调段内出现涨停（二次启动）");
        diag(c, "回调段内出现涨停（二次启动）", { shrinkRatio });
        return;
      }
      if (brokeLow) {
        bump("回调收盘破首板低点");
        diag(c, "回调收盘破首板低点", { shrinkRatio });
        return;
      }
      if (shrinkRatio > 0.75) {
        bump("回调未缩量至3/4");
        diag(c, "回调未缩量至3/4", { shrinkRatio });
        return;
      }
      if (maxDayRatio > 1) {
        bump("回调单日放量");
        diag(c, "回调单日放量", { shrinkRatio });
        return;
      }
      let maxCloseSinceBoard = -Infinity;
      for (let i = boardIdx; i <= n - 2; i += 1) {
        if (bars[i].close > maxCloseSinceBoard) maxCloseSinceBoard = bars[i].close;
      }
      if (!(last.close > maxCloseSinceBoard)) {
        bump("未突破首板以来所有收盘价");
        diag(c, "未突破首板以来所有收盘价", { shrinkRatio });
        return;
      }
      if (!(last.low > b.low)) {
        bump("今日最低未高于首板最低");
        diag(c, "今日最低未高于首板最低", { shrinkRatio });
        return;
      }
      if (!isYang) {
        bump("今日非阳线");
        return;
      }
      const todayVsBoard = b.volume > 0 ? last.volume / b.volume : 0;
      if (!(volRatio >= 1)) {
        bump("突破无量");
        diag(c, "突破无量", { shrinkRatio, volRatio });
        return;
      }

      hits.push({
        code: c.code,
        market: c.market,
        name: c.name,
        close: last.close,
        pct: sigPct,
        boardDate: b.date,
        boardPct: (b.close / bars[boardIdx - 1].close - 1) * 100,
        pullbackDays,
        shrinkRatio,
        volRatio,
        todayVsBoard,
        boardLow: b.low,
        boardHigh: b.high,
        signalDate,
        tag: (isLimitUpBar(bars, n - 1, c.code) ? "涨停突破" : "放量突破") + (todayVsBoard >= 1 ? "" : "·量弱首板")
      });
    });

    hits.sort((a, b) => b.volRatio - a.volRatio);
    diagnostics.sort((a, b) => (a.shrinkRatio || 9) - (b.shrinkRatio || 9));

    return {
      signalDate,
      universeSource,
      candidates: candidates.length,
      hits: hits.slice(0, 120),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10),
      updatedAt: stats.asOf
    };
  });
}


function strategy3() {
  return cached("strategy3", 180000, async () => {
    const stats = await computeStats();
    const rows = await scanMarket();
    const barMap = snapshotRows(rows);
    const indexK = await klineFromTencent("000001", 1, "101", 35).catch(() =>
      klineFromSina("000001", 1, "101", 35)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);

    const pastDates = dates.filter((d) => d < signalDate).slice(-8);
    const poolLists = await Promise.all(pastDates.map((d) => fetchPoolMerged(d).catch(() => [])));
    const candidates = [];
    const seen = new Set();
    poolLists.forEach((list) => {
      list.forEach((x) => {
        const code = String(x.code);
        if (seen.has(code)) return;
        seen.add(code);
        if (isBoardExcluded(code, x.name)) return;
        const market = /^6/.test(code) ? 1 : /^(0|3)/.test(code) ? 0 : 2;
        candidates.push({ code, name: x.name, market });
      });
    });

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};
    const bump = (key) => {
      reasonStats[key] = (reasonStats[key] || 0) + 1;
    };
    const diag = (c, reason, extra) =>
      diagnostics.push(Object.assign({ code: c.code, name: c.name, reason }, extra || {}));

    await mapLimit(candidates, 8, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 45);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 15) return;
      const last = bars[n - 1];
      if (last.date !== signalDate) {
        bump("停牌/无最新行情");
        return;
      }

      let boardIdx = -1;
      for (let i = n - 2; i >= Math.max(1, n - 9); i -= 1) {
        if (!isLimitUpBar(bars, i, c.code)) continue;
        const amp = bars[i - 1].close > 0 ? ((bars[i].high - bars[i].low) / bars[i - 1].close) * 100 : 0;
        const pre5 = avgVol(bars, i, 5);
        const volOk = pre5 > 0 && bars[i].volume >= pre5 * 1.4;
        const prevIsLimit = i >= 2 && isLimitUpBar(bars, i - 1, c.code);
        if (amp >= 1 && volOk && !prevIsLimit) {
          boardIdx = i;
          break;
        }
      }
      if (boardIdx < 0) {
        bump("近8日无合格首板");
        return;
      }
      const b = bars[boardIdx];
      const pullbackDays = n - 1 - boardIdx;
      if (pullbackDays < 1) {
        bump("无回调");
        return;
      }
      if (pullbackDays > 7) {
        bump("回调超过7日");
        return;
      }

      let brokeLow = false;
      let maxDayRatio = 0;
      let sumVol = 0;
      let restart = false;
      for (let i = boardIdx + 1; i < n; i += 1) {
        if (bars[i].close < b.low) brokeLow = true;
        if (isLimitUpBar(bars, i, c.code)) restart = true;
        const ratio = b.volume > 0 ? bars[i].volume / b.volume : 0;
        if (ratio > maxDayRatio) maxDayRatio = ratio;
        sumVol += bars[i].volume;
      }
      const shrinkRatio = b.volume > 0 ? sumVol / pullbackDays / b.volume : 1;
      if (restart) {
        bump("回调段内出现涨停（二次启动）");
        diag(c, "回调段内出现涨停（二次启动）", { shrinkRatio });
        return;
      }
      if (brokeLow) {
        bump("回调收盘破首板低点");
        diag(c, "回调收盘破首板低点", { shrinkRatio });
        return;
      }
      if (shrinkRatio > 0.75) {
        bump("回调未缩量至3/4");
        diag(c, "回调未缩量至3/4", { shrinkRatio });
        return;
      }
      if (maxDayRatio > 1) {
        bump("回调单日放量");
        diag(c, "回调单日放量", { shrinkRatio });
        return;
      }

      hits.push({
        code: c.code,
        market: c.market,
        name: c.name,
        close: last.close,
        pct: (last.close / bars[n - 2].close - 1) * 100,
        boardDate: b.date,
        boardPct: (b.close / bars[boardIdx - 1].close - 1) * 100,
        pullbackDays,
        shrinkRatio,
        maxDayRatio,
        gapToHigh: b.high > 0 ? (b.high - last.close) / b.high * 100 : 0,
        signalDate
      });
    });

    hits.sort((a, b) => a.shrinkRatio - b.shrinkRatio);
    diagnostics.sort((a, b) => (a.shrinkRatio || 9) - (b.shrinkRatio || 9));

    return {
      signalDate,
      universeSource: "近8日涨停池（东财+同花顺）",
      candidates: candidates.length,
      hits: hits.slice(0, 150),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10),
      updatedAt: stats.asOf
    };
  });
}

function smaAt(values, n, i) {
  if (i - n + 1 < 0) return null;
  let sum = 0;
  for (let k = i - n + 1; k <= i; k += 1) sum += values[k];
  return sum / n;
}

function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let prev = values[0];
  values.forEach((v, i) => {
    prev = i === 0 ? v : v * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}

function strategy5(shard, of) {
  const shardKey = of > 1 ? "strategy5-" + shard + "of" + of : "strategy5";
  return cached(shardKey, 1800000, async () => {
    const stats = await computeStats();
    const rows = await scanMarket();
    const barMap = snapshotRows(rows);
    const indexK = await klineFromTencent("000001", 1, "101", 12).catch(() =>
      klineFromSina("000001", 1, "101", 12)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);

    const universe = [];
    rows.forEach((r) => {
      const code = String(r.code || "");
      const name = r.name || "";
      if (!code || !name) return;
      if (/ST/i.test(name)) return;
      if (/^(8|4|9)/.test(code)) return;
      const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      universe.push({ code, name, market: m == null ? 0 : m });
    });
    const scanList = of > 1 ? universe.filter((u, i) => i % of === shard) : universe;

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};
    const bump = (key) => {
      reasonStats[key] = (reasonStats[key] || 0) + 1;
    };
    const diag = (c, reason, extra) =>
      diagnostics.push(Object.assign({ code: c.code, name: c.name, reason }, extra || {}));

    await mapLimit(scanList, 14, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 320);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 60) {
        bump("上市不足60日");
        return;
      }
      const last = bars[n - 1];
      if (last.date !== signalDate) {
        bump("停牌/无最新行情");
        return;
      }

      const start = Math.max(0, n - 250);
      let hi = -Infinity;
      let hiIdx = start;
      for (let i = start; i < n; i += 1) {
        if (bars[i].high > hi) {
          hi = bars[i].high;
          hiIdx = i;
        }
      }
      let lo = Infinity;
      for (let i = hiIdx + 1; i < n; i += 1) {
        if (bars[i].low < lo) lo = bars[i].low;
      }
      if (!isFinite(lo)) {
        bump("年内新高无回撤");
        return;
      }
      const drawdown = ((hi - lo) / hi) * 100;
      const pct = (last.close / bars[n - 2].close - 1) * 100;
      if (!(drawdown > 30)) {
        bump("回撤不足30%");
        return;
      }

      const closes = bars.map((b) => b.close);
      const ma5 = [];
      const ma20 = [];
      for (let i = 0; i < n; i += 1) {
        ma5.push(smaAt(closes, 5, i));
        ma20.push(smaAt(closes, 20, i));
      }
      let crossIdx = -1;
      for (let i = Math.max(1, n - 4); i < n; i += 1) {
        if (ma5[i] == null || ma20[i] == null || ma5[i - 1] == null) continue;
        if (ma5[i] > ma20[i] && ma5[i - 1] <= ma20[i - 1]) crossIdx = i;
      }
      if (crossIdx < 0) {
        bump("近4日无MA5上穿MA20");
        return;
      }
      if (!(ma5[n - 1] > ma20[n - 1])) {
        bump("MA5已回落MA20下方");
        diag(c, "MA5已回落MA20下方", { drawdown, pct });
        return;
      }
      if (crossIdx < 20) {
        bump("样本不足");
        return;
      }
      let maPrior = false;
      for (let j = crossIdx - 20; j < crossIdx; j += 1) {
        if (ma5[j] > ma20[j]) maPrior = true;
      }
      if (maPrior) {
        bump("MA20日内非首叉");
        diag(c, "MA20日内非首叉", { drawdown, pct });
        return;
      }

      const ema12 = emaSeries(closes, 10);
      const ema26 = emaSeries(closes, 20);
      const dif = closes.map((_, i) => ema12[i] - ema26[i]);
      const dea = emaSeries(dif, 8);
      if (!(dif[n - 1] > dea[n - 1])) {
        bump("MACD当前未金叉");
        diag(c, "MACD当前未金叉", { drawdown, pct });
        return;
      }
      let macdCross = -1;
      for (let i = 1; i < n; i += 1) {
        if (dif[i] > dea[i] && dif[i - 1] <= dea[i - 1]) macdCross = i;
      }
      if (macdCross < 0) {
        bump("MACD无金叉");
        return;
      }
      let macdPrior = false;
      for (let j = Math.max(0, macdCross - 16); j < macdCross; j += 1) {
        if (dif[j] > dea[j]) macdPrior = true;
      }
      if (macdPrior) {
        bump("MACD16日内非首叉");
        diag(c, "MACD16日内非首叉", { drawdown, pct });
        return;
      }

      hits.push({
        code: c.code,
        name: c.name,
        close: last.close,
        pct,
        drawdown,
        yearHigh: hi,
        yearLow: lo,
        ma5: ma5[n - 1],
        ma20: ma20[n - 1],
        crossDate: bars[crossIdx].date,
        dif: dif[n - 1],
        dea: dea[n - 1],
        signalDate
      });
    });

    hits.sort((a, b) => b.drawdown - a.drawdown);
    diagnostics.sort((a, b) => b.drawdown - a.drawdown);

    return {
      signalDate,
      universe: scanList.length,
      hits: hits.slice(0, 120),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10),
      updatedAt: stats.asOf
    };
  });
}

function strategy4(shard, of) {
  return cached(strategyKey("strategy4", shard, of), 1800000, async () => {
    const stats = await computeStats();
    const rows = shardRows(await scanMarket(), shard, of);
    const barMap = snapshotRows(rows);
    const indexK = await klineFromTencent("000001", 1, "101", 12).catch(() =>
      klineFromSina("000001", 1, "101", 12)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);

    const universe = [];
    rows.forEach((r) => {
      const code = String(r.code || "");
      const name = r.name || "";
      if (!code || !name) return;
      if (/ST/i.test(name)) return;
      if (/^(8|4|9)/.test(code)) return;
      const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      universe.push({ code, name, market: m == null ? 0 : m });
    });

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};
    const bump = (key) => {
      reasonStats[key] = (reasonStats[key] || 0) + 1;
    };
    const diag = (c, reason, extra) =>
      diagnostics.push(Object.assign({ code: c.code, name: c.name, reason }, extra || {}));

    await mapLimit(universe, 14, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 140);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 60) {
        bump("上市不足60日");
        return;
      }
      const last = bars[n - 1];
      if (last.date !== signalDate) {
        bump("停牌/无最新行情");
        return;
      }
      const ma30 = [];
      const closes30 = bars.map((b) => b.close);
      for (let i = 0; i < n; i += 1) ma30.push(smaAt(closes30, 30, i));

      const start40 = Math.max(1, n - 41);
      let maxRun = 0;
      let run = 0;
      for (let i = start40; i < n; i += 1) {
        run = isLimitUpBar(bars, i, c.code) ? run + 1 : 0;
        if (run > maxRun) maxRun = run;
      }
      const pct = (last.close / bars[n - 2].close - 1) * 100;
      if (maxRun < 2) {
        bump("40日内连板不足2天");
        return;
      }

      let hi = -Infinity;
      let hiIdx = -1;
      for (let i = start40; i < n; i += 1) {
        if (bars[i].high > hi) {
          hi = bars[i].high;
          hiIdx = i;
        }
      }
      if (hiIdx < 0 || hiIdx >= n - 1) {
        bump("最高价未早于今日");
        return;
      }
      const baseClose = bars[start40].close;
      const rise = ((hi - baseClose) / baseClose) * 100;
      const pullback = ((hi - last.close) / hi) * 100;
      if (!(rise >= 70)) {
        bump("区间拉升不足70%");
        return;
      }

      if (!(ma30[n - 1] != null)) {
        bump("30日线数据不足");
        return;
      }
      if (!(last.low < ma30[n - 1] && last.close > ma30[n - 1])) {
        bump("今日未跌破收回30日线");
        diag(c, "今日未企稳30日线", { rise, pullback, pct });
        return;
      }
      if (!(bars[n - 2].low < ma30[n - 2])) {
        bump("上一交易日未跌破30日线");
        diag(c, "上一交易日未跌破30日线", { rise, pullback, pct });
        return;
      }
      let hold = true;
      for (let i = n - 7; i <= n - 3; i += 1) {
        if (!(bars[i].low >= ma30[i])) hold = false;
      }
      if (!hold) {
        bump("T-2至T-6未守住30日线");
        diag(c, "T-2至T-6未守住30日线", { rise, pullback, pct });
        return;
      }

      hits.push({
        code: c.code,
        name: c.name,
        close: last.close,
        pct,
        maxRun,
        rise,
        pullback,
        highDate: bars[hiIdx].date,
        ma30: ma30[n - 1],
        signalDate
      });
    });

    hits.sort((a, b) => b.rise - a.rise);
    diagnostics.sort((a, b) => b.rise - a.rise);

    return {
      signalDate,
      universe: universe.length,
      hits: hits.slice(0, 120),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10),
      updatedAt: stats.asOf
    };
  });
}

function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let prev = null;
  values.forEach((v, i) => {
    prev = i === 0 ? v : prev + k * (v - prev);
    out.push(prev);
  });
  return out;
}

function maSeries(values, period) {
  return values.map((v, i) => {
    if (i < period - 1) return null;
    let s = 0;
    for (let j = i - period + 1; j <= i; j += 1) s += values[j];
    return s / period;
  });
}

function rsiWilder(closes, period) {
  const alpha = 1 / period;
  const out = new Array(closes.length).fill(null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i += 1) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    if (i <= period) {
      gain += g / period;
      loss += l / period;
    } else {
      gain = gain + alpha * (g - gain);
      loss = loss + alpha * (l - loss);
    }
    if (i >= period) {
      const total = gain + loss;
      out[i] = total === 0 ? 50 : (gain / total) * 100;
    }
  }
  return out;
}

function hammerCheck(bar) {
  const body = Math.abs(bar.close - bar.open);
  const range = bar.high - bar.low;
  if (!(range > 0)) return null;
  const upper = bar.high - Math.max(bar.open, bar.close);
  const lower = Math.min(bar.open, bar.close) - bar.low;
  const bodyOk = body <= 0.35 * range;
  const upperOk = upper >= 2 * body || upper >= 0.3 * range;
  const lowerOk = lower <= 0.5 * body;
  const bottomOk = lower <= 0.2 * range;
  return {
    ok: bodyOk && upperOk && lowerOk && bottomOk && body > 0,
    bodyRatio: (body / range) * 100,
    upperRatio: (upper / range) * 100,
    lowerRatio: (lower / range) * 100,
    bodyOk,
    upperOk,
    lowerOk,
    bottomOk
  };
}

function strategy9(shard, of) {
  return cached(strategyKey("strategy9", shard, of), 600000, async () => {
    const rows = shardRows(await scanMarket(), shard, of);
    const barMap = snapshotRows(rows);
    const indexK = await klineFromTencent("000001", 1, "101", 30).catch(() =>
      klineFromSina("000001", 1, "101", 30)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);

    const universe = [];
    rows.forEach((r) => {
      const code = String(r.code || "");
      const name = r.name || "";
      if (!code || !name) return;
      if (/ST|退/i.test(name)) return;
      if (/^(4|8|9)/.test(code)) return;
      const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      universe.push({ code, name, market: m == null ? 0 : m });
    });

    const hits = [];
    const drops = [];
    const reasonStats = {};
    const bump = (k) => {
      reasonStats[k] = (reasonStats[k] || 0) + 1;
    };

    await mapLimit(universe, 14, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 40);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 6) {
        bump("历史不足");
        return;
      }
      if (bars[n - 1].date !== signalDate) {
        bump("停牌/无最新K线");
        return;
      }
      const t = n - 1;
      const pctOf = (i) => (bars[i].close / bars[i - 1].close - 1) * 100;

      const build = (k, rule, confirmIdx, confirmPct) => ({
        code: c.code,
        name: c.name,
        rule,
        close: bars[t].close,
        pct: pctOf(t),
        hammerDate: bars[k].date,
        hammerPct: pctOf(k),
        confirmDate: bars[confirmIdx].date,
        confirmPct,
        bodyRatio: hammerCheck(bars[k]).bodyRatio,
        upperRatio: hammerCheck(bars[k]).upperRatio,
        lowerRatio: hammerCheck(bars[k]).lowerRatio,
        signalDate
      });

      // 规则1：T-2 倒垂线（跌≥6.5%）→ T-1 真涨 >3%，T 日盘前挂单
      let r1 = false;
      const k1 = t - 2;
      if (k1 >= 1) {
        const drop1 = pctOf(k1);
        const h1 = hammerCheck(bars[k1]);
        if (drop1 <= -6.5) {
          bump("两日内跌破6.5%");
          if (h1 && h1.ok) {
            const conf = pctOf(k1 + 1);
            if (conf > 3) {
              hits.push(build(k1, "规则1", k1 + 1, conf));
              r1 = true;
            } else {
              bump("规则1:确认日未真涨3%");
              drops.push({ code: c.code, name: c.name, date: bars[k1].date, pct: drop1, reason: "确认日涨幅仅 " + conf.toFixed(2) + "%" });
            }
          } else {
            const why = !h1 ? "振幅为0" : !h1.bodyOk ? "实体过大" : !h1.upperOk ? "上影不足" : !h1.lowerOk ? "下影过长" : "实体不在底部";
            bump("规则1:非倒垂线(" + why + ")");
            drops.push({ code: c.code, name: c.name, date: bars[k1].date, pct: drop1, reason: why });
          }
        }
      }

      // 规则2：T-2 真跌 ≥2% → T-1 倒垂线（跌≥6.5%）→ 今日真涨 >3%
      const k2 = t - 1;
      const drop2 = pctOf(k2);
      if (k2 >= 1 && drop2 <= -6.5) {
        const prevPct = k2 - 1 >= 1 ? pctOf(k2 - 1) : null;
        if (prevPct == null || prevPct > -2) {
          bump("规则2:倒垂线前一日未真跌2%");
          drops.push({
            code: c.code,
            name: c.name,
            date: bars[k2].date,
            pct: drop2,
            reason: "倒垂线前一日涨幅 " + (prevPct == null ? "无数据" : prevPct.toFixed(2) + "%")
          });
        } else {
          const h2 = hammerCheck(bars[k2]);
          if (h2 && h2.ok) {
            const conf2 = pctOf(t);
            if (conf2 > 3) {
              if (!r1) hits.push(build(k2, "规则2", t, conf2));
            } else {
              bump("规则2:今日未真涨3%");
              drops.push({ code: c.code, name: c.name, date: bars[k2].date, pct: drop2, reason: "今日涨幅仅 " + conf2.toFixed(2) + "%" });
            }
          } else {
            const why = !h2 ? "振幅为0" : !h2.bodyOk ? "实体过大" : !h2.upperOk ? "上影不足" : !h2.lowerOk ? "下影过长" : "实体不在底部";
            bump("规则2:非倒垂线(" + why + ")");
            drops.push({ code: c.code, name: c.name, date: bars[k2].date, pct: drop2, reason: why });
          }
        }
      }
    });

    hits.sort((a, b) => (a.rule === b.rule ? b.hammerPct - a.hammerPct : a.rule < b.rule ? -1 : 1));
    drops.sort((a, b) => a.pct - b.pct);

    return {
      signalDate,
      universe: universe.length,
      hits,
      reasonStats,
      drops: drops.slice(0, 10),
      ruleCounts: {
        r1: hits.filter((h) => h.rule === "规则1").length,
        r2: hits.filter((h) => h.rule === "规则2").length
      }
    };
  });
}

function strategy8(shard, of) {
  return cached(strategyKey("strategy8", shard, of), 900000, async () => {
    const rows = shardRows(await scanMarket(), shard, of);
    const barMap = snapshotRows(rows);
    const indexK = await klineFromTencent("000001", 1, "101", 30).catch(() =>
      klineFromSina("000001", 1, "101", 30)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);

    const universe = [];
    rows.forEach((r) => {
      const code = String(r.code || "");
      const name = r.name || "";
      if (!code || !name) return;
      if (/ST|退/i.test(name)) return;
      const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      universe.push({ code, name, market: m == null ? 0 : m });
    });

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};
    const bump = (k) => {
      reasonStats[k] = (reasonStats[k] || 0) + 1;
    };
    const diag = (c, reason) => diagnostics.push({ code: c.code, name: c.name, reason });

    await mapLimit(universe, 14, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 160);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 80) {
        bump("历史不足80根");
        return;
      }
      const last = bars[n - 1];
      if (last.date !== signalDate) {
        bump("停牌/无最新K线");
        return;
      }
      const closes = bars.map((b) => b.close);
      const lows = bars.map((b) => b.low);
      const highs = bars.map((b) => b.high);
      const vols = bars.map((b) => b.volume);
      const ema12 = emaSeries(closes, 10);
      const ema26 = emaSeries(closes, 20);
      const dif = closes.map((v, i) => ema12[i] - ema26[i]);
      const dea = emaSeries(dif, 8);
      const ma5 = maSeries(closes, 5);
      const ma20 = maSeries(closes, 20);
      const rsi = rsiWilder(closes, 5);

      const macdCross = [];
      const maCross = [];
      for (let i = 1; i < n; i += 1) {
        if (dif[i] > dea[i] && dif[i - 1] <= dea[i - 1]) macdCross.push(i);
        if (ma5[i] != null && ma20[i] != null && ma5[i] > ma20[i] && ma5[i - 1] <= ma20[i - 1]) {
          maCross.push(i);
        }
      }
      const lastMa = maCross.length ? maCross[maCross.length - 1] : -1;
      if (lastMa < 0 || n - 1 - lastMa > 4) {
        bump("5/20金叉不在近5日");
        return;
      }
      for (let j = Math.max(1, lastMa - 20); j < lastMa; j += 1) {
        if (ma5[j] != null && ma20[j] != null && ma5[j] > ma20[j]) {
          bump("MA非首金");
          diag(c, "MA 金叉非首金");
          return;
        }
      }
      if (!(ma5[n - 1] > ma20[n - 1] && dif[n - 1] > dea[n - 1])) {
        bump("非多头(DIF/MA)");
        return;
      }
      const firstMacd = (idx) => {
        for (let j = Math.max(1, idx - 16); j < idx; j += 1) {
          if (dif[j] > dea[j]) return false;
        }
        return true;
      };

      // ---- 规则2：背离先行 ----
      let rule2 = null;
      let lowIdx = -1;
      for (let i = n - 1; i >= Math.max(60, n - 45); i -= 1) {
        let isMin = true;
        for (let j = i - 44; j <= i; j += 1) {
          if (j >= 0 && lows[j] < lows[i]) {
            isMin = false;
            break;
          }
        }
        if (!isMin) continue;
        let lower = true;
        for (let j = i - 60; j < i; j += 1) {
          if (lows[j] <= lows[i]) {
            lower = false;
            break;
          }
        }
        if (lower) {
          lowIdx = i;
          break;
        }
      }
      if (lowIdx >= 0) {
        let diverged = false;        for (let j = lowIdx - 25; j <= lowIdx - 4; j += 1) {
          if (j < 1 || rsi[j] == null) continue;
          const isLocal = rsi[j] <= rsi[j - 1] && rsi[j] <= rsi[j + 1];
          if (!isLocal) continue;
          if (lows[lowIdx] < lows[j] && rsi[lowIdx] > rsi[j] && rsi[lowIdx] < 50 && rsi[j] < 50) {
            diverged = true;
            break;
          }
        }
        let dDown = true;
        for (let j = Math.max(1, lowIdx - 10); j < lowIdx; j += 1) {
          if (dif[j] >= dea[j]) {
            dDown = false;
            break;
          }
        }
        const volSurge = vols[lowIdx] >= vols[lowIdx - 1] * 1.45;
        if (!diverged) bump("规则2:无底背离");
        else if (!dDown) bump("规则2:新低前10日DIF未全程<DEA");
        else if (!volSurge) bump("规则2:新低日未放量1.45倍");
        if (diverged && dDown && volSurge) {
          let mc = -1;
          macdCross.forEach((i) => {
            if (i >= lowIdx && i <= lowIdx + 30) mc = i;
          });
          if (mc > 0 && firstMacd(mc) && lastMa >= mc && lastMa - lowIdx <= 40) {
            rule2 = {
              lowDate: bars[lowIdx].date,
              low: lows[lowIdx],
              rsi: rsi[lowIdx],
              volRatio: vols[lowIdx] / vols[lowIdx - 1],
              macdCrossDate: bars[mc].date,
              fromLow: lowIdx
            };
          }
        }
      }
      if (lowIdx < 0) bump("规则2:45日内无新低");

      // ---- 规则1：倒锤三段式 ----
      let rule1 = null;
      for (let k = n - 3; k >= Math.max(1, n - 20); k -= 1) {
        const b = bars[k];
        const body = Math.abs(b.close - b.open);
        const range = b.high - b.low;
        const upper = b.high - Math.max(b.open, b.close);
        if (range <= 0) continue;
        if (!(rsi[k] != null && rsi[k] < 15)) continue;
        if (!(upper >= 2 * body && upper >= 0.5 * range && body <= 0.4 * range)) continue;
        if (!(b.high < bars[k - 1].low)) continue;
        if (!(vols[k] >= vols[k - 1] * 1.45)) continue;
        if (!(lows[k + 1] < lows[k])) continue;
        let clean = true;
        for (let j = Math.max(1, k + 1 - 30); j <= k; j += 1) {
          if (macdCross.indexOf(j) >= 0) {
            clean = false;
            break;
          }
        }
        if (!clean) continue;
        let mc = -1;
        macdCross.forEach((i) => {
          if (i >= k + 2 && i <= k + 31) mc = i;
        });
        if (!(mc > 0 && firstMacd(mc))) continue;
        if (!(lastMa >= mc && lastMa - (k + 1) <= 40)) continue;
        rule1 = {
          hammerDate: b.date,
          lowDate: bars[k + 1].date,
          low: lows[k + 1],
          rsi: rsi[k],
          volRatio: vols[k] / vols[k - 1],
          macdCrossDate: bars[mc].date,
          fromLow: k + 1
        };
        break;
      }

      if (!rule1) bump("规则1:无合格倒锤");
      if (!rule1 && !rule2) return;
      const base = rule1 || rule2;
      hits.push({
        code: c.code,
        name: c.name,
        close: last.close,
        pct: (last.close / bars[n - 2].close - 1) * 100,
        rule: rule1 && rule2 ? "双规则" : rule1 ? "规则1" : "规则2",
        lowDate: base.lowDate,
        low: base.low,
        hammerDate: rule1 ? rule1.hammerDate : null,
        rsi: rule1 ? rule1.rsi : rule2.rsi,
        volRatio: base.volRatio,
        macdCrossDate: base.macdCrossDate,
        maCrossDate: bars[lastMa].date,
        span: lastMa - base.fromLow,
        daysSinceMa: n - 1 - lastMa,
        signalDate
      });
    });

    hits.sort((a, b) => {
      if (a.daysSinceMa !== b.daysSinceMa) return a.daysSinceMa - b.daysSinceMa;
      const rank = { 双规则: 0, 规则2: 1, 规则1: 2 };
      return rank[a.rule] - rank[b.rule];
    });

    return {
      signalDate,
      universe: universe.length,
      hits: hits.slice(0, 200),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10),
      ruleCounts: {
        both: hits.filter((h) => h.rule === "双规则").length,
        r1: hits.filter((h) => h.rule === "规则1").length,
        r2: hits.filter((h) => h.rule === "规则2").length
      }
    };
  });
}

function strategy7(shard, of) {
  return cached(strategyKey("strategy7", shard, of), 900000, async () => {
    const rows = shardRows(await scanMarket(), shard, of);
    const barMap = snapshotRows(rows);
    const indexK = await klineFromTencent("000001", 1, "101", 60).catch(() =>
      klineFromSina("000001", 1, "101", 60)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);

    const universe = [];
    rows.forEach((r) => {
      const code = String(r.code || "");
      const name = r.name || "";
      if (!code || !name) return;
      if (/ST|退/i.test(name)) return;
      if (/^(4|8|9)/.test(code)) return;
      const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      universe.push({ code, name, market: m == null ? 0 : m });
    });

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};
    const bump = (key) => {
      reasonStats[key] = (reasonStats[key] || 0) + 1;
    };
    const diag = (c, reason, extra) =>
      diagnostics.push(Object.assign({ code: c.code, name: c.name, reason }, extra || {}));

    const mean = (arr) => {
      if (!arr.length) return null;
      return arr.reduce((s, v) => s + v, 0) / arr.length;
    };

    await mapLimit(universe, 14, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 70);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 41) {
        bump("上市不足40个交易日");
        return;
      }
      const last = bars[n - 1];
      if (last.date !== signalDate) {
        bump("停牌/无最新行情");
        return;
      }
      if (!(last.volume > 0)) {
        bump("当日无成交");
        return;
      }

      const w0 = Math.max(1, n - 30);
      const lows = [];
      for (let i = w0 + 3; i < n; i += 1) {
        const left = bars.slice(i - 3, i).map((b) => b.low);
        const right = bars.slice(i + 1, Math.min(i + 4, n)).map((b) => b.low);
        const minLeft = Math.min.apply(null, left);
        const minRight = right.length ? Math.min.apply(null, right) : Infinity;
        if (bars[i].low < minLeft && bars[i].low < minRight) lows.push(i);
      }
      if (!lows.length) {
        bump("窗口内无摆动低点");
        return;
      }

      const l2Idx = lows[lows.length - 1];
      if (n - 1 - l2Idx > 4) {
        bump("二底不在近5日");
        return;
      }
      const l1Pool = lows.filter((i) => i <= l2Idx - 8);
      if (!l1Pool.length) {
        bump("一底距二底不足8日");
        return;
      }
      let l1Idx = l1Pool[0];
      l1Pool.forEach((i) => {
        if (bars[i].low < bars[l1Idx].low) l1Idx = i;
      });

      const l1 = bars[l1Idx].low;
      const l2 = bars[l2Idx].low;
      if (!(l2 > l1)) {
        bump("底部未抬高");
        return;
      }
      const gap = l2Idx - l1Idx;
      if (gap < 10 || gap > 26) {
        bump("两底间隔不在10-26日");
        return;
      }
      const raise = (l2 / l1 - 1) * 100;
      if (raise < 0.5 || raise > 6) {
        bump("底部抬高幅度不在0.5-6%");
        return;
      }

      let neck = -Infinity;
      for (let i = l1Idx; i <= l2Idx; i += 1) {
        if (bars[i].high > neck) neck = bars[i].high;
      }
      const midBase = (l1 + l2) / 2;
      const bounce = (neck / midBase - 1) * 100;
      if (bounce < 8 || bounce > 25) {
        bump("中间反弹不在8-25%");
        diag(c, "中间反弹不在8-25%", { bounce, gap });
        return;
      }

      const volAround = (idx) =>
        mean(bars.slice(Math.max(0, idx - 4), Math.min(n, idx + 5)).map((b) => b.volume));
      const volL2 = volAround(l2Idx);
      const volL1 = volAround(l1Idx);
      if (!volL1 || !volL2) {
        bump("量能数据缺失");
        return;
      }
      const volRatio = volL2 / volL1;
      if (volRatio > 1.1) {
        bump("二底未缩量(>1.1)");
        diag(c, "二底未缩量", { volRatio });
        return;
      }

      const close = last.close;
      if (close < l2) {
        bump("现价跌破二底");
        diag(c, "现价跌破二底", { close, l2 });
        return;
      }
      const fromL2 = (close / l2 - 1) * 100;
      if (fromL2 > 15) {
        bump("二底反弹超15%");
        diag(c, "二底反弹超15%", { fromL2 });
        return;
      }

      const maxHigh30 = Math.max.apply(null, bars.slice(w0).map((b) => b.high));
      const prev5 = mean(bars.slice(Math.max(0, l2Idx - 5), l2Idx).map((b) => b.volume));

      hits.push({
        code: c.code,
        name: c.name,
        close,
        pct: (close / bars[n - 2].close - 1) * 100,
        l1,
        l2,
        l2Date: bars[l2Idx].date,
        l1Date: bars[l1Idx].date,
        gap,
        raise,
        neck,
        distNeck: (neck / close - 1) * 100,
        bounce,
        fromL2,
        volRatio,
        volShrink: prev5 ? bars[l2Idx].volume / prev5 : null,
        distHigh: (close / maxHigh30 - 1) * 100,
        spark: bars.slice(-30).map((b) => b.close),
        signalDate
      });
    });

    hits.sort((a, b) => a.distNeck - b.distNeck);
    diagnostics.sort((a, b) => (a.distNeck || 0) - (b.distNeck || 0));

    return {
      signalDate,
      universe: universe.length,
      hits: hits.slice(0, 200),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10)
    };
  });
}

function strategy6(shard, of) {
  return cached(strategyKey("strategy6", shard, of), 900000, async () => {
    const stats = await computeStats();
    const rows = shardRows(await scanMarket(), shard, of);
    const barMap = snapshotRows(rows);
    const indexK = await klineFromTencent("000001", 1, "101", 30).catch(() =>
      klineFromSina("000001", 1, "101", 30)
    );
    const dates = parseBars(indexK.klines).map((b) => b.date);
    const liveDate = await liveTradeDate();
    const signalDate = liveDate || dates[dates.length - 1];
    if (dates[dates.length - 1] !== signalDate) dates.push(signalDate);
    const windowDates = dates.slice(-20);

    const universe = [];
    rows.forEach((r) => {
      const code = String(r.code || "");
      const name = r.name || "";
      if (!code || !name) return;
      if (/ST/i.test(name)) return;
      if (/^(8|4|9)/.test(code)) return;
      const m = MARKET_OF[String(r.symbol || "").slice(0, 2)];
      universe.push({ code, name, market: m == null ? 0 : m });
    });

    const hits = [];
    const diagnostics = [];
    const reasonStats = {};
    const bump = (key) => {
      reasonStats[key] = (reasonStats[key] || 0) + 1;
    };
    const diag = (c, reason, extra) =>
      diagnostics.push(Object.assign({ code: c.code, name: c.name, reason }, extra || {}));

    await mapLimit(universe, 14, async (c) => {
      let bars;
      try {
        const data = await klineQfq(c.code, c.market, "101", 45);
        bars = parseBars(data.klines);
      } catch (err) {
        return;
      }
      bars = appendLiveBar(bars, barMap.get(c.code), signalDate);
      const n = bars.length;
      if (n < 25) {
        bump("上市不足25日");
        return;
      }
      const last = bars[n - 1];
      if (last.date !== signalDate) {
        bump("停牌/无最新行情");
        return;
      }
      const pct = (last.close / bars[n - 2].close - 1) * 100;
      if (!(pct > 0.5)) {
        bump("今日涨幅不足0.5%");
        return;
      }

      const winStart = Math.max(1, n - 20);
      let limitCount = 0;
      let lastLimitDate = null;
      let lastLimitIdx = -1;
      let maxClose = -Infinity;
      for (let i = winStart; i < n; i += 1) {
        if (bars[i].close > maxClose) maxClose = bars[i].close;
        if (isLimitUpBar(bars, i, c.code)) {
          limitCount += 1;
          lastLimitDate = bars[i].date;
          lastLimitIdx = i;
        }
      }
      if (limitCount < 2) {
        bump("20日内涨停不足2次");
        return;
      }
      const drawdown = (last.close / maxClose - 1) * 100;
      if (!(drawdown <= -8)) {
        bump("未回调8%");
        diag(c, "未回调8%", { drawdown, pct });
        return;
      }
      if (lastLimitIdx >= n - 3) {
        bump("近3日出现涨停");
        diag(c, "近3日出现涨停", { drawdown, pct });
        return;
      }

      hits.push({
        code: c.code,
        name: c.name,
        close: last.close,
        pct,
        limitCount,
        maxClose,
        drawdown,
        lastLimitDate,
        sealed: isLimitUpBar(bars, n - 1, c.code),
        signalDate
      });
    });

    hits.sort((a, b) => a.drawdown - b.drawdown || b.limitCount - a.limitCount);
    diagnostics.sort((a, b) => (a.drawdown || 0) - (b.drawdown || 0));

    return {
      signalDate,
      windowStart: windowDates[0],
      universe: universe.length,
      hits: hits.slice(0, 200),
      reasonStats,
      diagnostics: diagnostics.slice(0, 10),
      updatedAt: stats.asOf
    };
  });
}

function stripStats(stats) {  const copy = Object.assign({}, stats);
  delete copy.limitUps;
  return copy;
}

async function mapLimit(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

function parseKlineRows(klines) {
  return klines
    .map((line) => String(line).split(","))
    .filter((p) => p.length > 5)
    .map((p) => ({ date: p[0], close: toNum(p[2]) }));
}

function computeLadder() {
  return cached("ladder", 90000, async () => {
    const stats = await computeStats();
    const sessionDate = stats.sessionDate;
    const stocks = stats.limitUps.filter((s) => !/ST/i.test(s.name || "")).slice(0, 400);
    const lbcMap = await fetchEmZtStreaks(sessionDate).catch(() => new Map());
    const results = [];

    await mapLimit(stocks, 6, async (s) => {
      let streak = 1;
      try {
        const data = await klineQfq(s.code, s.market, "101", 25);
        const bars = parseKlineRows(data.klines).filter((b) => b.close != null);
        if (bars.length >= 2) {
          let idx = bars.length - 1;
          if (bars[idx].date === sessionDate) idx -= 1;
          for (let i = idx; i >= 1; i -= 1) {
            const upPrice = limitUpPrice(bars[i - 1].close, s.ratio);
            if (bars[i].close >= upPrice - 0.005) streak += 1;
            else break;
          }
        }
      } catch (err) {
        streak = 1;
      }
      const lbc = lbcMap.get(String(s.code));
      results.push({
        code: s.code,
        market: s.market,
        name: s.name,
        pct: s.pct,
        streak: lbc != null ? lbc : streak
      });
    });

    const groups = new Map();
    results.forEach((item) => {
      if (!groups.has(item.streak)) groups.set(item.streak, []);
      groups.get(item.streak).push(item);
    });
    const levels = [...groups.keys()]
      .sort((a, b) => b - a)
      .map((level) => {
        const list = groups.get(level).sort((a, b) => b.pct - a.pct);
        return {
          level,
          label: level === 1 ? "首板" : `${level}板`,
          stocks: list.map((x) => ({ code: x.code, market: x.market, name: x.name, pct: x.pct }))
        };
      });

    return {
      sessionDate,
      asOf: stats.asOf,
      total: stats.limitUp,
      analyzed: results.length,
      levels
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

const KLINE_HOSTS = [
  "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get",
  "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
];

async function klineFromTencent(code, market, klt, lmt) {
  const symbol = `${PREFIX[market]}${code}`;
  const key = klt === "102" ? "week" : klt === "103" ? "month" : "day";
  const query = `${symbol},${key},,,${lmt},qfq`;
  let lastErr = null;
  for (const host of KLINE_HOSTS) {
    try {
      const buf = await fetchBuffer(`${host}?param=${query}`, 9000, { referer: "https://gu.qq.com/" });
      const json = JSON.parse(buf.toString("utf8"));
      if (!json || json.code !== 0 || !json.data || !json.data[symbol]) throw new Error("K线数据为空");
      const node = json.data[symbol];
      const rows = node["qfq" + key] || node[key] || [];
      let name = "";
      if (node.qt && node.qt[symbol] && Array.isArray(node.qt[symbol])) name = node.qt[symbol][1];
      if (!rows.length) throw new Error("K线数据为空");
      return normalizeKline(rows, name);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("K线数据为空");
}

async function klineFromThs(code, market, klt, lmt) {
  if (klt !== "101") throw new Error("备用源仅支持日K");
  if (market === 2) throw new Error("备用源不支持北交所");
  const year = Number(shanghaiNow().date.slice(0, 4));
  const fetchYear = async (y) => {
    const url = `https://d.10jqka.com.cn/v6/line/hs_${code}/01/${y}.js`;
    const text = (await fetchBuffer(url, 9000, { referer: "http://stockpage.10jqka.com.cn/" })).toString("utf8");
    const start = text.indexOf("(");
    const end = text.lastIndexOf(")");
    if (start < 0 || end <= start) throw new Error("K线数据为空");
    const json = JSON.parse(text.slice(start + 1, end));
    const rows = String((json && json.data) || "").split(";").filter(Boolean);
    return {
      name: (json && json.name) || "",
      rows: rows.map((line) => {
        const p = line.split(",");
        const vol = toNum(p[5]);
        return [p[0], p[1], p[4], p[2], p[3], vol == null ? 0 : vol / 100];
      })
    };
  };
  let cur = await fetchYear(year);
  let rows = cur.rows;
  if (rows.length < lmt) {
    try {
      const prev = await fetchYear(year - 1);
      rows = prev.rows.concat(rows);
      if (!cur.name) cur = prev;
    } catch (err) {
      /* 上一年数据缺失时沿用当年 */
    }
  }
  const mapped = rows.map((p) => [
    String(p[0]).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"),
    p[1],
    p[2],
    p[3],
    p[4],
    p[5]
  ]);
  if (!mapped.length) throw new Error("K线数据为空");
  return normalizeKline(mapped, cur.name);
}

async function klineQfq(code, market, klt, lmt) {
  try {
    return await klineFromTencent(code, market, klt, lmt);
  } catch (err) {
    return klineFromThs(code, market, klt, lmt);
  }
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
    fs.readFile(resolved, (readErr, buf) => {
      if (readErr) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("Internal Server Error");
      }
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Content-Length": buf.length,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      res.end(req.method === "HEAD" ? undefined : buf);
    });
  });
}

/* ---------------- 路由 ---------------- */
const STRATEGY_CACHE_KEYS = [
  "strategy1", "strategy2", "strategy3", "strategy5", "strategy4",
  "strategy6", "strategy7", "strategy8", "strategy9"
];

async function handleApi(req, res, url) {
  const p = url.pathname;
  const ofParam = Math.max(1, Math.min(4, Number(url.searchParams.get("of")) || 1));
  const shardParam = Math.max(0, Math.min(ofParam - 1, Number(url.searchParams.get("shard")) || 0));
  if (url.searchParams.get("refresh") === "1") {
    STRATEGY_CACHE_KEYS.forEach((k) => cache.delete(k));
    Array.from(cache.keys()).forEach((k) => {
      if (/^strategy\d+-\dof\d+$/.test(String(k))) cache.delete(k);
    });
    cache.delete("scan");
  }
  try {
    let data;
    if (p === "/api/market/indices") data = await handleIndices();
    else if (p === "/api/market/sectors") data = await handleSectors();
    else if (p === "/api/market/concepts") data = await handleConcepts();
    else if (p === "/api/market/stats") data = await computeStats().then(stripStats);
    else if (p === "/api/ladder") data = await computeLadder();
    else if (p === "/api/strategy1") data = await strategy1();
    else if (p === "/api/strategy2") data = await strategy2();
    else if (p === "/api/strategy3") data = await strategy3();
    else if (p === "/api/strategy5") data = await strategy5(shardParam, ofParam);
    else if (p === "/api/strategy4") data = await strategy4(shardParam, ofParam);
    else if (p === "/api/strategy6") data = await strategy6(shardParam, ofParam);
    else if (p === "/api/strategy7") data = await strategy7(shardParam, ofParam);
    else if (p === "/api/strategy8") data = await strategy8(shardParam, ofParam);
    else if (p === "/api/strategy9") data = await strategy9(shardParam, ofParam);
    else if (p === "/api/etfflow") data = await etfFlow();
    else if (p === "/api/rank") data = await handleRank(url.searchParams.get("type") || "gainers");
    else if (p === "/api/health") {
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
  console.log(`大A数据看板 listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
