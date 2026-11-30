/* GB Wind Lab — static dashboard. Reads the append-only log in this repo. No external libraries. */
(function () {
  "use strict";
  var REPO_API = "https://api.github.com/repos/baseload-ai-company/wind-forecast-log-public/contents/forecasts";
  var MODELS = {
    ecmwf_ifs: ["ECMWF IFS", "#4fd1c5"], ukmo_seamless: ["UK Met Office", "#7aa7ff"], icon_seamless: ["DWD ICON", "#f6ad55"],
    meteofrance_seamless: ["Météo-France", "#f687b3"], knmi_seamless: ["KNMI", "#b794f4"], dmi_seamless: ["DMI", "#68d391"],
    gfs_seamless: ["NOAA GFS", "#fbd38d"]
  };
  var BENCH_COLOR = "#e6ebf5";

  function $(id) { return document.getElementById(id); }
  function addDays(d, n) { var t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function path(day, ext) { return "forecasts/" + day.slice(0, 4) + "/" + day.slice(5, 7) + "/" + day + ext; }
  function getJSON(u) { return fetch(u, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function getText(u) { return fetch(u, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); }); }
  function fmtIst(iso) { var t = new Date(iso); return new Date(t.getTime() + 3 * 3600e3).toISOString().slice(11, 16); }

  // ---- data ----
  function loadIndex() {
    return getJSON("forecasts/index.json").then(function (x) { return x.days || []; }).catch(function () {
      // Fallback: list folders via GitHub API, then read each log.
      return getJSON(REPO_API).then(function (years) {
        return Promise.all(years.filter(function (y) { return y.type === "dir"; }).map(function (y) {
          return getJSON(REPO_API + "/" + y.name).then(function (ms) {
            return Promise.all(ms.filter(function (m) { return m.type === "dir"; }).map(function (m) {
              return getJSON(REPO_API + "/" + y.name + "/" + m.name);
            }));
          });
        }));
      }).then(function (nested) {
        var days = [];
        nested.forEach(function (a) { a.forEach(function (b) { b.forEach(function (f) {
          var m = /^(\d{4}-\d{2}-\d{2})\.log\.json$/.exec(f.name); if (m) days.push(m[1]);
        }); }); });
        return Promise.all(days.sort().map(function (d) {
          return getJSON(path(d, ".log.json")).then(function (lg) { return summarise(d, lg); });
        }));
      });
    });
  }
  function summarise(day, lg) {
    var md = lg.models || {}, ok = 0;
    Object.keys(md).forEach(function (k) { if (md[k].status === "ok" && md[k].rows === 960) ok++; });
    return { day: day, fetched_at_utc: lg.fetched_at_utc, models_ok: ok, models: Object.keys(md).length,
      benchmark: (lg.benchmark || {}).status || "none" };
  }
  function lateMin(e) { return Math.round((new Date(e.fetched_at_utc) - new Date(e.day + "T07:00:00Z")) / 60000); }
  function clean(e) { return lateMin(e) <= 0 && e.models_ok === 7 && e.benchmark === "ok"; }

  function parseCSV(text) {
    var lines = text.trim().split(/\r?\n/), head = lines[0].split(","), out = [];
    for (var i = 1; i < lines.length; i++) {
      var c = lines[i].split(","), o = {};
      for (var j = 0; j < head.length; j++) o[head[j]] = c[j];
      out.push(o);
    }
    return out;
  }
  // mean 100 m wind (m/s) over points, per model per hour of the delivery day (UTC); falls back to 120 m then 80 m
  function modelSeries(rows, delivery) {
    var acc = {};
    rows.forEach(function (r) {
      if (!r.time_utc || r.time_utc.slice(0, 10) !== delivery) return;
      var v = r.wind_speed_100m !== "" ? r.wind_speed_100m : (r.wind_speed_120m !== "" ? r.wind_speed_120m : r.wind_speed_80m);
      v = parseFloat(v); if (!isFinite(v)) return;
      var h = parseInt(r.time_utc.slice(11, 13), 10);
      var m = acc[r.model] || (acc[r.model] = []);
      var cell = m[h] || (m[h] = [0, 0]); cell[0] += v; cell[1]++;
    });
    var res = {};
    Object.keys(acc).forEach(function (k) {
      res[k] = []; for (var h = 0; h < 24; h++) { var c = acc[k][h]; res[k][h] = c ? c[0] / c[1] : null; }
    });
    return res;
  }
  function benchSeries(js, delivery) {
    var arr = Array.isArray(js) ? js : (js && js.data) || [], s = [];
    for (var h = 0; h < 24; h++) s[h] = null;
    arr.forEach(function (r) {
      var t = r.startTime || ""; if (t.slice(0, 10) !== delivery) return;
      var h = parseInt(t.slice(11, 13), 10), g = parseFloat(r.generation);
      if (isFinite(g) && t.slice(14, 16) === "00") s[h] = g;
    });
    return s.some(function (v) { return v !== null; }) ? s : null;
  }

  // ---- render ----
  function renderStatus(days) {
    var tb = $("status-rows");
    if (!days.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">No snapshots yet.</td></tr>'; return; }
    tb.innerHTML = days.slice().reverse().map(function (e) {
      var lm = lateMin(e), timing = lm <= 0 ? '<span class="pill ok">on time · ' + (-lm) + ' min early</span>'
        : '<span class="pill ' + (lm > 360 ? "mute" : "warn") + '">' + (lm > 360 ? "test run" : "late · " + lm + " min") + "</span>";
      var mod = '<span class="pill ' + (e.models_ok === 7 ? "ok" : "bad") + '">' + e.models_ok + " / 7</span>";
      var bm = '<span class="pill ' + (e.benchmark === "ok" ? "ok" : e.benchmark === "none" ? "mute" : "bad") + '">' + e.benchmark + "</span>";
      return "<tr><td class=num>" + e.day + "</td><td class=num>" + addDays(e.day, 1) + "</td><td class=num>" + fmtIst(e.fetched_at_utc)
        + "</td><td>" + timing + "</td><td>" + mod + "</td><td>" + bm + "</td></tr>";
    }).join("");
    var ontime = days.filter(function (e) { return lateMin(e) <= 0; }).length;
    $("k-days").textContent = days.length;
    $("k-ontime").textContent = ontime + " / " + days.length;
    $("k-score").textContent = days.filter(clean).length + " / 30";
  }

  function renderChart(series, bench) {
    var keys = Object.keys(MODELS).filter(function (k) { return series[k]; });
    if (!keys.length) { $("chart-box").innerHTML = '<div class="empty">No model data for this day.</div>'; $("legend").innerHTML = ""; return; }
    var W = 1000, H = 400, L = 56, R = bench ? 70 : 20, T = 16, B = 40, iw = W - L - R, ih = H - T - B;
    var all = []; keys.forEach(function (k) { series[k].forEach(function (v) { if (v !== null) all.push(v); }); });
    var ymax = Math.ceil(Math.max.apply(null, all) / 2) * 2 + 2, ymin = 0;
    var bmax = bench ? Math.ceil(Math.max.apply(null, bench.filter(function (v) { return v !== null; })) / 2000) * 2000 : 0;
    function x(h) { return L + iw * h / 23; }
    function y(v) { return T + ih * (1 - (v - ymin) / (ymax - ymin)); }
    function yb(v) { return T + ih * (1 - v / bmax); }
    var s = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Wind speed by model">';
    for (var g = 0; g <= 4; g++) {
      var v = ymin + (ymax - ymin) * g / 4, yy = y(v);
      s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '" stroke="#24314f"/>';
      s += '<text x="' + (L - 8) + '" y="' + (yy + 4) + '" text-anchor="end">' + v.toFixed(0) + "</text>";
      if (bench) s += '<text x="' + (W - R + 8) + '" y="' + (yy + 4) + '">' + Math.round(bmax * g / 4).toLocaleString("en-GB") + "</text>";
    }
    s += '<text x="' + 14 + '" y="' + (T + ih / 2) + '" transform="rotate(-90 14 ' + (T + ih / 2) + ')" text-anchor="middle">wind speed at 100 m (m/s)</text>';
    if (bench) s += '<text x="' + (W - 12) + '" y="' + (T + ih / 2) + '" transform="rotate(90 ' + (W - 12) + " " + (T + ih / 2) + ')" text-anchor="middle">WINDFOR (MW)</text>';
    for (var h = 0; h <= 23; h += 3) s += '<text x="' + x(h) + '" y="' + (H - 16) + '" text-anchor="middle">' + ("0" + h).slice(-2) + ":00</text>";
    s += '<text x="' + (L + iw / 2) + '" y="' + (H - 2) + '" text-anchor="middle">delivery day, UTC</text>';
    // spread band
    var lo = [], hi = [], spread = [];
    for (h = 0; h < 24; h++) {
      var vals = keys.map(function (k) { return series[k][h]; }).filter(function (v) { return v !== null; });
      lo[h] = vals.length ? Math.min.apply(null, vals) : null; hi[h] = vals.length ? Math.max.apply(null, vals) : null;
      if (vals.length > 1) spread.push(hi[h] - lo[h]);
    }
    var band = "", back = "";
    for (h = 0; h < 24; h++) if (hi[h] !== null) band += (band ? "L" : "M") + x(h) + " " + y(hi[h]);
    for (h = 23; h >= 0; h--) if (lo[h] !== null) back += "L" + x(h) + " " + y(lo[h]);
    if (band) s += '<path d="' + band + back + 'Z" fill="rgba(122,167,255,.10)"/>';
    function line(arr, fy, color, w, dash) {
      var d = ""; arr.forEach(function (v, h) { if (v !== null) d += (d ? "L" : "M") + x(h).toFixed(1) + " " + fy(v).toFixed(1); });
      return d ? '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="' + w + '"' + (dash ? ' stroke-dasharray="6 5"' : "") + "/>" : "";
    }
    keys.forEach(function (k) { s += line(series[k], y, MODELS[k][1], 1.8); });
    if (bench) s += line(bench, yb, BENCH_COLOR, 2.4, true);
    s += "</svg>";
    $("chart-box").innerHTML = s;
    $("legend").innerHTML = keys.map(function (k) { return '<span><i style="background:' + MODELS[k][1] + '"></i>' + MODELS[k][0] + "</span>"; }).join("")
      + (bench ? '<span><i style="background:' + BENCH_COLOR + '"></i>Elexon WINDFOR (MW, dashed)</span>' : '<span>WINDFOR not in this snapshot</span>');
    var avg = spread.length ? spread.reduce(function (a, b) { return a + b; }, 0) / spread.length : null;
    $("spread-note").textContent = avg === null ? "" : "average model spread: " + avg.toFixed(1) + " m/s";
  }

  function showDay(day) {
    var delivery = addDays(day, 1);
    $("chart-box").innerHTML = '<div class="empty">Loading…</div>';
    Promise.all([
      getText(path(day, ".csv")).then(parseCSV).then(function (r) { return modelSeries(r, delivery); }),
      getJSON(path(day, ".windfor.json")).then(function (j) { return benchSeries(j, delivery); }).catch(function () { return null; })
    ]).then(function (res) { renderChart(res[0], res[1]); })
      .catch(function () { $("chart-box").innerHTML = '<div class="empty">Could not load this snapshot.</div>'; });
  }

  if (typeof document !== "undefined") {
    loadIndex().then(function (days) {
      days.sort(function (a, b) { return a.day < b.day ? -1 : 1; });
      renderStatus(days);
      var sel = $("day");
      sel.innerHTML = days.slice().reverse().map(function (e) { return '<option value="' + e.day + '">' + e.day + " → delivery " + addDays(e.day, 1) + "</option>"; }).join("");
      sel.onchange = function () { showDay(sel.value); };
      if (days.length) showDay(days[days.length - 1].day);
      else $("chart-box").innerHTML = '<div class="empty">No snapshots yet.</div>';
    }).catch(function () {
      $("status-rows").innerHTML = '<tr><td colspan="6" class="empty">Log not reachable right now.</td></tr>';
    });
  }
  if (typeof module !== "undefined") module.exports = { parseCSV: parseCSV, modelSeries: modelSeries, benchSeries: benchSeries, summarise: summarise, lateMin: lateMin, clean: clean };
})();
