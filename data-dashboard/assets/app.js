/* Nova Markets · A股行情看板
 * 数据源：服务端代理东方财富公开行情接口（同源 /api），避免浏览器跨域限制
 * 三个模块参考：OpenBB（市场总览）/ TradingView Lightweight Charts（K线）/ Finviz（选股榜单）
 */
(function () {
  "use strict";

  /* ======================= 常量与工具 ======================= */
  var INDEXES = [
    { code: "000001", market: 1, short: "上证指数" },
    { code: "399001", market: 0, short: "深证成指" },
    { code: "399006", market: 0, short: "创业板指" },
    { code: "000300", market: 1, short: "沪深300" }
  ];
  var QUICK = [
    { code: "600519", market: 1, name: "贵州茅台" },
    { code: "300750", market: 0, name: "宁德时代" },
    { code: "002594", market: 0, name: "比亚迪" },
    { code: "688981", market: 1, name: "中芯国际" },
    { code: "300059", market: 0, name: "东方财富" },
    { code: "601318", market: 1, name: "中国平安" }
  ];
  var REFRESH_QUOTE = 30000;
  var REFRESH_SECTOR = 60000;

  function $(id) { return document.getElementById(id); }
  function isNum(v) { return typeof v === "number" && isFinite(v); }
  function num(v) {
    if (isNum(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && v !== "-") {
      var n = parseFloat(v);
      return isFinite(n) ? n : null;
    }
    return null;
  }
  function fmtPrice(v) {
    var n = num(v);
    return n == null ? "--" : n.toFixed(2);
  }
  function fmtPct(v, withSign) {
    var n = num(v);
    if (n == null) return "--";
    var s = n.toFixed(2) + "%";
    return (withSign !== false && n > 0 ? "+" : "") + s;
  }
  function fmtAmount(v) {
    var n = num(v);
    if (n == null) return "--";
    var a = Math.abs(n);
    if (a >= 1e12) return (n / 1e12).toFixed(2) + "万亿";
    if (a >= 1e8) return (n / 1e8).toFixed(2) + "亿";
    if (a >= 1e4) return (n / 1e4).toFixed(2) + "万";
    return n.toFixed(0);
  }
  function fmtVolume(v) {
    var n = num(v);
    if (n == null) return "--";
    if (n >= 1e8) return (n / 1e8).toFixed(2) + "亿手";
    if (n >= 1e4) return (n / 1e4).toFixed(2) + "万手";
    return n.toFixed(0) + "手";
  }
  function trendClass(v) {
    var n = num(v);
    if (n == null || n === 0) return "flat";
    return n > 0 ? "up" : "down";
  }
  function pad2(n) { return n < 10 ? "0" + n : "" + n; }
  function clock() {
    var d = new Date();
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }
  function marketLabel(market) {
    return Number(market) === 1 ? "SH" : Number(market) === 2 ? "BJ" : "SZ";
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ---------------- 同源 API ---------------- */
  var NET = { active: 0, queue: [], MAX: 4 };

  function schedule(task) {
    return new Promise(function (resolve, reject) {
      NET.queue.push({ task: task, resolve: resolve, reject: reject });
      pump();
    });
  }

  function pump() {
    if (NET.active >= NET.MAX || !NET.queue.length) return;
    var job = NET.queue.shift();
    NET.active++;
    Promise.resolve().then(job.task).then(function (v) {
      NET.active--; job.resolve(v); pump();
    }, function (e) {
      NET.active--; job.reject(e); pump();
    });
  }

  function apiGet(path, params) {
    var qs = "";
    if (params) {
      qs = Object.keys(params).map(function (k) {
        return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]);
      }).join("&");
    }
    var url = path + (qs ? "?" + qs : "");
    return schedule(function () {
      return fetch(url, { cache: "no-store" }).then(function (res) {
        return res.json().then(function (body) {
          if (!res.ok || !body || body.ok !== true) {
            throw new Error((body && body.error) || ("HTTP " + res.status));
          }
          return body.data;
        });
      });
    });
  }

  /* ======================= 状态 ======================= */
  var state = {
    indices: [],
    sectors: [],
    breadth: null,
    symbol: { code: "600519", market: 1, name: "贵州茅台" },
    period: 101,
    kline: [],
    quote: null,
    rank: "gainers",
    chart: null,
    hover: -1,
    lastQuoteAt: null,
    timers: []
  };

  /* ======================= 通用反馈 ======================= */
  state.fail = { indices: 0, sectors: 0, breadth: 0, rank: 0, kline: 0 };
  state.retrying = {};

  function showError(msg) {
    $("errorText").textContent = msg;
    $("errorBar").hidden = false;
  }
  function clearError() {
    $("errorBar").hidden = true;
  }
  function noteFail(key, msg, retryFn) {
    state.fail[key] = (state.fail[key] || 0) + 1;
    if (state.fail[key] >= 2) showError(msg);
    if (!state.retrying[key]) {
      state.retrying[key] = true;
      setTimeout(function () {
        state.retrying[key] = false;
        retryFn();
      }, 3500);
    }
  }
  function noteOk(key) {
    state.fail[key] = 0;
    var allOk = Object.keys(state.fail).every(function (k) { return !state.fail[k]; });
    if (allOk) clearError();
  }
  function markUpdated() {
    state.lastQuoteAt = new Date();
    var t = clock();
    $("updateTime").textContent = "更新 " + t;
    $("footTime").textContent = t;
  }

  function marketStatus() {
    var now = new Date();
    // 转换为上海时间
    var parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Shanghai", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false
    }).formatToParts(now);
    var map = {};
    parts.forEach(function (p) { map[p.type] = p.value; });
    var wd = map.weekday;
    var mins = parseInt(map.hour, 10) * 60 + parseInt(map.minute, 10);
    if (wd === "Sat" || wd === "Sun") return { open: false, text: "周末休市" };
    if (mins >= 555 && mins < 570) return { open: false, text: "集合竞价" };
    if ((mins >= 570 && mins < 690) || (mins >= 780 && mins < 900)) return { open: true, text: "交易中" };
    if (mins >= 690 && mins < 780) return { open: false, text: "午间休市" };
    return { open: false, text: "已收盘" };
  }

  /* ======================= 模块一：指数 ======================= */
  function renderIndexSkeleton() {
    var grid = $("indexGrid");
    grid.innerHTML = "";
    INDEXES.forEach(function () {
      var d = document.createElement("div");
      d.className = "index-card skeleton";
      grid.appendChild(d);
    });
  }

  function sparkPath(values, up) {
    var w = 120, h = 34, pad = 2;
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    var span = max - min || 1;
    var pts = values.map(function (v, i) {
      var x = pad + (w - pad * 2) * (i / (values.length - 1));
      var y = pad + (h - pad * 2) * (1 - (v - min) / span);
      return x.toFixed(1) + "," + y.toFixed(1);
    });
    var color = up ? "var(--up)" : "var(--down)";
    return '<svg class="spark" viewBox="0 0 120 34" preserveAspectRatio="none">' +
      '<polyline points="' + pts.join(" ") + '" fill="none" stroke="' + color + '" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" opacity="0.95"/>' +
      '<polygon points="' + pts.join(" ") + " 118,34 2,34" + '" fill="' + color + '" opacity="0.12"/>' +
      "</svg>";
  }

  function renderIndices() {
    var grid = $("indexGrid");
    grid.innerHTML = "";
    state.indices.forEach(function (it) {
      var cls = trendClass(it.pct);
      var card = document.createElement("div");
      card.className = "index-card";
      card.innerHTML =
        '<div class="ic-top"><span class="ic-name">' + esc(it.name || it.short) + '</span>' +
        '<span class="ic-code">' + it.code + "</span></div>" +
        '<div class="ic-value">' + fmtPrice(it.price) + "</div>" +
        '<div class="ic-change">' +
        '<b class="' + cls + '">' + (num(it.change) != null && it.change > 0 ? "+" : "") + fmtPrice(it.change) + "</b>" +
        '<span class="' + cls + '">' + fmtPct(it.pct) + "</span>" +
        '<span class="muted" style="margin-left:auto">' + fmtAmount(it.amount) + "</span></div>" +
        (it.spark && it.spark.length > 2 ? sparkPath(it.spark, it.pct >= 0) : '<div style="height:34px"></div>');
      grid.appendChild(card);
    });
  }

  function loadIndices() {
    return apiGet("/api/market/indices").then(function (data) {
      var diff = data && (Array.isArray(data.diff) ? data.diff : Object.values(data.diff || {}));
      if (!diff || !diff.length) throw new Error("指数数据为空");
      state.indices = INDEXES.map(function (def) {
        var row = diff.filter(function (r) {
          return String(r.f12) === def.code && Number(r.f13) === def.market;
        })[0];
        if (!row) return { code: def.code, market: def.market, short: def.short };
        return {
          code: def.code, market: def.market, short: def.short,
          name: row.f14, price: row.f2, pct: row.f3, change: row.f4,
          volume: row.f5, amount: row.f6,
          spark: state.indices.filter(function (s) { return s.code === def.code; })[0] ?
            state.indices.filter(function (s) { return s.code === def.code; })[0].spark : null
        };
      });
      renderIndices();
      markUpdated();
      noteOk("indices");
      loadSparklines();
    }).catch(function () {
      if (!state.indices.length) {
        $("indexGrid").innerHTML = '<div class="heat-empty" style="grid-column:1/-1">指数行情暂不可用，正在自动重试…</div>';
      }
      noteFail("indices", "指数行情刷新失败，正在自动重试…", loadIndices);
    });
  }

  function loadSparklines() {
    if (state.sparkAt && Date.now() - state.sparkAt < 300000 &&
        state.indices.every(function (s) { return s.spark && s.spark.length; })) {
      return Promise.resolve();
    }
    var tasks = INDEXES.map(function (def) {
      return apiGet("/api/kline", {
        code: def.code, market: def.market, period: 101, limit: 30
      }).then(function (data) {
        var lines = (data && data.klines) || [];
        var closes = lines.map(function (l) { return num(l.split(",")[2]); }).filter(function (v) { return v != null; });
        var target = state.indices.filter(function (s) { return s.code === def.code; })[0];
        if (target && closes.length > 2) target.spark = closes;
      }).catch(function () { /* 忽略迷你走势失败 */ });
    });
    return Promise.all(tasks).then(function () {
      state.sparkAt = Date.now();
      renderIndices();
    });
  }

  /* ======================= 模块一：市场情绪 + 板块 ======================= */
  function loadSectors() {
    return apiGet("/api/market/sectors").then(function (data) {
      var diff = data && (Array.isArray(data.diff) ? data.diff : Object.values(data.diff || {}));
      if (!diff || !diff.length) throw new Error("板块数据为空");
      state.sectors = diff;
      renderSectors();
      noteOk("sectors");
    }).catch(function () {
      $("sectorHeat").innerHTML = '<div class="heat-empty">板块数据暂不可用，稍后自动重试</div>';
      noteFail("sectors", "行业板块数据暂不可用，正在自动重试…", loadSectors);
    });
  }

  /* 市场情绪：服务端按全市场个股涨跌统计 */
  function loadBreadth() {
    return apiGet("/api/market/breadth").then(function (data) {
      if (!data || typeof data.up !== "number") throw new Error("市场统计为空");
      state.breadth = {
        up: data.up, down: data.down, flat: data.flat, total: data.total,
        amount: data.amount, leader: data.leader
      };
      renderBreadth();
      noteOk("breadth");
    }).catch(function () {
      if (!state.breadth) $("breadthMeta").textContent = "统计暂不可用";
      noteFail("breadth", "市场涨跌统计暂不可用，正在自动重试…", loadBreadth);
    });
  }

  function renderBreadth() {
    var b = state.breadth;
    if (!b) return;
    $("upCount").textContent = b.up;
    $("downCount").textContent = b.down;
    $("flatCount").textContent = b.flat == null ? "--" : b.flat;
    var total = b.up + b.down + (b.flat || 0);
    if (total > 0) {
      $("segUp").style.width = (b.up / total * 100) + "%";
      $("segFlat").style.width = ((b.flat || 0) / total * 100) + "%";
      $("segDown").style.width = (b.down / total * 100) + "%";
      var note = "上涨占比 " + (b.up / total * 100).toFixed(1) + "%";
      if (b.amount != null) note += " · 两市成交额 " + fmtAmount(b.amount);
      if (b.leader) note += " · 领涨 " + b.leader.name + " " + fmtPct(b.leader.pct);
      $("breadthNote").textContent = note;
    }
    $("breadthMeta").textContent = "共 " + (b.total || total) + " 个行业";
  }

  function heatColor(pct) {
    var n = num(pct) || 0;
    var t = Math.min(Math.abs(n) / 3, 1);
    var a = 0.07 + t * 0.5;
    return n >= 0 ? "rgba(255,91,122," + a.toFixed(2) + ")" : "rgba(46,224,154," + a.toFixed(2) + ")";
  }

  function renderSectors() {
    var box = $("sectorHeat");
    var list = state.sectors.slice().sort(function (a, b) { return (num(b.f3) || 0) - (num(a.f3) || 0); }).slice(0, 24);
    if (!list.length) { box.innerHTML = '<div class="heat-empty">暂无板块数据</div>'; return; }
    box.innerHTML = list.map(function (s) {
      var pct = num(s.f3);
      var cls = trendClass(pct);
      return '<div class="heat-cell" style="background:' + heatColor(pct) + '">' +
        '<span class="h-name">' + esc(s.f14 || s.f12) + "</span>" +
        '<span class="h-pct ' + cls + '">' + fmtPct(pct) + "</span>" +
        '<span class="h-lead">成交额 ' + fmtAmount(s.f6) + "</span>" +
        "</div>";
    }).join("");
  }

  /* ======================= 模块二：K线 ======================= */
  function renderQuickChips() {
    $("quickChips").innerHTML = QUICK.map(function (q) {
      return '<button class="chip" data-code="' + q.code + '" data-market="' + q.market + '">' + q.name + "</button>";
    }).join("");
  }

  function setSymbol(code, market, name) {
    state.symbol = { code: code, market: Number(market), name: name || code };
    $("stockName").textContent = name || code;
    $("stockCode").textContent = marketLabel(Number(market)) + " " + code;
    $("quoteHead").querySelectorAll(".quote-price strong").forEach(function (n) { n.classList.remove("up", "down"); });
  }

  function loadQuote() {
    var s = state.symbol;
    return apiGet("/api/quote", {
      code: s.code, market: s.market
    }).then(function (data) {
      if (!data) throw new Error("个股行情为空");
      state.quote = data;
      if (data.f58) {
        state.symbol.name = data.f58;
        $("stockName").textContent = data.f58;
      }
      renderQuoteHead();
    }).catch(function () { renderQuoteHead(); });
  }

  function renderQuoteHead() {
    var q = state.quote;
    var price = q ? num(q.f43) : null;
    if (price == null && state.kline.length) price = state.kline[state.kline.length - 1].close;
    var pct = q ? num(q.f170) : (state.kline.length ? state.kline[state.kline.length - 1].pct : null);
    var chg = q ? num(q.f169) : null;
    var cls = trendClass(pct == null ? chg : pct);

    var priceNode = $("lastPrice");
    priceNode.textContent = price == null ? "--" : price.toFixed(2);
    priceNode.className = cls;
    var changeNode = $("lastChange");
    changeNode.textContent = (chg != null && chg > 0 ? "+" : "") + (chg == null ? "--" : chg.toFixed(2)) + "  " + fmtPct(pct);
    changeNode.className = cls;

    var stats = [
      ["今开", q && num(q.f46) != null ? num(q.f46).toFixed(2) : "--"],
      ["最高", q && num(q.f44) != null ? num(q.f44).toFixed(2) : "--"],
      ["最低", q && num(q.f45) != null ? num(q.f45).toFixed(2) : "--"],
      ["昨收", q && num(q.f60) != null ? num(q.f60).toFixed(2) : "--"],
      ["成交额", q ? fmtAmount(q.f48) : "--"],
      ["换手率", q && num(q.f168) != null ? fmtPct(q.f168, false) : "--"],
      ["市盈率", q && num(q.f162) != null ? num(q.f162).toFixed(2) : "--"]
    ];
    $("quoteStats").innerHTML = stats.map(function (s) {
      return "<div><span>" + s[0] + "</span><b>" + s[1] + "</b></div>";
    }).join("");
  }

  function loadKline() {
    var s = state.symbol;
    $("chartLoading").hidden = false;
    return apiGet("/api/kline", {
      code: s.code, market: s.market, period: state.period, limit: 180
    }).then(function (data) {
      var lines = (data && data.klines) || [];
      if (!lines.length) throw new Error("无K线数据");
      if (data.name) {
        state.symbol.name = data.name;
        $("stockName").textContent = data.name;
      }
      state.kline = lines.map(function (line) {
        var p = line.split(",");
        return {
          date: p[0],
          open: num(p[1]), close: num(p[2]), high: num(p[3]), low: num(p[4]),
          volume: num(p[5]), amount: num(p[6]),
          pct: num(p[8]), change: num(p[9]), turnover: num(p[10])
        };
      }).filter(function (b) { return b.open != null && b.close != null; });
      $("chartLoading").hidden = true;
      drawKlineChart();
      renderQuoteHead();
      noteOk("kline");
      return true;
    }).catch(function () {
      state.kline = [];
      $("chartLoading").hidden = true;
      var ctx = $("klineCanvas").getContext("2d");
      ctx.clearRect(0, 0, $("klineCanvas").width, $("klineCanvas").height);
      noteFail("kline", "K线数据加载失败（" + state.symbol.code + "），正在自动重试…", loadKline);
    });
  }

  /* ---------------- 均线计算 ---------------- */
  function calcMA(bars, n) {
    var out = [];
    var sum = 0;
    for (var i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= n) sum -= bars[i - n].close;
      out.push(i >= n - 1 ? sum / n : null);
    }
    return out;
  }

  function drawKlineChart() {
    var canvas = $("klineCanvas");
    var box = canvas.parentElement;
    var dpr = window.devicePixelRatio || 1;
    var W = box.clientWidth;
    var H = box.clientHeight;
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var bars = state.kline;
    if (!bars.length) return;

    var ma5 = calcMA(bars, 5), ma10 = calcMA(bars, 10), ma20 = calcMA(bars, 20);
    var padL = 8, padR = 60, padT = 10, padB = 22;
    var volH = Math.max(56, Math.round(H * 0.2));
    var gap = 16;
    var priceH = H - padT - padB - volH - gap;
    var plotW = W - padL - padR;
    var volTop = padT + priceH + gap;
    var volBottom = volTop + volH;

    var lows = [], highs = [];
    bars.forEach(function (b) { lows.push(b.low); highs.push(b.high); });
    [ma5, ma10, ma20].forEach(function (ma) {
      ma.forEach(function (v) { if (v != null) { highs.push(v); lows.push(v); } });
    });
    var min = Math.min.apply(null, lows);
    var max = Math.max.apply(null, highs);
    var padRange = (max - min) * 0.06 || max * 0.01 || 1;
    min -= padRange; max += padRange;

    var step = plotW / bars.length;
    var bodyW = Math.max(1, Math.min(step * 0.62, 11));

    function xAt(i) { return padL + step * (i + 0.5); }
    function yAt(v) { return padT + priceH * (1 - (v - min) / (max - min)); }

    // 网格与价格标签
    ctx.strokeStyle = "rgba(126,145,190,0.10)";
    ctx.fillStyle = "#6b7796";
    ctx.font = "10.5px Inter, -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    var gridN = 5;
    for (var g = 0; g <= gridN; g++) {
      var gy = padT + (priceH / gridN) * g;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
      var pv = max - ((max - min) / gridN) * g;
      ctx.fillText(pv.toFixed(2), padL + plotW + 7, gy);
    }
    // 成交量分隔线
    ctx.strokeStyle = "rgba(126,145,190,0.16)";
    ctx.beginPath();
    ctx.moveTo(padL, volTop - gap / 2);
    ctx.lineTo(padL + plotW, volTop - gap / 2);
    ctx.stroke();

    // 时间轴
    var labelCount = Math.min(6, bars.length);
    var labelStep = Math.max(1, Math.floor((bars.length - 1) / (labelCount - 1)));
    ctx.fillStyle = "#6b7796";
    for (var li = 0; li < bars.length; li += labelStep) {
      var dstr = bars[li].date;
      var text = dstr.length >= 10 ? dstr.slice(5) : dstr;
      var lx = xAt(li);
      ctx.textAlign = lx > padL + plotW - 30 ? "right" : "center";
      ctx.fillText(text, lx, H - 8);
    }

    // 成交量
    var maxVol = 0;
    bars.forEach(function (b) { if (b.volume > maxVol) maxVol = b.volume; });
    for (var vi = 0; vi < bars.length; vi++) {
      var vb = bars[vi];
      var vh = maxVol ? (vb.volume / maxVol) * (volH - 4) : 0;
      var upCandle = vb.close >= vb.open;
      ctx.fillStyle = upCandle ? "rgba(255,91,122,0.55)" : "rgba(46,224,154,0.55)";
      ctx.fillRect(xAt(vi) - bodyW / 2, volBottom - vh, bodyW, vh);
    }

    // K线
    for (var i = 0; i < bars.length; i++) {
      var b = bars[i];
      var up = b.close >= b.open;
      var color = up ? "#ff5b7a" : "#2ee09a";
      var cx = xAt(i);
      var yHigh = yAt(b.high), yLow = yAt(b.low);
      var yOpen = yAt(b.open), yClose = yAt(b.close);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();
      var top = Math.min(yOpen, yClose);
      var bh = Math.max(1, Math.abs(yClose - yOpen));
      ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
    }

    // 均线
    function drawMA(values, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      var started = false;
      for (var k = 0; k < values.length; k++) {
        if (values[k] == null) continue;
        var px = xAt(k), py = yAt(values[k]);
        if (!started) { ctx.moveTo(px, py); started = true; }
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    drawMA(ma5, "#f7c948");
    drawMA(ma10, "#6d8bff");
    drawMA(ma20, "#b07bff");

    // 十字光标
    var hover = state.hover;
    if (hover >= 0 && hover < bars.length) {
      var hb = bars[hover];
      var hx = xAt(hover);
      ctx.strokeStyle = "rgba(180,195,225,0.5)";
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, volBottom);
      ctx.stroke();
      var hy = yAt(hb.close);
      ctx.beginPath();
      ctx.moveTo(padL, hy);
      ctx.lineTo(padL + plotW, hy);
      ctx.stroke();
      ctx.setLineDash([]);
      // 收盘价标签
      ctx.fillStyle = "#1a2440";
      ctx.fillRect(padL + plotW, hy - 9, padR - 2, 18);
      ctx.fillStyle = "#eaf0ff";
      ctx.textAlign = "left";
      ctx.fillText(hb.close.toFixed(2), padL + plotW + 7, hy);
    }

    state.chart = { padL: padL, plotW: plotW, step: step, bars: bars, ma5: ma5, ma10: ma10, ma20: ma20 };
    updateLegend(hover >= 0 ? hover : bars.length - 1);
    updateTooltip(hover);
  }

  function updateLegend(idx) {
    var bars = state.kline;
    if (!bars.length || !state.chart) return;
    var ma5 = state.chart.ma5[idx], ma10 = state.chart.ma10[idx], ma20 = state.chart.ma20[idx];
    $("ma5v").textContent = ma5 == null ? "--" : ma5.toFixed(2);
    $("ma10v").textContent = ma10 == null ? "--" : ma10.toFixed(2);
    $("ma20v").textContent = ma20 == null ? "--" : ma20.toFixed(2);
  }

  function updateTooltip(idx) {
    var tip = $("chartTip");
    var bars = state.kline;
    if (idx < 0 || idx >= bars.length) { tip.hidden = true; return; }
    var b = bars[idx];
    var chgCls = trendClass(b.pct);
    tip.hidden = false;
    tip.innerHTML =
      '<div class="tt-date">' + b.date + "</div>" +
      '<div class="tt-row"><span>开盘</span><b>' + fmtPrice(b.open) + "</b></div>" +
      '<div class="tt-row"><span>最高</span><b class="up">' + fmtPrice(b.high) + "</b></div>" +
      '<div class="tt-row"><span>最低</span><b class="down">' + fmtPrice(b.low) + "</b></div>" +
      '<div class="tt-row"><span>收盘</span><b>' + fmtPrice(b.close) + "</b></div>" +
      '<div class="tt-row"><span>涨跌幅</span><b class="' + chgCls + '">' + fmtPct(b.pct) + "</b></div>" +
      '<div class="tt-row"><span>成交量</span><b>' + fmtVolume(b.volume) + "</b></div>" +
      (num(b.amount) ? '<div class="tt-row"><span>成交额</span><b>' + fmtAmount(b.amount) + "</b></div>" : "");
  }

  function bindChartEvents() {
    var canvas = $("klineCanvas");
    canvas.addEventListener("mousemove", function (e) {
      if (!state.chart) return;
      var rect = canvas.getBoundingClientRect();
      var x = e.clientX - rect.left;
      var idx = Math.floor((x - state.chart.padL) / state.chart.step);
      if (idx < 0 || idx >= state.chart.bars.length) {
        if (state.hover !== -1) { state.hover = -1; drawKlineChart(); }
        return;
      }
      if (idx !== state.hover) {
        state.hover = idx;
        drawKlineChart();
      }
    });
    canvas.addEventListener("mouseleave", function () {
      state.hover = -1;
      updateTooltip(-1);
    });
    if (window.ResizeObserver) {
      new ResizeObserver(function () { drawKlineChart(); }).observe(canvas.parentElement);
    } else {
      window.addEventListener("resize", drawKlineChart);
    }
  }

  function loadStock(code, market, name) {
    setSymbol(code, market, name);
    state.hover = -1;
    state.quote = null;
    $("chartLoading").hidden = false;
    $("chartTip").hidden = true;
    renderQuoteHead();
    return Promise.all([loadQuote(), loadKline()]);
  }

  function resolveSymbol(input) {
    var text = input.trim();
    if (!text) return Promise.resolve(null);
    if (/^\d{6}$/.test(text)) {
      var market = /^(6|5|9)/.test(text) ? 1 : 0;
      return Promise.resolve({ code: text, market: market });
    }
    return apiGet("/api/search", { q: text }).then(function (res) {
      var list = (res && res.list) || [];
      if (!list.length) throw new Error("未找到匹配的股票");
      return { code: list[0].code, market: list[0].market, name: list[0].name };
    });
  }

  /* ======================= 模块三：榜单 ======================= */
  function loadRank() {
    return apiGet("/api/rank", { type: state.rank }).then(function (data) {
      var diff = data && (Array.isArray(data.diff) ? data.diff : Object.values(data.diff || {}));
      if (!diff || !diff.length) throw new Error("榜单数据为空");
      renderRank(diff);
      markUpdated();
      noteOk("rank");
    }).catch(function () {
      $("rankBody").innerHTML = '<tr><td colspan="10" class="table-empty">榜单数据暂不可用，正在自动重试…</td></tr>';
      noteFail("rank", "选股榜单数据暂不可用，正在自动重试…", loadRank);
    });
  }

  function renderRank(rows) {
    var body = $("rankBody");
    body.innerHTML = rows.map(function (r, i) {
      var cls = trendClass(r.f3);
      var code = String(r.f12);
      var market = Number(r.f13);
      return '<tr data-code="' + code + '" data-market="' + market + '" data-name="' + esc(r.f14 || "") + '">' +
        '<td class="col-idx">' + (i + 1) + "</td>" +
        "<td>" + code + "</td>" +
        '<td class="stock-name">' + esc(r.f14 || "--") + "</td>" +
        '<td class="num">' + fmtPrice(r.f2) + "</td>" +
        '<td class="num ' + cls + '"><b>' + fmtPct(r.f3) + "</b></td>" +
        '<td class="num ' + cls + '">' + (num(r.f4) != null && r.f4 > 0 ? "+" : "") + (num(r.f4) == null ? "--" : num(r.f4).toFixed(2)) + "</td>" +
        '<td class="num amount">' + fmtAmount(r.f6) + "</td>" +
        '<td class="num">' + (num(r.f8) == null ? "--" : num(r.f8).toFixed(2) + "%") + "</td>" +
        '<td class="num">' + (num(r.f9) == null ? "--" : num(r.f9).toFixed(2)) + "</td>" +
        '<td class="num">' + (num(r.f7) == null ? "--" : num(r.f7).toFixed(2) + "%") + "</td>" +
        "</tr>";
    }).join("");
  }

  /* ======================= 事件绑定 ======================= */
  function bindUI() {
    // 刷新
    $("refreshBtn").addEventListener("click", function () {
      var btn = this;
      btn.classList.add("spinning");
      refreshAll(true).then(function () {
        setTimeout(function () { btn.classList.remove("spinning"); }, 400);
      });
    });
    $("retryBtn").addEventListener("click", function () { refreshAll(true); });

    // 榜单切换
    $("rankTabs").addEventListener("click", function (e) {
      var btn = e.target.closest("button");
      if (!btn) return;
      this.querySelectorAll("button").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.rank = btn.getAttribute("data-rank");
      $("rankBody").innerHTML = '<tr><td colspan="10" class="table-empty">加载中…</td></tr>';
      loadRank();
    });

    // 榜单行点击 → K线
    $("rankBody").addEventListener("click", function (e) {
      var tr = e.target.closest("tr[data-code]");
      if (!tr) return;
      var code = tr.getAttribute("data-code");
      var market = Number(tr.getAttribute("data-market"));
      var name = tr.getAttribute("data-name");
      loadStock(code, market, name);
      document.getElementById("kline").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    // 周期切换
    $("periodTabs").addEventListener("click", function (e) {
      var btn = e.target.closest("button");
      if (!btn) return;
      this.querySelectorAll("button").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.period = Number(btn.getAttribute("data-period"));
      loadKline();
    });

    // 快捷股票
    $("quickChips").addEventListener("click", function (e) {
      var chip = e.target.closest(".chip");
      if (!chip) return;
      loadStock(chip.getAttribute("data-code"), Number(chip.getAttribute("data-market")));
      document.getElementById("kline").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    // 搜索
    function doSearch() {
      var input = $("stockInput");
      var val = input.value.trim();
      if (!val) return;
      resolveSymbol(val).then(function (hit) {
        if (!hit) return;
        loadStock(hit.code, hit.market, hit.name);
        input.value = "";
      }).catch(function (err) {
        showError("未找到「" + val + "」，请输入 6 位股票代码或准确名称");
      });
    }
    $("loadBtn").addEventListener("click", doSearch);
    $("stockInput").addEventListener("keydown", function (e) { if (e.key === "Enter") doSearch(); });

    // 移动端菜单
    var sidebar = $("sidebar");
    var scrim = $("scrim");
    $("menuBtn").addEventListener("click", function () {
      sidebar.classList.add("open");
      scrim.classList.add("show");
    });
    function closeMenu() {
      sidebar.classList.remove("open");
      scrim.classList.remove("show");
    }
    scrim.addEventListener("click", closeMenu);
    sidebar.querySelectorAll("[data-nav]").forEach(function (a) {
      a.addEventListener("click", function () {
        closeMenu();
        sidebar.querySelectorAll("[data-nav]").forEach(function (n) { n.classList.remove("active"); });
        a.classList.add("active");
      });
    });
  }

  /* ======================= 刷新调度 ======================= */
  function refreshAll(manual) {
    var jobs = [loadIndices(), loadRank()];
    if (manual || !state.sectors.length) jobs.push(loadSectors());
    if (manual || !state.breadth) jobs.push(loadBreadth());
    if (manual) jobs.push(loadKline());
    return Promise.all(jobs.map(function (p) { return p.catch(function () {}); })).then(function () {
      if (state.lastQuoteAt) markUpdated();
    });
  }

  function startTimers() {
    state.timers.push(setInterval(function () {
      if (document.hidden) return;
      loadIndices();
      loadRank();
      if (marketStatus().open) loadKline();
    }, REFRESH_QUOTE));
    state.timers.push(setInterval(function () {
      if (document.hidden) return;
      loadSectors();
      loadBreadth();
    }, REFRESH_SECTOR));
  }

  function renderClock() {
    var now = new Date();
    var week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][now.getDay()];
    $("today").textContent = now.getFullYear() + " 年 " + (now.getMonth() + 1) + " 月 " + now.getDate() +
      " 日 · " + week + " · 行情自动刷新";
    var ms = marketStatus();
    var pill = $("marketStatus");
    pill.textContent = ms.text;
    pill.className = "market-pill " + (ms.open ? "open" : "closed");
  }

  /* ======================= 启动 ======================= */
  function init() {
    renderClock();
    setInterval(renderClock, 30000);
    renderQuickChips();
    bindUI();
    bindChartEvents();
    renderIndexSkeleton();
    loadStock(state.symbol.code, state.symbol.market, state.symbol.name);
    loadIndices();
    loadSectors();
    loadBreadth();
    loadRank();
    startTimers();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
