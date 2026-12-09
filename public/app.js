/* CareerViet — SpySERP Rank Volatility Monitor (Standalone Hosted App) */
let DATA = null;
let ACTIVE_SET = "all";
let DATE_A = -1;
let DATE_B = -1;
let TREND_METRIC = "avg";
let CHIP = "all";
let PAGE = 1;
const PAGE_SIZE = 50;
let CURRENT_ROWS = [];

const fmt = (n) => (n === null || n === undefined || Number.isNaN(n) ? "—" : Number(n).toLocaleString("vi-VN"));
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const shortD = (iso) => (iso && iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "—");
const shortUrl = (u) => (u ? u.replace(/^https?:\/\/(www\.)?careerviet\.vn/i, "") : "—");

const COMP = [
  { key: "topcv", label: "TopCV", color: "#7c3aed" },
  { key: "vnw", label: "VietnamWorks", short: "VNW", color: "#0891b2" },
  { key: "vl24h", label: "Vieclam24h", short: "VL24h", color: "#ea580c" },
];
const CRV_COLOR = "#1d4ed8";

// Vị trí đối thủ ở mốc di (lấy mốc gần nhất trước đó nếu bộ không quét đúng ngày)
function compAt(kw, ck, di, allowFallback = true) {
  const h = kw.cp && kw.cp[ck];
  if (!h) return null;
  const key = String(di);
  if (h[key] !== undefined) return h[key];
  if (!allowFallback) return null;
  let best = -1;
  for (const k of Object.keys(h)) {
    const idx = parseInt(k, 10);
    if (idx <= di && idx > best) best = idx;
  }
  return best >= 0 ? h[String(best)] : null;
}

// Cảnh báo mốc bất thường của 1 bộ (hoặc mọi bộ) ở mốc di
function anomaliesAt(setId, di) {
  const cls = setId === "all" ? DATA.clusters : DATA.clusters.filter((c) => c.id === setId);
  const out = [];
  cls.forEach((c) => ((c.anomalies || {})[String(di)] || []).forEach((t) => out.push({ c, t })));
  return out;
}
// Mốc bất thường của 1 bộ = từ 2 domain trở lên cùng tụt Top 50 (1 domain tụt kéo dài là xu hướng, không tính)
function setAnomalous(c, di) {
  return ((c.anomalies || {})[String(di)] || []).length >= 2;
}
function isAnomalous(setId, di) {
  if (setId !== "all") return DATA.clusters.some((c) => c.id === setId && setAnomalous(c, di));
  return DATA.clusters.filter((c) => setAnomalous(c, di)).length >= 3; // tất cả bộ: từ 3 bộ trở lên
}

function compsOf(setId) {
  const cls = setId === "all" ? DATA.clusters : DATA.clusters.filter((c) => c.id === setId);
  const keys = new Set();
  cls.forEach((c) => (c.comp || []).forEach((k) => keys.add(k)));
  return COMP.filter((c) => keys.has(c.key));
}

// Chỉ số 1 domain trên tập KW: getter(k) trả vị trí (101 = ngoài Top 50)
function domStats(kws, getter) {
  const depth = DATA.meta.depth || 50;
  let meas = 0, t3 = 0, t10 = 0, sum = 0, cnt = 0, out = 0;
  kws.forEach((k) => {
    const v = getter(k);
    if (v == null) return;
    meas++;
    if (v > depth) { out++; return; }
    sum += v; cnt++;
    if (v <= 3) t3++;
    if (v <= 10) t10++;
  });
  return {
    meas, out,
    avg: cnt ? +(sum / cnt).toFixed(1) : null,
    top3: meas ? +((t3 / meas) * 100).toFixed(1) : null,
    top10: meas ? +((t10 / meas) * 100).toFixed(1) : null,
  };
}

function showToast(msg, ms = 3600) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), ms);
}

function toggleTheme() {
  const isDark = document.body.classList.toggle("dark");
  localStorage.setItem("crv_tracker_theme", isDark ? "dark" : "light");
  document.getElementById("btn-theme").textContent = isDark ? "☀ Light" : "🌙 Dark";
}

async function init() {
  if (localStorage.getItem("crv_tracker_theme") === "dark") {
    document.body.classList.add("dark");
    document.getElementById("btn-theme").textContent = "☀ Light";
  }


  // Load rankings.json (works on GitHub Pages / Netlify / Vercel / Render)
  try {
    const res = await fetch("data/rankings.json", { cache: "no-store" });
    if (res.ok) DATA = await res.json();
  } catch (_) {}

  if (!DATA) {
    // Mở file trực tiếp (file://) thì fetch bị chặn: nạp bundle rankings.js
    await new Promise((resolve) => {
      const sc = document.createElement("script");
      sc.src = "data/rankings.js";
      sc.onload = sc.onerror = resolve;
      document.body.appendChild(sc);
    });
    if (window.__CRV_TRACKER_DATA__) DATA = window.__CRV_TRACKER_DATA__;
  }
  if (!DATA) {
    showToast("Không tải được data/rankings.json. Chạy python3 build_hosted_data.py trước.", 7000);
    return;
  }

  setupControls();
  presetCompare("prev", true);
  renderAll();
}

async function triggerSync() {
  const btn = document.getElementById("btn-sync");
  btn.disabled = true;
  btn.textContent = "↻ Đang kéo SpySERP...";
  try {
    const res = await fetch("/api/sync", { method: "POST" });
    const body = await res.json();
    if (!res.ok || !body.ok || !body.data) throw new Error(body.error || "Sync failed");
    DATA = body.data;
    setupControls();
    presetCompare("prev", true);
    renderAll();
    showToast(`✓ Đã đồng bộ SpySERP (${DATA.meta.duration_sec}s · ${DATA.meta.api_calls} calls)`);
  } catch (err) {
    showToast("⚠ Lỗi sync: " + err.message, 5000);
  } finally {
    btn.disabled = false;
    btn.textContent = "↻ Sync SpySERP Live";
  }
}

function getAvailableDates(setId) {
  if (setId === "all") {
    // Dates where at least 5 of the 8 sets have scans (avoids single-project outlier dates in selector)
    const counts = {};
    DATA.clusters.forEach((c) => c.dates.forEach((di) => (counts[di] = (counts[di] || 0) + 1)));
    const common = Object.keys(counts)
      .map(Number)
      .filter((di) => counts[di] >= 5)
      .sort((a, b) => a - b);
    // Always include the latest date of any cluster if it's newer
    const maxD = DATA.dates.length - 1;
    if (common.length && common[common.length - 1] < maxD) common.push(maxD);
    return common.length ? common : DATA.dates.map((_, i) => i);
  }
  const cl = DATA.clusters.find((c) => c.id === setId);
  return cl ? cl.dates : [];
}

