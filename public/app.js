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

// Màu cố định theo brand, dùng chung cho mọi bảng / biểu đồ
const COMP = [
  { key: "topcv", label: "TopCV", color: "#16a34a" },
  { key: "vnw", label: "VietnamWorks", short: "VNW", color: "#7c3aed" },
  { key: "vl24h", label: "Vieclam24h", short: "VL24h", color: "#ea580c" },
];
const CRV_COLOR = "#1d4ed8";
const pctInt = (part, total) => (total ? Math.round((part / total) * 100) : null);
const brandDot = (color) => `<i class="ldot" style="background:${color};display:inline-block;margin-right:5px"></i>`;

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

// Tên bộ, ghi thêm (Desktop) cho bộ không đo trên mobile
const setLabel = (c) => c.label + (c.device === "Desktop" ? " (Desktop)" : "");

// Vị trí tốt nhất CRV từng đạt (trong Top 50) + ngày gần nhất đạt được
function bestOf(kw) {
  const depth = DATA.meta.depth || 50;
  let best = null, di = -1;
  Object.entries(kw.h).forEach(([i, v]) => {
    const idx = parseInt(i, 10);
    if (v > depth) return;
    if (best == null || v < best || (v === best && idx > di)) { best = v; di = idx; }
  });
  return best == null ? null : { pos: best, di };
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
  let meas = 0, t3 = 0, t5 = 0, t10 = 0, sum = 0, cnt = 0, out = 0, b11 = 0;
  kws.forEach((k) => {
    const v = getter(k);
    if (v == null) return;
    meas++;
    if (v > depth) { out++; return; }
    sum += v; cnt++;
    if (v <= 3) t3++;
    if (v <= 5) t5++;
    if (v <= 10) t10++;
    else b11++;
  });
  return {
    meas, out, t3, t5, t10, b11,
    avg: cnt ? +(sum / cnt).toFixed(1) : null,
    top3: pctInt(t3, meas),
    top5: pctInt(t5, meas),
    top10: pctInt(t10, meas),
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

// Tải lại data/rankings.json (GitHub Actions kéo SpySERP thứ 4 09:30 + lượt bù, xem sync-rankings.yml). manual = người bấm nút.
async function checkUpdate(manual) {
  const btn = document.getElementById("btn-sync");
  if (manual) {
    btn.disabled = true;
    btn.textContent = "↻ Đang kiểm...";
  }
  try {
    const res = await fetch(`data/rankings.json?ts=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const fresh = await res.json();
    if (fresh.meta.synced_at !== DATA.meta.synced_at) {
      const keepSet = ACTIVE_SET;
      DATA = fresh;
      ACTIVE_SET = DATA.clusters.some((c) => c.id === keepSet) ? keepSet : "all";
      setupControls();
      presetCompare("prev", true);
      renderAll();
      showToast(`✓ Đã có data mới, tới ngày ${shortD(latestDate())}`, 5000);
    } else if (manual) {
      showToast(`Chưa có lượt quét mới. Data tới ${shortD(latestDate())}, quét kế ${document.getElementById("m-next").textContent}. Cần ngay thì bấm ⚡ Kéo ngay.`, 7000);
    }
  } catch (err) {
    if (manual) showToast("⚠ Không tải được data: " + err.message, 5000);
  } finally {
    if (manual) {
      btn.disabled = false;
      btn.textContent = "↻ Cập nhật";
    }
  }
}

function latestDate() {
  return DATA.clusters.map((c) => c.latest).filter(Boolean).sort().pop() || DATA.dates[DATA.dates.length - 1];
}

// Trang đang mở thì tự kiểm data mới 10 phút / lần
setInterval(() => {
  if (DATA && document.visibilityState === "visible") checkUpdate(false);
}, 10 * 60 * 1000);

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
  document.getElementById("m-synced").textContent = (DATA.meta.synced_at || "—").replace(" GMT+7", "");
  document.getElementById("m-latest").textContent = shortD(latestDate());
  const running = DATA.clusters.reduce((s, c) => s + (c.running?.length || 0), 0);
  const nextC = DATA.clusters.map((c) => c.next_check).find(Boolean);
  document.getElementById("m-next").textContent = running ? `Đang quét ${running} bộ` : nextC || "—";

  const pills = document.getElementById("set-pills");
  const pill = (c) =>
    `<button class="set-pill ${ACTIVE_SET === c.id ? "active" : ""}" onclick="selectSet('${c.id}')">${esc(c.label)} (${fmt(c.kw_count)})</button>`;
  const sets = VIEW === "ind" ? DATA.clusters.filter((c) => IND_SET_IDS.includes(c.id)) : DATA.clusters;
  const total = sets.reduce((s, c) => s + (c.kw_count || 0), 0);
  const groups = SET_GROUPS.map((g) => ({ ...g, cs: sets.filter((c) => g.test(c.id)) })).filter((g) => g.cs.length);
  pills.innerHTML =
    `<div class="pill-group"><span class="pill-group-lbl">Tất cả</span><button class="set-pill ${ACTIVE_SET === "all" ? "active" : ""}" onclick="selectSet('all')">Tất cả ${sets.length} bộ (${fmt(total)})</button></div>` +
    groups.map((g) => `<div class="pill-group">${VIEW === "ind" ? "" : `<span class="pill-group-lbl">${g.label}</span>`}${g.cs.map(pill).join("")}</div>`).join("");

  populateDateSelects();
}

function populateDateSelects() {
  const avail = getAvailableDates(ACTIVE_SET);
  const selA = document.getElementById("sel-date-a");
  const selB = document.getElementById("sel-date-b");
  // ô Hiện tại: mốc mới nhất ghi «mới nhất» (số bộ đã quét hiện ở nhãn HIỆN TẠI, xem updateCompareUI)
  const newest = avail[avail.length - 1];
  const tagOf = (di) => (di === newest ? " · mới nhất" : "");
  const opts = (markLatest) => avail
    .map((di) => `<option value="${di}">${shortD(DATA.dates[di])} (${DATA.dates[di]})${markLatest ? tagOf(di) : ""}${isAnomalous(ACTIVE_SET, di) ? " ⚠ bất thường" : ""}</option>`)
    .join("");
  selA.innerHTML = opts(false);
  selB.innerHTML = opts(true);
  if (!avail.includes(DATE_B)) DATE_B = avail[avail.length - 1];
  if (!avail.includes(DATE_A) || DATE_A >= DATE_B) DATE_A = avail[Math.max(0, avail.length - 2)];
  selA.value = String(DATE_A);
  selB.value = String(DATE_B);
  updateCompareUI();
}

function selectSet(setId) {
  ACTIVE_SET = setId;
  IND_PAGE = 1;
  PAGE = 1;
  setupControls();
  presetCompare("prev", true);
  renderAll();
}

// Cặp mốc {a, b} của từng nút chọn nhanh (không đổi state) — dùng cho cả bấm nút lẫn tô nút đang bật
function presetDates(mode) {
  const avail = getAvailableDates(ACTIVE_SET);
  if (avail.length < 2) return null;
  // For "all", pick latest common date (>=5 sets) so comparison is apples-to-apples
  const counts = {};
  DATA.clusters.forEach((c) => c.dates.forEach((di) => (counts[di] = (counts[di] || 0) + 1)));
  const fullDates = ACTIVE_SET === "all" ? avail.filter((di) => (counts[di] || 0) >= 5) : avail;
  const b = fullDates.length ? fullDates[fullDates.length - 1] : avail[avail.length - 1];
  let a = null;
  if (mode === "prev") {
    const pos = fullDates.indexOf(b);
    a = pos > 0 ? fullDates[pos - 1] : avail[Math.max(0, avail.length - 2)];
    // bỏ qua mốc A có cảnh báo bất thường (vd lượt quét 03/12), lùi về mốc bình thường gần nhất
    for (let p = pos - 1; p >= 0; p--) {
      if (!isAnomalous(ACTIVE_SET, fullDates[p])) { a = fullDates[p]; break; }
    }
  } else if (mode === "oct15") {
    a = avail.find((di) => DATA.dates[di] >= "2026-10-15") ?? avail[0];
  } else if (mode === "oct22") {
    a = avail.find((di) => DATA.dates[di] >= "2026-10-22") ?? avail[0];
  }
  return { a, b };
}

function presetCompare(mode, silent = false) {
  const p = presetDates(mode);
  if (!p) return;
  DATE_A = p.a;
  DATE_B = p.b;
  document.getElementById("sel-date-a").value = String(DATE_A);
  document.getElementById("sel-date-b").value = String(DATE_B);
  if (!silent) renderAll();
}

// Tô nút chọn nhanh khớp cặp mốc đang xem; báo khi «Hiện tại» không phải lượt quét mới nhất
function updateCompareUI() {
  document.querySelectorAll(".dc-preset").forEach((btn) => {
    const p = presetDates(btn.dataset.preset);
    btn.classList.toggle("active", !!p && p.a === DATE_A && p.b === DATE_B);
  });
  // «chưa phải mới nhất» chỉ khi còn ngày mới hơn; đang xem ngày mới nhất mà SpySERP chưa quét đủ bộ thì ghi số bộ đã quét
  const avail = getAvailableDates(ACTIVE_SET);
  const stale = DATE_B !== avail[avail.length - 1];
  const sc = stale ? "" : scannedSets(DATE_B);
  const boxNew = document.querySelector(".dc-new");
  if (boxNew) boxNew.classList.toggle("not-latest", stale);
  const note = document.getElementById("dc-new-note");
  if (note) note.textContent = stale ? "(chưa phải mới nhất)" : sc ? `(${sc} bộ đã quét)` : "";
}

// Bộ «Tất cả»: ngày `di` mới có bao nhiêu bộ quét xong, dạng "5/8"; đủ bộ hoặc đang xem 1 bộ thì trả ""
function scannedSets(di) {
  if (ACTIVE_SET !== "all") return "";
  const cs = DATA.clusters.filter((c) => VIEW !== "ind" || IND_SET_IDS.includes(c.id)); // tab Ngành nghề chỉ tính 3 bộ
  const n = cs.filter((c) => c.dates.includes(di)).length;
  return n < cs.length ? `${n}/${cs.length}` : "";
}

function onDateChange() {
  DATE_A = parseInt(document.getElementById("sel-date-a").value, 10);
  DATE_B = parseInt(document.getElementById("sel-date-b").value, 10);
  // Mốc cũ phải trước Hiện tại: trùng hoặc sau thì lùi Mốc cũ về lượt quét liền trước
  if (DATE_A >= DATE_B) {
    const prev = getAvailableDates(ACTIVE_SET).filter((di) => di < DATE_B);
    if (prev.length) {
      DATE_A = prev[prev.length - 1];
      document.getElementById("sel-date-a").value = String(DATE_A);
    }
  }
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
  let up = 0, down = 0, dropT3 = 0, enterT3 = 0, dropT10 = 0, dropOut = 0, wrong = 0;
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
      if (a > 3 && b <= 3) enterT3++;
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
    up, down, dropT3, enterT3, dropT10, dropOut, wrong,
    volIndex: absDeltaCnt ? +(absDeltaSum / absDeltaCnt).toFixed(2) : 0,
  };
}

function renderAll() {
  const kws = ACTIVE_SET === "all" ? DATA.keywords : DATA.keywords.filter((k) => k.c === ACTIVE_SET);
  const st = evalSetStats(kws, DATE_A, DATE_B);
  const dA = shortD(DATA.dates[DATE_A]);
  const dB = shortD(DATA.dates[DATE_B]);
  const depth = DATA.meta.depth || 50;

  document.getElementById("th-delta").textContent = `Δ ${dA}→${dB}`;
  updateCompareUI();

  // KPI Strip: Tổng KW · Top 3 / tổng · Biến động Top 3 · Vị trí TB · Sai URL
  const avgDiff = st.avgA != null && st.avgB != null ? +(st.avgB - st.avgA).toFixed(2) : null;
  const avgBadge = avgDiff == null ? "" : `<span class="badge ${avgDiff > 0 ? "b-red" : avgDiff < 0 ? "b-green" : "b-muted"}">${avgDiff > 0 ? "▼ +" : avgDiff < 0 ? "▲ " : ""}${avgDiff}</span>`;
  const t3Pct = pctInt(st.t3B, st.n) ?? 0;
  const wrongPct = pctInt(st.wrong, st.n) ?? 0;
  const t3Net = st.t3B - st.t3A;

  document.getElementById("kpi-strip").innerHTML = `
    <div class="kpi kpi-split">
      <div>
        <div class="kpi-lbl">Tổng keyword</div>
        <div class="kpi-val">${fmt(st.n)}</div>
      </div>
      <div>
        <div class="kpi-lbl" title="Cộng Search volume của các keyword đang xem (keyword chưa có volume tính 0)">Tổng volume</div>
        <div class="kpi-val">${fmt(kws.reduce((s, k) => s + (k.v || 0), 0))}</div>
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Top 3 / Tổng keyword (${dB})</div>
      <div class="kpi-val">${fmt(st.t3B)} <span style="font-size:15px;color:var(--text-light)">/ ${fmt(st.n)}</span> <span class="badge b-green">${t3Pct}%</span></div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Biến động Top 3 (${dA} → ${dB})</div>
      <div class="kpi-val"><span class="${t3Net > 0 ? "up" : t3Net < 0 ? "down" : ""}">${t3Net > 0 ? "+" : ""}${fmt(t3Net)}</span> <span class="badge b-muted" title="Số KW vào Top 3 / rớt khỏi Top 3"><span class="up">↑${fmt(st.enterT3)}</span>&nbsp;<span class="down">↓${fmt(st.dropT3)}</span></span></div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Vị trí trung bình (${dB})</div>
      <div class="kpi-val">${st.avgB ?? "—"} ${avgBadge}</div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Sai URL / Cannibalization</div>
      <div class="kpi-val">${fmt(st.wrong)} <span class="badge ${wrongPct >= 25 ? "b-red" : "b-amber"}">${wrongPct}%</span></div>
    </div>`;

  renderCompTable();
  renderIndTable();
  renderTrendChart(kws);
  renderDistChart(kws);
  renderSetsTable();
  renderMovers(kws);
  renderKwTable();
}

function renderCompTable() {
  const dA = shortD(DATA.dates[DATE_A]);
  document.getElementById("cmp-date-b").textContent = shortD(DATA.dates[DATE_B]);
  document.getElementById("cmp-date-a").textContent = dA;
  // Tăng giảm = chênh lệch tỉ trọng (điểm %) so với mốc A
  const chg = (b, a) => {
    if (b == null || a == null) return "";
    const d = b - a;
    if (d === 0) return '<span class="chg flat">0%</span>';
    return `<span class="chg ${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"}${Math.abs(d)}%</span>`;
  };
  const metrics = [["top3", "Top 3"], ["top5", "Top 5"], ["top10", "Top 10"]];

  const sets = ACTIVE_SET === "all" ? DATA.clusters : DATA.clusters.filter((c) => c.id === ACTIVE_SET);
  const warn = (c) =>
    [DATE_A, DATE_B]
      .map((di) => ((c.anomalies || {})[String(di)] || []).map((t) => `<div style="font-size:11px;color:#b45309">⚠ ${shortD(DATA.dates[di])}: ${esc(t)}</div>`).join(""))
      .join("");

  document.getElementById("tbl-comp").innerHTML = sets
    .map((c) => {
      const kws = DATA.keywords.filter((k) => k.c === c.id);
      const comps = compsOf(c.id);
      const doms = [{ key: "crv" }].concat(COMP);
      const stats = doms.map((d) => {
        if (d.key !== "crv" && !comps.some((x) => x.key === d.key)) return null;
        const get = (di) => (k) => (d.key === "crv" ? rankAt(k, di) : compAt(k, d.key, di));
        return { B: domStats(kws, get(DATE_B)), A: domStats(kws, get(DATE_A)) };
      });
      return metrics
        .map(([m, lbl], mi) => {
          const head =
            mi === 0
              ? `<td rowspan="3" class="grp-cell"><strong class="clickable" onclick="selectSet('${c.id}')">${esc(setLabel(c))}</strong></td>
                 <td rowspan="3" class="num grp-cell">${fmt(kws.length)}</td>`
              : "";
          const cells = stats
            .map((st) =>
              !st
                ? '<td class="num"><span class="flat">Chưa khai</span></td>'
                : !st.B.meas
                ? '<td class="num"><span class="flat">—</span></td>'
                : `<td class="num"><strong>${st.B[m]}%</strong> ${chg(st.B[m], st.A[m])}</td>`
            )
            .join("");
          return `<tr class="${mi === 0 ? "grp-first" : ""}">${head}<td class="metric-lbl">${lbl}</td>${cells}</tr>`;
        })
        .join("");
    })
    .join("");
}

// ---------- Tab ngành ----------
let VIEW = "kw";
let IND_CHIP = "all";
let IND_FILTER = ""; // tab Ngành nghề: ngành đang xem ở bảng chi tiết keyword
// Nhóm intent cho hàng chọn bộ; tab Ngành nghề chỉ dùng 3 bộ có intent ngành nghề
const IND_SET_IDS = ["title", "title_location", "company"];
const SET_GROUPS = [
  { label: "Job Listing", test: (id) => !["blog", "tool"].includes(id) },
  { label: "Blog", test: (id) => id === "blog" },
  { label: "Tool / CV", test: (id) => id === "tool" },
];
let IND_PAGE = 1;
const IND_SIZE = 20;

function setView(v) {
  VIEW = v;
  document.body.classList.toggle("view-ind", v === "ind");
  document.querySelectorAll(".view-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  if (v === "ind" && ACTIVE_SET !== "all" && !IND_SET_IDS.includes(ACTIVE_SET)) {
    ACTIVE_SET = "all";
    IND_PAGE = 1;
    setupControls();
    presetCompare("prev", true);
    renderAll();
    return;
  }
  setupControls();
  PAGE = 1;
  if (v === "ind") renderIndTable();
  renderKwTable();
}

function setIndChip(c) {
  IND_CHIP = c;
  IND_PAGE = 1;
  document.querySelectorAll("[data-ichip]").forEach((b) => b.classList.toggle("active", b.dataset.ichip === c));
  PAGE = 1;
  renderIndTable();
  renderKwTable();
}

// Bấm 1 ngành: sang tab Ranking keyword, lọc bảng chi tiết theo ngành đó
// Bấm 1 ngành: lọc bảng chi tiết keyword ngay bên dưới theo đúng ngành đó (bấm lại để bỏ lọc)
function openIndustry(name) {
  IND_FILTER = IND_FILTER === name ? "" : name;
  PAGE = 1;
  renderIndTable();
  renderKwTable();
  if (IND_FILTER) document.getElementById("card-kws").scrollIntoView({ behavior: "smooth", block: "start" });
}

function clearIndFilter() {
  IND_FILTER = "";
  PAGE = 1;
  renderIndTable();
  renderKwTable();
}

function renderIndTable() {
  const inds = DATA.industries || { focus14: [], all: [] };
  const f14 = new Set(inds.focus14);
  document.getElementById("ind-date-b").textContent = shortD(DATA.dates[DATE_B]);
  document.getElementById("ind-date-a").textContent = shortD(DATA.dates[DATE_A]);
  // Chỉ 3 bộ có intent ngành nghề: Title, Title × Location, Company (theo bộ đang chọn ở hàng trên)
  const base = DATA.keywords.filter((k) => (ACTIVE_SET === "all" ? IND_SET_IDS.includes(k.c) : k.c === ACTIVE_SET));
  const byInd = {};
  base.forEach((k) => (k.n || []).forEach((n) => (byInd[n] = byInd[n] || []).push(k)));
  const q = (document.getElementById("ind-q").value || "").trim().toLowerCase();

  let rows = (IND_CHIP === "f14" ? inds.focus14 : inds.all)
    .filter((n) => !q || n.toLowerCase().includes(q))
    .map((n) => {
      const kws = byInd[n] || [];
      const crvB = domStats(kws, (k) => rankAt(k, DATE_B));
      const crvA = domStats(kws, (k) => rankAt(k, DATE_A));
      const comp = Object.fromEntries(COMP.map((c) => [c.key, domStats(kws, (k) => compAt(k, c.key, DATE_B))]));
      return { n, kws, vol: kws.reduce((s, k) => s + (k.v || 0), 0), crvB, crvA, comp };
    });

  const sort = document.getElementById("ind-sort").value;
  const t3 = (r) => (r.crvB.top3 == null ? -1 : r.crvB.top3);
  const gap = (r) => (r.comp.topcv.top3 == null || r.crvB.top3 == null ? -999 : r.comp.topcv.top3 - r.crvB.top3);
  const t3v = (st) => (st.meas ? st.top3 : null);
  if (sortByCol("ind", rows, {
    name: (r) => r.n, f14: (r) => (f14.has(r.n) ? 1 : 0), vol: (r) => (r.kws.length ? r.vol : null), kw: (r) => r.kws.length,
    t3n: (r) => (r.crvB.meas ? r.crvB.t3 : null), t3: (r) => t3v(r.crvB),
    c0: (r) => t3v(r.comp[COMP[0].key]), c1: (r) => t3v(r.comp[COMP[1].key]), c2: (r) => t3v(r.comp[COMP[2].key]),
  }));
  else if (sort === "vol" || sort === "col") rows.sort((a, b) => b.vol - a.vol);
  else if (sort === "t3_desc") rows.sort((a, b) => t3(b) - t3(a) || b.vol - a.vol);
  else if (sort === "t3_asc") rows.sort((a, b) => (t3(a) < 0 ? 999 : t3(a)) - (t3(b) < 0 ? 999 : t3(b)) || b.vol - a.vol);
  else if (sort === "gap_topcv") rows.sort((a, b) => gap(b) - gap(a) || b.vol - a.vol);
  else if (sort === "kw") rows.sort((a, b) => b.kws.length - a.kws.length);
  else rows.sort((a, b) => a.n.localeCompare(b.n, "vi"));

  const maxP = Math.max(1, Math.ceil(rows.length / IND_SIZE));
  if (IND_PAGE > maxP) IND_PAGE = maxP;
  const start = (IND_PAGE - 1) * IND_SIZE;
  const chg = (b, a) => {
    if (b == null || a == null) return "";
    const d = b - a;
    if (d === 0) return '<span class="chg flat">0%</span>';
    return `<span class="chg ${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"}${Math.abs(d)}%</span>`;
  };
  const pct = (st) => (st.meas ? `${st.top3}%` : '<span class="flat">—</span>');

  document.getElementById("tbl-ind").innerHTML =
    rows
      .slice(start, start + IND_SIZE)
      .map(
        (r, i) => `
      <tr class="clickable${IND_FILTER === r.n ? " row-sel" : ""}" onclick="openIndustry('${esc(r.n).replace(/'/g, "\\'")}')" title="Xem keyword của ngành này">
        <td class="num" style="color:var(--text-light)">${start + i + 1}</td>
        <td><strong>${esc(r.n)}</strong></td>
        <td class="f14-col">${f14.has(r.n) ? '<span class="f14-yes">✔</span>' : ""}</td>
        <td class="num">${r.kws.length ? fmt(r.vol) : '<span class="flat">—</span>'}</td>
        <td class="num">${r.kws.length ? fmt(r.kws.length) : '<span class="flat">0</span>'}</td>
        <td class="num">${r.crvB.meas ? fmt(r.crvB.t3) : '<span class="flat">—</span>'}</td>
        <td class="num">${r.crvB.meas ? `<strong>${r.crvB.top3}%</strong> ${chg(r.crvB.top3, r.crvA.top3)}` : '<span class="flat">—</span>'}</td>
        ${COMP.map((c) => `<td class="num">${pct(r.comp[c.key])}</td>`).join("")}
      </tr>`
      )
      .join("") || '<tr><td colspan="10" style="text-align:center;color:var(--text-light)">Không có ngành phù hợp</td></tr>';

  document.getElementById("pg-ind").innerHTML =
    rows.length > IND_SIZE
      ? `<div>${start + 1}–${Math.min(start + IND_SIZE, rows.length)} / ${rows.length} ngành nghề</div>
         <div style="display:flex;gap:6px">${Array.from({ length: maxP }, (_, i) => `<button class="btn btn-sm ${i + 1 === IND_PAGE ? "btn-primary" : "btn-surface"}" onclick="IND_PAGE=${i + 1};renderIndTable()">${i + 1}</button>`).join("")}</div>`
      : `<div>${rows.length} ngành nghề</div>`;
  paintSortHeads();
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
      top3: pctInt(t3, meas),
      top10: pctInt(t10, meas),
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
      return { avg: cnt ? +(sum / cnt).toFixed(2) : null, top3: pctInt(t3, meas), top10: pctInt(t10, meas), out }[TREND_METRIC];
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
      // vòng màu khớp thanh So sánh: cam = Mốc cũ, xanh dương = Hiện tại
      const ring = p.di === DATE_B ? "var(--accent)" : p.di === DATE_A ? "var(--amber)" : "";
      return `${ring ? `<circle cx="${cx}" cy="${cy}" r="9.5" fill="none" stroke="${ring}" stroke-width="2.4"><title>${p.di === DATE_B ? "Hiện tại" : "Mốc cũ"}: ${p.lbl}</title></circle>` : ""}<circle cx="${cx}" cy="${cy}" r="${hi ? 5.5 : 3.8}" fill="${hi ? col : "var(--surface)"}" stroke="${col}" stroke-width="2.2">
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
      return `<polyline points="${seg.join(" ")}" fill="none" stroke="${s.c.color}" stroke-width="2.2" stroke-linejoin="round" />${dts}`;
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
    comps.map((c) => `<span><i class="ldot" style="background:${c.color}"></i>${c.label}</span>`).join("") +
    (DATA.milestones || [])
      .map((m) => `<span><strong style="color:#d97706">${esc(m.label)}:</strong> ${esc(m.title)}</span>`)
      .join("");
}

function renderDistChart(kws) {
  const depth = DATA.meta.depth || 50;
  document.getElementById("dist-date").textContent = shortD(DATA.dates[DATE_B]);
  const doms = [{ key: "crv", label: "CareerViet", color: CRV_COLOR }].concat(compsOf(ACTIVE_SET));
  const rows = doms.map((d) => {
    const st = domStats(kws, (k) => (d.key === "crv" ? rankAt(k, DATE_B) : compAt(k, d.key, DATE_B)));
    return { d, st };
  });
  if (!sortByCol("dist", rows, {
    dom: (r) => r.d.label, avg: (r) => r.st.avg, t3: (r) => r.st.t3, t5: (r) => r.st.t5 - r.st.t3, t10: (r) => r.st.t10 - r.st.t5,
    b11: (r) => r.st.b11, out: (r) => r.st.out, meas: (r) => r.st.meas,
  })) rows.sort((a, b) => b.st.t3 - a.st.t3);
  document.getElementById("chart-dist").innerHTML = `
    <div class="table-wrap">
      <table class="tbl-compact">
        <thead><tr>
          <th data-sort="dist:dom" data-text>Domain</th><th class="num" data-sort="dist:avg">Vị trí TB</th><th class="num" data-sort="dist:t3">Top 1–3</th><th class="num" data-sort="dist:t5">Top 4–5</th>
          <th class="num" data-sort="dist:t10">Top 6–10</th><th class="num" data-sort="dist:b11">Top 11–${depth}</th><th class="num" data-sort="dist:out">Ngoài ${depth}</th><th class="num" data-sort="dist:meas">Tổng KW</th>
        </tr></thead>
        <tbody>${rows
          .map(
            ({ d, st }) => `<tr>
          <td style="white-space:nowrap">${brandDot(d.color)}<strong>${d.label}</strong></td>
          <td class="num">${st.avg ?? "—"}</td>
          <td class="num"><strong>${fmt(st.t3)}</strong></td>
          <td class="num">${fmt(st.t5 - st.t3)}</td>
          <td class="num">${fmt(st.t10 - st.t5)}</td>
          <td class="num">${fmt(st.b11)}</td>
          <td class="num">${fmt(st.out)}</td>
          <td class="num">${fmt(st.meas)}</td>
        </tr>`
          )
          .join("")}</tbody>
      </table>
    </div>`;
  paintSortHeads();
}

function renderSetsTable() {
  const card = document.getElementById("card-sets");
  if (card) card.style.display = ACTIVE_SET === "all" ? "" : "none";
  if (ACTIVE_SET !== "all") return;
  const setRows = DATA.clusters.map((c) => ({ c, st: evalSetStats(DATA.keywords.filter((k) => k.c === c.id), DATE_A, DATE_B) }));
  sortByCol("sets", setRows, {
    name: (r) => setLabel(r.c), latest: (r) => r.c.latest || "", kw: (r) => r.c.kw_count, avg: (r) => r.st.avgB,
    t3: (r) => r.st.t3B, t10: (r) => r.st.t10B, out: (r) => r.st.outB, up: (r) => r.st.up - r.st.down,
    vol: (r) => r.st.volIndex, wrong: (r) => r.st.wrong,
  });
  document.getElementById("tbl-sets").innerHTML = setRows
    .map(({ c, st }) => {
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
        <td><strong>${esc(setLabel(c))}</strong></td>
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
  paintSortHeads();
}

let MOVERS = { losers: [], gainers: [] };
const MOVER_PAGE = { losers: 1, gainers: 1 };
const MOVER_TOTAL = 20;
const MOVER_SIZE = 10;

function renderMovers(kws) {
  const depth = DATA.meta.depth || 50;
  const items = [];
  kws.forEach((k) => {
    const a = rankAt(k, DATE_A);
    const b = rankAt(k, DATE_B);
    if (a == null || b == null) return;
    const va = a > depth ? depth + 1 : a;
    const vb = b > depth ? depth + 1 : b;
    const delta = vb - va; // + = tụt, - = tăng
    if (delta === 0) return;
    items.push({ k, a, b, delta });
  });
  // Lấy 20 KW volume cao nhất mỗi chiều
  const byVol = (x, y) => (y.k.v || 0) - (x.k.v || 0) || Math.abs(y.delta) - Math.abs(x.delta);
  MOVERS = {
    losers: items.filter((x) => x.delta > 0).sort(byVol).slice(0, MOVER_TOTAL),
    gainers: items.filter((x) => x.delta < 0).sort(byVol).slice(0, MOVER_TOTAL),
  };
  MOVER_PAGE.losers = 1;
  MOVER_PAGE.gainers = 1;
  renderMoverList("losers");
  renderMoverList("gainers");
}

function renderMoverList(which) {
  const depth = DATA.meta.depth || 50;
  const clMap = Object.fromEntries(DATA.clusters.map((c) => [c.id, c.label]));
  const rTxt = (v) => (v > depth ? `>${depth}` : v);
  const isLoser = which === "losers";
  const arr = MOVERS[which].slice(); // giữ thứ tự gốc (volume cao nhất) khi chưa chọn cột
  sortByCol(which, arr, {
    kw: (x) => x.k.k, set: (x) => clMap[x.k.c] || x.k.c, v: (x) => x.k.v ?? null,
    b: (x) => Math.min(x.b, depth + 1), d: (x) => Math.abs(x.delta),
  });
  const maxP = Math.max(1, Math.ceil(arr.length / MOVER_SIZE));
  const p = Math.min(MOVER_PAGE[which], maxP);
  const start = (p - 1) * MOVER_SIZE;
  document.getElementById(`tbl-${which}`).innerHTML =
    arr
      .slice(start, start + MOVER_SIZE)
      .map(
        (x, i) => `
      <tr class="clickable" onclick="openDrawerByKw('${esc(x.k.c)}','${esc(x.k.k).replace(/'/g, "\\'")}')">
        <td class="num" style="color:var(--text-light)">${start + i + 1}</td>
        <td><strong>${esc(x.k.k)}</strong></td>
        <td><span class="badge b-muted">${esc((clMap[x.k.c] || x.k.c).replace(/^\d+\.\d*\s*/, ""))}</span></td>
        <td class="num">${fmt(x.k.v)}</td>
        <td class="num">${rTxt(x.a)} → <strong>${rTxt(x.b)}</strong></td>
        <td class="num"><span class="badge ${isLoser ? "b-red" : "b-green"}">${isLoser ? "▼ " + x.delta : "▲ " + Math.abs(x.delta)}</span></td>
      </tr>`
      )
      .join("") || '<tr><td colspan="6" style="text-align:center;color:var(--text-light)">Không có biến động</td></tr>';
  document.getElementById(`pg-${which}`).innerHTML =
    arr.length > MOVER_SIZE
      ? `<div>${start + 1}–${Math.min(start + MOVER_SIZE, arr.length)} / ${arr.length}</div>
         <div style="display:flex;gap:6px">${Array.from({ length: maxP }, (_, i) => `<button class="btn btn-sm ${i + 1 === p ? "btn-primary" : "btn-surface"}" onclick="MOVER_PAGE.${which}=${i + 1};renderMoverList('${which}')">${i + 1}</button>`).join("")}</div>`
      : "";
  paintSortHeads();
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

// ---------- Sắp xếp theo đầu cột ----------
// <th data-sort="bảng:cột">: bấm lần 1 cao → thấp (cột chữ: A → Z), bấm lại đảo chiều. Ô trống luôn nằm cuối.
// Dropdown «Sắp xếp» vẫn dùng được: chọn dropdown thì bỏ sort đầu cột của bảng đó.
const COL_SORT = {}; // bảng -> { key, dir: "desc" | "asc" }
const SORT_RERENDER = {
  ind: () => { IND_PAGE = 1; renderIndTable(); },
  kw: () => resetPageAndRenderTable(),
  sets: () => renderSetsTable(),
  dist: () => renderDistChart(ACTIVE_SET === "all" ? DATA.keywords : DATA.keywords.filter((k) => k.c === ACTIVE_SET)),
  losers: () => { MOVER_PAGE.losers = 1; renderMoverList("losers"); },
  gainers: () => { MOVER_PAGE.gainers = 1; renderMoverList("gainers"); },
};
const SORT_SELECT = { ind: "ind-sort", kw: "f-sort" };

// Sắp `rows` theo cột đang chọn của bảng `tbl`; trả false nếu bảng chưa chọn cột (để dùng sort mặc định / dropdown)
function sortByCol(tbl, rows, getters) {
  const s = COL_SORT[tbl];
  const g = s && getters[s.key];
  if (!g) return false;
  const m = s.dir === "asc" ? 1 : -1;
  rows.sort((x, y) => {
    const a = g(x), b = g(y);
    if (a == null || a === "") return b == null || b === "" ? 0 : 1;
    if (b == null || b === "") return -1;
    return (typeof a === "string" ? a.localeCompare(b, "vi") : a - b) * m;
  });
  return true;
}

document.addEventListener("click", (e) => {
  const th = e.target.closest("th[data-sort]");
  if (!th) return;
  const [tbl, key] = th.dataset.sort.split(":");
  const cur = COL_SORT[tbl];
  const first = th.hasAttribute("data-text") ? "asc" : "desc";
  COL_SORT[tbl] = { key, dir: cur && cur.key === key ? (cur.dir === "desc" ? "asc" : "desc") : first };
  if (SORT_SELECT[tbl]) document.getElementById(SORT_SELECT[tbl]).value = "col";
  SORT_RERENDER[tbl]();
});

// Mũi tên trên đầu cột: ↕ xám mờ khi chưa chọn, ▼ / ▲ màu xanh ở cột đang sắp
function paintSortHeads() {
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    const [tbl, key] = th.dataset.sort.split(":");
    const s = COL_SORT[tbl];
    const on = s && s.key === key;
    let ic = th.querySelector(":scope > .sort-ic");
    if (!ic) {
      ic = document.createElement("span");
      ic.className = "sort-ic";
      th.appendChild(ic);
      th.title = th.title ? th.title + " · Bấm để sắp xếp" : "Bấm để sắp xếp";
    }
    ic.textContent = on ? (s.dir === "desc" ? "▼" : "▲") : "↕";
    th.classList.toggle("sort-on", !!on);
  });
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

  // 3 mốc gần nhất (tính tới mốc B) của bộ đang xem, xếp mới nhất trước: ngay sau Best Pos là ngày mới nhất → cũ nhất
  const KW_COLS = getAvailableDates(ACTIVE_SET).filter((di) => di <= DATE_B).slice(-3).reverse();
  KW_COLS.forEach((di, i) => {
    const th = document.getElementById(`th-d${i}`);
    if (th) th.textContent = shortD(DATA.dates[di]) + (isAnomalous(ACTIVE_SET, di) ? " ⚠" : "");
  });
  for (let i = KW_COLS.length; i < 3; i++) {
    const th = document.getElementById(`th-d${i}`);
    if (th) th.textContent = "—";
  }

  // Tab Ngành nghề: chỉ 3 bộ có intent ngành nghề, lọc thêm theo ngành đang chọn
  const inInd = VIEW === "ind";
  const F14_SET = new Set((DATA.industries || {}).focus14 || []);
  const base = DATA.keywords.filter(
    (k) =>
      (ACTIVE_SET === "all" ? !inInd || IND_SET_IDS.includes(k.c) : k.c === ACTIVE_SET) &&
      (!inInd ||
        (IND_FILTER ? (k.n || []).includes(IND_FILTER) : IND_CHIP !== "f14" || (k.n || []).some((n) => F14_SET.has(n))))
  );
  document.getElementById("kw-ind-tag").innerHTML =
    inInd && IND_FILTER
      ? `<span class="ind-tag">Ngành: ${esc(IND_FILTER)} <button onclick="clearIndFilter()" title="Bỏ lọc ngành">✕</button></span>`
      : inInd && IND_CHIP === "f14" ? '<span class="ind-tag">14 ngành ưu tiên</span>' : "";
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
      const best = bestOf(k);
      return { k, a, b, delta, cps, bestC, gap, best };
    })
    .filter(({ k, a, b, delta, gap }) => {
      if (q && !`${k.k} ${k.ur} ${k.ut} ${k.l} ${(k.n || []).join(" ")}`.toLowerCase().includes(q)) return false;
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

  const rk = (v) => (v == null ? null : Math.min(v, depth + 1)); // >50 tính là 51 khi sắp
  if (sortByCol("kw", CURRENT_ROWS, {
    kw: (x) => x.k.k, set: (x) => clMap[x.k.c] || x.k.c, ind: (x) => (x.k.n || []).join(", "), v: (x) => x.k.v ?? null,
    best: (x) => (x.best ? x.best.pos : null),
    d0: (x) => (KW_COLS[0] == null ? null : rk(rankAt(x.k, KW_COLS[0], false))),
    d1: (x) => (KW_COLS[1] == null ? null : rk(rankAt(x.k, KW_COLS[1], false))),
    d2: (x) => (KW_COLS[2] == null ? null : rk(rankAt(x.k, KW_COLS[2], false))),
    delta: (x) => x.delta, c0: (x) => rk(x.cps[0]), c1: (x) => rk(x.cps[1]), c2: (x) => rk(x.cps[2]),
    url: (x) => x.k.ur || x.k.ut || "",
  }));
  else if (sort === "vol" || sort === "col") CURRENT_ROWS.sort((x, y) => (y.k.v || 0) - (x.k.v || 0));
  else if (sort === "drop") CURRENT_ROWS.sort((x, y) => (y.delta ?? -999) - (x.delta ?? -999));
  else if (sort === "gain") CURRENT_ROWS.sort((x, y) => (x.delta ?? 999) - (y.delta ?? 999));
  else if (sort === "rank") CURRENT_ROWS.sort((x, y) => (x.b ?? 999) - (y.b ?? 999));
  else if (sort === "best_gap") CURRENT_ROWS.sort((x, y) => ((y.b != null && y.best ? Math.min(y.b, depth + 1) - y.best.pos : -999) - (x.b != null && x.best ? Math.min(x.b, depth + 1) - x.best.pos : -999)) || (y.k.v || 0) - (x.k.v || 0));
  else if (sort === "gap") CURRENT_ROWS.sort((x, y) => (y.gap ?? -999) - (x.gap ?? -999) || (y.k.v || 0) - (x.k.v || 0));

  const total = CURRENT_ROWS.length;
  const maxP = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (PAGE > maxP) PAGE = maxP;
  const start = (PAGE - 1) * PAGE_SIZE;
  const slice = CURRENT_ROWS.slice(start, start + PAGE_SIZE);
  const rTxt = (v) => (v == null ? "—" : v > depth ? `<span class="badge b-red">&gt;${depth}</span>` : v <= 3 ? `<span class="badge b-green">#${v}</span>` : `#${v}`);

  document.getElementById("tbl-kws").innerHTML = slice
    .map(({ k, a, b, delta, cps, best }, i) => {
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
        <td class="kw-cell"><strong class="clamp2" title="${esc(k.k)}">${esc(k.k)}</strong>${k.l ? `<div class="kw-loc">${esc(k.l)}</div>` : ""}${k.mv ? `<div class="kw-xs" title="Keyword đang được quét ở dự án SpySERP của bộ khác">${k.mv.startsWith("bản cũ") ? "Gộp lịch sử " : "Lịch sử từ dự án "}${esc(k.mv)}</div>` : ""}${k.xs ? `<div class="kw-xs" title="Keyword bổ sung từ bộ Ưu tiên, ranking lấy từ dự án SpySERP Ưu tiên (chưa có số đối thủ)">Quét tới ${k.xs.slice(8, 10)}/${k.xs.slice(5, 7)} · bộ Ưu tiên</div>` : ""}</td>
        <td class="nowrap"><span class="badge b-blue">${esc((clMap[k.c] || k.c).replace(/^\d+\.\d*\s*/, ""))}</span></td>
        <td class="ind-cell">${k.n ? `<span class="clamp2" title="${esc(k.n.join(", "))}">${esc(k.n.join(", "))}</span>` : '<span class="flat">—</span>'}</td>
        <td class="num">${fmt(k.v)}</td>
        <td class="num">${best ? `${rTxt(best.pos)}<div style="font-size:10.5px;color:var(--text-light)">${shortD(DATA.dates[best.di])}</div>` : '<span class="flat">—</span>'}</td>
        ${[0, 1, 2].map((i) => `<td class="num">${KW_COLS[i] == null ? "—" : rTxt(rankAt(k, KW_COLS[i], false))}</td>`).join("")}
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
  paintSortHeads();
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
          return seg.length > 1 ? `<polyline points="${seg.join(" ")}" fill="none" stroke="${c.color}" stroke-width="2" />` : "";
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
  const headers = ["Cluster", "Keyword", "Volume", "Ngành", "Location", `CRV ${dA}`, `CRV ${dB}`, "Delta", "Best position", "Best date", ...COMP.map((c) => `${c.short || c.label} ${dB}`), "WrongURL", "TargetURL", "RankingURL"];
  const rows = CURRENT_ROWS.map(({ k, a, b, delta }) => [
    k.c, k.k, k.v, (k.n || []).join(", "), k.l, rr(a), rr(b), delta ?? "",
    bestOf(k) ? bestOf(k).pos : "", bestOf(k) ? DATA.dates[bestOf(k).di] : "",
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
