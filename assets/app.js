/* GB Wind Lab — static dashboard. Reads the append-only log in this repo. No external libraries. */
(function () {
  "use strict";
  var REPO_API = "https://api.github.com/repos/baseload-ai-company/wind-forecast-log-public/contents/forecasts";
  var MODELS = {
    ecmwf_ifs: ["ECMWF IFS", "#4fd1c5"], ukmo_seamless: ["UK Met Office", "#7aa7ff"], icon_seamless: ["DWD ICON", "#f6ad55"],
    meteofrance_seamless: ["Météo-France", "#f687b3"], knmi_seamless: ["KNMI", "#b794f4"], dmi_seamless: ["DMI", "#68d391"],
    gfs_seamless: ["NOAA GFS", "#fbd38d"]
  };
  var BENCH = ["Elexon WINDFOR", "#e6ebf5"], ACT = ["Outturn", "#68d391"], OURS = ["Our forecast (trial)", "#ff9f43"];
  var hidden = {}, current = null;

  function $(id) { return document.getElementById(id); }
  function addDays(d, n) { var t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function path(day, ext) { return "forecasts/" + day.slice(0, 4) + "/" + day.slice(5, 7) + "/" + day + ext; }
  function getJSON(u) { return fetch(u, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function getText(u) { return fetch(u, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); }); }
  function ukTime(iso, withDate) {
    var o = { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false };
    if (withDate) { o.day = "numeric"; o.month = "short"; o.year = "numeric"; }
    return new Intl.DateTimeFormat("en-GB", o).format(new Date(iso));
  }
  function fmtDay(d) { return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(d + "T00:00:00Z")); }
  function mw(v) { return Math.round(v).toLocaleString("en-GB"); }

  // ---- data ----
  function loadIndex() {
    return getJSON("forecasts/index.json").catch(function () {
      return getJSON(REPO_API).then(function (years) {
        return Promise.all(years.filter(function (y) { return y.type === "dir"; }).map(function (y) {
          return getJSON(REPO_API + "/" + y.name).then(function (ms) {
            return Promise.all(ms.filter(function (m) { return m.type === "dir"; }).map(function (m) { return getJSON(REPO_API + "/" + y.name + "/" + m.name); }));
          });
        }));
      }).then(function (nested) {
        var days = [];
        nested.forEach(function (a) { a.forEach(function (b) { b.forEach(function (f) {
          var m = /^(\d{4}-\d{2}-\d{2})\.log\.json$/.exec(f.name); if (m) days.push(m[1]);
        }); }); });
        return Promise.all(days.sort().map(function (d) { return getJSON(path(d, ".log.json")).then(function (lg) { return summarise(d, lg); }); }))
          .then(function (ds) { return { days: ds }; });
      });
    });
  }
  function summarise(day, lg) {
    var md = lg.models || {}, ok = 0;
    Object.keys(md).forEach(function (k) { if (md[k].status === "ok" && md[k].rows === 960) ok++; });
    return { day: day, fetched_at_utc: lg.fetched_at_utc, models_ok: ok, models: Object.keys(md).length, benchmark: (lg.benchmark || {}).status || "none", test: !!lg.test };
  }
  function lateMin(e) { return Math.round((new Date(e.fetched_at_utc) - new Date(e.day + "T07:00:00Z")) / 60000); }
  function clean(e) { return !e.test && lateMin(e) <= 0 && e.models_ok === 7 && e.benchmark === "ok"; }

  function parseCSV(text) {
    var lines = text.trim().split(/\r?\n/), head = lines[0].split(","), out = [];
    for (var i = 1; i < lines.length; i++) { var c = lines[i].split(","), o = {}; for (var j = 0; j < head.length; j++) o[head[j]] = c[j]; out.push(o); }
    return out;
  }
  // mean 100 m wind (m/s) over sites, per model per hour of the delivery day (UTC); falls back to 120 m then 80 m
  function modelSeries(rows, delivery) {
    var acc = {};
    rows.forEach(function (r) {
      if (!r.time_utc || r.time_utc.slice(0, 10) !== delivery) return;
      var v = r.wind_speed_100m !== "" ? r.wind_speed_100m : (r.wind_speed_120m !== "" ? r.wind_speed_120m : r.wind_speed_80m);
      v = parseFloat(v); if (!isFinite(v)) return;
      var h = parseInt(r.time_utc.slice(11, 13), 10), m = acc[r.model] || (acc[r.model] = []), c = m[h] || (m[h] = [0, 0]);
      c[0] += v; c[1]++;
    });
    var res = {};
    Object.keys(acc).forEach(function (k) { res[k] = []; for (var h = 0; h < 24; h++) { var c = acc[k][h]; res[k][h] = c ? c[0] / c[1] : null; } });
    return res;
  }
  function benchSeries(js, delivery) {
    var arr = Array.isArray(js) ? js : (js && js.data) || [], s = [];
    for (var h = 0; h < 24; h++) s[h] = null;
    arr.forEach(function (r) {
      var t = r.startTime || ""; if (t.slice(0, 10) !== delivery || t.slice(14, 16) !== "00") return;
      var g = parseFloat(r.generation); if (isFinite(g)) s[parseInt(t.slice(11, 13), 10)] = g;
    });
    return s.some(function (v) { return v !== null; }) ? s : null;
  }
  // hourly mean MW of metered outturn (half-hours :00 and :30) for the UTC delivery day
  function actualSeries(js, delivery) {
    var acc = [], s = [];
    ((js && js.data) || []).forEach(function (r) {
      var t = r.startTime || "", g = parseFloat(r.generation); if (t.slice(0, 10) !== delivery || !isFinite(g)) return;
      var h = parseInt(t.slice(11, 13), 10); (acc[h] = acc[h] || []).push(g);
    });
    for (var h = 0; h < 24; h++) s[h] = acc[h] ? acc[h].reduce(function (a, b) { return a + b; }, 0) / acc[h].length : null;
    return s.some(function (v) { return v !== null; }) ? s : null;
  }
  function spreadStats(series) {
    var keys = Object.keys(series), sp = [];
    for (var h = 0; h < 24; h++) {
      var v = keys.map(function (k) { return series[k][h]; }).filter(function (x) { return x !== null; });
      if (v.length > 1) sp.push([h, Math.max.apply(null, v) - Math.min.apply(null, v)]);
    }
    if (!sp.length) return null;
    var avg = sp.reduce(function (a, b) { return a + b[1]; }, 0) / sp.length, mx = sp.reduce(function (a, b) { return b[1] > a[1] ? b : a; });
    return { avg: avg, maxH: mx[0], max: mx[1] };
  }

  // ---- status + KPIs ----
  function renderStatus(idx) {
    var days = idx.days, tb = $("status-rows");
    if (!days.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">No snapshots yet.</td></tr>'; return; }
    tb.innerHTML = days.slice().reverse().map(function (e) {
      var lm = lateMin(e), timing = e.test ? '<span class="pill mute">test run</span>'
        : lm <= 0 ? '<span class="pill ok">on time · ' + (-lm) + ' min early</span>' : '<span class="pill warn">late · ' + lm + ' min</span>';
      var mod = '<span class="pill ' + (e.models_ok === 7 ? "ok" : "bad") + '">' + e.models_ok + " / 7</span>";
      var bm = '<span class="pill ' + (e.benchmark === "ok" ? "ok" : e.benchmark === "none" ? "mute" : "bad") + '">' + e.benchmark + "</span>";
      return '<tr><td class="num" data-l="Snapshot day">' + e.day + '</td><td class="num" data-l="Delivery day">' + addDays(e.day, 1)
        + '</td><td class="num" data-l="Fetched (UK)">' + ukTime(e.fetched_at_utc) + '</td><td data-l="Timing">' + timing
        + '</td><td data-l="Models">' + mod + '</td><td data-l="Benchmark">' + bm + "</td></tr>";
    }).join("");
    var real = days.filter(function (e) { return !e.test; }), ontime = real.filter(function (e) { return lateMin(e) <= 0; }).length, cl = days.filter(clean).length;
    countUp($("k-days"), String(real.length));
    countUp($("k-ontime"), ontime + " / " + real.length);
    countUp($("k-score"), cl + " / 30");
    countUp($("s-clean"), String(cl));
    $("s-bar").style.width = Math.min(100, cl / 30 * 100) + "%";
    var last = days[days.length - 1];
    $("s-eta").textContent = cl >= 30 ? "Score can be published." : (30 - cl) + " more clean days needed — earliest " + fmtDay(addDays(last.day, 30 - cl + 1)) + " delivery.";
    if (idx.updated || last) $("updated").textContent = "Last update: " + ukTime(idx.updated || last.fetched_at_utc, true) + " UK time";
  }

  // ---- chart ----
  var animOnce = false;
  function countUp(el, text) {
    var m = /^(\D*)(\d[\d,]*\.?\d*)(.*)$/.exec(text), reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!m || reduce) { el.textContent = text; return; }
    var raw = m[2], target = parseFloat(raw.replace(/,/g, "")), dec = (raw.split(".")[1] || "").length, comma = raw.indexOf(",") > -1, t0 = null;
    function fmt(v) { var s = v.toFixed(dec); return comma ? Number(s).toLocaleString("en-GB", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : s; }
    function tick(t) { if (!t0) t0 = t; var p = Math.min(1, (t - t0) / 1100), e = 1 - Math.pow(1 - p, 3);
      el.textContent = m[1] + fmt(target * e) + m[3]; if (p < 1) requestAnimationFrame(tick); }
    requestAnimationFrame(tick);
  }
  function renderChart() {
    var series = current.series, bench = current.bench, box = $("chart-box"), bbox = $("bench-box");
    var keys = Object.keys(MODELS).filter(function (k) { return series[k]; });
    if (!keys.length) { box.innerHTML = '<div class="empty">No model data for this day.</div>'; $("legend").innerHTML = ""; }
    else {
      $("legend").innerHTML = keys.map(function (k) {
        return '<button data-k="' + k + '" class="' + (hidden[k] ? "off" : "") + '"><i style="background:' + MODELS[k][1] + '"></i>' + MODELS[k][0] + "</button>";
      }).join("");
      Array.prototype.forEach.call($("legend").querySelectorAll("button"), function (b) {
        b.onclick = function () { hidden[b.dataset.k] = !hidden[b.dataset.k]; renderChart(); };
      });
    }
    var vis = keys.filter(function (k) { return !hidden[k]; });
    var charts = [];
    function frame(el, H, unit, max, ticks, fmt) {
      var W = Math.max(300, el.clientWidth || 1000), narrow = W < 600, L = narrow ? 40 : 60, R = 16, T = 22, B = 36, iw = W - L - R, ih = H - T - B;
      var o = { el: el, W: W, H: H, L: L, T: T, iw: iw, ih: ih, narrow: narrow,
        x: function (h) { return L + iw * h / 23; }, y: function (v) { return T + ih * (1 - v / max); } };
      var s = '<svg class="chart" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '">';
      for (var g = 0; g <= ticks; g++) {
        var yy = o.y(max * g / ticks);
        s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '" stroke="#24314f"/>';
        s += '<text x="' + (L - 6) + '" y="' + (yy + 4) + '" text-anchor="end">' + fmt(max * g / ticks) + "</text>";
      }
      s += '<text x="' + (L - 6) + '" y="' + (T - 9) + '" text-anchor="end">' + unit + "</text>";
      var step = narrow ? 6 : 3;
      for (var h = 0; h <= 23; h += step) s += '<text x="' + o.x(h) + '" y="' + (H - 16) + '" text-anchor="middle">' + ("0" + h).slice(-2) + ":00</text>";
      s += '<text x="' + (L + iw / 2) + '" y="' + (H - 2) + '" text-anchor="middle">' + fmtDay(current.delivery) + ", UTC</text>";
      o.svg = s; return o;
    }
    function path(o, arr, color, w, cls) {
      var d = ""; arr.forEach(function (v, i) { if (v !== null) d += (d ? "L" : "M") + o.x(i).toFixed(1) + " " + o.y(v).toFixed(1); });
      return d ? '<path d="' + d + '"' + (animOnce ? cls : "") + ' fill="none" stroke="' + color + '" stroke-width="' + w + '"/>' : "";
    }
    function finish(o) {
      o.svg += '<line class="cur" x1="0" x2="0" y1="' + o.T + '" y2="' + (o.T + o.ih) + '" stroke="#8d9ab5" stroke-dasharray="3 3" visibility="hidden"/>';
      o.svg += '<rect class="hit" x="' + o.L + '" y="' + o.T + '" width="' + o.iw + '" height="' + o.ih + '" fill="transparent"/></svg><div class="tip" hidden></div>';
      o.el.innerHTML = o.svg; o.cur = o.el.querySelector(".cur"); o.tip = o.el.querySelector(".tip"); o.hit = o.el.querySelector(".hit"); charts.push(o);
    }
    // weather models (m/s)
    if (keys.length) {
      var all = []; keys.forEach(function (k) { series[k].forEach(function (v) { if (v !== null) all.push(v); }); });
      var ymax = Math.ceil(Math.max.apply(null, all) / 2) * 2 + 2, Wm = box.clientWidth || 1000;
      var m = frame(box, Wm < 600 ? 260 : 340, "m/s", ymax, 4, function (v) { return v.toFixed(0); });
      var lo = [], hi = [], h;
      for (h = 0; h < 24; h++) {
        var v = vis.map(function (k) { return series[k][h]; }).filter(function (z) { return z !== null; });
        lo[h] = v.length > 1 ? Math.min.apply(null, v) : null; hi[h] = v.length > 1 ? Math.max.apply(null, v) : null;
      }
      var band = "", back = "";
      for (h = 0; h < 24; h++) if (hi[h] !== null) band += (band ? "L" : "M") + m.x(h) + " " + m.y(hi[h]);
      for (h = 23; h >= 0; h--) if (lo[h] !== null) back += "L" + m.x(h) + " " + m.y(lo[h]);
      if (band) m.svg += '<path d="' + band + back + 'Z"' + (animOnce ? ' class="fade"' : "") + ' fill="rgba(122,167,255,.14)"/>';
      vis.forEach(function (k) { m.svg += path(m, series[k], MODELS[k][1], m.narrow ? 1.6 : 2, ' class="draw" pathLength="1"'); });
      m.rows = function (hh) {
        return vis.map(function (k) { return [MODELS[k], series[k][hh]]; }).filter(function (r) { return r[1] !== null; })
          .sort(function (a, b) { return b[1] - a[1]; })
          .map(function (r) { return '<div><i style="background:' + r[0][1] + '"></i>' + r[0][0] + ": " + r[1].toFixed(1) + " m/s</div>"; });
      };
      finish(m);
    }
    // GB wind generation (MW): WINDFOR forecast vs metered outturn
    var act = current.actual, ours = current.ours;
    bbox.previousElementSibling.innerHTML = "GB wind generation (MW) · " + (ours ? '<span class="k" style="border-top-color:' + OURS[1] + '"></span>' + OURS[0] + " " : "") + '<span class="k act"></span>Outturn <span class="k fc"></span>Elexon WINDFOR';
    if (bench || act || ours) {
      var gv = (bench || []).concat(act || [], ours || []).filter(function (z) { return z !== null; }), bmax = Math.ceil(Math.max.apply(null, gv) / 4000) * 4000;
      var Wb = bbox.clientWidth || 1000, b = frame(bbox, Wb < 600 ? 220 : 260, "MW", bmax, 4, function (v) { return Wb < 600 ? Math.round(v / 1000) + "k" : mw(v); });
      var base = act || bench || ours, area = "";
      base.forEach(function (v, i) { if (v !== null) area += (area ? "L" : "M") + b.x(i).toFixed(1) + " " + b.y(v).toFixed(1); });
      if (area) {
        var first = base.findIndex(function (v) { return v !== null; }), last = 23 - base.slice().reverse().findIndex(function (v) { return v !== null; });
        var col = act ? ACT[1] : BENCH[1];
        b.svg += '<defs><linearGradient id="wf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + col + '" stop-opacity=".22"/><stop offset="1" stop-color="' + col + '" stop-opacity="0"/></linearGradient></defs>';
        b.svg += '<path d="' + area + "L" + b.x(last) + " " + b.y(0) + "L" + b.x(first) + " " + b.y(0) + 'Z"' + (animOnce ? ' class="fade"' : "") + ' fill="url(#wf)"/>';
      }
      if (act) b.svg += path(b, act, ACT[1], 2.6, ' class="draw" pathLength="1"');
      if (bench) b.svg += path(b, bench, BENCH[1], 2, ' class="fade"').replace("/>", ' stroke-dasharray="6 5"/>');
      if (ours) b.svg += path(b, ours, OURS[1], 2.6, ' class="draw" pathLength="1"');
      if (!act) b.svg += '<text class="pending" x="' + (b.L + b.iw - 8) + '" y="' + (b.T + b.ih - 12) + '" text-anchor="end">Outturn pending · published after delivery</text>';
      b.rows = function (hh) {
        var r = [];
        if (ours && ours[hh] !== null) r.push('<div><i style="background:' + OURS[1] + '"></i>' + OURS[0] + ": " + mw(ours[hh]) + " MW</div>");
        if (act && act[hh] !== null) r.push('<div><i style="background:' + ACT[1] + '"></i>Outturn: ' + mw(act[hh]) + " MW</div>");
        if (bench && bench[hh] !== null) r.push('<div><i style="background:' + BENCH[1] + '"></i>WINDFOR: ' + mw(bench[hh]) + " MW</div>");
        if (act && bench && act[hh] !== null && bench[hh] !== null) r.push("<div>WINDFOR error: " + (bench[hh] - act[hh] > 0 ? "+" : "") + mw(bench[hh] - act[hh]) + " MW</div>");
        return r;
      };
      finish(b);
    } else bbox.innerHTML = '<div class="empty">No GB wind generation data for this day yet.</div>';
    animOnce = false;
    // shared hover: same hour highlighted in both charts
    function show(src, ev) {
      var rect = src.el.getBoundingClientRect(), p = ev.touches ? ev.touches[0] : ev;
      var hh = Math.max(0, Math.min(23, Math.round((p.clientX - rect.left - src.L) / src.iw * 23)));
      charts.forEach(function (c) {
        c.cur.setAttribute("x1", c.x(hh)); c.cur.setAttribute("x2", c.x(hh)); c.cur.setAttribute("visibility", "visible");
        c.tip.innerHTML = "<b>" + ("0" + hh).slice(-2) + ":00 UTC</b>" + c.rows(hh).join(""); c.tip.hidden = false;
        var tx = c.x(hh) + 12; if (tx + c.tip.offsetWidth > c.W) tx = c.x(hh) - c.tip.offsetWidth - 12;
        c.tip.style.left = Math.max(0, tx) + "px"; c.tip.style.top = c.T + "px";
      });
    }
    function hide() { charts.forEach(function (c) { c.tip.hidden = true; c.cur.setAttribute("visibility", "hidden"); }); }
    charts.forEach(function (c) {
      c.hit.addEventListener("mousemove", function (ev) { show(c, ev); }); c.hit.addEventListener("mouseleave", hide);
      c.hit.addEventListener("touchstart", function (ev) { show(c, ev); }, { passive: true }); c.hit.addEventListener("touchmove", function (ev) { show(c, ev); }, { passive: true });
    });
    var st = spreadStats(series);
    $("spread-note").textContent = st ? "average model spread: " + st.avg.toFixed(1) + " m/s" : "";
  }

  function renderDayStats() {
    var st = spreadStats(current.series), b = current.bench, lbl = "delivery " + fmtDay(current.delivery);
    $("s-day").textContent = lbl; $("s-day2").textContent = lbl;
    if (b) {
      var v = b.filter(function (z) { return z !== null; }), mean = v.reduce(function (a, c) { return a + c; }, 0) / v.length;
      countUp($("s-wmean"), mw(mean));
      $("s-wrange").textContent = "range " + mw(Math.min.apply(null, v)) + "–" + mw(Math.max.apply(null, v)) + " MW over " + v.length + " hours";
    } else { $("s-wmean").textContent = "n/a"; $("s-wrange").textContent = "WINDFOR was not captured in this snapshot."; }
    if (st) {
      countUp($("s-spread"), st.avg.toFixed(1));
      $("s-spreadmax").textContent = "widest at " + ("0" + st.maxH).slice(-2) + ":00 UTC: " + st.max.toFixed(1) + " m/s between models";
    }
  }

  function showDay(day) {
    var delivery = addDays(day, 1);
    $("chart-box").innerHTML = '<div class="empty">Loading…</div>'; $("bench-box").innerHTML = "";
    Promise.all([
      getText(path(day, ".csv")).then(parseCSV).then(function (r) { return modelSeries(r, delivery); }),
      getJSON(path(day, ".windfor.json")).then(function (j) { return benchSeries(j, delivery); }).catch(function () { return null; }),
      getJSON("forecasts/actuals_b1630/" + delivery.slice(0, 4) + "/" + delivery.slice(5, 7) + "/" + delivery + ".json").then(function (j) { return actualSeries(j, delivery); }).catch(function () { return null; }),
      getJSON("forecasts/model/" + delivery.slice(0, 4) + "/" + delivery.slice(5, 7) + "/" + delivery + ".json").then(function (j) { return j.delivery === delivery && j.forecast_mw.length === 24 ? j.forecast_mw : null; }).catch(function () { return null; })
    ]).then(function (res) { current = { series: res[0], bench: res[1], actual: res[2], ours: res[3], delivery: delivery }; animOnce = true; renderChart(); renderDayStats(); })
      .catch(function () { $("chart-box").innerHTML = '<div class="empty">Could not load this snapshot.</div>'; });
  }

  if (typeof document !== "undefined") {
    var burger = $("burger"), nav = $("nav");
    burger.onclick = function () { var o = nav.classList.toggle("open"); burger.setAttribute("aria-expanded", o); };
    Array.prototype.forEach.call(nav.querySelectorAll("a"), function (a) { a.onclick = function () { nav.classList.remove("open"); }; });
    // scroll reveal + scrollspy
    var rvEls = document.querySelectorAll("section .num, section h2, section .sub, section .card, section .rule, section .gloss > div, section .stage, section .ctaband");
    if ("IntersectionObserver" in window) {
      Array.prototype.forEach.call(rvEls, function (el) {
        var sib = Array.prototype.indexOf.call(el.parentNode.children, el);
        el.classList.add("rv"); el.style.transitionDelay = Math.min(sib, 7) * 60 + "ms";
      });
      var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }); }, { rootMargin: "0px 0px -8% 0px" });
      Array.prototype.forEach.call(rvEls, function (el) { io.observe(el); });
      var links = {}; Array.prototype.forEach.call(nav.querySelectorAll("a"), function (a) { links[a.getAttribute("href").slice(1)] = a; });
      var spy = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) {
        Object.keys(links).forEach(function (k) { links[k].classList.toggle("active", k === e.target.id); }); } }); }, { rootMargin: "-40% 0px -55% 0px" });
      Array.prototype.forEach.call(document.querySelectorAll("section[id]"), function (s) { spy.observe(s); });
    }
    // cursor spotlight
    document.addEventListener("pointermove", function (ev) {
      var el = ev.target.closest && ev.target.closest(".card,.rule,.gloss > div"); if (!el) return;
      var r = el.getBoundingClientRect(); el.style.setProperty("--mx", (ev.clientX - r.left) + "px"); el.style.setProperty("--my", (ev.clientY - r.top) + "px");
    });
    var rt; window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { if (current) renderChart(); }, 150); });
    loadIndex().then(function (idx) {
      idx.days = (idx.days || []).sort(function (a, b) { return a.day < b.day ? -1 : 1; });
      renderStatus(idx);
      var real = idx.days.filter(function (e) { return !e.test; }), sel = $("day");
      sel.innerHTML = real.slice().reverse().map(function (e) { return '<option value="' + e.day + '">Delivery ' + fmtDay(addDays(e.day, 1)) + " (snapshot " + fmtDay(e.day) + ")</option>"; }).join("");
      sel.onchange = function () { showDay(sel.value); };
      if (real.length) showDay(real[real.length - 1].day); else $("chart-box").innerHTML = '<div class="empty">No snapshots yet.</div>';
    }).catch(function () { $("status-rows").innerHTML = '<tr><td colspan="6" class="empty">Log not reachable right now.</td></tr>'; });
  }
  if (typeof module !== "undefined") module.exports = { parseCSV: parseCSV, modelSeries: modelSeries, benchSeries: benchSeries, actualSeries: actualSeries, summarise: summarise, lateMin: lateMin, clean: clean, spreadStats: spreadStats };
})();