function setupControls() {
  document.getElementById("m-depth").textContent = DATA.meta.depth || 50;
  document.getElementById("m-synced").textContent = DATA.meta.synced_at || "—";
  const running = DATA.clusters.reduce((s, c) => s + (c.running?.length || 0), 0);
  const nextC = DATA.clusters.map((c) => c.next_check).find(Boolean);
  document.getElementById("m-next").textContent = running ? `Đang quét ${running} bộ` : nextC || "—";

  const pills = document.getElementById("set-pills");
  pills.innerHTML =
    `<button class="set-pill ${ACTIVE_SET === "all" ? "active" : ""}" onclick="selectSet('all')">Tất cả 8 bộ (${fmt(DATA.meta.total_kw)})</button>` +
    DATA.clusters
      .map(
        (c) =>
          `<button class="set-pill ${ACTIVE_SET === c.id ? "active" : ""}" onclick="selectSet('${c.id}')">${esc(c.label)} (${fmt(c.kw_count)})</button>`
      )
      .join("");

  populateDateSelects();
}

function populateDateSelects() {
  const avail = getAvailableDates(ACTIVE_SET);
  const selA = document.getElementById("sel-date-a");
  const selB = document.getElementById("sel-date-b");
  const opts = avail
    .map((di) => `<option value="${di}">${shortD(DATA.dates[di])} (${DATA.dates[di]})${isAnomalous(ACTIVE_SET, di) ? " ⚠ bất thường" : ""}</option>`)
    .join("");
  selA.innerHTML = opts;
  selB.innerHTML = opts;
  if (!avail.includes(DATE_B)) DATE_B = avail[avail.length - 1];
  if (!avail.includes(DATE_A) || DATE_A >= DATE_B) DATE_A = avail[Math.max(0, avail.length - 2)];
  selA.value = String(DATE_A);
  selB.value = String(DATE_B);
}

function selectSet(setId) {
  ACTIVE_SET = setId;
  PAGE = 1;
  setupControls();
  presetCompare("prev", true);
  renderAll();
}

function presetCompare(mode, silent = false) {
  const avail = getAvailableDates(ACTIVE_SET);
  if (avail.length < 2) return;
  // For "all", pick latest common date (>=5 sets) so comparison is apples-to-apples
  const counts = {};
  DATA.clusters.forEach((c) => c.dates.forEach((di) => (counts[di] = (counts[di] || 0) + 1)));
  const fullDates = ACTIVE_SET === "all" ? avail.filter((di) => (counts[di] || 0) >= 5) : avail;
  const endIdx = fullDates.length ? fullDates[fullDates.length - 1] : avail[avail.length - 1];

  DATE_B = endIdx;
  if (mode === "prev") {
    const pos = fullDates.indexOf(endIdx);
    DATE_A = pos > 0 ? fullDates[pos - 1] : avail[Math.max(0, avail.length - 2)];
    // bỏ qua mốc A có cảnh báo bất thường (vd lượt quét 03/12), lùi về mốc bình thường gần nhất
    for (let p = pos - 1; p >= 0; p--) {
      if (!isAnomalous(ACTIVE_SET, fullDates[p])) { DATE_A = fullDates[p]; break; }
    }
  } else if (mode === "oct15") {
    DATE_A = avail.find((di) => DATA.dates[di] >= "2026-10-15") ?? avail[0];
  } else if (mode === "oct22") {
    DATE_A = avail.find((di) => DATA.dates[di] >= "2026-10-22") ?? avail[0];
  }
  document.getElementById("sel-date-a").value = String(DATE_A);
  document.getElementById("sel-date-b").value = String(DATE_B);
  if (!silent) renderAll();
}

function onDateChange() {
  DATE_A = parseInt(document.getElementById("sel-date-a").value, 10);
  DATE_B = parseInt(document.getElementById("sel-date-b").value, 10);
  PAGE = 1;
  renderAll();
}

// Get rank at date index `di` (or closest earlier valid date in same cluster if comparing across sets)
function rankAt(kw, di, allowFallback = true) {
  const key = String(di);
  if (kw.h[key] !== undefined) return kw.h[key];
  if (!allowFallback) return null;
  // Find latest measured date <= di
  let best = -1;
  for (const k of Object.keys(kw.h)) {
    const idx = parseInt(k, 10);
    if (idx <= di && idx > best) best = idx;
  }
  return best >= 0 ? kw.h[String(best)] : null;
}

function evalSetStats(kws, diA, diB) {
  const depth = DATA.meta.depth || 50;
  let sumA = 0, cntA = 0, sumB = 0, cntB = 0;
  let t3A = 0, t3B = 0, t10A = 0, t10B = 0, t20B = 0, t50B = 0, outA = 0, outB = 0;
  let up = 0, down = 0, dropT3 = 0, dropT10 = 0, dropOut = 0, wrong = 0;
  let absDeltaSum = 0, absDeltaCnt = 0;

  kws.forEach((k) => {
    const a = rankAt(k, diA);
    const b = rankAt(k, diB);
    if (k.w) wrong++;
    if (a != null) {
      if (a > depth) outA++;
      else {
        sumA += a; cntA++;
        if (a <= 3) t3A++;
        if (a <= 10) t10A++;
      }
    }
    if (b != null) {
      if (b > depth) outB++;
      else {
        sumB += b; cntB++;
        if (b <= 3) t3B++;
        else if (b <= 10) t10B++;
        else if (b <= 20) t20B++;
        else t50B++;
      }
    }
    if (a != null && b != null) {
      const va = a > depth ? depth + 1 : a;
      const vb = b > depth ? depth + 1 : b;
      const d = vb - va; // positive = worse (dropped), negative = better (improved)
      absDeltaSum += Math.abs(d);
      absDeltaCnt++;
      if (d < 0) up++;
      else if (d > 0) down++;
      if (a <= 3 && b > 3) dropT3++;
      if (a <= 10 && b > 10) dropT10++;
      if (a <= depth && b > depth) dropOut++;
    }
  });

  const t10TotalB = t3B + t10B;
  return {
    n: kws.length,
    avgA: cntA ? +(sumA / cntA).toFixed(2) : null,
    avgB: cntB ? +(sumB / cntB).toFixed(2) : null,
    t3A, t3B, t10A, t10B: t10TotalB, t4_10B: t10B, t20B, t50B, outA, outB,
    up, down, dropT3, dropT10, dropOut, wrong,
    volIndex: absDeltaCnt ? +(absDeltaSum / absDeltaCnt).toFixed(2) : 0,
  };
}

