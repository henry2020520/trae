/* Nova 运营数据看板 — 演示数据与图表渲染（无外部依赖） */
(function () {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------- 数据 ---------------- */
  var ranges = {
    "12m": {
      labels: ["1月","2月","3月","4月","5月","6月","7月","8月","9月","10月","11月","12月"],
      current: [128, 142, 136, 158, 171, 168, 186, 199, 192, 214, 231, 248],
      previous: [110, 118, 124, 131, 128, 140, 149, 152, 161, 158, 170, 178],
      unit: "万元"
    },
    "30d": {
      labels: ["1日","4日","7日","10日","13日","16日","19日","22日","25日","28日","31日"],
      current: [18, 22, 19, 26, 24, 31, 28, 35, 33, 39, 41],
      previous: [15, 19, 18, 21, 22, 24, 25, 26, 28, 30, 31],
      unit: "万元"
    },
    "7d": {
      labels: ["周一","周二","周三","周四","周五","周六","周日"],
      current: [32, 38, 35, 44, 52, 61, 58],
      previous: [28, 31, 33, 36, 42, 48, 45],
      unit: "万元"
    }
  };

  var channels = [
    { name: "自然搜索", value: 82 },
    { name: "社交媒体", value: 68 },
    { name: "付费广告", value: 54 },
    { name: "邮件营销", value: 37 },
    { name: "合作推荐", value: 24 }
  ];

  var sources = [
    { name: "直接访问", value: 34, color: "#6d8bff" },
    { name: "搜索引擎", value: 27, color: "#35e6c5" },
    { name: "社交媒体", value: 21, color: "#b07bff" },
    { name: "外部链接", value: 11, color: "#ffc46b" },
    { name: "其他", value: 7, color: "#ff6b8a" }
  ];

  var orders = [
    { id: "NV-20418", name: "林晓彤", channel: "自然搜索", amount: 2399, status: "paid", time: "2 分钟前" },
    { id: "NV-20417", name: "陈子昂", channel: "社交媒体", amount: 899, status: "paid", time: "11 分钟前" },
    { id: "NV-20416", name: "王一诺", channel: "付费广告", amount: 4599, status: "pending", time: "26 分钟前" },
    { id: "NV-20415", name: "赵慕青", channel: "邮件营销", amount: 1299, status: "paid", time: "48 分钟前" },
    { id: "NV-20414", name: "孙博文", channel: "合作推荐", amount: 3299, status: "refund", time: "1 小时前" },
    { id: "NV-20413", name: "周雨桐", channel: "自然搜索", amount: 679, status: "paid", time: "1 小时前" }
  ];

  var feed = [
    { icon: "🎯", title: "「双十二」预热活动触达 12.8 万用户", time: "刚刚" },
    { icon: "💳", title: "新增 214 笔订单，转化率回升至 3.9%", time: "8 分钟前" },
    { icon: "📦", title: "华东仓补货完成，库存周转提升 6%", time: "32 分钟前" },
    { icon: "👥", title: "会员新增 1,286 人，复购率 41%", time: "1 小时前" },
    { icon: "🔔", title: "支付通道成功率 99.7%，暂无异常", time: "2 小时前" }
  ];

  var kpiSparks = [
    [10, 14, 12, 18, 16, 22, 21, 26, 25, 30, 34, 38],
    [22, 20, 24, 23, 27, 26, 30, 29, 33, 35, 34, 38],
    [30, 28, 31, 29, 34, 33, 36, 35, 38, 37, 40, 42],
    [26, 30, 28, 33, 31, 29, 32, 30, 28, 27, 25, 24]
  ];

  /* ---------------- 工具 ---------------- */
  function el(tag, attrs, parent) {
    var node = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function fmt(n, decimals) {
    var d = decimals == null ? 0 : decimals;
    return n.toLocaleString("zh-CN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  /* 平滑曲线（Catmull-Rom -> Bezier） */
  function smoothPath(points) {
    if (points.length < 2) return "";
    var d = "M" + points[0][0] + "," + points[0][1];
    for (var i = 0; i < points.length - 1; i++) {
      var p0 = points[i - 1] || points[i];
      var p1 = points[i];
      var p2 = points[i + 1];
      var p3 = points[i + 2] || p2;
      var c1x = p1[0] + (p2[0] - p0[0]) / 6;
      var c1y = p1[1] + (p2[1] - p0[1]) / 6;
      var c2x = p2[0] - (p3[0] - p1[0]) / 6;
      var c2y = p2[1] - (p3[1] - p1[1]) / 6;
      d += " C" + c1x + "," + c1y + " " + c2x + "," + c2y + " " + p2[0] + "," + p2[1];
    }
    return d;
  }

  /* ---------------- 折线图 ---------------- */
  var lineSvg = document.querySelector("#lineChart .line-svg");
  var lineTip = document.getElementById("lineTip");
  var W = 720, H = 300;
  var pad = { top: 14, right: 12, bottom: 30, left: 40 };

  function drawLineChart(key) {
    var data = ranges[key];
    var all = data.current.concat(data.previous);
    var max = Math.ceil(Math.max.apply(null, all) / 40) * 40;
    var min = 0;
    var plotW = W - pad.left - pad.right;
    var plotH = H - pad.top - pad.bottom;

    while (lineSvg.firstChild) lineSvg.removeChild(lineSvg.firstChild);

    var defs = el("defs", {}, lineSvg);
    var grad = el("linearGradient", { id: "lineFill", x1: "0", y1: "0", x2: "0", y2: "1" }, defs);
    el("stop", { offset: "0%", "stop-color": "#6d8bff", "stop-opacity": "0.42" }, grad);
    el("stop", { offset: "100%", "stop-color": "#6d8bff", "stop-opacity": "0" }, grad);

    /* 网格与 Y 轴 */
    var ticks = 4;
    for (var t = 0; t <= ticks; t++) {
      var y = pad.top + (plotH / ticks) * t;
      el("line", { x1: pad.left, y1: y, x2: W - pad.right, y2: y, "class": "grid-line" }, lineSvg);
      var val = max - (max / ticks) * t;
      var lbl = el("text", { x: pad.left - 10, y: y + 4, "text-anchor": "end", "class": "axis-label" }, lineSvg);
      lbl.textContent = Math.round(val);
    }

    function pointAt(value, index, arr) {
      var x = pad.left + (plotW / (arr.length - 1)) * index;
      var y = pad.top + plotH * (1 - (value - min) / (max - min));
      return [x, y];
    }

    var curPts = data.current.map(function (v, i) { return pointAt(v, i, data.current); });
    var prevPts = data.previous.map(function (v, i) { return pointAt(v, i, data.previous); });

    el("path", { d: smoothPath(prevPts), "class": "prev-path" }, lineSvg);

    var lineD = smoothPath(curPts);
    el("path", {
      d: lineD + " L" + curPts[curPts.length - 1][0] + "," + (pad.top + plotH) +
         " L" + curPts[0][0] + "," + (pad.top + plotH) + " Z",
      "class": "area-path"
    }, lineSvg);

    var line = el("path", { d: lineD, "class": "line-path" }, lineSvg);

    if (!reduceMotion) {
      var len = line.getTotalLength ? line.getTotalLength() : 1200;
      line.style.strokeDasharray = len;
      line.style.strokeDashoffset = len;
      line.style.transition = "stroke-dashoffset 1.1s ease";
      requestAnimationFrame(function () { line.style.strokeDashoffset = 0; });
    }

    var hover = el("line", { x1: 0, y1: pad.top, x2: 0, y2: pad.top + plotH, "class": "hover-line" }, lineSvg);

    var dots = [];
    curPts.forEach(function (p, i) {
      var dot = el("circle", { cx: p[0], cy: p[1], r: 4, "class": "dot-point" }, lineSvg);
      dots.push(dot);

      /* X 轴标签 */
      var xl = el("text", {
        x: p[0], y: H - 8,
        "text-anchor": i === 0 ? "start" : (i === curPts.length - 1 ? "end" : "middle"),
        "class": "axis-label"
      }, lineSvg);
      xl.textContent = data.labels[i];

      dot.addEventListener("mouseenter", function () { showTip(i, p); });
      dot.addEventListener("mouseleave", hideTip);
    });

    function showTip(i, p) {
      var pct = (p[0] / W) * 100;
      lineTip.style.left = pct + "%";
      lineTip.style.top = (p[1] / H * 100) + "%";
      lineTip.innerHTML = data.labels[i] + '<br><strong>¥' + fmt(data.current[i]) + ' 万</strong>' +
        '<span class="t-dim"> · 去年 ¥' + fmt(data.previous[i]) + ' 万</span>';
      lineTip.style.opacity = 1;
      hover.style.opacity = 1;
      hover.setAttribute("x1", p[0]);
      hover.setAttribute("x2", p[0]);
      dots.forEach(function (d, di) { d.setAttribute("r", di === i ? 6 : 4); });
    }

    function hideTip() {
      lineTip.style.opacity = 0;
      hover.style.opacity = 0;
      dots.forEach(function (d) { d.setAttribute("r", 4); });
    }
  }

  /* ---------------- 环形图 ---------------- */
  function drawDonut() {
    var svg = document.querySelector(".donut");
    var legend = document.getElementById("donutLegend");
    var total = sources.reduce(function (s, x) { return s + x.value; }, 0);
    var r = 58, cx = 80, cy = 80, C = 2 * Math.PI * r;
    var offset = 0;

    sources.forEach(function (s) {
      var frac = s.value / total;
      var seg = el("circle", {
        cx: cx, cy: cy, r: r, "class": "seg",
        stroke: s.color,
        "stroke-dasharray": (frac * C - 2) + " " + C,
        "stroke-dashoffset": -offset,
        "stroke-linecap": "round"
      }, svg);
      offset += frac * C;
      seg.addEventListener("mouseenter", function () { this.style.opacity = 0.75; });
      seg.addEventListener("mouseleave", function () { this.style.opacity = 1; });
    });

    var totalText = el("text", {
      x: cy, y: cy - 2, "text-anchor": "middle", "class": "donut-center",
      fill: "#eaf0ff", "font-size": "22", "font-weight": "700",
      transform: "rotate(90 " + cx + " " + cy + ")"
    }, svg);
    totalText.textContent = "100%";

    sources.forEach(function (s) {
      var li = document.createElement("li");
      li.innerHTML = '<span class="dot" style="background:' + s.color + '"></span>' +
        '<span>' + s.name + '</span><span class="val">' + s.value + '%</span>';
      legend.appendChild(li);
    });
  }

  /* ---------------- 条形图 ---------------- */
  function drawBars() {
    var wrap = document.getElementById("barChart");
    var max = Math.max.apply(null, channels.map(function (c) { return c.value; }));
    channels.forEach(function (c) {
      var row = document.createElement("div");
      row.className = "bar-row";
      row.innerHTML = '<span class="bar-name">' + c.name + '</span>' +
        '<div class="bar-track"><div class="bar-fill"></div></div>' +
        '<span class="bar-val">¥' + c.value + ' 万</span>';
      wrap.appendChild(row);
    });
    var fills = wrap.querySelectorAll(".bar-fill");
    requestAnimationFrame(function () {
      channels.forEach(function (c, i) {
        fills[i].style.width = (c.value / max * 100) + "%";
        fills[i].style.transitionDelay = (i * 70) + "ms";
      });
    });
  }

  /* ---------------- 迷你趋势线 ---------------- */
  function drawSparks() {
    document.querySelectorAll(".spark").forEach(function (svg, idx) {
      var data = kpiSparks[idx] || kpiSparks[0];
      var w = 100, h = 32, max = Math.max.apply(null, data), min = Math.min.apply(null, data);
      var pts = data.map(function (v, i) {
        var x = (w / (data.length - 1)) * i;
        var y = h - 3 - ((v - min) / (max - min || 1)) * (h - 8);
        return [x, y];
      });
      var color = idx === 3 ? "#ff6b8a" : "#35e6c5";
      var line = el("path", { d: smoothPath(pts), "class": "line" }, svg);
      line.setAttribute("stroke", color);
      var area = el("path", {
        d: smoothPath(pts) + " L" + w + "," + h + " L0," + h + " Z",
        "class": "area"
      }, svg);
      area.setAttribute("fill", color);
      svg.insertBefore(area, line);
    });
  }

  /* ---------------- 数字滚动 ---------------- */
  function animateCount() {
    document.querySelectorAll("[data-count]").forEach(function (node) {
      var target = parseFloat(node.getAttribute("data-count"));
      var prefix = node.getAttribute("data-prefix") || "";
      var suffix = node.getAttribute("data-suffix") || "";
      var dec = parseInt(node.getAttribute("data-decimals") || "0", 10);
      if (reduceMotion) {
        node.textContent = prefix + fmt(target, dec) + suffix;
        return;
      }
      var start = null, dur = 1200;
      function step(ts) {
        if (!start) start = ts;
        var p = Math.min((ts - start) / dur, 1);
        var eased = 1 - Math.pow(1 - p, 3);
        node.textContent = prefix + fmt(target * eased, dec) + suffix;
        if (p < 1) requestAnimationFrame(step);
        else node.textContent = prefix + fmt(target, dec) + suffix;
      }
      requestAnimationFrame(step);
    });
  }

  /* ---------------- 表格与动态 ---------------- */
  function renderOrders() {
    var body = document.getElementById("ordersBody");
    var statusMap = { paid: ["已支付", "paid"], pending: ["待支付", "pending"], refund: ["已退款", "refund"] };
    orders.forEach(function (o) {
      var st = statusMap[o.status];
      var tr = document.createElement("tr");
      tr.innerHTML =
        '<td>' + o.id + '</td>' +
        '<td><span class="customer"><span class="mono">' + o.name.slice(0, 1) + '</span>' + o.name + '</span></td>' +
        '<td>' + o.channel + '</td>' +
        '<td class="amount">¥' + fmt(o.amount) + '</td>' +
        '<td><span class="status ' + st[1] + '">' + st[0] + '</span></td>' +
        '<td class="muted">' + o.time + '</td>';
      body.appendChild(tr);
    });
  }

  function renderFeed() {
    var list = document.getElementById("feed");
    feed.forEach(function (f) {
      var li = document.createElement("li");
      li.innerHTML = '<span class="feed-icon">' + f.icon + '</span>' +
        '<div class="feed-body"><div class="feed-title">' + f.title + '</div>' +
        '<div class="feed-time">' + f.time + '</div></div>';
      list.appendChild(li);
    });
  }

  /* ---------------- 交互 ---------------- */
  function initDate() {
    var now = new Date();
    var week = ["周日","周一","周二","周三","周四","周五","周六"][now.getDay()];
    var p = document.getElementById("today");
    p.textContent = now.getFullYear() + " 年 " + (now.getMonth() + 1) + " 月 " + now.getDate() + " 日 · " + week + " · 实时数据";
  }

  function initRange() {
    var sw = document.getElementById("rangeSwitch");
    sw.addEventListener("click", function (e) {
      var btn = e.target.closest("button");
      if (!btn) return;
      sw.querySelectorAll("button").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      drawLineChart(btn.getAttribute("data-range"));
    });
  }

  function initSidebar() {
    var sidebar = document.getElementById("sidebar");
    var scrim = document.getElementById("scrim");
    document.getElementById("menuBtn").addEventListener("click", function () {
      sidebar.classList.add("open");
      scrim.classList.add("show");
    });
    function close() {
      sidebar.classList.remove("open");
      scrim.classList.remove("show");
    }
    scrim.addEventListener("click", close);
    sidebar.querySelectorAll(".nav-item").forEach(function (a) {
      a.addEventListener("click", function () { close(); });
    });
  }

  /* ---------------- 启动 ---------------- */
  initDate();
  drawLineChart("12m");
  drawDonut();
  drawBars();
  drawSparks();
  animateCount();
  renderOrders();
  renderFeed();
  initRange();
  initSidebar();
})();
