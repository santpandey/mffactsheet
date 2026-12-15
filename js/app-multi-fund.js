/**
 * Multi-Fund Allocation Tracker
 * Supports multiple mutual funds with fund selector
 */

// Fund configurations
const FUNDS = {
  CanaraRobecoLargeAndMidCapFund: {
    name: "Canara Robeco Large and Mid Cap Fund",
    displayName: "Canara Robeco",
  },
  MiraeAssetLargeAndMidcapFund: {
    name: "Mirae Asset Large & Midcap Fund",
    displayName: "Mirae Asset",
  },
  SBIChildrensFund: {
    name: "SBI Children's Fund - Investment Plan",
    displayName: "SBI Children's",
  },
  InvescoIndiaMulticapFund: {
    name: "Invesco India Multicap Fund",
    displayName: "Invesco Multicap",
  },
  CanaraRobecoSmallCapFund: {
    name: "Canara Robeco Small Cap Fund",
    displayName: "Canara Small Cap",
  },
  TrustMFSmallCapFund: {
    name: "TrustMF Small Cap Fund",
    displayName: "TrustMF Small Cap",
  },
  QuantSmallCapFund: {
    name: "Quant Small Cap Fund",
    displayName: "Quant Small Cap",
  },
  MotilalOswalMidcapFund: {
    name: "Motilal Oswal Midcap Fund",
    displayName: "Motilal Midcap",
  },
  HDFCMultiAssetAllocationFund: {
    name: "HDFC Multi-Asset Allocation Fund",
    displayName: "HDFC Multi Asset",
  },
  OldBridgeFocusedFund: {
    name: "Old Bridge Focused Fund",
    displayName: "Old Bridge Focused",
  },
  PPFASFlexiCapFund: {
    name: "Parag Parikh Flexi Cap Fund",
    displayName: "PPFAS Flexi Cap",
  },
  QuantFlexiCapFund: {
    name: "Quant Flexi Cap Fund",
    displayName: "Quant Flexi Cap",
  },
};

const MONTHS_ORDER = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const MONTH_INDEX = new Map(MONTHS_ORDER.map((m, i) => [m, i]));

let currentFund = "CanaraRobecoLargeAndMidCapFund";
let allData = {};
let fileIndex = {};
let currentData = null;
let currentDelta = null;
let currentFilter = "all";
let allocationChart = null;
let pieChart = null;
let deltaPosChart = null;
let deltaNegChart = null;
let availableMonths = [];

// Memoized element lookup — hot paths (renderTable runs per keystroke)
// shouldn't pay for repeated getElementById calls.
const _els = {};
const $ = (id) => (_els[id] ??= document.getElementById(id));

async function loadAvailableMonths() {
  const available = {};
  for (const fundKey of Object.keys(FUNDS)) {
    available[fundKey] = [];
    if (!allData[fundKey]) allData[fundKey] = {};
  }

  let fileNames = [];

  // Authoritative local source: directory listing avoids guessing filenames (and avoids 404 spam)
  try {
    const listingResponse = await fetch("data/");
    if (listingResponse.ok) {
      const listingHtml = await listingResponse.text();
      const matches = listingHtml.matchAll(/href="([^"]+\.json)"/gi);
      fileNames = Array.from(matches, (m) => decodeURIComponent(m[1])).filter(
        (name) => name !== "manifest.json",
      );
    }
  } catch (e) {
    console.warn("Unable to read data directory listing.", e);
  }

  // Fallback for hosts without directory listing support
  if (fileNames.length === 0) {
    try {
      const manifestResponse = await fetch("data/manifest.json");
      if (manifestResponse.ok) {
        const manifest = await manifestResponse.json();
        fileNames = Object.values(manifest)
          .flat()
          .map((entry) => entry.filename)
          .filter(Boolean);
      }
    } catch (e) {
      console.warn("No manifest available for data discovery.", e);
    }
  }

  const uniqueFiles = [...new Set(fileNames)];
  const filePattern = /^([A-Za-z0-9]+)-([A-Za-z]+)-(\d{4})\.json$/;

  // Index only — file contents load lazily via ensureMonth(). Fetching all
  // 90+ files up front was the main load-time bottleneck.
  fileIndex = {};
  for (const filename of uniqueFiles) {
    const match = filename.match(filePattern);
    if (!match) continue;

    const [, fundKey, month, yearText] = match;
    if (!FUNDS[fundKey]) continue;

    const key = `${month}-${yearText}`;
    (fileIndex[fundKey] ??= {})[key] = filename;
    available[fundKey].push({ month, year: Number(yearText), key });
  }

  for (const fundKey of Object.keys(available)) {
    available[fundKey].sort(
      (a, b) =>
        a.year - b.year || MONTH_INDEX.get(a.month) - MONTH_INDEX.get(b.month),
    );
  }

  return available;
}

// Fetch one month's JSON on demand and cache it; returns null when missing.
async function ensureMonth(fundKey, key) {
  if (allData[fundKey]?.[key]) return allData[fundKey][key];
  const file = fileIndex[fundKey]?.[key];
  if (!file) return null;
  try {
    const response = await fetch(`data/${file}`);
    if (!response.ok) return null;
    const data = await response.json();
    (allData[fundKey] ??= {})[key] = data;
    return data;
  } catch {
    return null;
  }
}

// After first paint, pull the remaining files at low fetch priority so
// later interactions (delta, consensus, company search) resolve from memory
// without competing with the critical initial render.
function warmDataCache() {
  const pending = [];
  for (const [fund, months] of Object.entries(fileIndex)) {
    for (const key of Object.keys(months)) {
      if (!allData[fund]?.[key]) pending.push([fund, key]);
    }
  }
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const [fund, key] = pending[cursor++];
      try {
        const res = await fetch(`data/${fileIndex[fund][key]}`, {
          priority: "low",
        });
        if (res.ok) (allData[fund] ??= {})[key] = await res.json();
      } catch {}
    }
  };
  return Promise.all(
    Array.from({ length: Math.min(8, pending.length) }, worker),
  );
}

function populateFundSelector(available) {
  const fundSelect = document.getElementById("fundSelect");
  fundSelect.replaceChildren();

  for (const [fundKey, fundConfig] of Object.entries(FUNDS)) {
    if (available[fundKey] && available[fundKey].length > 0) {
      const option = document.createElement("option");
      option.value = fundKey;
      option.textContent = `${fundConfig.displayName} (${available[fundKey].length} months)`;
      fundSelect.appendChild(option);
    }
  }

  fundSelect.value = currentFund;
}

function populateDropdowns(available) {
  const monthSelect = document.getElementById("monthSelect");
  const compareSelect = document.getElementById("compareSelect");

  const fundMonths = available[currentFund] || [];

  monthSelect.replaceChildren();
  compareSelect.innerHTML =
    '<option value="">Select month to compare with...</option>';

  if (fundMonths.length > 1) {
    const selectAllOption = document.createElement("option");
    selectAllOption.value = "compare-all";
    selectAllOption.textContent = "📊 Select All (Historical Change)";
    compareSelect.appendChild(selectAllOption);

    const separator = document.createElement("option");
    separator.disabled = true;
    separator.textContent = "─────────────────";
    compareSelect.appendChild(separator);
  }

  for (const item of fundMonths) {
    const option = document.createElement("option");
    option.value = item.key;
    option.textContent = `${item.month} ${item.year}`;
    monthSelect.appendChild(option);
    compareSelect.appendChild(option.cloneNode(true));
  }

  if (fundMonths.length > 0) {
    monthSelect.value = fundMonths[fundMonths.length - 1].key;
  }
}

const TYPE_LABELS = {
  equity: "Equity",
  debt: "Debt",
  corporate_bond: "Corp Bond",
  government_bond: "Govt Bond",
  securitized_debt: "Securitized",
  preference_shares: "Pref Shares",
  treasury_bill: "T-Bill",
  commercial_paper: "Comm Paper",
  certificate_of_deposit: "CD",
  commercial_bill: "Comm Bill",
  money_market: "Money Mkt",
  fixed_deposit: "Fixed Dep",
  treps: "TREPS",
  net_receivable: "Net Rec/Pay",
  margin: "Margin",
  futures: "Futures",
  options: "Options",
  derivatives: "Derivative",
  etf: "ETF",
  foreign_equity: "Foreign Eq",
  mutual_fund_units: "MF Units",
  reit_invit: "REIT/InvIT",
  aif: "AIF",
  others: "Other",
};