function renderAll() {
  const kws = ACTIVE_SET === "all" ? DATA.keywords : DATA.keywords.filter((k) => k.c === ACTIVE_SET);
  const st = evalSetStats(kws, DATE_A, DATE_B);
  const dA = shortD(DATA.dates[DATE_A]);
  const dB = shortD(DATA.dates[DATE_B]);
  const depth = DATA.meta.depth || 50;

  document.getElementById("th-date-a").textContent = dA;
  document.getElementById("th-date-b").textContent = dB;
  document.getElementById("sets-sub").textContent = `So sánh ${dA} → ${dB} · Độ biến động (Volatility) = trung bình |Δ bậc| của toàn bộ KW`;

  // KPI Strip
  const avgDiff = st.avgA != null && st.avgB != null ? +(st.avgB - st.avgA).toFixed(2) : null;
  const avgBadge = avgDiff == null ? "" : `<span class="badge ${avgDiff > 0 ? "b-red" : avgDiff < 0 ? "b-green" : "b-muted"}">${avgDiff > 0 ? "▼ +" : avgDiff < 0 ? "▲ " : ""}${avgDiff}</span>`;
  const t10Pct = st.n ? ((st.t10B / st.n) * 100).toFixed(1) : 0;
  const t10Diff = st.t10B - st.t10A;
  const t3Pct = st.n ? ((st.t3B / st.n) * 100).toFixed(1) : 0;
  const t3Diff = st.t3B - st.t3A;
  const outDiff = st.outB - st.outA;
  const wrongPct = st.n ? ((st.wrong / st.n) * 100).toFixed(1) : 0;

  const p1 = (st.t3B / Math.max(1, st.n)) * 100;
  const p2 = (st.t4_10B / Math.max(1, st.n)) * 100;
  const p3 = (st.t20B / Math.max(1, st.n)) * 100;
  const p4 = (st.t50B / Math.max(1, st.n)) * 100;
  const p5 = (st.outB / Math.max(1, st.n)) * 100;

  document.getElementById("kpi-strip").innerHTML = `
    <div class="kpi">
      <div class="kpi-lbl">Avg Position (${dB})</div>
      <div class="kpi-val">${st.avgB ?? "—"} ${avgBadge}</div>
      <div class="kpi-sub">Mốc ${dA}: <strong>${st.avgA ?? "—"}</strong> · ${fmt(st.n)} KW</div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Top 3 &amp; Top 10 (${dB})</div>
      <div class="kpi-val">${t10Pct}% <span class="badge ${t10Diff < 0 ? "b-red" : "b-green"}">${t10Diff >= 0 ? "+" : ""}${t10Diff}</span></div>
      <div class="kpi-sub">Top 3: <strong>${fmt(st.t3B)}</strong> (${t3Pct}%, ${t3Diff >= 0 ? "+" : ""}${t3Diff}) · Top 10: <strong>${fmt(st.t10B)}</strong></div>
      <div class="dist-bar" title="Top 1-3 / 4-10 / 11-20 / 21-50 / >50">
        <div class="dist-seg" style="width:${p1}%;background:#16a34a"></div>
        <div class="dist-seg" style="width:${p2}%;background:#2563eb"></div>
        <div class="dist-seg" style="width:${p3}%;background:#f59e0b"></div>
        <div class="dist-seg" style="width:${p4}%;background:#f97316"></div>
        <div class="dist-seg" style="width:${p5}%;background:#dc2626"></div>
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Biến động Tăng / Giảm</div>
      <div class="kpi-val"><span class="up">↑${fmt(st.up)}</span> <span style="font-size:15px;color:var(--text-light)">/</span> <span class="down">↓${fmt(st.down)}</span></div>
      <div class="kpi-sub">Rớt Top 3: <strong class="down">${st.dropT3}</strong> · Rớt Top 10: <strong class="down">${st.dropT10}</strong></div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Volatility &amp; Ngoài Top ${depth}</div>
      <div class="kpi-val">${st.volIndex} <span class="badge ${st.volIndex >= 4 ? "b-red" : st.volIndex >= 2 ? "b-amber" : "b-green"}">${st.volIndex >= 4 ? "Rung lắc mạnh" : st.volIndex >= 2 ? "Biến động vừa" : "Ổn định"}</span></div>
      <div class="kpi-sub">Ngoài Top ${depth}: <strong>${fmt(st.outB)}</strong> (${outDiff >= 0 ? "+" : ""}${outDiff}) · Mới văng: <strong class="down">${st.dropOut}</strong></div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Sai URL / Cannibalization</div>
      <div class="kpi-val">${fmt(st.wrong)} <span class="badge ${wrongPct >= 25 ? "b-red" : "b-amber"}">${wrongPct}%</span></div>
      <div class="kpi-sub">URL Google đang xếp khác URL Target kế hoạch</div>
    </div>`;

  renderCompTable();
  renderTrendChart(kws);
  renderDistChart(kws);
  renderSetsTable();
  renderMovers(kws);
  renderKwTable();
}

