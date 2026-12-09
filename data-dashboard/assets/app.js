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
    strategy10: null,
    strategy11: null,
    s2Days: "desc",
    s3Days: "desc",
    s1BaseDir: "asc",
    s8Rule: "all",
    s7Sort: { key: "l2Date", dir: "asc" },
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
    { key: "ladder", every: 90000, run: loadLadder }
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

  function getSharded(path, of) {
    // 分片也逐个拉取（先 shard0 再 shard1），避免同时向服务端发重型请求
    var chain = Promise.resolve();
    var res = [];
    for (var i = 0; i < of; i += 1) {
      chain = chain.then((function (idx) {
        return function () {
          var url = apiPath(path + (path.indexOf("?") >= 0 ? "&" : "?") + "shard=" + idx + "&of=" + of);
          return getJSON(url, 150000).then(function (d) { res[idx] = d; });
        };
      })(i));
    }
    return chain.then(function () {
      var base = res[0] || {};
      var hits = [];
      var universe = 0;
      var candidates = 0;
      var reasonStats = {};
      res.forEach(function (d) {
        if (!d) return;
        hits = hits.concat(d.hits || []);
        universe += num(d.universe) || 0;
        candidates += num(d.candidates) || 0;
        Object.keys(d.reasonStats || {}).forEach(function (k) {
          reasonStats[k] = (reasonStats[k] || 0) + d.reasonStats[k];
        });
      });
      base.hits = hits;
      base.universe = universe;
      if (base.candidates != null) base.candidates = candidates;
      if (Object.keys(reasonStats).length) base.reasonStats = reasonStats;
      return base;
    });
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
      return getSharded("/api/strategy1", 2).then(function (data) {
        (data.hits || []).sort(function (a, b) {
          var ma = Math.min.apply(null, a.modes || [9]);
          var mb = Math.min.apply(null, b.modes || [9]);
          return ma - mb || (num(a.volRatio) == null ? 999 : num(a.volRatio)) - (num(b.volRatio) == null ? 999 : num(b.volRatio));
        });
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
    var baseDir = state.s1BaseDir === "asc" ? 1 : -1;
    shown = shown.slice().sort(function (a, b) {
      var da = a.baseDate || "";
      var db = b.baseDate || "";
      return (da < db ? -1 : da > db ? 1 : 0) * baseDir;
    });
    var s1BaseTh = document.querySelector('#s1Panel th[data-sort-base]');
    if (s1BaseTh) s1BaseTh.textContent = "涨停日 " + (state.s1BaseDir === "asc" ? "↑" : "↓");

    var counts = { all: hits.length };
    hits.forEach(function (h) {
      (h.modes || []).forEach(function (m) { counts[m] = (counts[m] || 0) + 1; });
    });
    Array.prototype.forEach.call(document.querySelectorAll("#modeTabs button"), function (btn) {
      var m = btn.getAttribute("data-mode");
      btn.textContent = (m === "all" ? "全部" : "模式" + m) + "（" + (counts[m] || 0) + "）";
    });

    $("s1Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s1Scope").textContent = "候选 " + data.candidates + " 只 · " + (data.universeSource || "全市场扫描") +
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
      return getSharded("/api/strategy2", 2).then(function (data) {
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
    $("s2Scope").textContent = "全市场 " + (data.universe || 0) + " 只（剔除 ST/北交所/停牌）· 逐只计算 " + data.candidates + " 只";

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
            (num(d.shrinkRatio) == null ? "" : "（回调均量/缩量基准 " + (num(d.shrinkRatio) * 100).toFixed(0) + "%）") +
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
      return getSharded("/api/strategy3", 2).then(function (data) {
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
    $("s3Scope").textContent = "全市场 " + (data.universe || 0) + " 只（剔除 ST/北交所/停牌）· 逐只计算 " + data.candidates + " 只";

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
            "<em>" + esc(d.reason) + "（回调均量/缩量基准 " + num(d.shrinkRatio).toFixed(2) + "）</em></div>";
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
      return getSharded("/api/strategy5", 2).then(function (data) {
        data.hits = (data.hits || []).sort(function (x, y) {
          return num(y.drawdown) - num(x.drawdown);
        }).slice(0, 120);
        state.strategy5 = data;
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
    $("s5Scope").textContent = "全市场 " + data.universe + " 只（剔除 ST、北交所、停牌）";

    var body = $("s5Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="14" class="table-empty">战法5 信号日暂无命中</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          '<td class="num up-text">' + num(h.drawdown).toFixed(1) + "%</td>" +
          '<td class="num up-text">' + (num(h.curDrawdown) == null ? "--" : num(h.curDrawdown).toFixed(1) + "%") + "</td>" +
          '<td class="num">' + fmtPrice(h.yearHigh) + "</td>" +
          '<td class="num">' + fmtPrice(h.yearLow) + "</td>" +
          "<td>" + esc(h.lowDate || "--") + "</td>" +
          '<td class="num">' + fmtPrice(h.ma5) + "</td>" +
          '<td class="num">' + fmtPrice(h.ma20) + "</td>" +
          "<td>" + esc(h.crossDate || "--") + "</td>" +
          '<td class="num">' + (num(h.dif) == null ? "--" : (num(h.dif) > 0
            ? '<span style="color:#d4af37;font-weight:700">● ' + num(h.dif).toFixed(2) + "</span>"
            : num(h.dif).toFixed(2))) + "</td>" +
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
      return getSharded("/api/strategy4", 2).then(function (data) {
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
      return getSharded("/api/strategy6", 2).then(function (data) {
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
    $("s6Scope").textContent = "窗口 " + (data.windowStart || "--") + " 起 20 日 · 全市场 " + (data.marketCount || data.universe) + " 只 · 涨幅>0.5% " + data.universe + " 只 · 候选 " + (data.candidateCount == null ? hits.length : data.candidateCount) + " 只";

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
      return getSharded("/api/strategy7", 2).then(function (data) {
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
      if (key === "l2Date") {
        var da = a.l2Date || "";
        var db = b.l2Date || "";
        if (!da) return 1;
        if (!db) return -1;
        return (da < db ? -1 : da > db ? 1 : 0) * dir;
      }
      var x = num(a[key]);
      var y = num(b[key]);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * dir;
    });
    var s7DateTh = document.querySelector('#s7Panel th[data-sort="l2Date"]');
    if (s7DateTh) {
      s7DateTh.textContent = "二底日期" +
        (state.s7Sort.key === "l2Date" ? (state.s7Sort.dir === "asc" ? " ↑" : " ↓") : "");
    }

    $("s7Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + (data.hits || []).length + " 只" +
      (hits.length !== (data.hits || []).length ? "（筛选后 " + hits.length + " 只）" : "");
    $("s7Scope").textContent = "全市场 " + data.universe + " 只（剔除 ST/北交所/停牌）· 30 日窗口 · 前复权";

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
      return getSharded("/api/strategy8", 2).then(function (data) {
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
      (counts.both || 0) + " / 倒锤 " + (counts.r1 || 0) + " / 背离 " + (counts.r2 || 0) + "）";
    $("s8Scope").textContent = "全市场 " + data.universe + " 只（A股+北交所，剔除 ST/停牌）· 5/20 金叉近 5 日";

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
      return getSharded("/api/strategy9", 2).then(function (data) {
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
      " 只（倒锤 " + (counts.r1 || 0) + " / 背离 " + (counts.r2 || 0) + "）";
    $("s9Scope").textContent = "全市场 " + data.universe + " 只（剔除 ST/北交所/停牌）· 倒垂线两份规则";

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
          '<td><span class="rule-tag' + (h.rule === "倒锤" ? " both" : "") + '">' + esc(h.rule) + "</span></td>" +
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

  /* ---------------- 战法10 双涨停巨量分歧十字星 ---------------- */
  function loadStrategy10() {
    $("s10Meta").textContent = "全市场扫描中…";
    return guard("strategy10", function () {
      return getSharded("/api/strategy10", 2).then(function (data) {
        state.strategy10 = data;
        renderStrategy10();
        touchUpdated();
      });
    });
  }

  function renderStrategy10() {
    var data = state.strategy10;
    if (!data || !$("s10Body")) return;
    var hits = data.hits || [];
    $("s10Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s10Scope").textContent = "全市场 " + data.universe + " 只（剔除 ST/北交所/停牌）· 双涨停巨量分歧十字星";

    var body = $("s10Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="12" class="table-empty">今日无符合形态的双涨停巨量分歧十字星</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          "<td>" + esc(h.t2Date || "--") + "</td>" +
          "<td>" + esc(h.t1Date || "--") + "</td>" +
          '<td class="num">' + (num(h.volRatio1) || 0).toFixed(2) + "×</td>" +
          '<td class="num">' + (num(h.volRatioT) || 0).toFixed(2) + "×</td>" +
          '<td class="num">' + (num(h.bodyRatio) || 0).toFixed(0) + "%</td>" +
          '<td class="num">' + fmtPrice(h.upper) + " / " + fmtPrice(h.lower) + "</td>" +
          '<td class="num">' + fmtPrice(h.t1Open) + " / " + fmtPrice(h.low) + "</td>" +
          "</tr>";
      }).join("");
    }
  }

  /* ---------------- 战法11 单涨停巨量分歧反包 ---------------- */
  function loadStrategy11() {
    $("s11Meta").textContent = "全市场扫描中…";
    return guard("strategy11", function () {
      return getSharded("/api/strategy11", 2).then(function (data) {
        state.strategy11 = data;
        renderStrategy11();
        touchUpdated();
      });
    });
  }

  function renderStrategy11() {
    var data = state.strategy11;
    if (!data || !$("s11Body")) return;
    var hits = data.hits || [];
    $("s11Meta").textContent = "信号日 " + (data.signalDate || "--") + " · 命中 " + hits.length + " 只";
    $("s11Scope").textContent = "沪深主板 " + data.universe + " 只（剔除 ST/创业板/科创板/北交所）· 五段结构";

    var body = $("s11Body");
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="16" class="table-empty">今日无符合形态的单涨停巨量分歧反包</td></tr>';
    } else {
      body.innerHTML = hits.map(function (h, i) {
        return "<tr>" +
          '<td class="col-idx">' + (i + 1) + "</td>" +
          "<td>" + esc(h.code) + "</td>" +
          '<td class="stock-name">' + esc(h.name) + "</td>" +
          '<td class="num">' + fmtPrice(h.close) + "</td>" +
          '<td class="num ' + chgClass(h.pct) + '">' + fmtPct(h.pct) + "</td>" +
          "<td>" + esc(h.d4Date || "--") + "</td>" +
          "<td>" + esc(h.d3Date || "--") + "</td>" +
          "<td>" + esc(h.d2Date || "--") + "</td>" +
          "<td>" + esc(h.d1Date || "--") + "</td>" +
          '<td class="num ' + chgClass(h.d1Pct) + '">' + fmtPct(h.d1Pct) + "</td>" +
          '<td class="num">' + (num(h.rD3) || 0).toFixed(2) + "×</td>" +
          '<td class="num">' + (num(h.rD2) || 0).toFixed(2) + "×</td>" +
          '<td class="num">' + (num(h.rD1) || 0).toFixed(2) + "×</td>" +
          '<td class="num">' + (num(h.rD) || 0).toFixed(2) + "×</td>" +
          '<td class="num">' + (num(h.bodyRatio) || 0).toFixed(0) + "%</td>" +
          '<td class="num">' + (num(h.macdHist) || 0).toFixed(3) + "</td>" +
          "</tr>";
      }).join("");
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
      // 强制刷新（等价 Ctrl+F5）：整页重载并用时间戳绕过缓存重新拉取 HTML/JS/CSS
      state.failures = {};
      $("errorBar").hidden = true;
      var url = window.location.pathname + "?hard=" + Date.now() + window.location.hash;
      window.location.replace(url);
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
      $("s10Panel").hidden = key !== "s10";
      $("s11Panel").hidden = key !== "s11";
    });

    $("s1Panel").addEventListener("click", function (e) {
      if (!e.target.closest("th[data-sort-base]")) return;
      state.s1BaseDir = state.s1BaseDir === "asc" ? "desc" : "asc";
      renderStrategy1();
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
      });
    });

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

  var STRATEGY_LOADERS = [
    null, loadStrategy1, loadStrategy2, loadStrategy3, loadStrategy4, loadStrategy5,
    loadStrategy6, loadStrategy7, loadStrategy8, loadStrategy9, loadStrategy10, loadStrategy11
  ];
  var strategyLoadToken = 0;

  // 11 大战法按序号依次拉取：拉完一个再拉下一个，避免并发导致数据不准
  function loadAllStrategies(force) {
    var token = ++strategyLoadToken;
    var seq = Promise.resolve();
    for (var n = 1; n <= 11; n += 1) {
      seq = seq.then((function (i) {
        return function () {
          if (token !== strategyLoadToken) return null;
          if (!force && i > 1 && state["strategy" + i]) return null;
          return STRATEGY_LOADERS[i]();
        };
      })(n));
    }
    return seq.finally(function () {
      if (token === strategyLoadToken) state.forceRefresh = false;
    });
  }

  function refreshAll(force) {
    state.forceRefresh = !!force;
    loadIndices();
    loadStats();
    loadSectors();
    loadConcepts();
    loadLadder();
    loadAllStrategies(!!force);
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

  /* ---------------- 战法结果分页 ---------------- */
  var PAGE_SIZE = 25;
  var STRATEGY_TABLES = [
    { n: 1, body: "s1Body" },
    { n: 2, body: "s2Body" },
    { n: 3, body: "s3Body" },
    { n: 4, body: "s4Body" },
    { n: 5, body: "s5Body" },
    { n: 6, body: "s6Body" },
    { n: 7, body: "s7Body" },
    { n: 8, body: "s8Body" },
    { n: 9, body: "s9Body" },
    { n: 10, body: "s10Body" },
    { n: 11, body: "s11Body" }
  ];

  function pagedRows(tbody) {
    return Array.prototype.slice.call(tbody.querySelectorAll("tr")).filter(function (tr) {
      return !tr.classList.contains("table-empty");
    });
  }

  function applyPagination(tbodyId) {
    var tbody = $(tbodyId);
    if (!tbody || !tbody.__pg) return;
    var pg = tbody.__pg;
    var rows = pagedRows(tbody);
    var pager = pg.el;
    if (!rows.length) {
      pager.hidden = true;
      return;
    }
    var pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    if (pg.page < 1) pg.page = 1;
    if (pg.page > pages) pg.page = pages;
    var start = (pg.page - 1) * PAGE_SIZE;
    var end = start + PAGE_SIZE;
    rows.forEach(function (tr, i) {
      tr.style.display = i >= start && i < end ? "" : "none";
    });
    if (rows.length <= PAGE_SIZE) {
      pager.hidden = true;
      return;
    }
    pager.hidden = false;
    pager.querySelector(".pager-info").textContent =
      "第 " + pg.page + " / " + pages + " 页 · 共 " + rows.length + " 条";
    pager.querySelector('[data-pg="prev"]').disabled = pg.page <= 1;
    pager.querySelector('[data-pg="next"]').disabled = pg.page >= pages;
  }

  function setupPagination(tbodyId) {
    var tbody = $(tbodyId);
    if (!tbody || tbody.__pg) return;
    tbody.__pg = { page: 1 };
    var wrap = tbody.closest(".table-wrap") || tbody.closest("table");
    var pager = document.createElement("div");
    pager.className = "pager";
    pager.hidden = true;
    pager.innerHTML =
      '<button type="button" class="pager-btn" data-pg="prev">上一页</button>' +
      '<span class="pager-info"></span>' +
      '<button type="button" class="pager-btn" data-pg="next">下一页</button>';
    if (wrap && wrap.parentNode) wrap.parentNode.insertBefore(pager, wrap.nextSibling);
    else tbody.parentNode.insertBefore(pager, tbody.nextSibling);
    tbody.__pg.el = pager;
    pager.addEventListener("click", function (e) {
      var b = e.target.closest("[data-pg]");
      if (!b || b.disabled) return;
      var rows = pagedRows(tbody);
      var pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
      if (b.getAttribute("data-pg") === "prev") tbody.__pg.page = Math.max(1, tbody.__pg.page - 1);
      else tbody.__pg.page = Math.min(pages, tbody.__pg.page + 1);
      applyPagination(tbodyId);
    });
    var obs = new MutationObserver(function () {
      tbody.__pg.page = 1;
      applyPagination(tbodyId);
    });
    obs.observe(tbody, { childList: true });
    applyPagination(tbodyId);
  }

  /* ---------------- 上一交易日回测 ---------------- */
  var BACKTEST_LABEL = "上一交易日回测";

  function renderBacktest(container, data) {
    var hits = (data.hits || []).slice();
    var sig = data.signalDate || "--";
    if (!hits.length) {
      container.innerHTML =
        '<div class="bt-head"><b>回测日 ' + esc(sig) + '</b> · 命中 0 只</div>' +
        '<p class="bt-empty">该战法在上一交易日无命中。</p>';
      return;
    }
    var vals = hits
      .map(function (h) { return num(h.retPct); })
      .filter(function (v) { return v != null; });
    var avg = vals.length
      ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length
      : null;
    var up = vals.filter(function (v) { return v > 0; }).length;
    var rows = hits.map(function (h, i) {
      return (
        "<tr><td class=\"col-idx\">" + (i + 1) + "</td><td>" + esc(h.code) + "</td><td>" + esc(h.name) +
        "</td><td class=\"num\">" + fmtPrice(h.close) + "</td><td class=\"num\">" + fmtPrice(h.livePrice) +
        "</td><td class=\"num " + chgClass(h.retPct) + "\">" + fmtPct(h.retPct) + "</td></tr>"
      );
    }).join("");
    container.innerHTML =
      '<div class="bt-head"><b>回测日 ' + esc(sig) + "</b> · 命中 " + hits.length + " 只 · 平均 " +
      fmtPct(avg) + " · 上涨 " + up + "/" + vals.length +
      ' <span class="muted">（上日收盘买入 → 今日现价）</span></div>' +
      '<div class="bt-table-wrap"><table class="table bt-table"><thead><tr>' +
      '<th class="col-idx">#</th><th>代码</th><th>名称</th>' +
      '<th class="num">上日收盘</th><th class="num">今日现价</th><th class="num">今日涨跌</th>' +
      "</tr></thead><tbody>" + rows + "</tbody></table></div>";
  }

  function setupBacktest(n, tbodyId) {
    var tbody = $(tbodyId);
    if (!tbody || tbody.__bt) return;
    tbody.__bt = true;
    var wrap = tbody.closest(".table-wrap") || tbody.closest("table");
    var block = document.createElement("div");
    block.className = "bt-block";
    block.innerHTML =
      '<button type="button" class="bt-toggle">' + BACKTEST_LABEL + "</button>" +
      '<div class="bt-content" hidden></div>';
    if (wrap && wrap.parentNode) wrap.parentNode.insertBefore(block, wrap.nextSibling);
    else tbody.parentNode.insertBefore(block, tbody.nextSibling);
    var btn = block.querySelector(".bt-toggle");
    var content = block.querySelector(".bt-content");
    var loaded = false;
    btn.addEventListener("click", function () {
      if (!content.hidden) {
        content.hidden = true;
        btn.classList.remove("active");
        return;
      }
      content.hidden = false;
      btn.classList.add("active");
      if (loaded) return;
      content.innerHTML = '<p class="bt-loading">回测计算中…（按上一交易日重跑该战法，约 20–40 秒）</p>';
      getSharded("/api/strategy" + n + "?asof=prev", 2)
        .then(function (data) {
          loaded = true;
          renderBacktest(content, data);
        })
        .catch(function (err) {
          content.innerHTML =
            '<p class="bt-empty">回测失败：' + esc(err && err.message ? err.message : "请稍后重试") + "</p>";
        });
    });
  }

  function initStrategyExtras() {
    STRATEGY_TABLES.forEach(function (t) {
      setupBacktest(t.n, t.body);
      setupPagination(t.body);
    });
  }

  function init() {
    renderClock();
    setInterval(renderClock, 1000);
    bindUI();
    initStrategyExtras();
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