// Broad buckets for the diff view's category filter. Anything not listed
// (mutual_fund_units, reit_invit, etf, aif, others) falls under "other".
// "cash" is liquidity plumbing — overnight repo, settlement receivables,
// margin money — never a strategic position, so it is excluded from the
// allocation/concentration analytics (positionsOnly) even though the rows
// still show in the table.
const TYPE_CATEGORY = {
  stocks: new Set(["equity", "foreign_equity", "preference_shares"]),
  debt: new Set([
    "debt",
    "corporate_bond",
    "government_bond",
    "securitized_debt",
    "commercial_paper",
    "certificate_of_deposit",
    "commercial_bill",
    "money_market",
    "fixed_deposit",
  ]),
  cash: new Set(["treps", "treasury_bill", "net_receivable", "margin"]),
  derivatives: new Set(["futures", "options", "derivatives"]),
};

const categoryOf = (type) =>
  Object.keys(TYPE_CATEGORY).find((c) => TYPE_CATEGORY[c].has(type)) ??
  "other";

const isCashType = (instrumentType) =>
  TYPE_CATEGORY.cash.has(instrumentType ?? "equity");

// Real investment positions — cash-equivalent plumbing filtered out, sorted
// by weight descending (factsheet order is usually sorted already, but the
// stats/charts depend on it so we don't assume).
const positionsOnly = (holdings) =>
  holdings
    .filter((h) => !isCashType(h.instrumentType))
    .sort((a, b) => (b.percentOfNAV || 0) - (a.percentOfNAV || 0));

function typeBadge(instrumentType) {
  const t = instrumentType ?? "equity";
  if (t === "equity") return "";
  const badge = ` <span class="type-badge">${TYPE_LABELS[t] || t}</span>`;
  if (t !== "treps") return badge;
  // Toggletip: interestfor opens on hover/focus/long-press, popovertarget on
  // click/tap/Enter. aria-expanded hand-authored here because every trigger
  // is generated from this single template (kept in sync by the popover
  // toggle listener further down).
  return (
    badge +
    `<button type="button" class="info-toggle" interestfor="treps-help" ` +
    `popovertarget="treps-help" popovertargetaction="show" ` +
    `aria-label="What is TREPS?" aria-expanded="false">i</button>`
  );
}

const truncate = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);

function formatPercent(num) {
  return num == null ? "-" : `${num.toFixed(2)}%`;
}

function formatDelta(num) {
  return num == null ? "-" : `${num >= 0 ? "+" : ""}${num.toFixed(2)}%`;
}

function updateStats(data) {
  // Cash-equivalents (TREPS, settlement receivables, margin) are liquidity
  // plumbing, not positions — counting them inflates diversification and
  // concentration stats. Quant's "top holding" was literally TREPS at 15%.
  const positions = positionsOnly(data.holdings);
  $("totalHoldings").textContent = positions.length;

  if (positions.length > 0) {
    const top = positions[0];
    $("topHolding").textContent =
      `${truncate(top.company, 20)} (${formatPercent(top.percentOfNAV)})`;

    const top10Sum = positions
      .slice(0, 10)
      .reduce((sum, h) => sum + (h.percentOfNAV || 0), 0);
    $("top10Concentration").textContent = formatPercent(top10Sum);
  }

  // Share of NAV actually exposed to the stock market — cash equity PLUS
  // equity futures. Quant-style funds hold index/stock futures backed by a
  // TREPS cash leg; counting only cash equity would show ~81% for a fund that
  // is really ~97% in the market. Options are excluded (not delta-one).
  const EXPOSURE_TYPES = new Set(["stocks", "futures"]);
  const equityExposure = data.holdings.reduce((sum, h) => {
    const cat =
      (h.instrumentType ?? "equity") === "futures"
        ? "futures"
        : categoryOf(h.instrumentType ?? "equity");
    return EXPOSURE_TYPES.has(cat) ? sum + (h.percentOfNAV || 0) : sum;
  }, 0);
  $("equityExposure").textContent = formatPercent(equityExposure);
  // "Parked in cash" = deliberately parked money only — TREPS, T-bills,
  // margin. Settlement receivables/payables are noise (Quant's run to ±14%
  // around futures settlement) and must not offset the deliberate number.
  const PARKED_TYPES = new Set(["treps", "treasury_bill", "margin"]);
  const cashShare = data.holdings.reduce(
    (sum, h) =>
      PARKED_TYPES.has(h.instrumentType ?? "equity")
        ? sum + (h.percentOfNAV || 0)
        : sum,
    0,
  );
  $("equityExposureSub").textContent =
    cashShare >= 0.5 ? `${cashShare.toFixed(1)}% parked in cash` : "";

  // Update fund name display
  $("currentFundName").textContent = FUNDS[currentFund].name;
}

const BASE_COLORS = [
  "#2563eb",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#84cc16",
  "#f97316",
  "#6366f1",
  "#14b8a6",
  "#a855f7",
  "#eab308",
  "#22c55e",
  "#3b82f6",
];

function getChartColors(count) {
  return Array.from(
    { length: count },
    (_, i) => BASE_COLORS[i % BASE_COLORS.length],
  );
}

// Shared chart theme — one font, color and tooltip style across all charts
Chart.defaults.font.family =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
Chart.defaults.color = "#6b7280";
const CHART_TOOLTIP = {
  backgroundColor: "rgba(17, 24, 39, 0.95)",
  padding: 10,
  cornerRadius: 8,
  displayColors: false,
  titleFont: { size: 12, weight: "600" },
  bodyFont: { size: 12 },
};

// Click an allocation bar -> jump to that row in the holdings table
function scrollToHolding(company) {
  const tbody = $("holdingsBody");
  if (!tbody) return;
  for (const tr of tbody.querySelectorAll("tr")) {
    if (tr.querySelector(".cell-name")?.textContent === company) {
      tr.scrollIntoView({ behavior: "smooth", block: "center" });
      tr.classList.add("row-flash");
      setTimeout(() => tr.classList.remove("row-flash"), 1600);
      return;
    }
  }
}