function renderCompTable() {
  const depth = DATA.meta.depth || 50;
  const dA = shortD(DATA.dates[DATE_A]);
  document.getElementById("cmp-date-b").textContent = shortD(DATA.dates[DATE_B]);
  const pct = (v) => (v == null ? "—" : `${v}%`);
  const dpp = (b, a) => {
    if (b == null || a == null) return "";
    const d = +(b - a).toFixed(1);
    return `<span class="${d < 0 ? "down" : d > 0 ? "up" : "flat"}" title="so với ${dA}">(${d > 0 ? "+" : ""}${d})</span>`;
  };
  const cell = (stB, stA, extra) =>
    stB.meas
      ? `<div><strong>Top 3: ${pct(stB.top3)}</strong> ${dpp(stB.top3, stA.top3)}</div>
         <div style="font-size:11.5px;color:var(--text-light)">Top 10: ${pct(stB.top10)} · TB ${stB.avg ?? "—"} · &gt;${depth}: ${fmt(stB.out)}</div>${extra || ""}`
      : '<span class="flat">—</span>';

  const rowFor = (label, sub, kws, comps) => {
    const crvB = domStats(kws, (k) => rankAt(k, DATE_B));
    const crvA = domStats(kws, (k) => rankAt(k, DATE_A));
    const cells = COMP.map((c) => {
      if (!comps.some((x) => x.key === c.key)) return '<td class="num"><span class="flat" title="Dự án SpySERP chưa khai domain này">Chưa khai</span></td>';
      const stB = domStats(kws, (k) => compAt(k, c.key, DATE_B));
      const stA = domStats(kws, (k) => compAt(k, c.key, DATE_A));
      let win = 0, lose = 0;
      kws.forEach((k) => {
        const a = rankAt(k, DATE_B), b = compAt(k, c.key, DATE_B);
        if (a == null || b == null) return;
        const va = Math.min(a, depth + 1), vb = Math.min(b, depth + 1);
        if (va < vb) win++;
        else if (va > vb) lose++;
      });
      const extra = `<div style="font-size:11.5px">CRV trên <strong class="up">${fmt(win)}</strong> · dưới <strong class="down">${fmt(lose)}</strong></div>`;
      return `<td class="num">${cell(stB, stA, extra)}</td>`;
    }).join("");
    return `<tr>
      <td>${label}<div style="font-size:11px;color:var(--text-light)">${sub}</div></td>
      <td class="num">${fmt(kws.length)}</td>
      <td class="num">${cell(crvB, crvA)}</td>
      ${cells}
    </tr>`;
  };

  const sets = ACTIVE_SET === "all" ? DATA.clusters : DATA.clusters.filter((c) => c.id === ACTIVE_SET);
  const warn = (c) =>
    [DATE_A, DATE_B]
      .map((di) => ((c.anomalies || {})[String(di)] || []).map((t) => `<div style="font-size:11px;color:#b45309">⚠ ${shortD(DATA.dates[di])}: ${esc(t)}</div>`).join(""))
      .join("");
  document.getElementById("tbl-comp").innerHTML = sets
    .map((c) =>
      rowFor(
        `<strong class="clickable" onclick="selectSet('${c.id}')">${esc(c.label)}</strong>`,
        `${esc(c.device || "")} · SpySERP #${c.pid} · mốc ${shortD(c.latest)}${warn(c)}`,
        DATA.keywords.filter((k) => k.c === c.id),
        compsOf(c.id)
      )
    )
    .join("");
}

function setTrendMetric(m) {
  TREND_METRIC = m;
  document.querySelectorAll("[data-tmetric]").forEach((b) => b.classList.toggle("active", b.dataset.tmetric === m));
  const kws = ACTIVE_SET === "all" ? DATA.keywords : DATA.keywords.filter((k) => k.c === ACTIVE_SET);
  renderTrendChart(kws);
}

