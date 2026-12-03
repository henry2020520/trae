(function () {
  "use strict";

  var state = {
    indices: [],
    stats: null,
    sectors: [],
    concepts: [],
    ladder: null,
    strategy: null,
    strategy2: null,
    strategy3: null,
    strategy5: null,
    strategy4: null,
    strategy6: null,
    strategy7: null,
    strategy8: null,
    strategy9: null,
    s2Days: "desc",
    s3Days: "desc",
    s8Rule: "all",
    etfFlow: null,
    etfLoading: false,
    etfVisible: { all: true, broad: true, industry: false, strategy: false, gold: false },
    etfHist: "all",
    s7Sort: { key: "distNeck", dir: "asc" },
    s5Sort: { dir: "desc" },
    s7Chips: { today: false, neck: false, shrink: false },
    s7Query: "",
    currentStrategy: "s1",
    s1Mode: "all",
    failures: {},
    busy: {},
    updatedAt: null
  };

  var TIMERS = [
    { key: "indices", every: 10000, run: loadIndices },
    { key: "stats", every: 60000, run: loadStats },
    { key: "sectors", every: 60000, run: loadSectors },
    { key: "concepts", every: 60000, run: loadConcepts },
    { key: "ladder", every: 90000, run: loadLadder },
    { key: "strategy", every: 120000, run: loadStrategy1 }
  ];

  /* ---------------- 基础工具 ---------------- */
  function $(id) {
    return document.getElementById(id);
  }

  function num(v) {
    if (v === null || v === undefined || v === "" || v === "-") return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function fmtPrice(v) {
    var n = num(v);
    return n == null ? "--" : n.toFixed(2);
  }

  function fmtPct(v, withSign) {
    var n = num(v);
    if (n == null) return "--";
    var sign = withSign !== false && n > 0 ? "+" : "";
    return sign + n.toFixed(2) + "%";
  }

  function fmtAmount(v) {
    var n = num(v);
    if (n == null) return "--";
    var abs = Math.abs(n);
    if (abs >= 1e12) return (n / 1e12).toFixed(2) + "万亿";
    if (abs >= 1e8) return (n / 1e8).toFixed(2) + "亿";
    if (abs >= 1e4) return (n / 1e4).toFixed(2) + "万";
    return n.toFixed(0);
  }

  function fmtSignedAmount(v) {
    var n = num(v);
    if (n == null) return "--";
    return (n > 0 ? "+" : n < 0 ? "-" : "") + fmtAmount(Math.abs(n));
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function chgClass(v) {
    var n = num(v);
    if (n == null || n === 0) return "";
    return n > 0 ? "up" : "down";
  }

  function marketLabel(market) {
    return Number(market) === 1 ? "SH" : Number(market) === 2 ? "BJ" : "SZ";
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function shanghaiNow() {
    var parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
      hour12: false
    }).formatToParts(new Date());
    var get = function (t) {
      var hit = parts.find(function (p) { return p.type === t; });
      return hit ? hit.value : "";
    };
    return {
      date: get("year") + "-" + get("month") + "-" + get("day"),
      weekday: get("weekday"),
      minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")),
      clock: get("hour") + ":" + get("minute") + ":" + get("second")
    };
  }

  /* ---------------- 网络 ---------------- */
  function apiPath(path) {
    if (!state.forceRefresh) return path;
    return path + (path.indexOf("?") >= 0 ? "&" : "?") + "refresh=1";
  }

  function getJSON(path, timeoutMs) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 45000);
    return fetch(path, { signal: controller.signal, headers: { Accept: "application/json" } })
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (body) {
          if (!res.ok || !body || body.ok === false) {
            throw new Error((body && body.error) || "HTTP " + res.status);
          }
          return body.data;
        });
      })
      .finally(function () { clearTimeout(timer); });
  }

  function markFail(key, err) {
    state.failures[key] = (err && err.message) || "加载失败";
    showErrorbar();
  }

  function markOk(key) {
    delete state.failures[key];
    if (!Object.keys(state.failures).length) $("errorBar").hidden = true;
  }

  function showErrorbar() {
    var keys = Object.keys(state.failures);
    if (!keys.length) {
      $("errorBar").hidden = true;
      return;
    }
    var message = state.failures[keys[0]];
    $("errorText").textContent = "行情数据暂不可用：" + message + "，稍后自动重试…";
    $("errorBar").hidden = false;
  }

  function guard(key, task) {
    if (state.busy[key]) return Promise.resolve();
    state.busy[key] = true;
    return task()
      .then(function () { markOk(key); })
      .catch(function (err) { markFail(key, err); })
      .finally(function () { state.busy[key] = false; });
  }

  /* ---------------- 指数 ---------------- */
  function loadIndices() {
    return guard("indices", function () {
      return getJSON("/api/market/indices").then(function (data) {
        state.indices = (data && data.diff) || [];
        renderIndices();
        touchUpdated();
      });
    });
  }

  function renderIndices() {
    var grid = $("indexGrid");
    if (!state.indices.length) {
      grid.innerHTML = '<div class="index-card"><div class="ic-name">暂无指数数据</div></div>';
      return;
    }
    grid.innerHTML = state.indices.map(function (it) {
      var cls = chgClass(it.f3);
      return '<article class="index-card">' +
        '<div class="ic-top"><span class="ic-name">' + esc(it.f14) + "</span>" +
        '<span class="code-chip">' + esc(it.f12) + "</span></div>" +
        '<div class="ic-value">' + fmtPrice(it.f2) + "</div>" +
        '<div class="ic-change">' +
        '<b class="' + cls + '">' + (num(it.f4) != null && it.f4 > 0 ? "+" : "") + fmtPrice(it.f4) + "</b>" +
        '<span class="' + cls + '">' + fmtPct(it.f3) + "</span>" +
        '<span class="muted ic-amount">' + fmtAmount(it.f6) + "</span>" +
        "</div></article>";
    }).join("");
  }

  /* ---------------- 市场情绪 ---------------- */
  function loadStats() {
    return guard("stats", function () {
      return getJSON("/api/market/stats").then(function (data) {
        state.stats = data;
        renderStats();
        touchUpdated();
      });
    });
  }

  function renderStats() {
    var s = state.stats;
    if (!s) return;
    var live = (s.up || 0) + (s.down || 0) + (s.flat || 0);
    var showLive = live >= 100;
    $("upCount").textContent = showLive ? s.up : "--";
    $("downCount").textContent = showLive ? s.down : "--";
    $("flatCount").textContent = showLive ? s.flat : "--";
    $("limitUp").textContent = s.limitUp;
    $("limitDown").textContent = s.limitDown;
    $("broken").textContent = s.broken;

    var total = live;
    if (showLive) {
      $("segUp").style.width = ((s.up / total) * 100).toFixed(2) + "%";
      $("segFlat").style.width = (((s.flat || 0) / total) * 100).toFixed(2) + "%";
      $("segDown").style.width = ((s.down / total) * 100).toFixed(2) + "%";
      $("breadthNote").textContent =
        "上涨占比 " + ((s.up / total) * 100).toFixed(1) + "% · 涨停占比 " +
        ((s.limitUp / total) * 100).toFixed(2) + "% · 共 " + (s.total || total) + " 只" +
        ((s.suspended || 0) > 0 ? "（停牌 " + s.suspended + " 只）" : "");
    } else if (s.stale) {
      $("segUp").style.width = "0%";
      $("segFlat").style.width = "0%";
      $("segDown").style.width = "0%";
      $("breadthNote").textContent = "开盘前：涨跌家数待开盘后更新；涨跌停、炸板与成交额为上一交易日数据。";
    }

    $("turnover").textContent = fmtAmount(s.amount);
    $("deltaLabel").textContent = s.compareMode === "intraday" ? "较昨日此时" : "较上一交易日";
    var deltaEl = $("turnoverDelta");
    if (num(s.delta) == null) {
      deltaEl.textContent = "--";
      deltaEl.className = "";
    } else {
      deltaEl.textContent = fmtSignedAmount(s.delta) + "（" + fmtPct(s.deltaPct) + "）";
      deltaEl.className = s.delta >= 0 ? "up-text" : "down-text";
    }
    var inflowEl = $("mainInflow");
    if (num(s.mainInflow) == null) {
      inflowEl.textContent = "--";
      inflowEl.className = "";
    } else {
      inflowEl.textContent = fmtSignedAmount(s.mainInflow);
      inflowEl.className = s.mainInflow >= 0 ? "up-text" : "down-text";
    }
    $("statsMeta").textContent = "截至 " + (s.asOf || "--") + " · " + (s.sessionDate || "") +
      (s.stale ? " · 开盘前快照" : "");
  }

  /* ---------------- 行业板块 ---------------- */
  function loadSectors() {
    return guard("sectors", function () {
      return getJSON("/api/market/sectors").then(function (data) {
        state.sectors = (data && data.diff) || [];
        renderSectors();
      });
    });
  }

  function heatColor(pct) {
    var n = num(pct) || 0;
    var t = Math.min(Math.abs(n) / 3, 1);
    var a = 0.07 + t * 0.5;
    return n >= 0 ? "rgba(255,91,122," + a.toFixed(2) + ")" : "rgba(46,224,154," + a.toFixed(2) + ")";
  }

  function heatCellHtml(s) {
    var cls = num(s.f3) >= 0 ? "up-text" : "down-text";
    return '<div class="heat-cell" style="background:' + heatColor(s.f3) + '" title="' + esc(s.f14) + " " + fmtPct(s.f3) + '">' +
      '<span class="h-name">' + esc(s.f14) + "</span>" +
      '<span class="h-pct ' + cls + '">' + fmtPct(s.f3) + "</span>" +
      '<span class="h-lead">成交额 ' + fmtAmount(s.f6) + "</span>" +
      "</div>";
  }

  function renderHeat(gridId, list, dir, emptyText) {
    var grid = $(gridId);
    if (!grid) return;
    var sorted = list.slice().sort(function (a, b) {
      var x = num(a.f3) || 0;
      var y = num(b.f3) || 0;
      return dir === "up" ? y - x : x - y;
    });
    var items = sorted.slice(0, 15);
    if (!items.length) {
      grid.innerHTML = '<div class="heat-empty">' + emptyText + "</div>";
      return;
    }
    grid.innerHTML = items.map(heatCellHtml).join("");
  }

  function renderSectors() {
    renderHeat("sectorHeat", state.sectors, "up", "板块数据暂不可用，稍后自动重试");
    renderHeat("sectorHeatDown", state.sectors, "down", "板块数据暂不可用，稍后自动重试");
  }

  function loadConcepts() {
    return guard("concepts", function () {
      return getJSON("/api/market/concepts").then(function (data) {
        state.concepts = (data && data.diff) || [];
        renderConcepts();
      });
    });
  }

  function renderConcepts() {
    renderHeat("conceptHeat", state.concepts, "up", "概念数据暂不可用，稍后自动重试");
    renderHeat("conceptHeatDown", state.concepts, "down", "概念数据暂不可用，稍后自动重试");
  }

  /* ---------------- 连板天梯 ---------------- */
  function loadLadder() {
    return guard("ladder", function () {
      return getJSON("/api/ladder").then(function (data) {
        state.ladder = data;
        renderLadder();
      });
    });
  }

  function renderLadder() {
    var grid = $("ladderGrid");
    var data = state.ladder;
    if (!data || !data.levels || !data.levels.length) {
      grid.innerHTML = '<div class="heat-empty">暂无涨停个股数据</div>';
      $("ladderMeta").textContent = "暂无数据";
      return;
    }
    $("ladderMeta").textContent = "涨停 " + data.total + " 只 · 截至 " + (data.asOf || "--");
    grid.innerHTML = data.levels.map(function (lv) {
      var tone = lv.level >= 4 ? "hot" : lv.level >= 2 ? "warm" : "base";
      var chips = lv.stocks.map(function (st) {
        return '<span class="ladder-chip" title="' + esc(marketLabel(st.market) + " " + st.code) + '">' +
          '<b>' + esc(st.name) + "</b>" +
          '<em class="' + chgClass(st.pct) + '">' + fmtPct(st.pct) + "</em>" +
          "</span>";
      }).join("");
      return '<div class="ladder-col ' + tone + '">' +
        '<div class="ladder-head"><span class="ladder-label">' + esc(lv.label) + "</span>" +
        '<span class="ladder-count">' + lv.stocks.length + " 只</span></div>" +
        '<div class="ladder-body">' + chips + "</div></div>";
    }).join("");
  }

  /* ---------------- 战法1 ---------------- */
  function loadStrategy1() {
    return guard("strategy", function () {
      return getJSON(apiPath("/api/strategy1")).then(function (data) {
        state.strategy1 = data;
        renderStrategy1();
        touchUpdated();
      });
    });
  }

  function fmtHands(v) {
    var n = num(v);
    if (n == null) return "--";
    if (n >= 1e4) return (n / 1e4).toFixed(2) + "万手";
    return n.toFixed(0) + "手";
  }

  function renderStrategy1() {
    var data = state.strategy1;
    if (!data) return;
    var hits = data.hits || [];
    var mode = state.s1Mode || "all";
    var shown = mode === "all" ? hits : hits.filter(function (h) {
      return h.modes.indexOf(Number(mode)) !== -1;
    });

    $("s1Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s1Scope").textContent = "候选 " + data.candidates + " 只 · 涨停池 " + poolLabel(data.poolSource) +
      " · 窗口 " + (data.windowDates || []).join("~");

    var body = $("s1Body");
    if (!shown.length) {
      body.innerHTML = '<tr><td colspan="10" class="table-empty">' +
        (hits.length ? "当前模式暂无命中" : "战法1 今日暂无命中") + "</td></tr>";
    } else {
      body.innerHTML = shown.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num">' + fmtHands(h.volume) + "</td>" +
          '<td class="num">' + (num(h.volRatio) == null ? "--" : num(h.volRatio).toFixed(1) + "%") + "</td>" +
          "<td>" + esc(h.baseDate || "--") + "</td>" +
          '<td class="num">' + fmtPrice(h.baseClose) + "</td>" +
          "<td>" + h.modes.map(function (m) { return '<span class="mode-badge">' + m + "</span>"; }).join("") + "</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s1Extra");
    var diag = data.diagnostics || [];
    if (!hits.length && diag.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">最接近的候选（未完全达标）</div>' +
        '<div class="diag-list">' + diag.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            '<span class="' + chgClass(d.pct) + '">' + fmtPct(d.pct) + "</span>" +
            '<em>' + esc(d.reason) + (num(d.volRatio) == null ? "" : "（量能比 " + num(d.volRatio).toFixed(1) + "%）") + "</em></div>";
        }).join("") + "</div>";
    } else if (!hits.length) {
      extra.hidden = false;
      extra.innerHTML = '<p class="breadth-note">今日无个股满足全部条件，已如实报告。</p>';
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  function poolLabel(source) {
    if (source === "eastmoney") return "东方财富";
    if (source === "10jqka") return "同花顺";
    return "全市场快照";
  }

  /* ---------------- 战法2 ---------------- */
  function loadStrategy2() {
    return guard("strategy2", function () {
      return getJSON(apiPath("/api/strategy2")).then(function (data) {
        state.strategy2 = data;
        renderStrategy2();
        touchUpdated();
      });
    });
  }

  function renderStrategy2() {
    var data = state.strategy2;
    if (!data) return;
    var hits = data.hits || [];
    var s2Dir = state.s2Days === "asc" ? 1 : -1;
    hits = hits.slice().sort(function (a, b) {
      return ((num(a.pullbackDays) || 0) - (num(b.pullbackDays) || 0)) * s2Dir;
    });
    var s2Th = $("s2Panel").querySelector("th[data-sort-days]");
    if (s2Th) s2Th.textContent = "回调天数 " + (state.s2Days === "asc" ? "↑" : "↓");
    $("s2Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s2Scope").textContent = "候选 " + data.candidates + " 只 · 范围 " + (data.universeSource || "--");

    var body = $("s2Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="12" class="table-empty">战法2 信号日暂无命中</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td class="num">' + (num(h.volRatio) == null ? "--" : num(h.volRatio).toFixed(2)) + "</td>" +
          "<td>" + esc(h.boardDate || "--") + "</td>" +
          '<td class="num ' + chgClass(h.boardPct) + '">' + fmtPct(h.boardPct) + "</td>" +
          '<td class="num">' + h.pullbackDays + " 日</td>" +
          '<td class="num">' + (num(h.shrinkRatio) == null ? "--" : (num(h.shrinkRatio) * 100).toFixed(1) + "%") + "</td>" +
          '<td class="num">' + (num(h.todayVsBoard) == null ? "--" : num(h.todayVsBoard).toFixed(2)) + "</td>" +
          "<td>" + esc(h.tag || "--") + "</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s2Extra");
    var diag = data.diagnostics || [];
    if (!hits.length && diag.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">最接近的候选（未完全达标）</div>' +
        '<div class="diag-list">' + diag.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            '<span class="' + chgClass(d.pct) + '">' + fmtPct(d.pct) + "</span>" +
            '<em>' + esc(d.reason) +
            (num(d.shrinkRatio) == null ? "" : "（回调均量/首板 " + (num(d.shrinkRatio) * 100).toFixed(0) + "%）") +
            "</em></div>";
        }).join("") + "</div>";
    } else if (!hits.length) {
      extra.hidden = false;
      extra.innerHTML = '<p class="breadth-note">今日无个股满足全部条件，已如实报告。</p>';
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  /* ---------------- 战法3 ---------------- */
  function loadStrategy3() {
    return guard("strategy3", function () {
      return getJSON(apiPath("/api/strategy3"), 150000).then(function (data) {
        state.strategy3 = data;
        renderStrategy3();
        touchUpdated();
      });
    });
  }

  function renderStrategy3() {
    var data = state.strategy3;
    if (!data) return;
    var hits = data.hits || [];
    var s3Dir = state.s3Days === "asc" ? 1 : -1;
    hits = hits.slice().sort(function (a, b) {
      return ((num(a.pullbackDays) || 0) - (num(b.pullbackDays) || 0)) * s3Dir;
    });
    var s3Th = $("s3Panel").querySelector("th[data-sort-days]");
    if (s3Th) s3Th.textContent = "回调天数 " + (state.s3Days === "asc" ? "↑" : "↓");
    $("s3Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s3Scope").textContent = "候选 " + data.candidates + " 只 · 范围 " + (data.universeSource || "--");

    var body = $("s3Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="11" class="table-empty">战法3 信号日暂无命中</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          "<td>" + esc(h.boardDate || "--") + "</td>" +
          '<td class="num">' + fmtPct(h.boardPct) + "</td>" +
          '<td class="num">' + num(h.pullbackDays).toFixed(0) + "</td>" +
          '<td class="num">' + num(h.shrinkRatio).toFixed(2) + "</td>" +
          '<td class="num">' + num(h.maxDayRatio).toFixed(2) + "</td>" +
          '<td class="num">' + num(h.gapToHigh).toFixed(1) + "%</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s3Extra");
    var diag = data.diagnostics || [];
    if (!hits.length && diag.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">最接近的候选（未完全达标）</div>' +
        '<div class="diag-list">' + diag.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            "<em>" + esc(d.reason) + "（回调均量/首板量 " + num(d.shrinkRatio).toFixed(2) + "）</em></div>";
        }).join("") + "</div>";
    } else if (!hits.length) {
      extra.hidden = false;
      extra.innerHTML = '<p class="breadth-note">今日无个股处于合格回调段。</p>';
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  /* ---------------- 战法5 ---------------- */
  function loadStrategy5() {
    $("s5Meta").textContent = "全市场扫描中，约需 20–60 秒…";
    return guard("strategy5", function () {
      return Promise.all([
        getJSON(apiPath("/api/strategy5?shard=0&of=2"), 150000),
        getJSON(apiPath("/api/strategy5?shard=1&of=2"), 150000)
      ]).then(function (res) {
        var a = (res[0] && res[0].data) || {};
        var b = (res[1] && res[1].data) || {};
        var hits = (a.hits || []).concat(b.hits || []).sort(function (x, y) {
          return num(y.drawdown) - num(x.drawdown);
        }).slice(0, 120);
        var reasonStats = {};
        [a.reasonStats, b.reasonStats].forEach(function (m) {
          Object.keys(m || {}).forEach(function (k) {
            reasonStats[k] = (reasonStats[k] || 0) + m[k];
          });
        });
        state.strategy5 = {
          signalDate: a.signalDate || b.signalDate,
          universe: (num(a.universe) || 0) + (num(b.universe) || 0),
          hits: hits,
          reasonStats: reasonStats,
          diagnostics: (a.diagnostics || []).concat(b.diagnostics || []).slice(0, 10),
          updatedAt: a.updatedAt || b.updatedAt
        };
        renderStrategy5();
        touchUpdated();
      });
    });
  }

  function renderStrategy5() {
    var data = state.strategy5;
    if (!data) return;
    var hits = data.hits || [];
    var s5Dir = state.s5Sort.dir === "asc" ? 1 : -1;
    hits = hits.slice().sort(function (a, b) {
      var x = a.crossDate || "";
      var y = b.crossDate || "";
      if (x === y) return 0;
      return (x < y ? -1 : 1) * s5Dir;
    });
    var crossTh = $("s5CrossTh");
    if (crossTh) crossTh.textContent = "金叉日 " + (state.s5Sort.dir === "desc" ? "↓" : "↑");
    $("s5Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s5Scope").textContent = "全市场 " + data.universe + " 只（剔除 ST 与北交所）";

    var body = $("s5Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="11" class="table-empty">战法5 信号日暂无命中</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td class="num up-text">' + num(h.drawdown).toFixed(1) + "%</td>" +
          '<td class="num">' + fmtPrice(h.yearHigh) + "</td>" +
          '<td class="num">' + fmtPrice(h.yearLow) + "</td>" +
          '<td class="num">' + fmtPrice(h.ma5) + "</td>" +
          '<td class="num">' + fmtPrice(h.ma20) + "</td>" +
          "<td>" + esc(h.crossDate || "--") + "</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s5Extra");
    var diag = data.diagnostics || [];
    if (!hits.length && diag.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">最接近的候选（未完全达标）</div>' +
        '<div class="diag-list">' + diag.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            '<span class="' + chgClass(d.pct) + '">' + fmtPct(d.pct) + "</span>" +
            '<em>' + esc(d.reason) + "（年高后回撤 " + num(d.drawdown).toFixed(1) + "%）</em></div>";
        }).join("") + "</div>";
    } else if (!hits.length) {
      extra.hidden = false;
      extra.innerHTML = '<p class="breadth-note">今日无个股满足全部条件，已如实报告。</p>';
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  /* ---------------- 战法4 ---------------- */
  function loadStrategy4() {
    $("s4Meta").textContent = "全市场扫描中，约需 20–60 秒…";
    return guard("strategy4", function () {
      return getJSON(apiPath("/api/strategy4"), 150000).then(function (data) {
        state.strategy4 = data;
        renderStrategy4();
        touchUpdated();
      });
    });
  }

  function renderStrategy4() {
    var data = state.strategy4;
    if (!data) return;
    var hits = data.hits || [];
    $("s4Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s4Scope").textContent = "全市场 " + data.universe + " 只（剔除 ST、北交所、新股）";

    var body = $("s4Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="10" class="table-empty">战法4 信号日暂无命中</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td class="num">' + h.maxRun + " 板</td>" +
          '<td class="num up-text">' + num(h.rise).toFixed(1) + "%</td>" +
          "<td>" + esc(h.highDate || "--") + "</td>" +
          '<td class="num down-text">' + num(h.pullback).toFixed(1) + "%</td>" +
          '<td class="num">' + fmtPrice(h.ma30) + "</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s4Extra");
    var diag = data.diagnostics || [];
    if (!hits.length && diag.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">最接近的候选（未完全达标）</div>' +
        '<div class="diag-list">' + diag.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            '<span class="' + chgClass(d.pct) + '">' + fmtPct(d.pct) + "</span>" +
            '<em>' + esc(d.reason) + "（拉升 " + num(d.rise).toFixed(0) + "%，距高 " + num(d.pullback).toFixed(0) + "%）</em></div>";
        }).join("") + "</div>";
    } else if (!hits.length) {
      extra.hidden = false;
      extra.innerHTML = '<p class="breadth-note">今日无个股满足全部条件，已如实报告。</p>';
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  /* ---------------- 宝丰隆 ---------------- */
  function loadStrategy6() {
    $("s6Meta").textContent = "全市场扫描中…";
    return guard("strategy6", function () {
      return getJSON(apiPath("/api/strategy6"), 150000).then(function (data) {
        state.strategy6 = data;
        renderStrategy6();
        touchUpdated();
      });
    });
  }

  function renderStrategy6() {
    var data = state.strategy6;
    if (!data) return;
    var hits = data.hits || [];
    $("s6Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s6Scope").textContent = "窗口 " + (data.windowStart || "--") + " 起 20 日 · 全市场 " + data.universe + " 只";

    var body = $("s6Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="10" class="table-empty">战法6·宝丰隆 信号日暂无命中</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td class="num">' + h.limitCount + " 次</td>" +
          '<td class="num">' + fmtPrice(h.maxClose) + "</td>" +
          '<td class="num down-text">' + num(h.drawdown).toFixed(1) + "%</td>" +
          "<td>" + esc(h.lastLimitDate || "--") + "</td>" +
          "<td>" + (h.sealed ? "涨停" : "走强未封板") + "</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s6Extra");
    var diag = data.diagnostics || [];
    if (!hits.length && diag.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">最接近的候选（未完全达标）</div>' +
        '<div class="diag-list">' + diag.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            '<span class="' + chgClass(d.pct) + '">' + fmtPct(d.pct) + "</span>" +
            '<em>' + esc(d.reason) + "（回调 " + num(d.drawdown).toFixed(1) + "%）</em></div>";
        }).join("") + "</div>";
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  /* ---------------- 战法7 W底 ---------------- */
  function sparkline(values) {
    if (!values || values.length < 2) return "";
    var w = 80;
    var h = 26;
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    var span = max - min || 1;
    var pts = values.map(function (v, i) {
      var x = (i / (values.length - 1)) * (w - 2) + 1;
      var y = h - 2 - ((v - min) / span) * (h - 4);
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    var rising = values[values.length - 1] >= values[0];
    var color = rising ? "#ff5b7a" : "#3ddc97";
    return '<svg class="spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h + '">' +
      '<polyline fill="none" stroke="' + color + '" stroke-width="1.4" points="' + pts + '" /></svg>';
  }

  function loadStrategy7() {
    $("s7Meta").textContent = "全市场扫描中…";
    return guard("strategy7", function () {
      return getJSON(apiPath("/api/strategy7"), 150000).then(function (data) {
        state.strategy7 = data;
        renderStrategy7();
        touchUpdated();
      });
    });
  }

  function renderStrategy7() {
    var data = state.strategy7;
    if (!data || !$("s7Body")) return;
    var hits = (data.hits || []).slice();
    var q = state.s7Query;
    var chips = state.s7Chips;

    hits = hits.filter(function (h) {
      if (q && (String(h.code).indexOf(q) < 0 && String(h.name).toLowerCase().indexOf(q) < 0)) return false;
      if (chips.today && h.l2Date !== data.signalDate) return false;
      if (chips.neck && !(h.distNeck < 5)) return false;
      if (chips.shrink && !(num(h.volShrink) != null && h.volShrink < 0.7)) return false;
      return true;
    });

    var key = state.s7Sort.key;
    var dir = state.s7Sort.dir === "asc" ? 1 : -1;
    hits.sort(function (a, b) {
      var x = num(a[key]);
      var y = num(b[key]);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * dir;
    });

    $("s7Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + (data.hits || []).length + " 只" +
      (hits.length !== (data.hits || []).length ? "（筛选后 " + hits.length + " 只）" : "");
    $("s7Scope").textContent = "全市场 " + data.universe + " 只 · 30 日窗口 · 不复权";

    var body = $("s7Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="17" class="table-empty">当前条件下暂无命中</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td class="spark-cell">' + sparkline(h.spark) + "</td>" +
          '<td class="num">' + fmtPrice(h.l1) + "</td>" +
          '<td class="num">' + fmtPrice(h.l2) + "</td>" +
          "<td>" + esc(h.l2Date || "--") + "</td>" +
          '<td class="num">' + h.gap + " 日</td>" +
          '<td class="num up-text">' + num(h.raise).toFixed(1) + "%</td>" +
          '<td class="num">' + fmtPrice(h.neck) + "</td>" +
          '<td class="num ' + (h.distNeck < 0 ? "up-text" : "") + '">' +
            num(h.distNeck).toFixed(1) + "%" + (h.distNeck < 0 ? " 破颈" : "") + "</td>" +
          '<td class="num">' + num(h.bounce).toFixed(1) + "%</td>" +
          '<td class="num">' + num(h.fromL2).toFixed(1) + "%</td>" +
          '<td class="num">' + num(h.volRatio).toFixed(2) + "</td>" +
          '<td class="num down-text">' + num(h.distHigh).toFixed(1) + "%</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s7Extra");
    var diag = data.diagnostics || [];
    if (!hits.length && diag.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">最接近的候选（未完全达标）</div>' +
        '<div class="diag-list">' + diag.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            '<em>' + esc(d.reason) + "</em></div>";
        }).join("") + "</div>";
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  /* ---------------- 战法8 倒锤/背离首金 ---------------- */
  function loadStrategy8() {
    $("s8Meta").textContent = "全市场扫描中…";
    return guard("strategy8", function () {
      return getJSON(apiPath("/api/strategy8"), 150000).then(function (data) {
        state.strategy8 = data;
        renderStrategy8();
        touchUpdated();
      });
    });
  }

  function renderStrategy8() {
    var data = state.strategy8;
    if (!data || !$("s8Body")) return;
    var all = data.hits || [];
    var rule = state.s8Rule;
    var hits = rule === "all" ? all : all.filter(function (h) {
      return h.rule === rule || h.rule === "双规则";
    });
    var counts = data.ruleCounts || {};
    $("s8Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + all.length + " 只（双规则 " +
      (counts.both || 0) + " / 规则1 " + (counts.r1 || 0) + " / 规则2 " + (counts.r2 || 0) + "）";
    $("s8Scope").textContent = "沪深北全 A " + data.universe + " 只 · MA 金叉近 5 日";

    var body = $("s8Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="14" class="table-empty">暂无命中</td></tr>';
      return;
    }
    body.innerHTML = hits.map(function (h, i) {
      return "<tr>" +
        '<td class="col-idx">' + (i + 1) + "</td>" +
        "<td>" + esc(h.code) + "</td>" +
        '<td class="stock-name">' + esc(h.name) + "</td>" +
        '<td class="num">' + fmtPrice(h.close) + "</td>" +
        '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
        '<td><span class="rule-tag ' + (h.rule === "双规则" ? "both" : "") + '">' + esc(h.rule) + "</span></td>" +
        "<td>" + esc(h.lowDate || "--") + "</td>" +
        '<td class="num">' + fmtPrice(h.low) + " / " + (num(h.rsi) == null ? "--" : num(h.rsi).toFixed(1)) + "</td>" +
        "<td>" + esc(h.hammerDate || "—") + "</td>" +
        '<td class="num">' + num(h.volRatio).toFixed(2) + "</td>" +
        "<td>" + esc(h.macdCrossDate || "--") + "</td>" +
        "<td>" + esc(h.maCrossDate || "--") + "</td>" +
        '<td class="num">' + h.span + " 日</td>" +
        '<td class="num">' + h.daysSinceMa + " 日</td>" +
        "</tr>";
    }).join("");
  }

  /* ---------------- 战法9 雷神之锤 ---------------- */
  function loadStrategy9() {
    $("s9Meta").textContent = "全市场扫描中…";
    return guard("strategy9", function () {
      return getJSON(apiPath("/api/strategy9"), 150000).then(function (data) {
        state.strategy9 = data;
        renderStrategy9();
        touchUpdated();
      });
    });
  }

  function renderStrategy9() {
    var data = state.strategy9;
    if (!data || !$("s9Body")) return;
    var hits = data.hits || [];
    var counts = data.ruleCounts || {};
    $("s9Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length +
      " 只（规则1 " + (counts.r1 || 0) + " / 规则2 " + (counts.r2 || 0) + "）";
    $("s9Scope").textContent = "沪深全 A " + data.universe + " 只 · 剔除 ST/北交所";

    var body = $("s9Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="13" class="table-empty">今日无符合形态的倒垂线（两套规则均为空）</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td><span class="rule-tag' + (h.rule === "规则1" ? " both" : "") + '">' + esc(h.rule) + "</span></td>" +
          "<td>" + esc(h.hammerDate) + "</td>" +
          '<td class="num down-text">' + num(h.hammerPct).toFixed(2) + "%</td>" +
          "<td>" + esc(h.confirmDate) + "</td>" +
          '<td class="num up-text">' + fmtPct(h.confirmPct) + "</td>" +
          '<td class="num">' + num(h.bodyRatio).toFixed(0) + "%</td>" +
          '<td class="num">' + num(h.upperRatio).toFixed(0) + "%</td>" +
          '<td class="num">' + num(h.lowerRatio).toFixed(0) + "%</td>" +
          "</tr>";
      }).join("");
    }

    var extra = $("s9Extra");
    var drops = data.drops || [];
    if (!hits.length && drops.length) {
      extra.hidden = false;
      extra.innerHTML = '<div class="diag-head">近两日大跌但未成形的票</div>' +
        '<div class="diag-list">' + drops.map(function (d) {
          return '<div class="diag-item"><b>' + esc(d.name) + "</b><span>" + esc(d.code) + "</span>" +
            "<span>" + esc(d.date) + '</span><span class="down-text">' + num(d.pct).toFixed(2) + "%</span>" +
            "<em>" + esc(d.reason) + "</em></div>";
        }).join("") + "</div>";
    } else {
      extra.hidden = true;
      extra.innerHTML = "";
    }
  }

  /* ---------------- 时间与状态 ---------------- */
  function touchUpdated() {
    var now = shanghaiNow();
    state.updatedAt = now.clock;
    $("updateTime").textContent = "更新于 " + now.clock;
    $("footTime").textContent = now.clock;
  }

  function renderClock() {
    var now = shanghaiNow();
    var names = { Mon: "周一", Tue: "周二", Wed: "周三", Thu: "周四", Fri: "周五", Sat: "周六", Sun: "周日" };
    $("today").textContent = now.date + " " + (names[now.weekday] || now.weekday);
    renderMarketStatus(now);
  }

  function renderMarketStatus(now) {
    var m = now.minutes;
    var weekend = now.weekday === "Sat" || now.weekday === "Sun";
    var label = "已收盘";
    var cls = "closed";
    if (weekend) {
      label = "休市";
    } else if (m >= 555 && m < 570) {
      label = "集合竞价";
      cls = "pre";
    } else if ((m >= 570 && m < 690) || (m >= 780 && m < 900)) {
      label = "交易中";
      cls = "open";
    } else if (m >= 690 && m < 780) {
      label = "午间休市";
    } else if (m < 570) {
      label = "未开盘";
    }
    var el = $("marketStatus");
    el.textContent = label;
    el.className = "market-pill " + cls;
  }

  /* ---------------- 交互 ---------------- */
  function bindUI() {
    $("refreshBtn").addEventListener("click", function () {
      state.failures = {};
      $("errorBar").hidden = true;
      refreshAll(true);
    });
    $("retryBtn").addEventListener("click", function () {
      state.failures = {};
      $("errorBar").hidden = true;
      refreshAll();
    });

    $("modeTabs").addEventListener("click", function (e) {
      var btn = e.target.closest("button[data-mode]");
      if (!btn || btn.classList.contains("active")) return;
      Array.prototype.forEach.call($("modeTabs").children, function (b) {
        b.classList.toggle("active", b === btn);
      });
      state.s1Mode = btn.getAttribute("data-mode");
      renderStrategy1();
    });

    $("strategyTabs").addEventListener("click", function (e) {
      var btn = e.target.closest("button[data-strategy]");
      if (!btn || btn.classList.contains("active")) return;
      Array.prototype.forEach.call($("strategyTabs").children, function (b) {
        b.classList.toggle("active", b === btn);
      });
      var key = btn.getAttribute("data-strategy");
      state.currentStrategy = key;
      $("s1Panel").hidden = key !== "s1";
      $("s2Panel").hidden = key !== "s2";
      $("s3Panel").hidden = key !== "s3";
      $("s4Panel").hidden = key !== "s4";
      $("s5Panel").hidden = key !== "s5";
      $("s6Panel").hidden = key !== "s6";
      $("s7Panel").hidden = key !== "s7";
      $("s8Panel").hidden = key !== "s8";
      $("s9Panel").hidden = key !== "s9";
      if (key === "s2" && !state.strategy2) loadStrategy2();
      if (key === "s3" && !state.strategy3) loadStrategy3();
      if (key === "s4" && !state.strategy4) loadStrategy4();
      if (key === "s5" && !state.strategy5) loadStrategy5();
      if (key === "s6" && !state.strategy6) loadStrategy6();
      if (key === "s7" && !state.strategy7) loadStrategy7();
      if (key === "s8" && !state.strategy8) loadStrategy8();
      if (key === "s9" && !state.strategy9) loadStrategy9();
    });

    $("s2Panel").addEventListener("click", function (e) {
      if (!e.target.closest("th[data-sort-days]")) return;
      state.s2Days = state.s2Days === "desc" ? "asc" : "desc";
      renderStrategy2();
    });

    $("s3Panel").addEventListener("click", function (e) {
      if (!e.target.closest("th[data-sort-days]")) return;
      state.s3Days = state.s3Days === "desc" ? "asc" : "desc";
      renderStrategy3();
    });

    $("s8Panel").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-rule]");
      if (!btn) return;
      Array.prototype.forEach.call($("s8Panel").querySelectorAll("[data-rule]"), function (b) {
        b.classList.toggle("active", b === btn);
      });
      state.s8Rule = btn.getAttribute("data-rule");
      renderStrategy8();
    });

    $("s7Search").addEventListener("input", function () {
      state.s7Query = String(this.value || "").trim().toLowerCase();
      renderStrategy7();
    });

    $("s5Panel").addEventListener("click", function (e) {
      if (!e.target.closest("th[data-sort-cross]")) return;
      state.s5Sort.dir = state.s5Sort.dir === "desc" ? "asc" : "desc";
      renderStrategy5();
    });

    $("s7Panel").addEventListener("click", function (e) {
      var chip = e.target.closest("[data-chip]");
      if (chip) {
        var k = chip.getAttribute("data-chip");
        state.s7Chips[k] = !state.s7Chips[k];
        chip.classList.toggle("active", state.s7Chips[k]);
        renderStrategy7();
        return;
      }
      var th = e.target.closest("th[data-sort]");
      if (th) {
        var key = th.getAttribute("data-sort");
        if (state.s7Sort.key === key) {
          state.s7Sort.dir = state.s7Sort.dir === "asc" ? "desc" : "asc";
        } else {
          state.s7Sort.key = key;
          state.s7Sort.dir = "asc";
        }
        renderStrategy7();
      }
    });

    $("etfLegend").addEventListener("click", function (e) {
      var b = e.target.closest("[data-etf]");
      if (!b) return;
      var k = b.getAttribute("data-etf");
      state.etfVisible[k] = !state.etfVisible[k];
      b.classList.toggle("active", state.etfVisible[k]);
      if (state.etfFlow && state.etfFlow.minute) {
        $("etfMinuteChart").innerHTML = etfLineSvg(state.etfFlow.minute.axis, state.etfFlow.minute.series);
      }
    });

    $("etfHistTabs").addEventListener("click", function (e) {
      var b = e.target.closest("[data-hist]");
      if (!b) return;
      Array.prototype.forEach.call($("etfHistTabs").children, function (x) {
        x.classList.toggle("active", x === b);
      });
      state.etfHist = b.getAttribute("data-hist");
      renderEtfDaily();
    });

    var menu = $("menuBtn");
    var scrim = $("scrim");
    var sidebar = $("sidebar");
    menu.addEventListener("click", function () {
      sidebar.classList.toggle("open");
      scrim.classList.toggle("show");
    });
    scrim.addEventListener("click", function () {
      sidebar.classList.remove("open");
      scrim.classList.remove("show");
    });

    document.querySelectorAll("[data-nav]").forEach(function (a) {
      a.addEventListener("click", function () {
        sidebar.classList.remove("open");
        scrim.classList.remove("show");
        if (a.getAttribute("href") === "#etf") loadEtfFlow();
      });
    });

    if (location.hash === "#etf") loadEtfFlow();

    window.addEventListener("scroll", highlightNav, { passive: true });
  }

  function highlightNav() {
    var sections = ["market", "ladder", "screener", "about"];
    var current = sections[0];
    var offset = window.scrollY + 120;
    sections.forEach(function (id) {
      var el = $(id);
      if (el && el.offsetTop <= offset) current = id;
    });
    document.querySelectorAll("[data-nav]").forEach(function (a) {
      a.classList.toggle("active", a.getAttribute("href") === "#" + current);
    });
  }

  /* ---------------- ETF 资金流 ---------------- */
  var ETF_COLORS = { all: "#5b8cff", broad: "#f5a623", industry: "#a78bfa", strategy: "#2ee09a", gold: "#f7c948" };

  function fmtYi(v) {
    if (v == null || isNaN(v)) return "--";
    return (v >= 0 ? "+" : "") + Number(v).toFixed(2) + "亿";
  }

  function loadEtfFlow() {
    if (state.etfFlow || state.etfLoading) return;
    state.etfLoading = true;
    $("etfMeta").textContent = "加载中…";
    guard("etfflow", function () {
      return getJSON("/api/etfflow", 180000).then(function (data) {
        state.etfFlow = data;
        state.etfLoading = false;
        renderEtfAll();
        touchUpdated();
      });
    }).catch(function () {
      state.etfLoading = false;
    });
  }

  function renderEtfAll() {
    var d = state.etfFlow;
    if (!d) return;
    var m = d.minute;
    if (!m || !m.axis.length) {
      $("etfMeta").textContent = "数据源暂不可用";
      $("etfMinuteChart").innerHTML = '<p class="breadth-note">东财资金流接口暂不可用，请稍后刷新。</p>';
      $("etfDailyChart").innerHTML = '<p class="breadth-note">历史数据暂不可用。</p>';
      return;
    }
    $("etfMeta").textContent = "更新 " + (d.asOf || "--") + " · 样本 " + (m.ok || 0) + "/" + (m.total || 0) + "（分时估算）";
    var nums = d.today && d.today.all != null ? d.today : m.last;
    $("etfLiveNums").innerHTML =
      '<span style="color:' + ETF_COLORS.all + '">全A ' + fmtYi(nums.all) + "</span> · " +
      '<span style="color:' + ETF_COLORS.broad + '">宽基 ' + fmtYi(nums.broad) + "</span> · " +
      '<span style="color:' + ETF_COLORS.industry + '">行业 ' + fmtYi(nums.industry) + "</span> · " +
      '<span style="color:' + ETF_COLORS.gold + '">黄金 ' + fmtYi(nums.gold) + "</span>";
    $("etfMinuteChart").innerHTML = etfLineSvg(m.axis, m.series);
    Array.prototype.forEach.call($("etfLegend").querySelectorAll("button"), function (b) {
      b.classList.toggle("active", !!state.etfVisible[b.getAttribute("data-etf")]);
    });
    renderEtfDaily();
  }

  function etfLineSvg(axis, series) {
    var keys = Object.keys(series).filter(function (k) { return state.etfVisible[k]; });
    var W = 680, H = 260, L = 48, R = 48, T = 14, B = 26;
    var max = 0.01;
    keys.forEach(function (k) {
      series[k].forEach(function (v) { if (Math.abs(v) > max) max = Math.abs(v); });
    });
    max *= 1.1;
    var n = axis.length || 1;
    var px = function (i) { return L + (n <= 1 ? 0 : (W - L - R) * i / (n - 1)); };
    var py = function (v) { return T + (H - T - B) / 2 - v / max * ((H - T - B) / 2); };
    var parts = ['<line x1="' + L + '" y1="' + py(0).toFixed(1) + '" x2="' + (W - R) + '" y2="' + py(0).toFixed(1) + '" stroke="rgba(126,145,190,0.25)"/>'];
    [max, 0, -max].forEach(function (v) {
      parts.push('<text x="' + (L - 6) + '" y="' + (py(v) + 3).toFixed(1) + '" fill="#8b98b8" font-size="11" text-anchor="end">' + v.toFixed(0) + "</text>");
    });
    keys.forEach(function (k) {
      var d = series[k].map(function (v, i) {
        return (i ? "L" : "M") + px(i).toFixed(1) + "," + py(v).toFixed(1);
      }).join("");
      parts.push('<path d="' + d + '" fill="none" stroke="' + ETF_COLORS[k] + '" stroke-width="1.6" stroke-linejoin="round"/>');
    });
    [0, Math.floor((n - 1) / 2), n - 1].forEach(function (i) {
      parts.push('<text x="' + px(i).toFixed(1) + '" y="' + (H - 6) + '" fill="#8b98b8" font-size="11" text-anchor="' + (i === 0 ? "start" : i === n - 1 ? "end" : "middle") + '">' + axis[i] + "</text>");
    });
    return '<svg viewBox="0 0 ' + W + " " + H + '" style="height:260px">' + parts.join("") + "</svg>";
  }

  function renderEtfDaily() {
    var d = state.etfFlow;
    if (!d || !d.daily || !d.daily.axis.length) {
      $("etfHistNums").textContent = "昨日净流入：-- · 近60日：--";
      $("etfDailyChart").innerHTML = '<p class="breadth-note">历史数据暂不可用。</p>';
      return;
    }
    var axis = d.daily.axis;
    var series = d.daily.series[state.etfHist] || [];
    var sum = 0;
    var cnt = 0;
    for (var i = Math.max(0, series.length - 60); i < series.length; i += 1) {
      sum += series[i];
      cnt += 1;
    }
    var last = series.length > 1 ? series[series.length - 2] : series[series.length - 1];
    $("etfHistNums").innerHTML = "昨日净流入：<b>" + fmtYi(last) + "</b> · 近 " + cnt + " 日：" + fmtYi(sum);
    $("etfDailyChart").innerHTML = etfBarSvg(axis, series);
  }

  function etfBarSvg(axis, series) {
    var W = 680, H = 240, L = 48, R = 12, T = 12, B = 24;
    var start = Math.max(0, axis.length - 60);
    var xs = axis.slice(start);
    var vs = series.slice(start);
    var max = 0.01;
    vs.forEach(function (v) { if (Math.abs(v) > max) max = Math.abs(v); });
    max *= 1.1;
    var n = vs.length;
    var slot = (W - L - R) / Math.max(n, 1);
    var py = function (v) { return T + (H - T - B) / 2 - v / max * ((H - T - B) / 2); };
    var parts = ['<line x1="' + L + '" y1="' + py(0).toFixed(1) + '" x2="' + (W - R) + '" y2="' + py(0).toFixed(1) + '" stroke="rgba(126,145,190,0.25)"/>'];
    vs.forEach(function (v, i) {
      var top = v >= 0 ? py(v) : py(0);
      var h = Math.max(1, Math.abs(py(v) - py(0)));
      var x = L + slot * i + slot * 0.2;
      var w = Math.max(1, slot * 0.6);
      parts.push('<rect x="' + x.toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + (v >= 0 ? "#ff5b7a" : "#2ee09a") + '" opacity="0.9"/>');
    });
    [max, 0, -max].forEach(function (v) {
      parts.push('<text x="' + (L - 6) + '" y="' + (py(v) + 3).toFixed(1) + '" fill="#8b98b8" font-size="11" text-anchor="end">' + v.toFixed(0) + "</text>");
    });
    if (n) {
      parts.push('<text x="' + L + '" y="' + (H - 6) + '" fill="#8b98b8" font-size="11">' + xs[0] + "</text>");
      parts.push('<text x="' + (W - R) + '" y="' + (H - 6) + '" fill="#8b98b8" font-size="11" text-anchor="end">' + xs[n - 1] + "</text>");
    }
    return '<svg viewBox="0 0 ' + W + " " + H + '" style="height:240px">' + parts.join("") + "</svg>";
  }

  function refreshAll(force) {
    state.forceRefresh = !!force;
    loadIndices();
    loadStats();
    loadSectors();
    loadConcepts();
    loadLadder();
    loadStrategy1();
    if (state.strategy2) loadStrategy2();
    if (state.strategy3) loadStrategy3();
    if (state.strategy5) loadStrategy5();
    if (state.strategy4) loadStrategy4();
    if (state.strategy6) loadStrategy6();
    if (state.strategy7) loadStrategy7();
    if (state.strategy8) loadStrategy8();
    if (state.strategy9) loadStrategy9();
    state.forceRefresh = false;
  }

  /* ---------------- 交易日 14:40 自动刷新 ---------------- */
  var autoRefreshDate = "";

  function maybeAutoRefresh() {
    var now = shanghaiNow();
    if (now.weekday === "Sat" || now.weekday === "Sun") return;
    if (now.minutes < 880 || now.minutes > 900) return; // 14:40 - 15:00
    if (autoRefreshDate === now.date) return;
    autoRefreshDate = now.date;
    refreshAll(true);
  }

  function init() {
    renderClock();
    setInterval(renderClock, 1000);
    bindUI();
    maybeAutoRefresh();
    refreshAll();
    highlightNav();

    setInterval(maybeAutoRefresh, 20000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) maybeAutoRefresh();
    });

    TIMERS.forEach(function (t) {
      setInterval(function () {
        if (document.hidden) return;
        t.run();
      }, t.every);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
