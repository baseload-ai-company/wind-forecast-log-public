/* GB Wind Lab — static dashboard. Reads the append-only log in this repo. No external libraries. */
(function () {
  "use strict";
  var REPO_API = "https://api.github.com/repos/baseload-ai-company/wind-forecast-log-public/contents/forecasts";
  var MODELS = {
    ecmwf_ifs: ["ECMWF IFS", "#4fd1c5"], ukmo_seamless: ["UK Met Office", "#7aa7ff"], icon_seamless: ["DWD ICON", "#f6ad55"],
    meteofrance_seamless: ["Météo-France", "#f687b3"], knmi_seamless: ["KNMI", "#b794f4"], dmi_seamless: ["DMI", "#68d391"],
    gfs_seamless: ["NOAA GFS", "#fbd38d"]
  };
  var BENCH = ["Elexon WINDFOR", "#e6ebf5"];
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
    var series = current.series, bench = current.bench, box = $("chart-box");
    var keys = Object.keys(MODELS).filter(function (k) { return series[k]; });
    if (!keys.length) { box.innerHTML = '<div class="empty">No model data for this day.</div>'; $("legend").innerHTML = ""; return; }
    // legend = toggles
    $("legend").innerHTML = keys.map(function (k) {
      return '<button data-k="' + k + '" class="' + (hidden[k] ? "off" : "") + '"><i style="background:' + MODELS[k][1] + '"></i>' + MODELS[k][0] + "</button>";
    }).join("") + (bench ? '<button data-k="bench" class="' + (hidden.bench ? "off" : "") + '"><i style="background:' + BENCH[1] + '"></i>WINDFOR (MW)</button>' : "");
    Array.prototype.forEach.call($("legend").querySelectorAll("button"), function (b) {
      b.onclick = function () { hidden[b.dataset.k] = !hidden[b.dataset.k]; renderChart(); };
    });
    var vis = keys.filter(function (k) { return !hidden[k]; }), showB = bench && !hidden.bench;
    var W = Math.max(300, box.clientWidth || 1000), narrow = W < 600, H = narrow ? 300 : 420;
    var L = narrow ? 34 : 56, R = showB ? (narrow ? 46 : 72) : 16, T = 26, B = 40, iw = W - L - R, ih = H - T - B;
    var all = []; keys.forEach(function (k) { series[k].forEach(function (v) { if (v !== null) all.push(v); }); });
    var ymax = Math.ceil(Math.max.apply(null, all) / 2) * 2 + 2;
    var bvals = bench ? bench.filter(function (v) { return v !== null; }) : [], bmax = bench ? Math.ceil(Math.max.apply(null, bvals) / 4000) * 4000 : 0;
    function x(h) { return L + iw * h / 23; }
    function y(v) { return T + ih * (1 - v / ymax); }
    function yb(v) { return T + ih * (1 - v / bmax); }
    var s = '<svg class="chart" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Wind speed by weather model and Elexon wind forecast">';
    for (var g = 0; g <= 4; g++) {
      var yy = y(ymax * g / 4);
      s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '" stroke="#24314f"/>';
      s += '<text x="' + (L - 6) + '" y="' + (yy + 4) + '" text-anchor="end">' + (ymax * g / 4).toFixed(0) + "</text>";
      if (showB) s += '<text x="' + (W - R + 6) + '" y="' + (yy + 4) + '">' + (narrow ? Math.round(bmax * g / 4000) + "k" : mw(bmax * g / 4)) + "</text>";
    }
    s += '<text x="' + (L - 6) + '" y="' + (T - 12) + '" text-anchor="end">m/s</text>';
    if (showB) s += '<text x="' + (W - R + 6) + '" y="' + (T - 12) + '">MW</text>';
    var step = narrow ? 6 : 3;
    for (var h = 0; h <= 23; h += step) s += '<text x="' + x(h) + '" y="' + (H - 18) + '" text-anchor="middle">' + ("0" + h).slice(-2) + ":00</text>";
    s += '<text x="' + (L + iw / 2) + '" y="' + (H - 3) + '" text-anchor="middle">delivery day ' + fmtDay(current.delivery) + ', UTC</text>';
    var lo = [], hi = [];
    for (h = 0; h < 24; h++) {
      var v = vis.map(function (k) { return series[k][h]; }).filter(function (z) { return z !== null; });
      lo[h] = v.length > 1 ? Math.min.apply(null, v) : null; hi[h] = v.length > 1 ? Math.max.apply(null, v) : null;
    }
    var band = "", back = "";
    for (h = 0; h < 24; h++) if (hi[h] !== null) band += (band ? "L" : "M") + x(h) + " " + y(hi[h]);
    for (h = 23; h >= 0; h--) if (lo[h] !== null) back += "L" + x(h) + " " + y(lo[h]);
    if (band) s += '<path d="' + band + back + 'Z"' + (animOnce ? ' class="fade"' : "") + ' fill="rgba(122,167,255,.12)"/>';
    function line(arr, fy, color, w, dash) {
      var d = ""; arr.forEach(function (v, i) { if (v !== null) d += (d ? "L" : "M") + x(i).toFixed(1) + " " + fy(v).toFixed(1); });
      var cls = animOnce ? (dash ? ' class="fade"' : ' class="draw" pathLength="1"') : "";
      return d ? '<path d="' + d + '"' + cls + ' fill="none" stroke="' + color + '" stroke-width="' + w + '"' + (dash ? ' stroke-dasharray="6 5"' : "") + "/>" : "";
    }
    vis.forEach(function (k) { s += line(series[k], y, MODELS[k][1], narrow ? 1.6 : 2); });
    if (showB) s += line(bench, yb, BENCH[1], 2.4, true);
    s += '<line id="cursor" x1="0" x2="0" y1="' + T + '" y2="' + (T + ih) + '" stroke="#8d9ab5" stroke-dasharray="3 3" visibility="hidden"/>';
    s += '<rect id="hit" x="' + L + '" y="' + T + '" width="' + iw + '" height="' + ih + '" fill="transparent"/></svg><div class="tip" id="tip" hidden></div>';
    box.innerHTML = s; animOnce = false;
    // tooltip
    var hit = $("hit"), tip = $("tip"), cur = $("cursor");
    function show(ev) {
      var rect = box.getBoundingClientRect(), p = ev.touches ? ev.touches[0] : ev, px = p.clientX - rect.left;
      var hh = Math.max(0, Math.min(23, Math.round((px - L) / iw * 23)));
      cur.setAttribute("x1", x(hh)); cur.setAttribute("x2", x(hh)); cur.setAttribute("visibility", "visible");
      var rows = vis.map(function (k) { return [MODELS[k], series[k][hh]]; }).filter(function (r) { return r[1] !== null; })
        .sort(function (a, b) { return b[1] - a[1]; })
        .map(function (r) { return '<div><i style="background:' + r[0][1] + '"></i>' + r[0][0] + ": " + r[1].toFixed(1) + " m/s</div>"; });
      if (showB && bench[hh] !== null) rows.push('<div><i style="background:' + BENCH[1] + '"></i>WINDFOR: ' + mw(bench[hh]) + " MW</div>");
      tip.innerHTML = "<b>" + ("0" + hh).slice(-2) + ":00 UTC</b>" + rows.join("");
      tip.hidden = false;
      var tx = x(hh) + 12; if (tx + tip.offsetWidth > W) tx = x(hh) - tip.offsetWidth - 12;
      tip.style.left = Math.max(0, tx) + "px"; tip.style.top = T + "px";
    }
    function hide() { tip.hidden = true; cur.setAttribute("visibility", "hidden"); }
    hit.addEventListener("mousemove", show); hit.addEventListener("mouseleave", hide);
    hit.addEventListener("touchstart", show, { passive: true }); hit.addEventListener("touchmove", show, { passive: true });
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
    $("chart-box").innerHTML = '<div class="empty">Loading…</div>';
    Promise.all([
      getText(path(day, ".csv")).then(parseCSV).then(function (r) { return modelSeries(r, delivery); }),
      getJSON(path(day, ".windfor.json")).then(function (j) { return benchSeries(j, delivery); }).catch(function () { return null; })
    ]).then(function (res) { current = { series: res[0], bench: res[1], delivery: delivery }; animOnce = true; renderChart(); renderDayStats(); })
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
  if (typeof module !== "undefined") module.exports = { parseCSV: parseCSV, modelSeries: modelSeries, benchSeries: benchSeries, summarise: summarise, lateMin: lateMin, clean: clean, spreadStats: spreadStats };
})();