function renderTrendChart(kws) {
  const depth = DATA.meta.depth || 50;
  const avail = getAvailableDates(ACTIVE_SET);
  const pts = [];
  avail.forEach((di) => {
    let sum = 0, cnt = 0, t3 = 0, t10 = 0, out = 0, meas = 0;
    kws.forEach((k) => {
      const v = k.h[String(di)];
      if (v === undefined) return;
      meas++;
      if (v > depth) out++;
      else {
        sum += v; cnt++;
        if (v <= 3) t3++;
        if (v <= 10) t10++;
      }
    });
    if (meas < Math.max(5, kws.length * 0.45)) return;
    pts.push({
      di, iso: DATA.dates[di], lbl: shortD(DATA.dates[di]), meas,
      avg: cnt ? +(sum / cnt).toFixed(2) : null,
      top3: +(t3 / meas * 100).toFixed(1),
      top10: +(t10 / meas * 100).toFixed(1),
      out,
    });
  });

  // Đường đối thủ cùng chỉ số, cùng các mốc
  const comps = compsOf(ACTIVE_SET);
  const compSeries = comps.map((c) => ({
    c,
    vals: pts.map((p) => {
      let sum = 0, cnt = 0, t3 = 0, t10 = 0, out = 0, meas = 0;
      kws.forEach((k) => {
        const v = k.cp && k.cp[c.key] ? k.cp[c.key][String(p.di)] : undefined;
        if (v === undefined) return;
        meas++;
        if (v > depth) out++;
        else {
          sum += v; cnt++;
          if (v <= 3) t3++;
          if (v <= 10) t10++;
        }
      });
      if (!meas) return null;
      return { avg: cnt ? +(sum / cnt).toFixed(2) : null, top3: +((t3 / meas) * 100).toFixed(1), top10: +((t10 / meas) * 100).toFixed(1), out }[TREND_METRIC];
    }),
  }));

  const wrap = document.getElementById("chart-trend");
  if (pts.length < 2) {
    wrap.innerHTML = '<div class="card-sub">Chưa đủ mốc đo để vẽ biểu đồ.</div>';
    return;
  }

  const W = 720, H = 240, pL = 44, pR = 20, pT = 26, pB = 34;
  const iW = W - pL - pR, iH = H - pT - pB;
  const vals = pts.map((p) => p[TREND_METRIC] ?? 0);
  const inv = TREND_METRIC === "avg";
  const allV = vals.concat(...compSeries.map((s) => s.vals.filter((v) => v != null)));
  let minV = Math.min(...allV), maxV = Math.max(...allV);
  if (TREND_METRIC === "top3" || TREND_METRIC === "top10") {
    minV = Math.max(0, Math.floor(minV - 6));
    maxV = Math.min(100, Math.ceil(maxV + 6));
  } else if (TREND_METRIC === "avg") {
    minV = Math.max(1, Math.floor(minV - 1));
    maxV = Math.ceil(maxV + 1);
  } else {
    minV = 0;
    maxV = Math.ceil(maxV * 1.15) || 10;
  }
  const span = Math.max(1, maxV - minV);
  const xOf = (i) => pL + (i / (pts.length - 1)) * iW;
  const yOf = (v) => (inv ? pT + ((v - minV) / span) * iH : pT + (1 - (v - minV) / span) * iH);
  const col = CRV_COLOR;

  let grid = "";
  for (let g = 0; g <= 4; g++) {
    const gv = minV + (span * g) / 4;
    const gy = yOf(gv);
    const txt = TREND_METRIC === "top3" || TREND_METRIC === "top10" ? `${gv.toFixed(0)}%` : gv.toFixed(1);
    grid += `<line x1="${pL}" y1="${gy}" x2="${W - pR}" y2="${gy}" stroke="var(--border)" stroke-dasharray="3,3" />
             <text x="${pL - 7}" y="${gy + 4}" text-anchor="end" font-size="10.5" fill="var(--text-light)">${txt}</text>`;
  }

  let msSvg = "";
  (DATA.milestones || []).forEach((m) => {
    const idx = pts.findIndex((p) => p.iso >= m.date);
    if (idx < 0) return;
    const mx = xOf(idx);
    msSvg += `<line x1="${mx}" y1="${pT}" x2="${mx}" y2="${pT + iH}" stroke="#f59e0b" stroke-width="1.4" stroke-dasharray="4,3" />
              <text x="${mx}" y="${pT - 7}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#d97706">${esc(m.label)}</text>`;
  });

  const poly = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(vals[i]).toFixed(1)}`).join(" ");
  const area = `${xOf(0).toFixed(1)},${(pT + iH).toFixed(1)} ${poly} ${xOf(pts.length - 1).toFixed(1)},${(pT + iH).toFixed(1)}`;
  const step = pts.length > 10 ? 2 : 1;
  const dots = pts
    .map((p, i) => {
      const cx = xOf(i), cy = yOf(vals[i]);
      const showVal = i === 0 || i === pts.length - 1 || i % step === 0;
      const valTxt = TREND_METRIC === "top3" || TREND_METRIC === "top10" ? `${vals[i]}%` : vals[i];
      const hi = p.di === DATE_A || p.di === DATE_B;
      return `<circle cx="${cx}" cy="${cy}" r="${hi ? 5.5 : 3.8}" fill="${hi ? col : "var(--surface)"}" stroke="${col}" stroke-width="2.2">
                <title>${p.lbl} (${p.meas} KW): Avg ${p.avg} · Top 3: ${p.top3}% · Top 10: ${p.top10}% · >${depth}: ${p.out}</title>
              </circle>
              ${showVal ? `<text x="${cx}" y="${cy - 9}" text-anchor="middle" font-size="10" font-weight="700" fill="${col}">${valTxt}</text>` : ""}
              ${i % step === 0 || i === pts.length - 1 ? `<text x="${cx}" y="${H - 10}" text-anchor="middle" font-size="10" fill="var(--text-light)">${p.lbl}</text>` : ""}
              ${isAnomalous(ACTIVE_SET, p.di) ? `<text x="${cx}" y="${pT + iH - 4}" text-anchor="middle" font-size="11" fill="#d97706"><title>Mốc bất thường: ${esc(anomaliesAt(ACTIVE_SET, p.di).map((x) => x.c.label + " - " + x.t).join(" | "))}</title>⚠</text>` : ""}`;
    })
    .join("");

  const compSvg = compSeries
    .map((s) => {
      const seg = [];
      s.vals.forEach((v, i) => { if (v != null) seg.push(`${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`); });
      if (seg.length < 2) return "";
      const dts = s.vals
        .map((v, i) => (v == null ? "" : `<circle cx="${xOf(i)}" cy="${yOf(v)}" r="2.6" fill="${s.c.color}"><title>${s.c.label} ${pts[i].lbl}: ${v}${TREND_METRIC.startsWith("top") ? "%" : ""}</title></circle>`))
        .join("");
      return `<polyline points="${seg.join(" ")}" fill="none" stroke="${s.c.color}" stroke-width="1.8" stroke-dasharray="5,3" stroke-linejoin="round" />${dts}`;
    })
    .join("");

  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:250px">
    ${grid}${msSvg}${compSvg}
    <polygon points="${area}" fill="${col}" fill-opacity="0.09" />
    <polyline points="${poly}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round" />
    ${dots}
  </svg>`;

  document.getElementById("trend-legend").innerHTML =
    `<span><i class="ldot" style="background:${CRV_COLOR}"></i><strong>CareerViet</strong></span>` +
    comps.map((c) => `<span><i class="ldot" style="background:${c.color}"></i>${c.label} (nét đứt)</span>`).join("") +
    (DATA.milestones || [])
      .map((m) => `<span><strong style="color:#d97706">${esc(m.label)}:</strong> ${esc(m.title)}</span>`)
      .join("");
}

function renderDistChart(kws) {
  const depth = DATA.meta.depth || 50;
  const avail = getAvailableDates(ACTIVE_SET);
  const bars = [];
  avail.forEach((di) => {
    let b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, meas = 0;
    kws.forEach((k) => {
      const v = k.h[String(di)];
      if (v === undefined) return;
      meas++;
      if (v > depth) b5++;
      else if (v <= 3) b1++;
      else if (v <= 10) b2++;
      else if (v <= 20) b3++;
      else b4++;
    });
    if (meas < Math.max(5, kws.length * 0.45)) return;
    bars.push({ lbl: shortD(DATA.dates[di]), b1, b2, b3, b4, b5, meas });
  });
  const recent = bars.slice(-8);
  const wrap = document.getElementById("chart-dist");
  if (!recent.length) {
    wrap.innerHTML = "";
    return;
  }
  const W = 460, H = 240, pL = 16, pR = 16, pT = 16, pB = 34;
  const iW = W - pL - pR, iH = H - pT - pB;
  const bw = Math.min(36, iW / recent.length - 10);
  const colors = ["#16a34a", "#2563eb", "#f59e0b", "#f97316", "#dc2626"];

  const cols = recent
    .map((b, i) => {
      const cx = pL + ((i + 0.5) / recent.length) * iW;
      const x = cx - bw / 2;
      const vals = [b.b1, b.b2, b.b3, b.b4, b.b5];
      let yCur = pT + iH;
      const rects = vals
        .map((v, j) => {
          const h = (v / Math.max(1, b.meas)) * iH;
          yCur -= h;
          return `<rect x="${x.toFixed(1)}" y="${yCur.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="${colors[j]}"><title>${b.lbl}: ${fmt(v)} KW (${((v / b.meas) * 100).toFixed(1)}%)</title></rect>`;
        })
        .join("");
      return `${rects}<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10.5" fill="var(--text-light)">${b.lbl}</text>`;
    })
    .join("");

  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:250px">${cols}</svg>`;
}