function renderAllocationChart(data) {
  const ctx = document.getElementById("allocationChart").getContext("2d");
  if (allocationChart) allocationChart.destroy();

  const top15 = positionsOnly(data.holdings).slice(0, 15);
  const max = top15[0]?.percentOfNAV || 1;

  allocationChart = new Chart(ctx, {
    type: "bar",
    data: {
      labels: top15.map((h, i) => `#${i + 1} ${truncate(h.company, 24)}`),
      datasets: [
        {
          data: top15.map((h) => h.percentOfNAV || 0),
          backgroundColor: top15.map(
            (h) =>
              `rgba(79, 70, 229, ${0.3 + 0.7 * ((h.percentOfNAV || 0) / max)})`,
          ),
          borderRadius: 4,
          borderSkipped: false,
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      onHover: (e, els) => {
        e.native.target.style.cursor = els.length ? "pointer" : "default";
      },
      onClick: (e, els) => {
        if (els.length) scrollToHolding(top15[els[0].index].company);
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...CHART_TOOLTIP,
          callbacks: {
            title: (items) => top15[items[0].dataIndex].company,
            label: (ctx) => `${ctx.parsed.x.toFixed(2)}% of NAV`,
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          title: { display: true, text: "% of NAV" },
          grid: { color: "rgba(0, 0, 0, 0.05)" },
        },
        y: { grid: { display: false } },
      },
    },
  });
}

function renderPieChart(data) {
  const ctx = document.getElementById("pieChart").getContext("2d");
  if (pieChart) pieChart.destroy();

  const positions = positionsOnly(data.holdings);
  const top10 = positions.slice(0, 10);
  const othersSum = positions
    .slice(10)
    .reduce((sum, h) => sum + (h.percentOfNAV || 0), 0);
  const top10Sum = top10.reduce((s, h) => s + (h.percentOfNAV || 0), 0);

  const labels = top10.map((h) => h.company);
  const values = top10.map((h) => h.percentOfNAV || 0);
  const colors = getChartColors(labels.length + 1);

  if (othersSum > 0) {
    labels.push("Others");
    values.push(othersSum);
    colors[values.length - 1] = "#d1d5db";
  }

  const centerText = {
    id: "centerText",
    afterDraw(chart) {
      // Tooltips paint onto the same canvas — hide the center stat while
      // one is visible so the text can't bleed over or under it.
      if (chart.tooltip && chart.tooltip.opacity > 0) return;
      const { ctx, chartArea } = chart;
      const cx = (chartArea.left + chartArea.right) / 2;
      const cy = (chartArea.top + chartArea.bottom) / 2;
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "700 18px -apple-system, sans-serif";
      ctx.fillStyle = "#111827";
      ctx.fillText(`${top10Sum.toFixed(1)}%`, cx, cy - 8);
      ctx.font = "11px -apple-system, sans-serif";
      ctx.fillStyle = "#6b7280";
      ctx.fillText("in Top 10", cx, cy + 10);
      ctx.restore();
    },
  };

  pieChart = new Chart(ctx, {
    type: "doughnut",
    data: {
      labels,
      datasets: [
        {
          data: values,
          backgroundColor: colors,
          borderWidth: 2,
          borderColor: "#fff",
          hoverOffset: 10,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      onHover: (e, els) => {
        e.native.target.style.cursor = els.length ? "pointer" : "default";
      },
      onClick: (e, els) => {
        if (els.length) {
          const i = els[0].index;
          if (i < top10.length) scrollToHolding(top10[i].company);
        }
      },
      plugins: {
        legend: {
          position: "bottom",
          labels: {
            boxWidth: 10,
            usePointStyle: true,
            pointStyle: "circle",
            padding: 10,
            font: { size: 11 },
            generateLabels: (chart) =>
              chart.data.labels.map((l, i) => ({
                text: `${truncate(l, 22)} · ${chart.data.datasets[0].data[i].toFixed(1)}%`,
                fillStyle: chart.data.datasets[0].backgroundColor[i],
                hidden: !chart.getDataVisibility(i),
                index: i,
              })),
          },
        },
        tooltip: {
          ...CHART_TOOLTIP,
          callbacks: {
            title: (items) => labels[items[0].dataIndex],
            label: (ctx) => `${ctx.parsed.toFixed(2)}% of NAV`,
          },
        },
      },
    },
    plugins: [centerText],
  });
}

// Dice similarity on character bigrams — catches month-over-month name
// respellings like "Service Ltd" -> "Services Ltd" (threshold ~0.85)
function nameSimilarity(a, b) {
  const norm = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const [x, y] = [norm(a), norm(b)];
  if (x === y) return 1;
  if (x.length < 4 || y.length < 4) return 0;
  const counts = new Map();
  for (let i = 0; i < x.length - 1; i++) {
    const bg = x.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < y.length - 1; i++) {
    const bg = y.slice(i, i + 2);
    if (counts.get(bg) > 0) {
      overlap++;
      counts.set(bg, counts.get(bg) - 1);
    }
  }
  return (2 * overlap) / (x.length - 1 + (y.length - 1));
}

function calculateDelta(current, previous) {
  const byCompany = (list) =>
    new Map(list.map((h) => [h.company.toLowerCase(), h]));
  const currentMap = byCompany(current.holdings);
  const previousMap = byCompany(previous.holdings);

  const entry = (h, currentNAV, previousNAV, status) => ({
    company: h.company,
    instrumentType: h.instrumentType ?? "equity",
    currentNAV,
    previousNAV,
    navDelta: currentNAV - previousNAV,
    status,
  });

  const delta = { added: [], removed: [], changed: [], all: [] };

  for (const [key, h] of currentMap) {
    const cur = h.percentOfNAV ?? 0;
    const prev = previousMap.get(key);
    if (!prev) {
      delta.added.push(entry(h, cur, 0, "new"));
    } else {
      const prevNAV = prev.percentOfNAV ?? 0;
      const navDelta = cur - prevNAV;
      const status =
        navDelta > 0 ? "increased" : navDelta < 0 ? "decreased" : "unchanged";
      delta.changed.push(entry(h, cur, prevNAV, status));
    }
  }

  for (const [key, h] of previousMap) {
    if (!currentMap.has(key)) {
      delta.removed.push(entry(h, 0, h.percentOfNAV ?? 0, "exited"));
    }
  }

  // Re-merge rename pairs: a holding the AMC respelled between months shows
  // up as a false exited+new pair; treat it as a weight change instead
  delta.removed = delta.removed.filter((rem) => {
    let best = -1;
    let bestScore = 0.85;
    delta.added.forEach((add, i) => {
      if (add.instrumentType !== rem.instrumentType) return;
      const score = nameSimilarity(rem.company, add.company);
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    });
    if (best === -1) return true;
    const add = delta.added.splice(best, 1)[0];
    const navDelta = add.currentNAV - rem.previousNAV;
    delta.changed.push({
      ...add,
      previousNAV: rem.previousNAV,
      navDelta,
      status:
        navDelta > 0 ? "increased" : navDelta < 0 ? "decreased" : "unchanged",
    });
    return false;
  });

  delta.all = [...delta.added, ...delta.changed, ...delta.removed].sort(
    (a, b) => Math.abs(b.navDelta) - Math.abs(a.navDelta),
  );
  return delta;
}

const DELTA_STATUS_COLORS = {
  new: "#10b981",
  increased: "#34d399",
  decreased: "#f87171",
  exited: "#ef4444",
};

// Paints "+x.xx%" / "−x.xx%" at each bar's end — runs in afterDatasetsDraw so
// tooltips still paint over it.
const barValueLabels = {
  id: "barValueLabels",
  afterDatasetsDraw(chart) {
    const { ctx } = chart;
    const meta = chart.getDatasetMeta(0);
    ctx.save();
    ctx.font = "600 11px -apple-system, sans-serif";
    ctx.textBaseline = "middle";
    meta.data.forEach((bar, i) => {
      const v = chart.data.datasets[0].data[i];
      if (v >= 0) {
        ctx.fillStyle = "#047857";
        ctx.textAlign = "left";
        ctx.fillText(formatDelta(v), bar.x + 6, bar.y);
      } else {
        ctx.fillStyle = "#b91c1c";
        ctx.textAlign = "right";
        ctx.fillText(formatDelta(v), bar.x - 6, bar.y);
      }
    });
    ctx.restore();
  },
};

function makeDeltaChart(canvasId, items) {
  const ctx = document.getElementById(canvasId).getContext("2d");
  return new Chart(ctx, {
    type: "bar",
    data: {
      labels: items.map((d) => truncate(d.company, 32)),
      datasets: [
        {
          data: items.map((d) => d.navDelta),
          backgroundColor: items.map(
            (d) => DELTA_STATUS_COLORS[d.status] ?? "#9ca3af",
          ),
          borderRadius: 4,
          borderSkipped: false,
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      onHover: (e, els) => {
        e.native.target.style.cursor = els.length ? "pointer" : "default";
      },
      onClick: (e, els) => {
        if (els.length) scrollToHolding(items[els[0].index].company);
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...CHART_TOOLTIP,
          callbacks: {
            title: (it) => items[it[0].dataIndex].company,
            label: (c) => {
              const d = items[c.dataIndex];
              const status = (d.status || "").toUpperCase();
              return `${status}: ${d.previousNAV.toFixed(2)}% → ${d.currentNAV.toFixed(2)}% (${formatDelta(d.navDelta)})`;
            },
          },
        },
      },
      scales: {
        x: {
          grace: "15%",
          title: { display: true, text: "Change in % of NAV" },
          grid: {
            color: (c) =>
              c.tick?.value === 0 ? "#374151" : "rgba(0, 0, 0, 0.05)",
          },
        },
        y: { grid: { display: false }, ticks: { autoSkip: false } },
      },
    },
    plugins: [barValueLabels],
  });
}

// Cash-equivalent swings aren't stock picks — a TREPS spike means the manager
// parked money overnight, not that they "bought" anything. They get a single
// semantic callout instead of a bar in the movers charts.
function renderCashMovement(delta) {
  const el = $("cashMovement");
  if (!el) return;
  const net = delta.all
    .filter((d) => isCashType(d.instrumentType))
    .reduce((s, d) => s + d.navDelta, 0);
  if (Math.abs(net) < 0.05) {
    el.style.display = "none";
    return;
  }
  const dir = net > 0 ? "rose" : "fell";
  const meaning =
    net > 0
      ? "money undeployed this month — fresh inflows, a cautious stance, or cash backing derivatives positions"
      : "cash being deployed into positions";
  el.innerHTML =
    `<span class="cash-movement-label">Cash ${dir} ${formatDelta(net)} of NAV</span>` +
    `<span class="cash-movement-note">TREPS &amp; cash-equivalents — overnight parking, not investments. Here: ${meaning}. Excluded from the charts below.</span>`;
  el.classList.toggle("cash-up", net > 0);
  el.style.display = "";
}

function renderDeltaChart(delta) {
  const buys = delta.all
    .filter((d) => d.navDelta > 0 && !isCashType(d.instrumentType))
    .sort((a, b) => b.navDelta - a.navDelta)
    .slice(0, 12);
  const sells = delta.all
    .filter((d) => d.navDelta < 0 && !isCashType(d.instrumentType))
    .sort((a, b) => a.navDelta - b.navDelta)
    .slice(0, 12);

  renderCashMovement(delta);

  if (deltaPosChart) {
    deltaPosChart.destroy();
    deltaPosChart = null;
  }
  if (deltaNegChart) {
    deltaNegChart.destroy();
    deltaNegChart = null;
  }

  const posWrap = document.getElementById("deltaPosChart").parentElement;
  const negWrap = document.getElementById("deltaNegChart").parentElement;

  posWrap.style.display = buys.length ? "" : "none";
  document.getElementById("deltaPosEmpty").style.display = buys.length
    ? "none"
    : "";
  if (buys.length) deltaPosChart = makeDeltaChart("deltaPosChart", buys);

  negWrap.style.display = sells.length ? "" : "none";
  document.getElementById("deltaNegEmpty").style.display = sells.length
    ? "none"
    : "";
  if (sells.length) deltaNegChart = makeDeltaChart("deltaNegChart", sells);
}

function formatMonthKey(key) {
  if (!key || key === "compare-all") return "";
  const [month, year] = key.split("-");
  return `${month.slice(0, 3)} ${year}`;
}

function renderTable(
  delta,
  filter = "all",
  currentMonthKey = "",
  previousMonthKey = "",
) {
  const currentLabel = formatMonthKey(currentMonthKey);
  const prevLabel = formatMonthKey(previousMonthKey);

  $("headerCurrent").textContent = currentLabel
    ? `Current % (${currentLabel})`
    : "Current %";
  $("headerPrevious").textContent = prevLabel
    ? `Previous % (${prevLabel})`
    : "Previous %";

  const tbody = $("holdingsBody");

  // filter value -> delta bucket; "all" falls through to delta.all
  const FILTER_LISTS = {
    added: delta.added,
    removed: delta.removed,
    changed: delta.changed,
  };
  let items = [...(FILTER_LISTS[filter] ?? delta.all)];

  // Rebuild the instrument-type filter from whatever this delta contains,
  // preserving the user's current selection when possible. The dropdown
  // offers broad categories (Stocks / Debt / Derivatives / Other) plus the
  // specific instrument types present in this delta.
  const typeSelect = $("typeSelect");
  if (typeSelect) {
    const prevVal = typeSelect.value || "all";
    const types = [
      ...new Set(delta.all.map((h) => h.instrumentType || "equity")),
    ].sort();
    typeSelect.innerHTML =
      '<option value="all">All Types</option>' +
      '<optgroup label="By Category">' +
      '<option value="cat:stocks">Stocks</option>' +
      '<option value="cat:debt">Debt / Money Market</option>' +
      '<option value="cat:cash">Cash & Equivalents</option>' +
      '<option value="cat:derivatives">Futures & Derivatives</option>' +
      '<option value="cat:other">Other (MF Units, REITs)</option>' +
      "</optgroup>" +
      '<optgroup label="Specific Type">' +
      types
        .map((t) => `<option value="${t}">${TYPE_LABELS[t] || t}</option>`)
        .join("") +
      "</optgroup>";
    typeSelect.value = [...typeSelect.options].some((o) => o.value === prevVal)
      ? prevVal
      : "all";
    if (typeSelect.value !== "all") {
      const v = typeSelect.value;
      if (v.startsWith("cat:")) {
        const cat = v.slice(4);
        items = items.filter(
          (h) => categoryOf(h.instrumentType || "equity") === cat,
        );
      } else {
        items = items.filter(
          (h) => (h.instrumentType || "equity") === v,
        );
      }
    }
  }

  const searchTerm = $("searchInput").value.toLowerCase();
  if (searchTerm) {
    items = items.filter((h) => h.company.toLowerCase().includes(searchTerm));
  }

  const HOLDING_SORTERS = {
    "nav-desc": (a, b) => (b.currentNAV || 0) - (a.currentNAV || 0),
    "nav-asc": (a, b) => (a.currentNAV || 0) - (b.currentNAV || 0),
    "delta-desc": (a, b) => (b.navDelta || 0) - (a.navDelta || 0),
    "delta-asc": (a, b) => (a.navDelta || 0) - (b.navDelta || 0),
    "name-asc": (a, b) => a.company.localeCompare(b.company),
  };
  items.sort(HOLDING_SORTERS[$("sortSelect").value] ?? HOLDING_SORTERS["nav-desc"]);

  const STATUS_CLASSES = {
    new: ["delta-new", "NEW"],
    exited: ["delta-exited", "EXITED"],
  };

  tbody.innerHTML = items
    .map((h, i) => {
      const [statusClass, statusText] = STATUS_CLASSES[h.status] ?? [
        h.navDelta > 0 ? "delta-positive" : h.navDelta < 0 ? "delta-negative" : "",
        h.navDelta > 0 ? "INCREASED" : h.navDelta < 0 ? "DECREASED" : "NO CHANGE",
      ];

      const changeClass = h.navDelta >= 0 ? "delta-positive" : "delta-negative";

      return `
      <tr>
        <td>${i + 1}</td>
        <td>
          <span class="company-cell">
            <span class="cell-name">${escapeHtml(h.company)}</span>${typeBadge(h.instrumentType)}
          </span>
        </td>
        <td>${formatPercent(h.currentNAV)}</td>
        <td>${formatPercent(h.previousNAV)}</td>
        <td class="${changeClass}">${formatDelta(h.navDelta)}</td>
        <td><span class="${statusClass}">${statusText}</span></td>
      </tr>
    `;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Resizable columns (Google Sheets style) — drag the handle at each header's
// right edge. Widths persist in localStorage; double-click a handle to reset.
// ---------------------------------------------------------------------------

const COL_WIDTH_KEY = "mf_col_widths";

const _loadColWidths = () => {
  try {
    return JSON.parse(localStorage.getItem(COL_WIDTH_KEY)) || {};
  } catch {
    return {};
  }
};

const _saveColWidth = (idx, px) => {
  const w = _loadColWidths();
  if (px == null) delete w[idx];
  else w[idx] = px;
  localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(w));
};

function initColumnResize() {
  const table = $("holdingsTable");
  if (!table) return;
  const saved = _loadColWidths();

  table.querySelectorAll("th").forEach((th, i) => {
    // Restore persisted widths, but never below a readable floor — a stale
    // saved width (or the base CSS) can otherwise clip the cell's text.
    const minW = i === 0 ? 68 : 48;
    if (saved[i] != null) th.style.width = `${Math.max(minW, saved[i])}px`;

    const handle = document.createElement("span");
    handle.className = "col-resizer";
    handle.title = "Drag to resize · double-click to reset";
    th.appendChild(handle);

    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = th.offsetWidth;
      document.body.classList.add("col-resizing");

      const onMove = (ev) => {
        th.style.width = `${Math.max(minW, startW + ev.clientX - startX)}px`;
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.body.classList.remove("col-resizing");
        _saveColWidth(i, th.offsetWidth);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    handle.addEventListener("dblclick", () => {
      th.style.width = "";
      _saveColWidth(i, null);
    });
  });
}

function setActiveFilter(filter) {
  currentFilter = filter;

  document.querySelectorAll(".delta-stat.clickable").forEach((card) => {
    card.classList.remove("active");
  });
  const activeCard = document.querySelector(`[data-filter="${filter}"]`);
  if (activeCard) {
    activeCard.classList.add("active");
  }

  const filterLabels = {
    all: "",
    added: "- New Entries Only",
    removed: "- Exited Stocks Only",
    changed: "- Changed Stocks Only",
  };
  document.getElementById("tableFilterLabel").textContent =
    filterLabels[filter] || "";

  if (currentDelta) {
    const currentKey = document.getElementById("monthSelect").value;
    const compareKey = document.getElementById("compareSelect").value;
    const fundMonths = availableMonths[currentFund] || [];
    const prevMonth =
      compareKey === "compare-all" ? fundMonths[0].key : compareKey;

    renderTable(currentDelta, filter, currentKey, prevMonth);

    document
      .getElementById("tableSection")
      .scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

async function showDelta() {
  const currentKey = document.getElementById("monthSelect").value;
  const compareKey = document.getElementById("compareSelect").value;

  if (!compareKey) {
    alert("Please select a month to compare with");
    return;
  }

  const current = await ensureMonth(currentFund, currentKey);

  // Handle "Select All (Historical Change)" option
  let actualPrevKey;
  if (compareKey === "compare-all") {
    const fundMonths = availableMonths[currentFund] || [];
    if (fundMonths.length === 0) {
      alert("No data available");
      return;
    }
    actualPrevKey = fundMonths[0].key;
  } else {
    actualPrevKey = compareKey;
  }
  const previous = await ensureMonth(currentFund, actualPrevKey);

  if (!current || !previous) {
    alert("Data not available for selected months");
    return;
  }

  document.getElementById("deltaSection").style.display = "block";
  document.getElementById("deltaChartCard").style.display = "block";

  currentDelta = calculateDelta(current, previous);
  currentFilter = "all";

  const titleText =
    compareKey === "compare-all"
      ? `${currentKey} vs ${actualPrevKey} (Historical Change)`
      : `${currentKey} vs ${compareKey}`;
  document.getElementById("deltaTitle").textContent = titleText;
  document.getElementById("deltaChartTitle").textContent =
    `% of NAV Changes — ${titleText}`;

  document.getElementById("newEntries").textContent = currentDelta.added.length;
  document.getElementById("exitedEntries").textContent =
    currentDelta.removed.length;
  document.getElementById("changedEntries").textContent =
    currentDelta.changed.length;
  document.getElementById("allEntries").textContent = currentDelta.all.length;

  document
    .querySelectorAll(".delta-stat.clickable")
    .forEach((card) => card.classList.remove("active"));
  document.getElementById("filterAll").classList.add("active");

  renderDeltaChart(currentDelta);
  renderTable(currentDelta, "all", currentKey, actualPrevKey);

  setTimeout(() => {
    document
      .getElementById("deltaSection")
      .scrollIntoView({ behavior: "smooth", block: "start" });
  }, 100);
}

async function displayMonth(key) {
  const data = await ensureMonth(currentFund, key);
  if (!data) return;

  currentData = data;
  currentDelta = null;

  updateStats(data);
  renderAllocationChart(data);
  renderPieChart(data);

  document.getElementById("deltaSection").style.display = "none";
}

async function handleSync() {
  const syncBtn = document.getElementById("syncBtn");
  const originalText = syncBtn.textContent;

  try {
    // Disable button and show syncing state
    syncBtn.disabled = true;
    syncBtn.classList.add("syncing");
    syncBtn.textContent = "🔄 Syncing...";

    // Call sync API (assumes sync_server.py is running on port 8001)
    const response = await fetch("http://localhost:8001/api/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`Sync failed: ${response.statusText}`);
    }

    const result = await response.json();

    // Show result
    if (result.success) {
      syncBtn.textContent = "✓ Synced!";

      // Reload data after successful sync
      await reloadData();

      // Reset button after 2 seconds
      setTimeout(() => {
        syncBtn.textContent = originalText;
        syncBtn.classList.remove("syncing");
        syncBtn.disabled = false;
      }, 2000);
    } else {
      throw new Error(result.message || "Sync completed with warnings");
    }
  } catch (error) {
    console.error("Sync error:", error);
    syncBtn.textContent = "✗ Sync Failed";
    syncBtn.classList.remove("syncing");

    // Show error to user
    alert(
      `Sync failed: ${error.message}\n\nMake sure sync_server.py is running:\npython scripts/sync_server.py`,
    );

    // Reset button after 3 seconds
    setTimeout(() => {
      syncBtn.textContent = originalText;
      syncBtn.disabled = false;
    }, 3000);
  }
}

async function reloadData() {
  // Reload all data from JSON files
  const newAvailableMonths = await loadAvailableMonths();
  availableMonths = newAvailableMonths;

  // Update UI
  populateFundSelector(availableMonths);
  populateDropdowns(availableMonths);
  initFundSearch();
  initConsensus();

  // Display latest month for current fund
  const fundMonths = availableMonths[currentFund] || [];
  if (fundMonths.length > 0) {
    const latestKey = fundMonths[fundMonths.length - 1].key;
    const monthSelect = document.getElementById("monthSelect");
    monthSelect.value = latestKey;
    await displayMonth(latestKey);
  }
  warmDataCache();
}

async function switchFund(fundKey) {
  currentFund = fundKey;
  populateDropdowns(availableMonths);

  const fundMonths = availableMonths[currentFund] || [];
  if (fundMonths.length > 0) {
    const latestKey = fundMonths[fundMonths.length - 1].key;
    const monthSelect = document.getElementById("monthSelect");
    monthSelect.value = latestKey;
    await displayMonth(latestKey);
  } else {
    // No data for this fund
    currentData = null;
    document.getElementById("totalHoldings").textContent = "0";
    document.getElementById("topHolding").textContent = "N/A";
    document.getElementById("top10Concentration").textContent = "0%";
  }

  document.getElementById("deltaSection").style.display = "none";
}

// ---------------------------------------------------------------------------
// Fuzzy Fund Search
// ---------------------------------------------------------------------------

/**
 * Lightweight fuzzy scorer.
 * Returns a score >= 0 (higher = better match), or -1 if no match.
 * Strategy: consecutive run bonus + position bonus + acronym bonus.
 */
function fuzzyScore(query, target) {
  const q = query.toLowerCase();
  const t = target.toLowerCase();

  // Exact substring → highest priority
  if (t.includes(q)) {
    return 1000 - t.indexOf(q);
  }

  // Acronym match: "sbi" matches "SBI Large & Midcap Fund"
  const words = t.split(/[\s&]+/);
  const acronym = words.map((w) => w[0] || "").join("");
  if (acronym.includes(q)) {
    return 800;
  }

  // Character-by-character fuzzy match
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      score += 10 + consecutive * 5;
      consecutive++;
      qi++;
    } else {
      consecutive = 0;
    }
  }

  if (qi < q.length) return -1; // not all chars matched
  return score;
}

/**
 * Highlight matched characters in the fund name.
 * For substring matches, wraps the matched portion in <mark>.
 */
function highlightMatch(query, text) {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const idx = t.indexOf(q);
  if (idx !== -1) {
    return (
      escapeHtml(text.slice(0, idx)) +
      "<mark>" +
      escapeHtml(text.slice(idx, idx + q.length)) +
      "</mark>" +
      escapeHtml(text.slice(idx + q.length))
    );
  }
  // Fuzzy: highlight individual matched chars
  let result = "";
  let qi = 0;
  const qLow = q;
  for (let ti = 0; ti < text.length; ti++) {
    if (qi < qLow.length && text[ti].toLowerCase() === qLow[qi]) {
      result += "<mark>" + escapeHtml(text[ti]) + "</mark>";
      qi++;
    } else {
      result += escapeHtml(text[ti]);
    }
  }
  return result;
}

function escapeHtml(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Group key: same company across funds despite spelling/casing variants
// ("InterGlobe Aviation" vs "Interglobe Aviation", "Divi's" vs "Divis").
// Strips legal suffixes and all non-alphanumerics so those merge, while
// distinct instruments (e.g. a Call Option name) stay separate.
function companyGroupKey(name) {
  return name
    .toLowerCase()
    .replace(/\b(limited|ltd|pvt|private)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Return initials badge text (up to 3 chars) */
function fundBadgeText(displayName) {
  const words = displayName.split(/\s+/);
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words
    .slice(0, 3)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

let _fundSearchBound = false;
let _companySearchBound = false;

/**
 * Wire up a search modal: open/close, clear button, live filtering on input,
 * and arrow/Enter/Esc navigation. `render(query, resultsEl)` rebuilds the
 * result list on every keystroke; each item carries its own click handler,
 * so Enter simply clicks the highlighted (or first) item.
 */
function createSearchModal(ids, render) {
  const modal = $(ids.modal);
  const input = $(ids.input);
  const results = $(ids.results);
  const clearBtn = $(ids.clear);
  let highlightIdx = -1;

  const open = () => {
    modal.showModal();
    input.value = "";
    clearBtn.classList.remove("visible");
    render("", results);
    setTimeout(() => input.focus(), 100);
  };
  const close = () => {
    modal.close();
  };
  modal.addEventListener("close", () => {
    highlightIdx = -1;
  });
  const moveHighlight = (dir) => {
    const items = results.querySelectorAll(".fund-search-item");
    if (!items.length) return;
    items.forEach((el) => el.classList.remove("highlighted"));
    highlightIdx = Math.max(
      0,
      Math.min(items.length - 1, highlightIdx + dir),
    );
    items[highlightIdx].classList.add("highlighted");
    items[highlightIdx].scrollIntoView({ block: "nearest" });
  };

  $(ids.openBtn).addEventListener("click", open);
  $(ids.closeBtn).addEventListener("click", close);
  // The dialog fills the viewport, so clicks on its padding/backdrop area
  // land on the dialog itself — closedby="any" can't see outside its box
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  input.addEventListener("input", () => {
    const q = input.value.trim();
    clearBtn.classList.toggle("visible", q.length > 0);
    render(q, results);
  });
  input.addEventListener("keydown", (e) => {
    const actions = {
      ArrowDown: () => moveHighlight(1),
      ArrowUp: () => moveHighlight(-1),
      Enter: () =>
        (
          results.querySelector(".fund-search-item.highlighted") ??
          results.querySelector(".fund-search-item")
        )?.click(),
    };
    if (actions[e.key]) {
      e.preventDefault();
      actions[e.key]();
    }
  });
  clearBtn.addEventListener("click", () => {
    input.value = "";
    clearBtn.classList.remove("visible");
    render("", results);
    input.focus();
  });

  return { open, close };
}

function initFundSearch() {
  // Bind listeners once — reloadData() calls this on every sync and each
  // call used to stack duplicate listeners (incl. the document Ctrl+K handler).
  if (_fundSearchBound) return;
  _fundSearchBound = true;

  const api = createSearchModal(
    {
      openBtn: "fundSearchBtn",
      modal: "fundSearchModal",
      closeBtn: "fundSearchClose",
      input: "fundSearchInput",
      results: "fundSearchResults",
      clear: "fundSearchClear",
    },
    renderFundResults,
  );

  function getResults(query) {
    // Read the live global — an `available` captured here goes stale after syncs
    const months = availableMonths;
    return Object.entries(FUNDS)
      .map(([key, config]) => ({
        key,
        config,
        score: query ? fuzzyScore(query, config.name) : 100,
        months: months[key]?.length ?? 0,
      }))
      .filter((r) => r.months > 0 && r.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
  }

  function renderFundResults(query, results) {
    const items = getResults(query);
    results.replaceChildren();
    if (items.length === 0) {
      results.innerHTML = `<div class="fund-search-no-results">No funds found for "${escapeHtml(query)}"</div>`;
      return;
    }
    for (const { key, config, months } of items) {
      const item = document.createElement("div");
      item.className = "fund-search-item";
      const highlighted = query
        ? highlightMatch(query, config.name)
        : escapeHtml(config.name);
      item.innerHTML = `
        <div class="fund-search-badge">${escapeHtml(fundBadgeText(config.displayName))}</div>
        <div class="fund-search-item-info">
          <div class="fund-search-item-name">${highlighted}</div>
          <div class="fund-search-item-meta">${months} month${months !== 1 ? "s" : ""} of data available</div>
        </div>
      `;
      item.addEventListener("click", () => selectFund(key));
      results.appendChild(item);
    }
  }

  function selectFund(key) {
    $("fundSelect").value = key;
    switchFund(key);
    api.close();
  }

  // Keyboard shortcut to open search (Ctrl+K or Cmd+K)
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "k") {
      e.preventDefault();
      api.open();
    }
  });
}

// ---------------------------------------------------------------------------
// Global Company Search (latest month of every fund, no backend calls)
// ---------------------------------------------------------------------------

function initCompanySearch() {
  if (_companySearchBound) return;
  _companySearchBound = true;

  const api = createSearchModal(
    {
      openBtn: "companySearchBtn",
      modal: "companySearchModal",
      closeBtn: "companySearchClose",
      input: "companySearchInput",
      results: "companySearchResults",
      clear: "companySearchClear",
    },
    renderCompanyResults,
  );

  // Search each fund's latest month; returns companies grouped with every
  // fund that holds them, sorted by the highest % of NAV.
  async function getCompanyResults(query) {
    const q = query.toLowerCase();
    await Promise.all(
      Object.keys(FUNDS).map((fundKey) => {
        const months = availableMonths[fundKey] || [];
        return ensureMonth(fundKey, months[months.length - 1]?.key);
      }),
    );
    const byCompany = new Map();

    for (const [fundKey, fundConfig] of Object.entries(FUNDS)) {
      const months = availableMonths[fundKey] || [];
      const latest = (allData[fundKey] || {})[months[months.length - 1]?.key];
      if (!latest?.holdings) continue;

      for (const h of latest.holdings) {
        if (!h.company?.toLowerCase().includes(q)) continue;
        const key = companyGroupKey(h.company);
        if (!key) continue;
        if (!byCompany.has(key)) byCompany.set(key, []);
        byCompany.get(key).push({
          fundKey,
          displayName: fundConfig.displayName,
          rawName: h.company,
          type: h.instrumentType ?? "equity",
          pct: h.percentOfNAV,
        });
      }
    }

    return [...byCompany.values()]
      .map((hits) => {
        hits.sort((a, b) => b.pct - a.pct);
        // Prefer the spelling variant that matches the query so the card
        // title (and its highlight) reflect what the user typed.
        const display =
          hits.find((h) => h.rawName.toLowerCase().includes(q)) ?? hits[0];
        return { company: display.rawName, hits, maxPct: hits[0].pct };
      })
      .sort((a, b) => b.maxPct - a.maxPct)
      .slice(0, 15);
  }

  async function renderCompanyResults(query, results) {
    if (query.length < 2) {
      results.innerHTML =
        '<div class="fund-search-no-results">Type at least 2 characters to search holdings across all funds</div>';
      return;
    }
    const items = await getCompanyResults(query);
    results.replaceChildren();
    if (items.length === 0) {
      results.innerHTML = `<div class="fund-search-no-results">No holdings found for "${escapeHtml(query)}"</div>`;
      return;
    }

    for (const { company, hits } of items) {
      const item = document.createElement("div");
      item.className = "fund-search-item";

      // One linked row per fund holding — clicking lands on that fund.
      const fundRows = hits
        .map((x) => {
          const typeChip =
            x.type !== "equity"
              ? ` <span class="fund-search-fund-type">${escapeHtml(TYPE_LABELS[x.type] || x.type)}</span>`
              : "";
          return `
          <div class="fund-search-fund-row" data-fund="${x.fundKey}" role="link" tabindex="-1" title="Open ${escapeHtml(x.displayName)} holdings">
            <span class="fund-search-fund-name">${escapeHtml(x.displayName)}${typeChip}</span>
            <span class="fund-search-fund-pct">${formatPercent(x.pct)}</span>
          </div>`;
        })
        .join("");

      item.innerHTML = `
        <div class="fund-search-badge">${hits.length}</div>
        <div class="fund-search-item-info">
          <div class="fund-search-item-name">${highlightMatch(query, company)}</div>
          <div class="fund-search-fund-list">${fundRows}</div>
        </div>
      `;

      // Row-level links win over the card-level default (top-weighted fund).
      item.querySelectorAll(".fund-search-fund-row").forEach((row) => {
        row.addEventListener("click", (e) => {
          e.stopPropagation();
          selectResult(row.dataset.fund, company);
        });
      });
      item.addEventListener("click", () =>
        selectResult(hits[0].fundKey, company),
      );
      results.appendChild(item);
    }
  }

  // Jump to the chosen fund and flash-highlight the stock's row so it's
  // obvious we've landed in the right place.
  function selectResult(fundKey, company) {
    $("fundSelect").value = fundKey;
    switchFund(fundKey);

    const tableSearch = $("searchInput");
    tableSearch.value = company;

    // Render the holdings table (latest vs earliest month) so the row is
    // actually visible — the table only exists inside the delta view.
    $("compareSelect").value = "compare-all";
    showDelta();

    for (const tr of $("holdingsBody").querySelectorAll("tr")) {
      tr.classList.add("row-flash");
    }
    api.close();
  }
}

// ---------------------------------------------------------------------------
// Smart Money Moves — cross-fund consensus
// Aggregates each fund's month-over-month delta across ALL funds for a chosen
// month: which stocks were newly bought / increased / decreased / exited, and
// by how many funds. Equity-category moves only — TREPS/cash churn and debt
// reshuffles aren't a stock-picking signal.
// ---------------------------------------------------------------------------

let consensusFilter = "all";
let consensusSortCol = "funds";
let consensusSortDir = "desc";
let _consensusBound = false;
let _consensusCache = { monthKey: null, result: null };

const CONS_STATUS_ORDER = ["new", "increased", "decreased", "exited"];
const CONS_STATUS_WORDS = {
  new: "New entry",
  increased: "Increased",
  decreased: "Decreased",
  exited: "Exited",
};

// Months where at least one fund has data AND a prior month to diff against.
function consensusMonthKeys() {
  const keys = new Set();
  for (const fundKey of Object.keys(FUNDS)) {
    const months = availableMonths[fundKey] || [];
    months.forEach((m, i) => {
      if (i > 0) keys.add(m.key);
    });
  }
  return [...keys].sort((a, b) => {
    const [am, ay] = a.split("-");
    const [bm, by] = b.split("-");
    return ay - by || MONTH_INDEX.get(am) - MONTH_INDEX.get(bm);
  });
}

async function buildConsensus(monthKey) {
  const byCompany = new Map();
  const fundsReporting = [];

  for (const [fundKey, cfg] of Object.entries(FUNDS)) {
    const months = availableMonths[fundKey] || [];
    const idx = months.findIndex((m) => m.key === monthKey);
    if (idx <= 0) continue; // month not published for this fund, or no baseline
    const [cur, prev] = await Promise.all([
      ensureMonth(fundKey, monthKey),
      ensureMonth(fundKey, months[idx - 1].key),
    ]);
    if (!cur?.holdings || !prev?.holdings) continue;

    fundsReporting.push(fundKey);
    const delta = calculateDelta(cur, prev);
    for (const d of delta.all) {
      if (d.status === "unchanged") continue;
      if (categoryOf(d.instrumentType || "equity") !== "stocks") continue;
      const gk = companyGroupKey(d.company);
      if (!gk) continue;
      let rec = byCompany.get(gk);
      if (!rec) {
        rec = { moves: [] };
        byCompany.set(gk, rec);
      }
      rec.moves.push({
        company: d.company,
        fundKey,
        displayName: cfg.displayName,
        status: d.status,
        navDelta: d.navDelta,
        currentNAV: d.currentNAV,
        previousNAV: d.previousNAV,
      });
    }
  }

  const rows = [...byCompany.values()].map((r) => {
    const counts = { new: 0, increased: 0, decreased: 0, exited: 0 };
    for (const m of r.moves) counts[m.status]++;
    // Display spelling: variant attached to the largest single move
    const topMove = r.moves.reduce((a, b) =>
      Math.abs(b.navDelta) > Math.abs(a.navDelta) ? b : a,
    );
    return {
      company: topMove.company,
      moves: r.moves,
      counts,
      netDelta: r.moves.reduce((s, m) => s + m.navDelta, 0),
      currentWeight: r.moves.reduce((s, m) => s + (m.currentNAV || 0), 0),
      fundCount: r.moves.length,
    };
  });

  return { rows, fundsReporting };
}

async function getConsensus(monthKey) {
  if (_consensusCache.monthKey !== monthKey || !_consensusCache.result) {
    _consensusCache = { monthKey, result: await buildConsensus(monthKey) };
  }
  return _consensusCache.result;
}

// Aggregate navDelta restricted to one status — secondary sort key inside a
// bucket (a company can be "new" in one fund and "decreased" in another).
function statusDelta(row, status) {
  return row.moves.reduce(
    (s, m) => s + (m.status === status ? m.navDelta : 0),
    0,
  );
}

const CONS_SORTERS = {
  all: (a, b) =>
    b.fundCount - a.fundCount || Math.abs(b.netDelta) - Math.abs(a.netDelta),
  new: (a, b) =>
    b.counts.new - a.counts.new || statusDelta(b, "new") - statusDelta(a, "new"),
  increased: (a, b) =>
    b.counts.increased - a.counts.increased ||
    statusDelta(b, "increased") - statusDelta(a, "increased"),
  decreased: (a, b) =>
    b.counts.decreased - a.counts.decreased ||
    statusDelta(a, "decreased") - statusDelta(b, "decreased"),
  exited: (a, b) =>
    b.counts.exited - a.counts.exited ||
    statusDelta(a, "exited") - statusDelta(b, "exited"),
};

// Clickable column sorts (dir = "asc" | "desc"). For the Funds column inside
// a bucket filter we count only moves of that status — "# funds newly
// buying" is the meaningful number there, not total moves.
const CONS_COL_SORTERS = {
  company: (a, b, dir) =>
    dir === "asc"
      ? a.company.localeCompare(b.company)
      : b.company.localeCompare(a.company),
  funds: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) *
    ((consensusFilter === "all" ? a.fundCount : a.counts[consensusFilter]) -
      (consensusFilter === "all" ? b.fundCount : b.counts[consensusFilter])),
  nav: (a, b, dir) => (dir === "asc" ? 1 : -1) * (a.currentWeight - b.currentWeight),
  netdelta: (a, b, dir) => (dir === "asc" ? 1 : -1) * (a.netDelta - b.netDelta),
};

const CONS_COL_DEF_DIR = { company: "asc" }; // everything else defaults to desc

function populateConsensusMonths() {
  const sel = $("consensusMonth");
  const keys = consensusMonthKeys();
  sel.innerHTML = keys
    .map((k) => {
      const [m, y] = k.split("-");
      return `<option value="${k}">${m} ${y}</option>`;
    })
    .join("");
  if (keys.length) sel.value = keys[keys.length - 1];
}

// Collapse state persists across visits — the section defaults to collapsed
// so it doesn't push the holdings table down the page.
const CONS_OPEN_KEY = "mf_consensus_open";

function setConsensusOpen(open) {
  const head = $("consHead");
  head.setAttribute("aria-expanded", open ? "true" : "false");
  $("consBody").style.display = open ? "block" : "none";
  $("consArrow").textContent = open ? "▾" : "▸";
  $("consMini").style.display = open ? "none" : "";
  try {
    localStorage.setItem(CONS_OPEN_KEY, open ? "1" : "0");
  } catch {}
}

async function renderConsensus() {
  const section = $("consensusSection");
  const monthKey = $("consensusMonth").value;
  if (!monthKey) {
    section.style.display = "none";
    return;
  }

  const [m, y] = monthKey.split("-");
  const open = $("consHead").getAttribute("aria-expanded") === "true";

  // Collapsed: show a metadata-only teaser — no file fetches. The full
  // aggregation runs on expand (or when data is already cached).
  if (!open && !_consensusCache.result) {
    section.style.display = "block";
    const reporting = Object.keys(FUNDS).filter((f) =>
      (availableMonths[f] || []).some((mm, i) => i > 0 && mm.key === monthKey),
    ).length;
    $("consMini").textContent =
      `${m} ${y} · ${reporting}/${Object.keys(FUNDS).length} funds`;
    return;
  }

  const { rows, fundsReporting } = await getConsensus(monthKey);
  section.style.display = "block";

  $("consensusScope").textContent =
    `${m} ${y} · ${fundsReporting.length} of ${Object.keys(FUNDS).length} funds published · ` +
    `each fund vs its previous published month · equity moves only`;

  // Collapsed-state teaser: the headline numbers stay visible in the header.
  $("consMini").textContent =
    `${m} ${y} · ${fundsReporting.length}/${Object.keys(FUNDS).length} funds · ` +
    `${rows.length} equity moves`;

  $("consCountAll").textContent = rows.length;
  for (const f of ["new", "increased", "decreased", "exited"]) {
    const elId = `consCount${f[0].toUpperCase() + f.slice(1)}`;
    $(elId).textContent = rows.filter((r) => r.counts[f] > 0).length;
  }

  const q = $("consensusSearch").value.trim().toLowerCase();
  let items = rows.filter(
    (r) => consensusFilter === "all" || r.counts[consensusFilter] > 0,
  );
  if (q) items = items.filter((r) => r.company.toLowerCase().includes(q));
  const colSort = CONS_COL_SORTERS[consensusSortCol];
  items.sort(
    (a, b) => colSort(a, b, consensusSortDir) || CONS_SORTERS.all(a, b),
  );

  document
    .querySelectorAll("#consensusTable th.sortable")
    .forEach((th) => {
      const active = th.dataset.col === consensusSortCol;
      th.classList.toggle("sorted", active);
      const arrow = th.querySelector(".sort-arrow");
      if (arrow) {
        arrow.textContent = active
          ? consensusSortDir === "asc"
            ? "▲"
            : "▼"
          : "";
      }
    });

  const tbody = $("consensusBody");
  if (!items.length) {
    tbody.innerHTML =
      `<tr><td colspan="6" class="consensus-empty">` +
      `No moves${q ? ` matching &quot;${escapeHtml(q)}&quot;` : ""} for ${m} ${y}` +
      `</td></tr>`;
    return;
  }

  tbody.innerHTML = items
    .map((r, i) => {
      const chips = r.moves
        .filter(
          (mv) => consensusFilter === "all" || mv.status === consensusFilter,
        )
        .sort(
          (a, b) =>
            CONS_STATUS_ORDER.indexOf(a.status) -
              CONS_STATUS_ORDER.indexOf(b.status) ||
            Math.abs(b.navDelta) - Math.abs(a.navDelta),
        )
        .map(
          (mv) =>
            `<span class="cons-chip chip-${mv.status}" ` +
            `title="${CONS_STATUS_WORDS[mv.status]}: ${formatPercent(mv.previousNAV)} → ${formatPercent(mv.currentNAV)}">` +
            `${escapeHtml(mv.displayName)} ${formatDelta(mv.navDelta)}</span>`,
        )
        .join("");
      const netCls = r.netDelta >= 0 ? "delta-positive" : "delta-negative";
      return `<tr>
        <td>${i + 1}</td>
        <td><span class="cell-name">${escapeHtml(r.company)}</span></td>
        <td class="num">${r.fundCount}</td>
        <td class="num">${formatPercent(r.currentWeight)}</td>
        <td class="num ${netCls}">${formatDelta(r.netDelta)}</td>
        <td><div class="cons-fundmoves">${chips}</div></td>
      </tr>`;
    })
    .join("");
}

// Bound-once listener wiring + (re)build. Called from init() and reloadData()
// — a sync can add a new month to the dropdown and invalidates the cache.
function initConsensus() {
  if (!_consensusBound) {
    _consensusBound = true;
    const toggle = () => {
      setConsensusOpen(
        $("consHead").getAttribute("aria-expanded") !== "true",
      );
      renderConsensus();
    };
    $("consHead").addEventListener("click", toggle);
    $("consHead").addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
    $("consensusMonth").addEventListener("change", renderConsensus);
    $("consensusSearch").addEventListener("input", renderConsensus);
    document
      .querySelectorAll("#consensusTable th.sortable")
      .forEach((th) => {
        th.addEventListener("click", () => {
          const col = th.dataset.col;
          if (consensusSortCol === col) {
            consensusSortDir = consensusSortDir === "asc" ? "desc" : "asc";
          } else {
            consensusSortCol = col;
            consensusSortDir = CONS_COL_DEF_DIR[col] ?? "desc";
          }
          renderConsensus();
        });
      });
    document
      .querySelectorAll("#consensusCards .delta-stat")
      .forEach((card) => {
        card.addEventListener("click", () => {
          consensusFilter = card.dataset.consfilter;
          document
            .querySelectorAll("#consensusCards .delta-stat")
            .forEach((c) => c.classList.remove("active"));
          card.classList.add("active");
          renderConsensus();
        });
      });
  }
  _consensusCache = { monthKey: null, result: null };
  populateConsensusMonths();
  renderConsensus();
  let savedOpen = null;
  try {
    savedOpen = localStorage.getItem(CONS_OPEN_KEY);
  } catch {}
  setConsensusOpen(savedOpen === "1");
}

async function init() {
  const loading = document.getElementById("loadingOverlay");

  // Sync button only works locally against sync_server.py; production
  // sync is handled by the scheduled GitHub Actions workflow
  const syncBtn = document.getElementById("syncBtn");
  if (
    syncBtn &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1"
  ) {
    syncBtn.style.display = "none";
  }

  try {
    availableMonths = await loadAvailableMonths();

    const totalMonths = Object.values(availableMonths).reduce(
      (sum, arr) => sum + arr.length,
      0,
    );
    if (totalMonths === 0) {
      loading.innerHTML = `
        <div style="text-align: center; padding: 40px;">
          <h2>No Data Found</h2>
          <p style="margin-top: 16px; color: #666;">
            Please run the extraction script first:<br><br>
            <code style="background: #f3f4f6; padding: 8px 16px; border-radius: 4px;">
              uv run python scripts/extract_all_funds.py
            </code>
          </p>
        </div>
      `;
      return;
    }

    populateFundSelector(availableMonths);
    populateDropdowns(availableMonths);
    initFundSearch();
    initCompanySearch();
    initConsensus();
    initColumnResize();

    const fundMonths = availableMonths[currentFund] || [];
    if (fundMonths.length > 0) {
      const latestKey = fundMonths[fundMonths.length - 1].key;
      await displayMonth(latestKey);
    }
    warmDataCache();

    // Event listeners
    document.getElementById("fundSelect").addEventListener("change", (e) => {
      switchFund(e.target.value);
    });

    document.getElementById("monthSelect").addEventListener("change", (e) => {
      displayMonth(e.target.value);
    });

    document.getElementById("compareBtn").addEventListener("click", showDelta);

    document.getElementById("syncBtn").addEventListener("click", handleSync);

    document.getElementById("searchInput").addEventListener("input", () => {
      if (currentDelta) {
        renderTable(currentDelta, currentFilter);
      }
    });

    document.getElementById("sortSelect").addEventListener("change", () => {
      if (currentDelta) {
        renderTable(currentDelta, currentFilter);
      }
    });

    document.getElementById("typeSelect").addEventListener("change", () => {
      if (currentDelta) {
        renderTable(currentDelta, currentFilter);
      }
    });

    document
      .getElementById("filterAdded")
      .addEventListener("click", () => setActiveFilter("added"));
    document
      .getElementById("filterRemoved")
      .addEventListener("click", () => setActiveFilter("removed"));
    document
      .getElementById("filterChanged")
      .addEventListener("click", () => setActiveFilter("changed"));
    document
      .getElementById("filterAll")
      .addEventListener("click", () => setActiveFilter("all"));

    loading.classList.add("hidden");
  } catch (error) {
    console.error("Initialization error:", error);
    loading.innerHTML = `
      <div style="text-align: center; padding: 40px; color: #ef4444;">
        <h2>Error Loading Data</h2>
        <p style="margin-top: 16px;">${error.message}</p>
      </div>
    `;
  }
}

// ---------------------------------------------------------------------------
// TREPS toggletip machinery (popover="hint" + interest invokers)
// Three layers, all conditional so modern browsers pay nothing:
// 1. interestfor polyfill — hover/focus/long-press opening (FF/Safari lack it)
// 2. popover polyfill — only for pre-2024 browsers without any popover support
// 3. hint->auto swap — where popover exists but the "hint" value doesn't
//    (Safari), a manual-mode fallback would never light-dismiss
// Plus keeping aria-expanded in sync from the popover's own toggle events.
// ---------------------------------------------------------------------------
(function initToggletips() {
  if (!("interestForElement" in HTMLButtonElement.prototype)) {
    import("https://unpkg.com/interestfor@latest").catch(() => {});
  }
  if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
    import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(
      () => {},
    );
  }

  const probe = document.createElement("div");
  probe.popover = "hint";
  if (probe.popover !== "hint") {
    // Type must switch in beforetoggle — the browser reads it after that
    // event, and changing an already-open popover's type closes it. The event
    // doesn't bubble, hence the capture listener.
    document.addEventListener(
      "beforetoggle",
      ({ target, newState }) => {
        if (
          newState === "open" &&
          target.getAttribute?.("popover") === "hint" &&
          document.querySelector(
            `[popovertarget="${CSS.escape(target.id)}"]`,
          )
        ) {
          target.popover = "auto";
        }
      },
      true,
    );
  }

  // aria-expanded mirrors the popover, which is the source of truth — it can
  // close via Escape or light dismiss, and several badges share one hint.
  // toggle doesn't bubble either, so this is a capture listener too.
  document.addEventListener(
    "toggle",
    ({ target, newState }) => {
      if (target.id !== "treps-help") return;
      const expanded = newState === "open" ? "true" : "false";
      document
        .querySelectorAll('[popovertarget="treps-help"]')
        .forEach((btn) => btn.setAttribute("aria-expanded", expanded));
    },
    true,
  );
})();

document.addEventListener("DOMContentLoaded", init);