function renderSetsTable() {
  document.getElementById("tbl-sets").innerHTML = DATA.clusters
    .map((c) => {
      const kws = DATA.keywords.filter((k) => k.c === c.id);
      const st = evalSetStats(kws, DATE_A, DATE_B);
      const avgD = st.avgA != null && st.avgB != null ? +(st.avgB - st.avgA).toFixed(2) : null;
      const dT3 = st.t3B - st.t3A;
      const dT10 = st.t10B - st.t10A;
      const dOut = st.outB - st.outA;
      const wPct = st.n ? ((st.wrong / st.n) * 100).toFixed(0) : 0;
      const runBadge = c.running?.length
        ? `<span class="badge b-amber">⏳ Đang quét</span>`
        : `<span style="font-size:11.5px;color:var(--text-light)">${esc(c.next_check || "—")}</span>`;
      return `
      <tr class="clickable" onclick="selectSet('${c.id}')">
        <td><strong>${esc(c.label)}</strong><div style="font-size:11px;color:var(--text-light)">SpySERP #${c.pid} · ${esc(c.group)} · ${esc(c.device || "")}</div></td>
        <td><strong>${shortD(c.latest)}</strong></td>
        <td class="num">${fmt(c.kw_count)}</td>
        <td class="num">${st.avgA ?? "—"} → <strong>${st.avgB ?? "—"}</strong> ${avgD != null ? `<span class="${avgD > 0 ? "down" : avgD < 0 ? "up" : "flat"}">(${avgD > 0 ? "+" : ""}${avgD})</span>` : ""}</td>
        <td class="num"><strong>${fmt(st.t3B)}</strong> <span class="${dT3 < 0 ? "down" : dT3 > 0 ? "up" : "flat"}">(${dT3 >= 0 ? "+" : ""}${dT3})</span></td>
        <td class="num"><strong>${fmt(st.t10B)}</strong> <span class="${dT10 < 0 ? "down" : dT10 > 0 ? "up" : "flat"}">(${dT10 >= 0 ? "+" : ""}${dT10})</span></td>
        <td class="num"><strong>${fmt(st.outB)}</strong> <span class="${dOut > 0 ? "down" : dOut < 0 ? "up" : "flat"}">(${dOut >= 0 ? "+" : ""}${dOut})</span></td>
        <td class="num"><span class="up">↑${st.up}</span> / <span class="down">↓${st.down}</span></td>
        <td class="num"><span class="badge ${st.volIndex >= 4 ? "b-red" : st.volIndex >= 2 ? "b-amber" : "b-green"}">${st.volIndex}</span></td>
        <td class="num ${wPct >= 25 ? "down" : ""}">${fmt(st.wrong)} (${wPct}%)</td>
        <td>${runBadge}</td>
      </tr>`;
    })
    .join("");
}

function renderMovers(kws) {
  const depth = DATA.meta.depth || 50;
  const clMap = Object.fromEntries(DATA.clusters.map((c) => [c.id, c.label]));
  const items = [];
  kws.forEach((k) => {
    const a = rankAt(k, DATE_A);
    const b = rankAt(k, DATE_B);
    if (a == null || b == null) return;
    const va = a > depth ? depth + 1 : a;
    const vb = b > depth ? depth + 1 : b;
    const delta = vb - va; // + = dropped, - = gained
    if (delta === 0) return;
    const score = Math.abs(delta) * Math.log10(Math.max(50, k.v || 50));
    items.push({ k, a, b, delta, score });
  });

  const losers = items.filter((x) => x.delta > 0).sort((x, y) => y.score - x.score).slice(0, 10);
  const gainers = items.filter((x) => x.delta < 0).sort((x, y) => y.score - x.score).slice(0, 10);
  const rTxt = (v) => (v > depth ? `>${depth}` : v);

  const renderList = (arr, elId, isLoser) => {
    document.getElementById(elId).innerHTML =
      arr
        .map(
          (x) => `
      <tr class="clickable" onclick="openDrawerByKw('${esc(x.k.c)}','${esc(x.k.k).replace(/'/g, "\\'")}')">
        <td><strong>${esc(x.k.k)}</strong></td>
        <td><span class="badge b-muted">${esc((clMap[x.k.c] || x.k.c).replace(/^\d+\.\d*\s*/, ""))}</span></td>
        <td class="num">${fmt(x.k.v)}</td>
        <td class="num">${rTxt(x.a)} → <strong>${rTxt(x.b)}</strong></td>
        <td class="num"><span class="badge ${isLoser ? "b-red" : "b-green"}">${isLoser ? "▼ " + x.delta : "▲ " + Math.abs(x.delta)}</span></td>
      </tr>`
        )
        .join("") || '<tr><td colspan="5" style="text-align:center;color:var(--text-light)">Không có biến động</td></tr>';
  };
  renderList(losers, "tbl-losers", true);
  renderList(gainers, "tbl-gainers", false);
}

function setChip(c) {
  CHIP = c;
  PAGE = 1;
  document.querySelectorAll("[data-chip]").forEach((b) => b.classList.toggle("active", b.dataset.chip === c));
  renderKwTable();
}

function resetPageAndRenderTable() {
  PAGE = 1;
  renderKwTable();
}

function miniSparkline(kw) {
  const depth = DATA.meta.depth || 50;
  const entries = Object.entries(kw.h)
    .map(([i, v]) => [parseInt(i, 10), Math.min(depth + 1, v)])
    .sort((a, b) => a[0] - b[0]);
  if (entries.length < 2) return '<span class="flat">—</span>';
  const W = 96, H = 24;
  const maxV = Math.max(15, ...entries.map((e) => e[1]));
  const pts = entries
    .map((e, idx) => {
      const x = (idx / (entries.length - 1)) * (W - 6) + 3;
      const y = ((e[1] - 1) / Math.max(1, maxV - 1)) * (H - 6) + 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const first = entries[0][1], last = entries[entries.length - 1][1];
  const col = last > first ? "#dc2626" : last < first ? "#16a34a" : "#64748b";
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
}

function renderKwTable() {
  const depth = DATA.meta.depth || 50;
  const clMap = Object.fromEntries(DATA.clusters.map((c) => [c.id, c.label]));
  const q = (document.getElementById("f-q").value || "").trim().toLowerCase();
  const sort = document.getElementById("f-sort").value;

  const base = ACTIVE_SET === "all" ? DATA.keywords : DATA.keywords.filter((k) => k.c === ACTIVE_SET);
  CURRENT_ROWS = base
    .map((k) => {
      const a = rankAt(k, DATE_A);
      const b = rankAt(k, DATE_B);
      const va = a == null ? null : a > depth ? depth + 1 : a;
      const vb = b == null ? null : b > depth ? depth + 1 : b;
      const delta = va != null && vb != null ? vb - va : null;
      const cps = COMP.map((c) => compAt(k, c.key, DATE_B));
      const cMeas = cps.filter((v) => v != null).map((v) => Math.min(v, depth + 1));
      const bestC = cMeas.length ? Math.min(...cMeas) : null;
      const gap = vb != null && bestC != null ? vb - bestC : null; // + = CRV kém đối thủ tốt nhất
      return { k, a, b, delta, cps, bestC, gap };
    })
    .filter(({ k, a, b, delta, gap }) => {
      if (q && !`${k.k} ${k.ur} ${k.ut} ${k.i} ${k.l}`.toLowerCase().includes(q)) return false;
      if (CHIP === "down") return delta != null && delta > 0;
      if (CHIP === "up") return delta != null && delta < 0;
      if (CHIP === "out_top3") return a != null && b != null && a <= 3 && b > 3;
      if (CHIP === "out_top10") return a != null && b != null && a <= 10 && b > 10;
      if (CHIP === "out_depth") return b != null && b > depth;
      if (CHIP === "volatile") return delta != null && Math.abs(delta) >= 5;
      if (CHIP === "wrong") return !!k.w;
      if (CHIP === "comp_ahead") return gap != null && gap > 0;
      if (CHIP === "crv_lead") return gap != null && gap < 0;
      return true;
    });

  if (sort === "vol") CURRENT_ROWS.sort((x, y) => (y.k.v || 0) - (x.k.v || 0));
  else if (sort === "drop") CURRENT_ROWS.sort((x, y) => (y.delta ?? -999) - (x.delta ?? -999));
  else if (sort === "gain") CURRENT_ROWS.sort((x, y) => (x.delta ?? 999) - (y.delta ?? 999));
  else if (sort === "rank") CURRENT_ROWS.sort((x, y) => (x.b ?? 999) - (y.b ?? 999));
  else if (sort === "gap") CURRENT_ROWS.sort((x, y) => (y.gap ?? -999) - (x.gap ?? -999) || (y.k.v || 0) - (x.k.v || 0));

  const total = CURRENT_ROWS.length;
  const maxP = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (PAGE > maxP) PAGE = maxP;
  const start = (PAGE - 1) * PAGE_SIZE;
  const slice = CURRENT_ROWS.slice(start, start + PAGE_SIZE);
  const rTxt = (v) => (v == null ? "—" : v > depth ? `<span class="badge b-red">&gt;${depth}</span>` : v <= 3 ? `<span class="badge b-green">#${v}</span>` : `#${v}`);

  document.getElementById("tbl-kws").innerHTML = slice
    .map(({ k, a, b, delta, cps }, i) => {
      const dBadge =
        delta == null
          ? "—"
          : delta > 0
          ? `<span class="badge b-red">▼ ${delta}</span>`
          : delta < 0
          ? `<span class="badge b-green">▲ ${Math.abs(delta)}</span>`
          : '<span class="flat">0</span>';
      const vb = b == null ? null : Math.min(b, depth + 1);
      const compCells = cps
        .map((v) => {
          if (v == null) return '<td class="num"><span class="flat">—</span></td>';
          const ahead = vb != null && Math.min(v, depth + 1) < vb;
          return `<td class="num" ${ahead ? 'style="background:rgba(220,38,38,.10)" title="Đối thủ xếp trên CRV"' : ""}>${rTxt(v)}</td>`;
        })
        .join("");
      return `
      <tr class="clickable" onclick="openDrawer(${start + i})">
        <td><strong>${esc(k.k)}</strong><div style="font-size:11px;color:var(--text-light)">${esc([k.i, k.l].filter(Boolean).join(" · "))}</div></td>
        <td><span class="badge b-blue">${esc((clMap[k.c] || k.c).replace(/^\d+\.\d*\s*/, ""))}</span></td>
        <td class="num">${fmt(k.v)}</td>
        <td class="num">${rTxt(a)}</td>
        <td class="num">${rTxt(b)}</td>
        <td class="num">${dBadge}</td>
        <td>${miniSparkline(k)}</td>
        ${compCells}
        <td>
          ${k.w ? '<span class="badge b-red" style="margin-bottom:2px">Sai URL</span> ' : ""}
          <a class="url-short ${k.w ? "wrong" : ""}" href="${esc(k.ur || k.ut)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="${esc(k.ur || k.ut)}">${esc(shortUrl(k.ur || k.ut))}</a>
        </td>
      </tr>`;
    })
    .join("");

  document.getElementById("pagination").innerHTML = `
    <div>Hiển thị <strong>${total ? start + 1 : 0}–${Math.min(start + PAGE_SIZE, total)}</strong> / <strong>${fmt(total)}</strong> từ khóa</div>
    <div style="display:flex;gap:6px;align-items:center">
      <button class="btn btn-surface btn-sm" ${PAGE <= 1 ? "disabled" : ""} onclick="PAGE--;renderKwTable()">← Trước</button>
      <span>Trang ${PAGE} / ${maxP}</span>
      <button class="btn btn-surface btn-sm" ${PAGE >= maxP ? "disabled" : ""} onclick="PAGE++;renderKwTable()">Sau →</button>
    </div>`;
}

function openDrawer(idx) {
  const row = CURRENT_ROWS[idx];
  if (row) renderDrawer(row.k);
}

function openDrawerByKw(cid, kwStr) {
  const k = DATA.keywords.find((x) => x.c === cid && x.k === kwStr);
  if (k) renderDrawer(k);
}

function renderDrawer(k) {
  const depth = DATA.meta.depth || 50;
  const cl = DATA.clusters.find((c) => c.id === k.c);
  const entries = Object.entries(k.h)
    .map(([i, v]) => ({ di: parseInt(i, 10), iso: DATA.dates[parseInt(i, 10)], v }))
    .sort((a, b) => a.di - b.di);

  const comps = compsOf(k.c);
  let svg = '<div class="card-sub">Chưa đủ dữ liệu lịch sử.</div>';
  if (entries.length >= 2) {
    const W = 540, H = 180, pL = 36, pR = 18, pT = 20, pB = 30;
    const iW = W - pL - pR, iH = H - pT - pB;
    const compVals = [];
    comps.forEach((c) => entries.forEach((e) => { const v = k.cp && k.cp[c.key] ? k.cp[c.key][String(e.di)] : undefined; if (v !== undefined) compVals.push(Math.min(depth + 1, v)); }));
    const maxV = Math.max(15, ...entries.map((e) => Math.min(depth + 1, e.v)), ...compVals);
    const xOf = (i) => pL + (i / (entries.length - 1)) * iW;
    const yOf = (v) => pT + ((Math.min(depth + 1, v) - 1) / Math.max(1, maxV - 1)) * iH;
    const pts = entries.map((e, i) => `${xOf(i).toFixed(1)},${yOf(e.v).toFixed(1)}`).join(" ");
    const dots = entries
      .map((e, i) => {
        const cx = xOf(i), cy = yOf(e.v);
        const lbl = e.v > depth ? `>${depth}` : e.v;
        return `<circle cx="${cx}" cy="${cy}" r="4" fill="${e.v > 10 ? "#dc2626" : "#2563eb"}"></circle>
                <text x="${cx}" y="${cy - 7}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text)">${lbl}</text>
                ${i % 2 === 0 || i === entries.length - 1 ? `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="9.5" fill="var(--text-light)">${shortD(e.iso)}</text>` : ""}`;
      })
      .join("");
    svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">
      <line x1="${pL}" y1="${yOf(10)}" x2="${W - pR}" y2="${yOf(10)}" stroke="#f59e0b" stroke-dasharray="4,3" />
      <text x="${pL - 6}" y="${yOf(10) + 3}" text-anchor="end" font-size="9.5" fill="#d97706">T10</text>
      ${comps
        .map((c) => {
          const seg = entries
            .map((e, i) => {
              const v = k.cp && k.cp[c.key] ? k.cp[c.key][String(e.di)] : undefined;
              return v === undefined ? null : `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`;
            })
            .filter(Boolean);
          return seg.length > 1 ? `<polyline points="${seg.join(" ")}" fill="none" stroke="${c.color}" stroke-width="1.6" stroke-dasharray="5,3" />` : "";
        })
        .join("")}
      <polyline points="${pts}" fill="none" stroke="${CRV_COLOR}" stroke-width="2.4" />
      ${dots}
    </svg>
    <div class="legend"><span><i class="ldot" style="background:${CRV_COLOR}"></i>CareerViet</span>${comps.map((c) => `<span><i class="ldot" style="background:${c.color}"></i>${c.label}</span>`).join("")}</div>`;
  }

  document.getElementById("drawer-body").innerHTML = `
    <div class="drawer-hdr">
      <div>
        <div style="margin-bottom:4px"><span class="badge b-blue">${esc(cl ? cl.label : k.c)}</span> ${k.w ? '<span class="badge b-red">Sai URL</span>' : '<span class="badge b-green">Đúng URL</span>'}</div>
        <h2 style="margin:0;font-size:18px">${esc(k.k)}</h2>
        <div class="card-sub">Volume: <strong>${fmt(k.v)}</strong> · ${esc([k.i, k.l].filter(Boolean).join(" · ") || "—")}</div>
      </div>
      <button class="btn btn-surface btn-sm" onclick="closeDrawer()">✕ Đóng</button>
    </div>
    <div class="card" style="padding:14px">
      <div class="card-title" style="margin-bottom:6px">Biểu đồ Thứ hạng đầy đủ (SpySERP API)</div>
      ${svg}
    </div>
    <div class="card" style="padding:14px">
      <div class="card-title" style="margin-bottom:8px">Đối chiếu URL</div>
      <div style="margin-bottom:6px"><strong>URL Target:</strong><br/><a href="${esc(k.ut)}" target="_blank" style="color:var(--accent);word-break:break-all;font-size:12px">${esc(k.ut || "—")}</a></div>
      <div><strong>URL Google đang xếp:</strong><br/><a href="${esc(k.ur)}" target="_blank" style="color:${k.w ? "var(--red)" : "var(--green)"};word-break:break-all;font-size:12px">${esc(k.ur || "—")}</a></div>
    </div>
    <div class="card" style="padding:14px">
      <div class="card-title" style="margin-bottom:8px">Chi tiết từng lần quét (${entries.length} mốc)</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Ngày quét</th><th class="num">CareerViet</th>${comps.map((c) => `<th class="num">${c.short || c.label}</th>`).join("")}</tr></thead>
          <tbody>${entries
            .slice()
            .reverse()
            .map((e) => {
              const t = (v) => (v == null ? "—" : v > depth ? `>${depth}` : `#${v}`);
              const cc = comps.map((c) => `<td class="num">${t(k.cp && k.cp[c.key] ? k.cp[c.key][String(e.di)] : null)}</td>`).join("");
              return `<tr><td>${e.iso}</td><td class="num"><strong>${t(e.v)}</strong></td>${cc}</tr>`;
            })
            .join("")}</tbody>
        </table>
      </div>
    </div>`;
  document.getElementById("drawer-bg").classList.add("open");
}

function closeDrawer() {
  document.getElementById("drawer-bg").classList.remove("open");
}

function exportCsv() {
  const depth = DATA.meta.depth || 50;
  const dA = DATA.dates[DATE_A], dB = DATA.dates[DATE_B];
  const rr = (v) => (v == null ? "" : v > depth ? `>${depth}` : v);
  const headers = ["Cluster", "Keyword", "Volume", "Industry", "Location", `CRV ${dA}`, `CRV ${dB}`, "Delta", ...COMP.map((c) => `${c.short || c.label} ${dB}`), "WrongURL", "TargetURL", "RankingURL"];
  const rows = CURRENT_ROWS.map(({ k, a, b, delta }) => [
    k.c, k.k, k.v, k.i, k.l, rr(a), rr(b), delta ?? "",
    ...COMP.map((c) => rr(compAt(k, c.key, DATE_B))),
    k.w ? "YES" : "NO", k.ut, k.ur,
  ]);
  const csv = [headers, ...rows].map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `careerviet-rankings-${ACTIVE_SET}-${dB}.csv`;
  a.click();
  showToast(`⬇ Đã xuất ${rows.length} dòng CSV`);
}

document.addEventListener("DOMContentLoaded", init);
