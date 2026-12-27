/* ============================================================================
   Warm Hand-Painted Journal & Multi-Scenario Sandbox Frontend (`web/app.js`)
   - 100% Schema-Driven (Zero Genre Coupling)
   - Per-Turn Episode Poster (`assets/posters/tick_<N>.jpg`)
   - Dynamic Status-Evolved Character Portrait Cards (`assets/portraits/<cid>.jpg?v=<ver>`)
   - Exquisite Painted Scene Background + Layered Architectural SVG Overlay
   - Per-Turn Literary Stories by Persistent Narrative Subagent
   - First-Class Mobile RWD (Bottom Tabs, Touch Pinch-Zoom/Pan, Bottom-Sheet Modals)
   ============================================================================ */

const state = {
  scenarios: [],
  activeScenarioId: null,
  manifest: null,
  uiSchema: null,
  charter: null,
  latestMtime: 0,
  latestTick: 0,
  viewingTick: 0,
  isViewingLatest: true,
  activeViewMode: "floorplan", // "floorplan" | "worldmap"
  activeMobileTab: "map",      // "map" | "roster" | "stories"
  rosterFilter: "all",         // "all" | "alive" | "alert"
  privacyShieldOn: false,
  selectedCharacterId: null,
  focusedCharacterId: null,
  mapBaseW: 1200,
  mapBaseH: 820,
  mapZoomBox: null,            // { x, y, w, h } or null for full view
  liveState: null,
  snapshotCache: {},
  bioCache: {},
  staticMode: false,
  lastGatekeeperVerdict: null,
};

const STAT_LABELS_ZH = {
  str: "力量 STR",
  dex: "敏捷 DEX",
  con: "體魄 CON",
  int: "智力 INT",
  wis: "感知 WIS",
  cha: "魅力 CHA",
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const t = document.getElementById("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add("hidden"), 3400);
}

function portraitUrl(c) {
  const ver = c.portrait_version || 1;
  return `assets/portraits/${encodeURIComponent(c.id)}.jpg?v=${ver}`;
}

function posterUrl(tick) {
  return `assets/posters/tick_${tick}.jpg`;
}

function mapFeelingLabel(score) {
  const s = Number(score || 0);
  if (s >= 80) return "生死相託";
  if (s >= 55) return "視如至親";
  if (s >= 30) return "信任依賴";
  if (s >= 10) return "抱持好感";
  if (s >= -9) return "保留觀望";
  if (s >= -29) return "暗懷戒心";
  if (s >= -54) return "極度排斥";
  return "深惡痛絕";
}

function getActiveRegions(bundle) {
  return bundle?.topology?.regions || bundle?.regions?.regions || {};
}

function getActiveRegionObj(bundle) {
  const regions = getActiveRegions(bundle);
  const activeId =
    bundle?.world_state?.active_region_id ||
    bundle?.topology?.active_region_id ||
    Object.keys(regions)[0];
  return regions[activeId] || Object.values(regions)[0] || null;
}

function findZoneName(bundle, regionId, subzoneId) {
  const regions = getActiveRegions(bundle);
  const reg = regions[regionId] || getActiveRegionObj(bundle);
  if (!reg) return subzoneId || "未知位置";
  for (const z of reg.open_zones || []) {
    if (z.id === subzoneId) return z.short_name || z.name;
  }
  for (const b of reg.buildings || []) {
    for (const sz of b.subzones || []) {
      if (sz.id === subzoneId) return sz.short_name || sz.name;
    }
  }
  return subzoneId;
}

function classifyCharacterBadge(c, uiSchema) {
  if (c.status !== "alive") {
    return { cls: "dead", text: "已罹難", ring: "#6b7280", isAlert: true };
  }
  const vc = String(c.visual_condition || "").trim();
  if (vc) {
    const shortVc = vc.length > 8 ? `🪢 ${vc.slice(0, 7)}…` : `🪢 ${vc}`;
    return { cls: "captive", text: shortVc, ring: "#dc2626", isAlert: true };
  }
  const ms = c.mental_state || {};
  if (ms.mode === "breakdown") {
    return {
      cls: "breakdown",
      text: `🧠 ${ms.label || "理智斷線"}`,
      ring: "#9333ea",
      isAlert: true,
    };
  }
  if (ms.mode === "lucid_resolve") {
    return {
      cls: "lucid",
      text: `🌟 ${ms.label || "絕境清明"}`,
      ring: "#0d9488",
      isAlert: false,
    };
  }
  const meters = c.meters || {};
  const hp = Number(meters.health ?? 100);
  const stress = Number(meters.stress ?? 0);
  if (hp <= 45) {
    return { cls: "warn", text: "重傷危急", ring: "#ea580c", isAlert: true };
  }
  if (stress >= 72 || hp <= 68) {
    return { cls: "warn", text: "高壓緊繃", ring: "#d97706", isAlert: true };
  }
  return { cls: "alive", text: "存活", ring: "#41763c", isAlert: false };
}

function activeBundle() {
  if (state.isViewingLatest && state.liveState) return state.liveState;
  return state.snapshotCache[state.viewingTick] || state.liveState;
}

/* ============================================================================
   Data Fetching & Scenario Switching
   ============================================================================ */

function applyStaticModeUI(scenarioName, scenarioId) {
  state.staticMode = true;
  document.body.classList.add("is-static-mode");
  const obsBtn = document.getElementById("btn-observer-modal");
  if (obsBtn) obsBtn.classList.add("hidden");
  const nextBtn = document.getElementById("btn-next-tick");
  if (nextBtn) nextBtn.classList.add("hidden");
  const syncDot = document.getElementById("live-sync-dot");
  if (syncDot) {
    syncDot.textContent = "⚡ 靜態高速站";
    syncDot.title = "GitHub Pages 靜態閱讀模式（每回合自動更新）";
  }
  const sel = document.getElementById("scenario-select");
  if (sel) {
    const label = scenarioName || scenarioId || "當前劇本";
    sel.innerHTML = `<option value="${esc(scenarioId || "")}" selected>${esc(label)}</option>`;
    sel.disabled = true;
  }
}

async function fetchScenarios() {
  if (state.staticMode) return false;
  try {
    const res = await fetch(`/api/scenarios?_=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return false;
    const data = await res.json();
    state.scenarios = data.scenario_details || [];
    state.activeScenarioId = data.active_scenario_id;

    const sel = document.getElementById("scenario-select");
    if (sel) {
      sel.innerHTML = state.scenarios
        .map(
          (s) =>
            `<option value="${esc(s.id)}" ${s.id === state.activeScenarioId ? "selected" : ""}>${esc(s.name)}</option>`
        )
        .join("");
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function loadFullState(preserveViewingTick = false) {
  const hasApi = await fetchScenarios();
  if (!hasApi) {
    state.staticMode = true;
  }

  if (state.staticMode) {
    const [mRes, lRes] = await Promise.all([
      fetch(`data/manifest.json?_=${Date.now()}`, { cache: "no-store" }),
      fetch(`data/latest.json?_=${Date.now()}`, { cache: "no-store" }),
    ]);
    if (mRes.ok) {
      state.manifest = await mRes.json();
    }
    if (lRes.ok) {
      const lData = await lRes.json();
      state.liveState = lData;
      state.uiSchema = lData.ui_schema || state.manifest?.ui_schema;
      state.charter = lData.charter || state.manifest?.charter;
      state.activeScenarioId = lData.scenario_id || state.manifest?.scenario_id;
      state.latestMtime = lData.mtime || state.manifest?.updated_at_mtime || 0;
      state.latestTick = lData.world_state?.tick ?? state.manifest?.latest_tick ?? 0;
      applyStaticModeUI(state.charter?.scenario_name || state.uiSchema?.scenario_name, state.activeScenarioId);
    }
  } else {
    const [mRes, sRes] = await Promise.all([
      fetch(`data/manifest.json?_=${Date.now()}`, { cache: "no-store" }),
      fetch(`/api/state?_=${Date.now()}`, { cache: "no-store" }),
    ]);

    if (sRes.ok) {
      const sData = await sRes.json();
      state.liveState = sData;
      state.uiSchema = sData.ui_schema;
      state.charter = sData.charter;
      state.latestMtime = sData.mtime || 0;
      state.latestTick = sData.world_state?.tick ?? 0;
    }

    if (mRes.ok) {
      state.manifest = await mRes.json();
    }
  }

  if (!preserveViewingTick || state.isViewingLatest) {
    state.viewingTick = state.latestTick;
    state.isViewingLatest = true;
  }
  await ensureSnapshotLoaded(state.viewingTick);
  renderAll();
}

async function ensureSnapshotLoaded(tick) {
  if (tick === state.latestTick && state.liveState) return state.liveState;
  if (state.snapshotCache[tick]) return state.snapshotCache[tick];
  const res = await fetch(`data/tick_${tick}.json?_=${Date.now()}`, { cache: "no-store" });
  if (res.ok) {
    const snap = await res.json();
    state.snapshotCache[tick] = snap;
    return snap;
  }
  return state.liveState;
}

async function selectTick(tick) {
  const maxTick = state.latestTick;
  const clamped = Math.max(0, Math.min(maxTick, Number(tick)));
  state.viewingTick = clamped;
  state.isViewingLatest = clamped === maxTick;
  await ensureSnapshotLoaded(clamped);
  renderAll();
}

/* ============================================================================
   Master Render Pipeline
   ============================================================================ */

function renderAll() {
  const bundle = activeBundle();
  if (!bundle || !bundle.world_state) return;

  renderHeaderAndNarrative(bundle);
  renderTickTimeline();
  renderEpisodePoster(bundle);
  if (state.activeViewMode === "worldmap") {
    renderWorldGraphSvg(bundle);
  } else {
    renderSceneFloorplanSvg(bundle);
  }
  renderRosterCards(bundle);
  renderStoryStream(bundle, "mobile-story-stream-list");

  if (state.selectedCharacterId) {
    const c = (bundle.characters || []).find((x) => x.id === state.selectedCharacterId);
    if (c) renderCharacterModalContent(c, bundle);
  }
}

function renderHeaderAndNarrative(bundle) {
  const ws = bundle.world_state;
  const charter = state.charter || {};
  const chars = bundle.characters || [];
  const aliveCount = chars.filter((c) => c.status === "alive").length;

  document.title = `${charter.scenario_name || "敘事沙盒"} · Tick ${ws.tick}`;
  document.getElementById("hud-subtitle").textContent =
    `${charter.genre || "多代理人沙盒"}｜${ws.environment_status || ""}`;
  document.getElementById("hud-clock").textContent =
    `DAY ${ws.day || 1} · ${ws.clock || "--:--"} · Tick ${ws.tick ?? 0}`;
  document.getElementById("hud-timescale").textContent =
    String(ws.timescale || "60分鐘").split(" ")[0];
  document.getElementById("hud-alive").textContent = `存活 ${aliveCount}/${chars.length}`;
  document.getElementById("mob-roster-tab-label").textContent = `角色 (${aliveCount}/${chars.length})`;

  // Privacy toggle visibility
  const privCfg = state.uiSchema?.privacy_modes || {};
  const privBtn = document.getElementById("btn-privacy-toggle");
  if (privCfg.enable_hidden_antagonist_toggle) {
    privBtn.classList.remove("hidden");
    privBtn.classList.toggle("active", state.privacyShieldOn);
    privBtn.textContent = state.privacyShieldOn ? "🕵️ 已遮蔽私密動機" : `🕵️ ${privCfg.toggle_label || "遮蔽私密動機"}`;
  } else {
    privBtn.classList.add("hidden");
  }

  // Headline & Narrative
  const histList = state.manifest?.history || state.liveState?.history || [];
  const histEntry =
    bundle.history_entry ||
    histList.find((h) => h.tick === ws.tick) ||
    {};

  const headline = histEntry.headline || (ws.tick === 0 ? "序章：迷霧降臨之夜" : `Tick ${ws.tick}`);
  document.getElementById("tick-headline-tag").textContent = state.isViewingLatest
    ? `本回焦點 · ${headline}`
    : `歷史回放 (Tick ${ws.tick}) · ${headline}`;
  document.getElementById("hud-weather").textContent = `🌫️ ${ws.weather || ""}`;
  document.getElementById("hud-tension").textContent = `張力 ${ws.tension_level ?? "--"}/100`;
  document.getElementById("creator-narrative-text").textContent =
    histEntry.creator_summary || ws.creator_narrative || "";

  // Ending banner
  const endBox = document.getElementById("ending-banner");
  if (ws.ending_state) {
    const isGood = String(ws.ending_state.outcome || "").includes("escape") || (ws.ending_state.escaped_count || 0) > 0;
    endBox.className = `ending-banner ${isGood ? "good-end" : "bad-end"}`;
    endBox.innerHTML = `
      <div style="font-weight:800;font-size:14px;margin-bottom:3px;">🏁 劇本終局：${esc(ws.ending_state.outcome)}</div>
      <div style="font-size:12.8px;line-height:1.55;">${esc(ws.ending_state.announcement || "")}</div>
    `;
  } else {
    endBox.className = "ending-banner hidden";
    endBox.innerHTML = "";
  }

  const badge = document.getElementById("viewing-mode-badge");
  if (state.isViewingLatest) {
    badge.className = "viewing-badge latest";
    badge.textContent = "🟢 最新現場";
    badge.onclick = null;
  } else {
    badge.className = "viewing-badge history";
    badge.textContent = `⏪ 回放 Tick ${state.viewingTick}（點此回最新）`;
    badge.onclick = () => selectTick(state.latestTick);
  }
}

function renderTickTimeline() {
  const track = document.getElementById("tick-pills-track");
  const ticks = state.manifest?.ticks || [{ tick: 0, clock: state.liveState?.world_state?.clock || "19:00" }];
  track.innerHTML = ticks
    .map((t) => {
      const active = t.tick === state.viewingTick ? "active" : "";
      const label = t.tick === 0 ? `序章 (${t.clock || ""})` : `T${t.tick} · ${t.clock || ""}`;
      return `<button class="tick-pill ${active}" data-tick="${t.tick}" type="button" title="${esc(t.headline || "")}">${esc(label)}</button>`;
    })
    .join("");

  track.querySelectorAll(".tick-pill").forEach((btn) => {
    btn.addEventListener("click", () => selectTick(Number(btn.dataset.tick)));
  });

  document.getElementById("btn-prev-tick").disabled = state.viewingTick <= 0;
  document.getElementById("btn-fwd-tick").disabled = state.viewingTick >= state.latestTick;
}

/* ============================================================================
   Per-Turn Cinematic Poster Card
   ============================================================================ */

function renderEpisodePoster(bundle) {
  const ws = bundle.world_state;
  const tick = ws.tick ?? 0;
  const histList = state.manifest?.history || state.liveState?.history || [];
  const histEntry = bundle.history_entry || histList.find((h) => h.tick === tick) || {};
  const headline =
    histEntry.headline ||
    (tick === 0
      ? `${state.charter?.scenario_name || ""} — 序章開場`
      : ws.environment_status || `Tick ${tick}`);

  const img = document.getElementById("episode-poster-img");
  const ph = document.getElementById("poster-placeholder");
  const phText = document.getElementById("poster-ph-text");

  document.getElementById("episode-poster-badge").textContent =
    `🎬 Tick ${tick} · DAY ${ws.day || 1} ${ws.clock || ""}`;
  document.getElementById("episode-poster-env").textContent = ws.weather || "";
  document.getElementById("episode-poster-headline").textContent = headline;

  const targetSrc = `${posterUrl(tick)}?m=${Math.floor(state.latestMtime || 1)}`;
  if (img.dataset.loadedSrc !== targetSrc) {
    img.dataset.loadedSrc = targetSrc;
    img.classList.remove("hidden");
    ph.classList.add("hidden");
    img.onload = () => {
      img.classList.remove("hidden");
      ph.classList.add("hidden");
    };
    img.onerror = () => {
      img.classList.add("hidden");
      ph.classList.remove("hidden");
      phText.textContent = `Tick ${tick} 劇照海報生成／同步中`;
    };
    img.src = targetSrc;
  }
}

/* ============================================================================
   Exquisite Hand-Painted Scene Floorplan + SVG Architectural & Token Overlay
   ============================================================================ */

function applySvgViewBox() {
  const svg = document.getElementById("atlas-svg");
  const resetBtn = document.getElementById("btn-reset-zoom");
  if (!svg) return;
  if (state.mapZoomBox) {
    const { x, y, w, h } = state.mapZoomBox;
    svg.setAttribute("viewBox", `${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`);
    svg.classList.add("is-zoomed");
    if (resetBtn) resetBtn.style.display = "inline-flex";
  } else {
    svg.setAttribute("viewBox", `0 0 ${state.mapBaseW} ${state.mapBaseH}`);
    svg.classList.remove("is-zoomed");
    if (resetBtn) resetBtn.style.display = "none";
  }
}

function zoomMapByFactor(factor) {
  const bw = state.mapBaseW;
  const bh = state.mapBaseH;
  const cur = state.mapZoomBox || { x: 0, y: 0, w: bw, h: bh };
  const nw = Math.max(260, Math.min(bw, cur.w * factor));
  const nh = (nw / bw) * bh;
  if (nw >= bw - 8) {
    state.mapZoomBox = null;
  } else {
    const cx = cur.x + cur.w / 2;
    const cy = cur.y + cur.h / 2;
    const nx = Math.max(0, Math.min(bw - nw, cx - nw / 2));
    const ny = Math.max(0, Math.min(bh - nh, cy - nh / 2));
    state.mapZoomBox = { x: nx, y: ny, w: nw, h: nh };
  }
  applySvgViewBox();
}

function focusCharacterOnMap(c) {
  if (!c || !c.location) return;
  state.focusedCharacterId = c.id;
  state.activeViewMode = "floorplan";
  document.getElementById("btn-floorplan-view").classList.add("active");
  document.getElementById("btn-worldmap-view").classList.remove("active");

  // On mobile, automatically switch to Map tab so the user immediately sees the character!
  if (window.innerWidth <= 900) {
    switchMobileTab("map");
  }

  const bw = state.mapBaseW;
  const bh = state.mapBaseH;
  const zw = Math.min(bw, 480);
  const zh = (zw / bw) * bh;
  const cx = Number(c.location.x || bw / 2);
  const cy = Number(c.location.y || bh / 2);
  state.mapZoomBox = {
    x: Math.max(0, Math.min(bw - zw, cx - zw / 2)),
    y: Math.max(0, Math.min(bh - zh, cy - zh / 2)),
    w: zw,
    h: zh,
  };
  renderAll();
}

function renderPropSvg(p) {
  const { type, x, y, w = 40, h = 24, label = "" } = p;
  if (type === "bus") {
    return `
      <g opacity="0.88">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="#d4b46a" stroke="#3c2a1b" stroke-width="2.2"/>
        <rect x="${x + 8}" y="${y + 6}" width="${w - 18}" height="${h - 12}" rx="4" fill="#5e6b73" opacity="0.72"/>
        <line x1="${x + 35}" y1="${y + 6}" x2="${x + 35}" y2="${y + h - 6}" stroke="#3c2a1b" stroke-width="1.5"/>
        <line x1="${x + 68}" y1="${y + 6}" x2="${x + 68}" y2="${y + h - 6}" stroke="#3c2a1b" stroke-width="1.5"/>
        <text x="${x + w / 2}" y="${y + h / 2 + 4}" text-anchor="middle" font-size="10.5" font-weight="800" fill="#fff8ea">${esc(label || "遊覽車")}</text>
      </g>`;
  }
  if (type === "archway") {
    return `
      <g opacity="0.9">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#5a3824" stroke="#2d1a0f" stroke-width="2"/>
        <line x1="${x + 4}" y1="${y + 12}" x2="${x + w - 4}" y2="${y + 12}" stroke="#c9a06c" stroke-width="2"/>
        <line x1="${x + 4}" y1="${y + h - 12}" x2="${x + w - 4}" y2="${y + h - 12}" stroke="#c9a06c" stroke-width="2"/>
      </g>`;
  }
  if (type === "altar" || type === "idol") {
    return `
      <g opacity="0.9">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${type === "idol" ? "#3b2322" : "#5e463b"}" stroke="#9e3126" stroke-width="2"/>
        <circle cx="${x + w / 2}" cy="${y + h / 2}" r="${Math.min(w, h) * 0.26}" fill="#8c1d18" opacity="0.65"/>
        ${label ? `<text x="${x + w / 2}" y="${y + h + 12}" text-anchor="middle" font-size="10" font-weight="800" fill="#fca5a5">${esc(label)}</text>` : ""}
      </g>`;
  }
  if (type === "torch") {
    return `
      <g>
        <circle cx="${x + 9}" cy="${y + 9}" r="18" fill="url(#red-torch-glow)"/>
        <circle cx="${x + 9}" cy="${y + 9}" r="5" fill="#ef4444" stroke="#fef08a" stroke-width="1.5"/>
      </g>`;
  }
  if (type === "shelf" || type === "counter") {
    return `
      <g opacity="0.82">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${type === "counter" ? "#7a5333" : "#8b6340"}" stroke="#4a311d" stroke-width="1.4"/>
        <line x1="${x + 4}" y1="${y + h / 2}" x2="${x + w - 4}" y2="${y + h / 2}" stroke="#cfa97e" stroke-width="1"/>
      </g>`;
  }
  if (type === "bed") {
    return `
      <g opacity="0.82">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#cbb99d" stroke="#5d4633" stroke-width="1.4"/>
        <rect x="${x + 4}" y="${y + 4}" width="16" height="${h - 8}" rx="3" fill="#efe6d5"/>
      </g>`;
  }
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#8b6848" opacity="0.78" stroke="#4d3623" stroke-width="1.3"/>`;
}

function computeAvoidantTokens(characters, baseW, baseH) {
  const placed = [];
  return characters.map((c) => {
    let x = Number(c.location?.x ?? baseW / 2);
    let y = Number(c.location?.y ?? baseH / 2);
    for (let iter = 0; iter < 12; iter++) {
      let moved = false;
      for (const p of placed) {
        const dx = x - p.x;
        const dy = y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 38) {
          const ang = dist < 0.5 ? placed.length * 1.15 : Math.atan2(dy, dx);
          x += Math.cos(ang) * (39 - dist);
          y += Math.sin(ang) * (39 - dist);
          moved = true;
        }
      }
      x = Math.max(28, Math.min(baseW - 28, x));
      y = Math.max(28, Math.min(baseH - 36, y));
      if (!moved) break;
    }
    const pt = { c, x, y };
    placed.push(pt);
    return pt;
  });
}

function renderSceneFloorplanSvg(bundle) {
  const svg = document.getElementById("atlas-svg");
  const reg = getActiveRegionObj(bundle);
  if (!svg || !reg) return;

  const W = Number(reg.width || 1200);
  const H = Number(reg.height || 820);
  state.mapBaseW = W;
  state.mapBaseH = H;
  document.getElementById("region-title").textContent =
    `📍 ${reg.name || "場景"} — ${reg.subtitle || ""}`;

  const hasMapImg = Boolean(reg.map_image);
  const ws = bundle.world_state || {};
  const isFoggy = String(ws.weather || "").includes("霧");

  let html = `
    <defs>
      <pattern id="pat-wood" width="20" height="20" patternUnits="userSpaceOnUse">
        <rect width="20" height="20" fill="#dcc5a1"/>
        <line x1="0" y1="10" x2="20" y2="10" stroke="#c3a77e" stroke-width="1"/>
      </pattern>
      <pattern id="pat-tile" width="18" height="18" patternUnits="userSpaceOnUse">
        <rect width="18" height="18" fill="#dfd7c8"/>
        <path d="M 18 0 L 0 0 0 18" fill="none" stroke="#c5bba8" stroke-width="1"/>
      </pattern>
      <pattern id="pat-stone" width="24" height="24" patternUnits="userSpaceOnUse">
        <rect width="24" height="24" fill="#3a3330"/>
        <circle cx="8" cy="9" r="2" fill="#4c433f"/>
        <circle cx="18" cy="17" r="2.5" fill="#2c2623"/>
      </pattern>
      <radialGradient id="amber-lamp-glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.34"/>
        <stop offset="100%" stop-color="#fbbf24" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="red-torch-glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ef4444" stop-opacity="0.46"/>
        <stop offset="100%" stop-color="#991b1b" stop-opacity="0"/>
      </radialGradient>
      <clipPath id="clip-char-token" clipPathUnits="objectBoundingBox">
        <circle cx="0.5" cy="0.5" r="0.5"/>
      </clipPath>
    </defs>
  `;

  // 1. Base Background or Exquisite Hand-Painted Map Image
  html += `<rect x="0" y="0" width="${W}" height="${H}" fill="#23201d"/>`;
  if (hasMapImg) {
    html += `<image href="assets/${encodeURIComponent(reg.map_image)}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice" opacity="0.95"/>`;
    html += `<rect x="0" y="0" width="${W}" height="${H}" fill="#120f0d" opacity="0.16"/>`;
  }

  // 2. Passage Connection Paths
  const nodeCenters = {};
  for (const z of reg.open_zones || []) {
    nodeCenters[z.id] = { x: z.x + z.w / 2, y: z.y + z.h / 2 };
  }
  for (const b of reg.buildings || []) {
    for (const sz of b.subzones || []) {
      nodeCenters[sz.id] = { x: sz.x + sz.w / 2, y: sz.y + sz.h / 2 };
    }
  }
  for (const [a, b] of reg.internal_passages || []) {
    if (nodeCenters[a] && nodeCenters[b]) {
      html += `<line x1="${nodeCenters[a].x}" y1="${nodeCenters[a].y}" x2="${nodeCenters[b].x}" y2="${nodeCenters[b].y}" stroke="#d6bfa0" stroke-opacity="${hasMapImg ? "0.28" : "0.45"}" stroke-width="4" stroke-dasharray="8 7"/>`;
    }
  }

  // 3. Outdoor Open Zones
  for (const z of reg.open_zones || []) {
    const isRed = z.light_color === "red_torch";
    html += `
      <g class="zone-group">
        <rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="12"
          fill="${isRed ? "rgba(92, 24, 24, 0.22)" : "rgba(38, 33, 29, 0.24)"}"
          stroke="${isRed ? "rgba(239, 68, 68, 0.65)" : "rgba(222, 198, 164, 0.46)"}"
          stroke-width="1.8" stroke-dasharray="7 5"/>
        ${isRed ? `<circle cx="${z.x + z.w / 2}" cy="${z.y + z.h / 2}" r="${Math.max(z.w, z.h) * 0.55}" fill="url(#red-torch-glow)"/>` : ""}
        ${(z.props || []).map(renderPropSvg).join("")}
        <rect x="${z.x + 8}" y="${z.y + 7}" width="${Math.min(z.w - 16, (z.short_name || z.name).length * 13 + 16)}" height="21" rx="5" fill="rgba(22, 17, 13, 0.78)"/>
        <text x="${z.x + 15}" y="${z.y + 22}" font-size="12" font-weight="800" fill="#f5e6ce">${esc(z.short_name || z.name)}</text>
      </g>
    `;
  }

  // 4. Buildings, Interior Subzones, Props & Doors
  for (const b of reg.buildings || []) {
    const r = b.rect;
    html += `
      <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="7"
        fill="${hasMapImg ? "rgba(42, 30, 22, 0.28)" : "#4c3a2c"}"
        stroke="#2c1e14" stroke-width="4.5"/>
    `;
    for (const sz of b.subzones || []) {
      const pat =
        sz.floor_style === "tile"
          ? "url(#pat-tile)"
          : sz.floor_style === "stone"
          ? "url(#pat-stone)"
          : "url(#pat-wood)";
      const isDarkStone = sz.floor_style === "stone";
      const glow = sz.light_color === "red_torch" ? "url(#red-torch-glow)" : "url(#amber-lamp-glow)";
      html += `
        <g class="subzone-group">
          <rect x="${sz.x}" y="${sz.y}" width="${sz.w}" height="${sz.h}" rx="4"
            fill="${pat}" fill-opacity="${hasMapImg ? "0.34" : "0.92"}"
            stroke="${isDarkStone ? "#8c3b32" : "#5c4432"}" stroke-width="2.2"/>
          <circle cx="${sz.x + sz.w / 2}" cy="${sz.y + sz.h / 2}" r="${Math.max(sz.w, sz.h) * 0.52}" fill="${glow}"/>
          ${(sz.props || []).map(renderPropSvg).join("")}
          <rect x="${sz.x + 7}" y="${sz.y + 6}" width="${Math.min(sz.w - 14, sz.name.length * 12.5 + 14)}" height="20" rx="4" fill="rgba(25, 18, 13, 0.8)"/>
          <text x="${sz.x + 13}" y="${sz.y + 20}" font-size="11.8" font-weight="800" fill="#fdebd0">${esc(sz.name)}</text>
        </g>
      `;
    }

    for (const d of b.doors || []) {
      const dColor = d.state === "locked" ? "#dc2626" : d.state === "open" ? "#22c55e" : "#eab308";
      const dIcon = d.state === "locked" ? "🔒" : d.state === "open" ? "🚪" : " closed";
      html += `
        <g title="${esc(d.name)} (${esc(d.state)})">
          <rect x="${d.x - 13}" y="${d.y - 6}" width="26" height="12" rx="3" fill="#231912" stroke="${dColor}" stroke-width="2.2"/>
          ${d.state === "locked" ? `<text x="${d.x}" y="${d.y + 4}" text-anchor="middle" font-size="10">${dIcon}</text>` : ""}
        </g>
      `;
    }
  }

  // 5. Loose Key Items & Public Scene Clues
  const looseItems = (ws.loose_items || []).filter((it) => !it.region_id || it.region_id === reg.id);
  looseItems.forEach((it, idx) => {
    const c = nodeCenters[it.subzone_id];
    if (!c) return;
    const ix = c.x - 36 + (idx % 3) * 26;
    const iy = c.y + 28;
    html += `
      <g>
        <rect x="${ix - 38}" y="${iy - 10}" width="76" height="18" rx="9" fill="rgba(35, 25, 16, 0.86)" stroke="#f59e0b" stroke-width="1.3"/>
        <text x="${ix}" y="${iy + 3}" text-anchor="middle" font-size="9.8" font-weight="800" fill="#fde68a">📦 ${esc(it.name.slice(0, 6))}</text>
      </g>
    `;
  });

  // 6. Acoustic / Sensory Ripples (`signal_events`)
  for (const sig of ws.signal_events || []) {
    if (sig.region_id && sig.region_id !== reg.id) continue;
    const sx = Number(sig.x || nodeCenters[sig.subzone_id]?.x || W / 2);
    const sy = Number(sig.y || nodeCenters[sig.subzone_id]?.y || H / 2);
    const sCol = sig.type === "danger" ? "#ef4444" : "#38bdf8";
    const rMax = Math.max(38, Math.min(115, Number(sig.intensity || 45) * 1.5));
    html += `
      <g pointer-events="none">
        <circle class="svg-ripple" cx="${sx}" cy="${sy}" r="${rMax}" fill="none" stroke="${sCol}" stroke-dasharray="6 4"/>
        <circle cx="${sx}" cy="${sy}" r="${rMax * 0.55}" fill="none" stroke="${sCol}" stroke-opacity="0.4" stroke-width="1.4"/>
      </g>
    `;
  }

  // 7. Active Threat Automatons (`automatons`)
  for (const aut of ws.automatons || []) {
    if (aut.status !== "active") continue;
    if (aut.location?.region_id && aut.location.region_id !== reg.id) continue;
    const ax = Number(aut.location?.x || nodeCenters[aut.location?.subzone_id]?.x || 100);
    const ay = Number(aut.location?.y || nodeCenters[aut.location?.subzone_id]?.y || 100);
    const isWeak = String(aut.type || "").includes("weakened");
    html += `
      <g transform="translate(${ax}, ${ay})">
        <circle r="15" fill="${isWeak ? "#52525b" : "#7f1d1d"}" stroke="${isWeak ? "#cbd5e1" : "#f87171"}" stroke-width="2.2"/>
        <text y="5" text-anchor="middle" font-size="13">${isWeak ? "😵" : "☠"}</text>
        <rect x="-42" y="17" width="84" height="15" rx="4" fill="rgba(45, 10, 10, 0.88)" stroke="#991b1b" stroke-width="1"/>
        <text y="28" text-anchor="middle" font-size="9.2" font-weight="800" fill="#fecaca">${esc(aut.name.slice(0, 8))}</text>
      </g>
    `;
  }

  // 8. Atmospheric Drifting Fog Overlay
  if (isFoggy) {
    html += `
      <g class="svg-fog-layer">
        <ellipse cx="${W * 0.2}" cy="${H * 0.52}" rx="220" ry="120" fill="#e2e8f0" opacity="0.16"/>
        <ellipse cx="${W * 0.62}" cy="${H * 0.45}" rx="260" ry="110" fill="#cbd5e1" opacity="0.11"/>
      </g>
    `;
  }

  // 9. Character Circular Portrait Tokens + Speech Bubbles
  const regionChars = (bundle.characters || []).filter(
    (c) => !c.location?.region_id || c.location.region_id === reg.id
  );
  const placedTokens = computeAvoidantTokens(regionChars, W, H);

  for (const { c, x, y } of placedTokens) {
    const badge = classifyCharacterBadge(c, state.uiSchema);
    const isFocused = state.focusedCharacterId === c.id;
    const opacity = c.status === "alive" ? "1" : "0.52";
    const speech = String(c.current_turn?.speech || "").trim();

    html += `
      <g class="char-node" data-cid="${esc(c.id)}" transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})" opacity="${opacity}">
        ${isFocused ? `<circle r="27" fill="none" stroke="#fb923c" stroke-width="3" stroke-dasharray="5 3"/>` : ""}
        <circle r="19" fill="#2b211b"/>
        <text y="5" text-anchor="middle" font-size="13" font-weight="800" fill="#f5e7d0">${esc(c.name.slice(0, 1))}</text>
        <image href="${portraitUrl(c)}" x="-18" y="-18" width="36" height="36" preserveAspectRatio="xMidYMid slice" clip-path="url(#clip-char-token)"/>
        <circle class="token-ring" r="18.5" fill="none" stroke="${isFocused ? "#f97316" : badge.ring}" stroke-width="${isFocused ? "3.6" : "2.8"}"/>
        ${c.visual_condition ? `<text x="13" y="-11" font-size="12">🪢</text>` : ""}
        ${c.mental_state?.mode === "breakdown" ? `<text x="-21" y="-11" font-size="12">🧠</text>` : ""}
        <rect x="-28" y="20" width="56" height="16" rx="5" fill="rgba(24, 18, 13, 0.9)" stroke="${badge.ring}" stroke-width="1.1"/>
        <text y="31.5" text-anchor="middle" font-size="10.2" font-weight="800" fill="#fff7ea">${esc(c.name)}</text>
      </g>
    `;

    if (speech && c.status === "alive") {
      const shortSpeech = speech.length > 13 ? `${speech.slice(0, 12)}…` : speech;
      const bw = Math.max(76, shortSpeech.length * 10.8 + 16);
      const bx = Math.max(8, Math.min(W - bw - 8, x - bw / 2));
      const by = Math.max(8, y - 46);
      html += `
        <g pointer-events="none">
          <rect x="${bx}" y="${by}" width="${bw}" height="21" rx="7" fill="rgba(255, 250, 238, 0.95)" stroke="#8a5a36" stroke-width="1.3"/>
          <text x="${bx + bw / 2}" y="${by + 14.5}" text-anchor="middle" font-size="10.2" font-weight="800" fill="#2b1e14">「${esc(shortSpeech)}」</text>
        </g>
      `;
    }
  }

  svg.innerHTML = html;
  applySvgViewBox();

  svg.querySelectorAll(".char-node").forEach((node) => {
    node.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCharacterModal(node.dataset.cid);
    });
  });
}

function renderWorldGraphSvg(bundle) {
  const svg = document.getElementById("atlas-svg");
  const graph = bundle?.topology?.world_graph || bundle?.regions?.world_graph || [];
  state.mapBaseW = 900;
  state.mapBaseH = 520;
  state.mapZoomBox = null;
  document.getElementById("region-title").textContent = "🧭 劇本世界宏觀區域圖";

  let html = `<rect x="0" y="0" width="900" height="520" fill="#241c16"/>`;
  const byId = Object.fromEntries(graph.map((n) => [n.id, n]));

  for (const n of graph) {
    for (const cid of n.connections || []) {
      const t = byId[cid];
      if (t) {
        html += `<line x1="${n.x}" y1="${n.y}" x2="${t.x}" y2="${t.y}" stroke="#b89164" stroke-width="3" stroke-dasharray="7 5"/>`;
      }
    }
  }
  for (const n of graph) {
    const active = n.id === bundle.world_state?.active_region_id;
    html += `
      <g transform="translate(${n.x || 450}, ${n.y || 260})">
        <circle r="44" fill="${active ? "#b86b24" : "#3f3025"}" stroke="#f6dfb0" stroke-width="3"/>
        <text y="-4" text-anchor="middle" font-size="13.5" font-weight="800" fill="#fff9ed">${esc(n.name)}</text>
        <text y="15" text-anchor="middle" font-size="10.5" fill="#f3dec0">危險度 Lv.${esc(n.danger_level ?? 1)}</text>
        <text y="66" text-anchor="middle" font-size="11.5" fill="#dfd0ba">${esc(n.resources_summary || "")}</text>
      </g>
    `;
  }
  svg.innerHTML = html;
  applySvgViewBox();
}

/* ============================================================================
   Right Column: Character Portrait Avatar Cards Roster
   ============================================================================ */

function renderRosterCards(bundle) {
  const grid = document.getElementById("roster-grid");
  const chars = bundle.characters || [];
  const metersSpec = state.uiSchema?.display_meters || [];

  const filtered = chars.filter((c) => {
    if (state.rosterFilter === "alive") return c.status === "alive";
    if (state.rosterFilter === "alert") return classifyCharacterBadge(c, state.uiSchema).isAlert;
    return true;
  });

  let html = filtered
    .map((c) => {
      const badge = classifyCharacterBadge(c, state.uiSchema);
      const locName = findZoneName(bundle, c.location?.region_id, c.location?.subzone_id);
      const isActive = state.focusedCharacterId === c.id ? "active" : "";
      const isDead = c.status !== "alive" ? "is-dead" : "";
      const pVer = Number(c.portrait_version || 1);
      const chapterTitle =
        c.current_turn?.chapter_title ||
        (c.biography && c.biography.length ? c.biography[c.biography.length - 1].title : "序章");

      const metersHtml = metersSpec
        .map((m) => {
          const val = Number(c.meters?.[m.id] ?? m.min);
          const pct = Math.max(0, Math.min(100, ((val - m.min) / Math.max(1, m.max - m.min)) * 100));
          return `
            <div class="mini-stat-row" title="${esc(m.label)}: ${val}/${m.max}">
              <span class="mini-stat-icon">${esc(m.icon)}</span>
              <div class="mini-track">
                <div class="mini-fill" style="width:${pct.toFixed(0)}%;background:${esc(m.color)};"></div>
                <span class="mini-val">${val}</span>
              </div>
            </div>
          `;
        })
        .join("");

      return `
        <article class="avatar-card ${isActive} ${isDead}" data-cid="${esc(c.id)}">
          <div class="avatar-card-photo" data-open-cid="${esc(c.id)}">
            <img src="${portraitUrl(c)}" alt="${esc(c.name)}" loading="lazy"
              onerror="this.style.display='none';this.parentElement.classList.add('no-img');" />
            <div class="avatar-fallback">${esc(c.name.slice(0, 1))}</div>
            <span class="status-badge ${badge.cls}">${esc(badge.text)}</span>
            ${pVer > 1 ? `<span class="portrait-ver-pill" title="頭像已隨狀態變化演進至 v${pVer}">狀態 v${pVer}</span>` : ""}
            <span class="mbti-corner">${esc(c.mbti || "")} · ${esc(c.alignment || "")}</span>
          </div>
          <div class="avatar-card-body">
            <div class="avatar-card-name">${esc(c.name)} <small>${c.age || ""}歲</small></div>
            <div class="avatar-card-role">${esc(c.role || "")}</div>
            <div class="avatar-card-loc">📍 ${esc(locName)}</div>
            ${metersHtml}
            <div class="avatar-chapter-teaser" title="${esc(chapterTitle)}">📖 ${esc(chapterTitle)}</div>
            <div class="card-actions-row">
              <button class="card-loc-btn" data-loc-cid="${esc(c.id)}" type="button" title="在場景中聚焦定位">📍</button>
              <button class="card-story-btn" data-open-cid="${esc(c.id)}" type="button">📖 故事手札</button>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  // Bottom strip: Active environmental threats
  const threats = (bundle.world_state?.automatons || []).filter((a) => a.status === "active");
  if (threats.length) {
    html += `
      <div class="roster-sub-section">
        ${threats
          .map((a) => {
            const zName = findZoneName(bundle, a.location?.region_id, a.location?.subzone_id);
            return `<span class="roster-mini-pill threat" title="${esc(a.sensory_focus || "")}">☠ ${esc(a.name)} @ ${esc(zName)}</span>`;
          })
          .join("")}
      </div>
    `;
  }

  grid.innerHTML = html;

  grid.querySelectorAll("[data-open-cid]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCharacterModal(el.dataset.openCid);
    });
  });

  grid.querySelectorAll("[data-loc-cid]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const target = chars.find((x) => x.id === el.dataset.locCid);
      if (target) focusCharacterOnMap(target);
    });
  });
}

/* ============================================================================
   Per-Turn Full Cast Story Stream (Mobile Tab 3 & Desktop Anthology Modal)
   ============================================================================ */

function renderStoryStream(bundle, containerId) {
  const box = document.getElementById(containerId);
  if (!box) return;
  const chars = bundle.characters || [];
  const ws = bundle.world_state || {};

  box.innerHTML = chars
    .map((c) => {
      const badge = classifyCharacterBadge(c, state.uiSchema);
      const locName = findZoneName(bundle, c.location?.region_id, c.location?.subzone_id);
      const lastBio = c.biography && c.biography.length ? c.biography[c.biography.length - 1] : {};
      const title = c.current_turn?.chapter_title || lastBio.title || `Tick ${ws.tick ?? 0}`;
      const prose =
        c.current_turn?.novel_passage ||
        lastBio.novel_passage ||
        c.current_turn?.action ||
        c.background ||
        "";
      const arc = c.personal_story || "";

      return `
        <article class="story-feed-card">
          <div class="story-feed-head">
            <img class="story-feed-avatar" src="${portraitUrl(c)}" alt="${esc(c.name)}"
              data-story-cid="${esc(c.id)}" onerror="this.style.opacity='0.35'" />
            <div class="story-feed-meta">
              <div class="story-feed-name-row">
                <span class="story-feed-name">${esc(c.name)}</span>
                <span class="story-feed-role">${esc(c.role || "")} · 📍${esc(locName)}</span>
                <span class="status-badge ${badge.cls}" style="position:static;">${esc(badge.text)}</span>
              </div>
              <div class="story-feed-chapter">《${esc(title)}》</div>
            </div>
            <button class="desk-btn small-btn" data-story-cid="${esc(c.id)}" type="button">完整手札</button>
          </div>
          ${arc ? `<div class="story-feed-arc"><strong>個人故事線：</strong>${esc(arc)}</div>` : ""}
          <div class="story-feed-prose">${esc(prose)}</div>
        </article>
      `;
    })
    .join("");

  box.querySelectorAll("[data-story-cid]").forEach((el) => {
    el.addEventListener("click", () => {
      document.getElementById("story-anthology-modal").classList.add("hidden");
      openCharacterModal(el.dataset.storyCid);
    });
  });
}

/* ============================================================================
   Character Polaroid Journal & Narrative Subagent Story Modal
   ============================================================================ */

function openCharacterModal(cid) {
  const bundle = activeBundle();
  const c = (bundle?.characters || []).find((x) => x.id === cid);
  if (!c) return;
  state.selectedCharacterId = cid;
  state.focusedCharacterId = cid;
  document.getElementById("char-modal-header-title").textContent = `📖 ${c.name} — 個人故事手札`;
  renderCharacterModalContent(c, bundle);
  document.getElementById("character-modal").classList.remove("hidden");
}

function renderCharacterModalContent(c, bundle) {
  const body = document.getElementById("character-modal-body");
  if (!body) return;

  const badge = classifyCharacterBadge(c, state.uiSchema);
  const locName = findZoneName(bundle, c.location?.region_id, c.location?.subzone_id);
  const metersSpec = state.uiSchema?.display_meters || [];
  const shield = state.privacyShieldOn && c.is_privacy_shieldable;

  const metersHtml = metersSpec
    .map((m) => {
      const val = Number(c.meters?.[m.id] ?? m.min);
      const pct = Math.max(0, Math.min(100, ((val - m.min) / Math.max(1, m.max - m.min)) * 100));
      return `
        <div class="bar-row">
          <div class="bar-label">
            <span>${esc(m.icon)} ${esc(m.label)}</span>
            <span>${val} / ${m.max}</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${pct.toFixed(0)}%;background:${esc(m.color)};"></div>
          </div>
        </div>
      `;
    })
    .join("");

  const lastBio = c.biography && c.biography.length ? c.biography[c.biography.length - 1] : {};
  const chapterTitle = c.current_turn?.chapter_title || lastBio.title || "當前遭遇";
  const latestProse = c.current_turn?.novel_passage || lastBio.novel_passage || c.current_turn?.action || "";
  const thought = shield ? "（觀眾推理遮蔽模式：已隱藏私密內心獨白）" : (c.current_turn?.thought || "");
  const speech = c.current_turn?.speech || "";

  // Relationships Corkboard
  const allCharsById = Object.fromEntries((bundle.characters || []).map((x) => [x.id, x]));
  const relEntries = Object.entries(c.relationships || {});
  const relCardsHtml = relEntries.length
    ? relEntries
        .map(([tid, r]) => {
          const peer = allCharsById[tid];
          const peerName = peer ? peer.name : tid;
          const myF = Number(r.my_feeling || 0);
          const percF = Number(r.perceived_from_them || 0);
          const actualFromThem = Number(peer?.relationships?.[c.id]?.my_feeling ?? percF);
          const gap = Math.abs(percF - actualFromThem);
          return `
            <div class="rel-pin-card">
              <div class="rel-pin-head">
                <span>📌 ${esc(peerName)}</span>
                <span style="color:#8a4414;">${esc(mapFeelingLabel(myF))}</span>
              </div>
              <div style="color:#4d3a2b;line-height:1.5;">${esc(r.note || "尚無特別印象筆記")}</div>
              <span class="gap-pill ${gap >= 25 ? "alert" : ""}">
                自認對方態度：${esc(mapFeelingLabel(percF))}
                ${gap >= 25 ? `（⚠️ 認知落差顯著）` : ""}
              </span>
            </div>
          `;
        })
        .join("")
    : `<p style="margin:0;font-size:12.5px;color:#3d2a1b;">目前尚無已建立的人際印象紀錄。</p>`;

  // Full Serialized Biography Chapters (lazy-loaded from data/bios/<cid>.json when slimmed)
  const bioCount = Number(c.biography_count ?? (c.biography || []).length);
  const cachedBios = state.bioCache[c.id];
  const displayBios = cachedBios ? [...cachedBios].reverse() : [...(c.biography || [])].reverse();
  const buildBioHtml = (list) =>
    list.length
      ? list
          .map(
            (b) => `
        <div class="novel-scene-card" style="margin-bottom:8px;">
          <div class="novel-scene-header">
            <span class="novel-scene-title">Tick ${b.tick ?? 0} · 《${esc(b.title || "章節")}》</span>
            <span class="novel-scene-time">${esc(b.time || "")}</span>
          </div>
          <p class="novel-para" style="text-indent:0;">${esc(b.novel_passage || b.summary || "")}</p>
        </div>
      `
          )
          .join("")
      : "<p style='margin:0;font-size:12.5px;'>尚無歷回章節。</p>";
  const fullStoryChaptersHtml = buildBioHtml(displayBios);

  // Combat, Stats & Clues
  const cp = c.combat_profile || {};
  const statsEntries = Object.entries(c.stats || {});
  const invList = c.inventory || [];
  const cluesList = c.known_clues || [];

  body.innerHTML = `
    <div class="polaroid-row">
      <div class="polaroid-card">
        <div class="polaroid-tape"></div>
        <div class="polaroid-photo-wrap">
          <img src="${portraitUrl(c)}" alt="${esc(c.name)}" />
        </div>
        <div class="polaroid-caption">${esc(c.name)}（${c.age || ""}歲）</div>
        <div class="polaroid-sub">${esc(c.role || "")}</div>
        <div class="polaroid-sub">📍 ${esc(locName)}</div>
      </div>

      <div class="vital-bars">
        <div class="persona-badges-wrap">
          <span class="status-badge ${badge.cls}" style="position:static;">${esc(badge.text)}</span>
          <span class="persona-tag">${esc(c.mbti || "")}</span>
          <span class="persona-tag align">${esc(c.alignment || "中立")}</span>
          ${c.visual_condition ? `<span class="persona-tag" style="background:#991b1b;">${esc(c.visual_condition)}</span>` : ""}
        </div>
        ${metersHtml}
        <div style="font-size:11.8px;color:#5c4736;margin-top:3px;font-weight:700;">
          ⚔️ 武器：${esc(cp.equipped_weapon || "徒手")}（傷害 ${esc(cp.damage_dice || "1d6")}）｜🛡️ 防禦 AC ${cp.armor_class ?? 10}
        </div>
      </div>
    </div>

    ${
      c.personal_story
        ? `<div class="story-arc-banner">
            <h4>✨ 個人故事脈絡（依生平經歷與最新遭遇持續更新）</h4>
            <p>${esc(c.personal_story)}</p>
          </div>`
        : ""
    }

    <div class="novel-scene-card">
      <div class="novel-scene-header">
        <span class="novel-scene-title">📖 本回故事章節：《${esc(chapterTitle)}》</span>
        <span class="novel-scene-time">Tick ${bundle.world_state?.tick ?? 0}</span>
      </div>
      <div class="novel-prose">
        <p class="novel-para">${esc(latestProse)}</p>
        ${thought ? `<div class="novel-thought">💭 內心念頭：${esc(thought)}</div>` : ""}
        ${speech ? `<div class="novel-dialogue">🗣️ 「${esc(speech)}」</div>` : ""}
      </div>
    </div>

    <div class="lined-note">
      <h4>🧭 當前目標與中心執念</h4>
      <div>${esc(c.current_objective || c.core_intent || "")}</div>
      <h4 style="margin-top:6px;">📜 個人生平與背景經歷</h4>
      <div>${esc(c.background || "")}</div>
      ${
        !shield && c.secret_or_drive
          ? `<h4 style="margin-top:6px;">🗝️ 深層秘密／內在驅力</h4><div>${esc(c.secret_or_drive)}</div>`
          : ""
      }
    </div>

    <div class="drawer-btn-row">
      <button class="drawer-toggle-btn" data-drawer="full-story" type="button">📚 歷回故事章節 (${bioCount})</button>
      <button class="drawer-toggle-btn" data-drawer="rel-board" type="button">📌 人際關係板 (${relEntries.length})</button>
      <button class="drawer-toggle-btn" data-drawer="dossier-stats" type="button">🎒 物品・六維與線索</button>
    </div>

    <div id="drawer-full-story" class="drawer-panel hidden">
      ${fullStoryChaptersHtml || "<p style='margin:0;font-size:12.5px;'>尚無歷回章節。</p>"}
    </div>

    <div id="drawer-rel-board" class="drawer-panel hidden" style="padding:0;border:none;background:transparent;">
      <div class="corkboard">
        <h4>📌 主觀人際關係與認知落差（八階情感光譜）</h4>
        <div class="rel-cards">${relCardsHtml}</div>
      </div>
    </div>

    <div id="drawer-dossier-stats" class="drawer-panel hidden">
      <div style="font-size:12.5px;font-weight:800;color:#5a412e;margin-bottom:5px;">🎒 隨身攜帶物品</div>
      <div class="inv-chips">
        ${invList.length ? invList.map((it) => `<span class="inv-chip">${esc(it)}</span>`).join("") : "<span style='font-size:12px;color:#6e5846;'>雙手空空</span>"}
      </div>

      <div style="font-size:12.5px;font-weight:800;color:#5a412e;margin:10px 0 4px;">🎲 D&D 六維屬性</div>
      <div class="stats-6-grid">
        ${statsEntries
          .map(([k, v]) => `<div class="stat-6-cell">${esc(STAT_LABELS_ZH[k] || k)}: ${v}</div>`)
          .join("")}
      </div>

      ${
        cluesList.length
          ? `<div style="font-size:12.5px;font-weight:800;color:#5a412e;margin:10px 0 4px;">🔎 已掌握的關鍵線索</div>
             <ul style="margin:0;padding-left:18px;font-size:12.3px;line-height:1.6;">
               ${cluesList.map((cl) => `<li>${esc(cl)}</li>`).join("")}
             </ul>`
          : ""
      }
    </div>
  `;

  body.querySelectorAll(".drawer-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetId = `drawer-${btn.dataset.drawer}`;
      const panel = document.getElementById(targetId);
      const willOpen = panel.classList.contains("hidden");
      panel.classList.toggle("hidden", !willOpen);
      btn.classList.toggle("open", willOpen);
      if (
        willOpen &&
        btn.dataset.drawer === "full-story" &&
        !state.bioCache[c.id] &&
        (c.biography || []).length < bioCount
      ) {
        panel.innerHTML = `<p style="margin:0;font-size:12.5px;color:#6e5846;">⏳ 載入歷回章節中⋯⋯</p>`;
        try {
          const res = await fetch(`data/bios/${encodeURIComponent(c.id)}.json?t=${state.latestTick}`, {
            cache: "no-cache",
          });
          if (res.ok) {
            const payload = await res.json();
            const fullList = payload.biography || [];
            state.bioCache[c.id] = fullList;
            panel.innerHTML = buildBioHtml([...fullList].reverse());
          } else {
            panel.innerHTML = fullStoryChaptersHtml;
          }
        } catch (_) {
          panel.innerHTML = fullStoryChaptersHtml;
        }
      }
    });
  });
}

/* ============================================================================
   Chronicle History, Worldview Charter & Observer Event Gatekeeper Modals
   ============================================================================ */

function openChronicleModal() {
  const list = document.getElementById("chronicle-list");
  const hist = [...(state.manifest?.history || state.liveState?.history || [])].reverse();
  if (!hist.length) {
    list.innerHTML = `<div class="lined-note">目前處於 Tick 0 序章開場，推進回合後將逐回記錄完整歷史手札與海報！</div>`;
  } else {
    list.innerHTML = hist
      .map(
        (h) => `
        <div class="chronicle-row ${h.tick === state.latestTick ? "is-latest" : ""}" data-hist-tick="${h.tick}">
          <span class="chronicle-row-meta">Tick ${h.tick} · ${esc(h.time || "")}</span>
          <span class="chronicle-row-headline">${esc(h.headline || "")}</span>
          <span class="chronicle-row-arrow">檢視劇照與紀錄 ▶</span>
        </div>
      `
      )
      .join("");
    list.querySelectorAll("[data-hist-tick]").forEach((row) => {
      row.addEventListener("click", () => openTickDetailModal(Number(row.dataset.histTick)));
    });
  }
  document.getElementById("chronicle-modal").classList.remove("hidden");
}

async function openTickDetailModal(tick) {
  document.getElementById("chronicle-modal").classList.add("hidden");
  const snap = await ensureSnapshotLoaded(tick);
  const hist = (state.manifest?.history || state.liveState?.history || []).find((h) => h.tick === tick) || snap?.history_entry || {};
  document.getElementById("tick-detail-header-title").textContent =
    `Tick ${tick}（${hist.time || ""}）— ${hist.headline || ""}`;

  const body = document.getElementById("tick-detail-body");
  const events = hist.events || [];
  body.innerHTML = `
    <div class="poster-card">
      <div class="poster-media-wrap">
        <img src="${posterUrl(tick)}" alt="Tick ${tick} 海報" onerror="this.style.display='none'" />
        <div class="poster-overlay">
          <span class="poster-badge">Tick ${tick} 歷史劇照</span>
          <div class="poster-headline">${esc(hist.headline || "")}</div>
        </div>
      </div>
    </div>
    <div class="lined-note">
      <h4>🎬 本回宏觀敘事</h4>
      <div>${esc(hist.creator_summary || snap?.world_state?.creator_narrative || "")}</div>
      ${
        events.length
          ? `<h4 style="margin-top:8px;">⚡ 關鍵結算事件</h4>
             <ul style="margin:0;padding-left:18px;line-height:1.65;">
               ${events.map((e) => `<li>${esc(e)}</li>`).join("")}
             </ul>`
          : ""
      }
    </div>
    <button id="btn-replay-this-tick" class="primary-btn" type="button">⏪ 切換主畫面回放此回合地圖與角色狀態</button>
  `;
  document.getElementById("btn-replay-this-tick").onclick = () => {
    document.getElementById("tick-detail-modal").classList.add("hidden");
    selectTick(tick);
  };
  document.getElementById("tick-detail-modal").classList.remove("hidden");
}

function openCharterModal() {
  const ch = state.charter || {};
  const body = document.getElementById("charter-modal-body");
  body.innerHTML = `
    <div class="lined-note">
      <h4>📖 劇本名稱與定位</h4>
      <div><strong>${esc(ch.scenario_name || "")}</strong>（${esc(ch.genre || "")}｜時代背景：${esc(ch.era_and_setting || "")}）</div>
      <h4 style="margin-top:8px;">⚙️ 世界物理與運作鐵律</h4>
      <ul style="margin:0;padding-left:18px;line-height:1.65;">
        ${(ch.hard_physics_laws || []).map((r) => `<li>${esc(r)}</li>`).join("")}
      </ul>
      <h4 style="margin-top:8px;">🚫 絕對禁止之超綱元素（觀察者守門員審核基準）</h4>
      <ul style="margin:0;padding-left:18px;line-height:1.65;">
        ${(ch.forbidden_elements || []).map((r) => `<li>${esc(r)}</li>`).join("")}
      </ul>
    </div>
  `;
  document.getElementById("charter-modal").classList.remove("hidden");
}

function renderObserverQueue() {
  const qList = document.getElementById("observer-queue-list");
  const queue = state.liveState?.world_state?.observer_queue || [];
  if (!queue.length) {
    qList.innerHTML = `<li style="color:#7c6552;">目前佇列為空，下一回將依世界張弛節奏自然演化。</li>`;
  } else {
    qList.innerHTML = queue
      .map((item) => `<li><strong>待執行：</strong>${esc(typeof item === "string" ? item : item.text || "")}</li>`)
      .join("");
  }
}

/* ============================================================================
   Mobile RWD Tab Switcher & Touch Pinch/Pan Map Gestures
   ============================================================================ */

function switchMobileTab(tabName) {
  state.activeMobileTab = tabName;
  document.body.classList.remove("mobile-tab-map", "mobile-tab-roster", "mobile-tab-stories");
  document.body.classList.add(`mobile-tab-${tabName}`);
  document.querySelectorAll(".mob-nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mobTab === tabName);
  });
}

function initSvgPanAndPinch() {
  const svg = document.getElementById("atlas-svg");
  if (!svg) return;

  let dragging = false;
  let startPt = null;
  let startBox = null;
  let pinchStartDist = 0;
  let pinchStartBox = null;

  svg.addEventListener("mousedown", (e) => {
    if (!state.mapZoomBox) return;
    dragging = true;
    svg.classList.add("is-dragging");
    startPt = { x: e.clientX, y: e.clientY };
    startBox = { ...state.mapZoomBox };
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging || !startBox) return;
    const rect = svg.getBoundingClientRect();
    const dx = ((e.clientX - startPt.x) / Math.max(1, rect.width)) * startBox.w;
    const dy = ((e.clientY - startPt.y) / Math.max(1, rect.height)) * startBox.h;
    state.mapZoomBox = {
      x: Math.max(0, Math.min(state.mapBaseW - startBox.w, startBox.x - dx)),
      y: Math.max(0, Math.min(state.mapBaseH - startBox.h, startBox.y - dy)),
      w: startBox.w,
      h: startBox.h,
    };
    applySvgViewBox();
  });

  window.addEventListener("mouseup", () => {
    dragging = false;
    svg.classList.remove("is-dragging");
  });

  // Mobile Touch 2-Finger Pinch Zoom & 1-Finger Pan
  svg.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 2) {
        pinchStartDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        pinchStartBox = state.mapZoomBox
          ? { ...state.mapZoomBox }
          : { x: 0, y: 0, w: state.mapBaseW, h: state.mapBaseH };
      } else if (e.touches.length === 1 && state.mapZoomBox) {
        dragging = true;
        startPt = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        startBox = { ...state.mapZoomBox };
      }
    },
    { passive: true }
  );

  svg.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length === 2 && pinchStartDist > 10 && pinchStartBox) {
        e.preventDefault();
        const curDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const ratio = pinchStartDist / Math.max(15, curDist);
        const nw = Math.max(260, Math.min(state.mapBaseW, pinchStartBox.w * ratio));
        const nh = (nw / state.mapBaseW) * state.mapBaseH;
        if (nw >= state.mapBaseW - 8) {
          state.mapZoomBox = null;
        } else {
          const cx = pinchStartBox.x + pinchStartBox.w / 2;
          const cy = pinchStartBox.y + pinchStartBox.h / 2;
          state.mapZoomBox = {
            x: Math.max(0, Math.min(state.mapBaseW - nw, cx - nw / 2)),
            y: Math.max(0, Math.min(state.mapBaseH - nh, cy - nh / 2)),
            w: nw,
            h: nh,
          };
        }
        applySvgViewBox();
      } else if (e.touches.length === 1 && dragging && startBox) {
        e.preventDefault();
        const rect = svg.getBoundingClientRect();
        const dx = ((e.touches[0].clientX - startPt.x) / Math.max(1, rect.width)) * startBox.w;
        const dy = ((e.touches[0].clientY - startPt.y) / Math.max(1, rect.height)) * startBox.h;
        state.mapZoomBox = {
          x: Math.max(0, Math.min(state.mapBaseW - startBox.w, startBox.x - dx)),
          y: Math.max(0, Math.min(state.mapBaseH - startBox.h, startBox.y - dy)),
          w: startBox.w,
          h: startBox.h,
        };
        applySvgViewBox();
      }
    },
    { passive: false }
  );

  svg.addEventListener("touchend", () => {
    dragging = false;
    pinchStartDist = 0;
  });
}

/* ============================================================================
   Event Wiring & Live Auto-Polling
   ============================================================================ */

function bindEvents() {
  // Scenario switcher
  document.getElementById("scenario-select").addEventListener("change", async (e) => {
    const sid = e.target.value;
    const res = await fetch("/api/switch_scenario", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario_id: sid }),
    });
    if (res.ok) {
      state.snapshotCache = {};
      state.mapZoomBox = null;
      state.focusedCharacterId = null;
      showToast(`已切換劇本：${sid}`);
      await loadFullState(false);
    }
  });

  // Floorplan vs World Map
  document.getElementById("btn-floorplan-view").onclick = () => {
    state.activeViewMode = "floorplan";
    document.getElementById("btn-floorplan-view").classList.add("active");
    document.getElementById("btn-worldmap-view").classList.remove("active");
    renderAll();
  };
  document.getElementById("btn-worldmap-view").onclick = () => {
    state.activeViewMode = "worldmap";
    document.getElementById("btn-worldmap-view").classList.add("active");
    document.getElementById("btn-floorplan-view").classList.remove("active");
    renderAll();
  };

  // Aspect ratio toggles (Desktop)
  document.getElementById("btn-16-9").onclick = () => {
    document.body.classList.add("mode-16-9");
    document.body.classList.remove("mode-9-16");
    document.getElementById("btn-16-9").classList.add("active");
    document.getElementById("btn-9-16").classList.remove("active");
  };
  document.getElementById("btn-9-16").onclick = () => {
    document.body.classList.add("mode-9-16");
    document.body.classList.remove("mode-16-9");
    document.getElementById("btn-9-16").classList.add("active");
    document.getElementById("btn-16-9").classList.remove("active");
  };

  // Map Zoom buttons
  document.getElementById("btn-zoom-in").onclick = () => zoomMapByFactor(0.74);
  document.getElementById("btn-zoom-out").onclick = () => zoomMapByFactor(1.34);
  document.getElementById("btn-reset-zoom").onclick = () => {
    state.mapZoomBox = null;
    state.focusedCharacterId = null;
    applySvgViewBox();
  };

  // Timeline nav
  document.getElementById("btn-prev-tick").onclick = () => selectTick(state.viewingTick - 1);
  document.getElementById("btn-fwd-tick").onclick = () => selectTick(state.viewingTick + 1);

  // Roster filters
  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.rosterFilter = chip.dataset.filter;
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.toggle("active", c === chip));
      renderRosterCards(activeBundle());
    });
  });

  // Mobile Bottom Nav
  document.querySelectorAll(".mob-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchMobileTab(btn.dataset.mobTab));
  });

  // Story Anthology Modal
  document.getElementById("btn-story-modal").onclick = () => {
    if (window.innerWidth <= 900) {
      switchMobileTab("stories");
      return;
    }
    const bundle = activeBundle();
    document.getElementById("anthology-modal-title").textContent =
      `📖 Tick ${bundle?.world_state?.tick ?? 0} 全員個人故事集`;
    renderStoryStream(bundle, "desktop-story-stream-list");
    document.getElementById("story-anthology-modal").classList.remove("hidden");
  };
  document.getElementById("close-story-modal").onclick = () =>
    document.getElementById("story-anthology-modal").classList.add("hidden");

  // Character Modal Close & Locate
  document.getElementById("close-character-modal").onclick = () => {
    state.selectedCharacterId = null;
    document.getElementById("character-modal").classList.add("hidden");
  };
  document.getElementById("btn-locate-from-modal").onclick = () => {
    const bundle = activeBundle();
    const c = (bundle?.characters || []).find((x) => x.id === state.selectedCharacterId);
    document.getElementById("character-modal").classList.add("hidden");
    state.selectedCharacterId = null;
    if (c) focusCharacterOnMap(c);
  };

  // Chronicle & Tick Detail Modals
  document.getElementById("btn-chronicle-modal").onclick = openChronicleModal;
  document.getElementById("close-chronicle-modal").onclick = () =>
    document.getElementById("chronicle-modal").classList.add("hidden");
  document.getElementById("close-tick-detail-modal").onclick = () =>
    document.getElementById("tick-detail-modal").classList.add("hidden");
  document.getElementById("back-to-chronicle-btn").onclick = () => {
    document.getElementById("tick-detail-modal").classList.add("hidden");
    openChronicleModal();
  };

  // Charter Modal
  document.getElementById("btn-charter-modal").onclick = openCharterModal;
  document.getElementById("close-charter-modal").onclick = () =>
    document.getElementById("charter-modal").classList.add("hidden");

  // Privacy toggle
  document.getElementById("btn-privacy-toggle").onclick = () => {
    state.privacyShieldOn = !state.privacyShieldOn;
    renderAll();
  };

  // Observer Event Modal & Gatekeeper Submission
  document.getElementById("btn-observer-modal").onclick = () => {
    renderObserverQueue();
    document.getElementById("observer-modal").classList.remove("hidden");
  };
  document.getElementById("close-observer-modal").onclick = () =>
    document.getElementById("observer-modal").classList.add("hidden");

  document.getElementById("submit-observer-btn").onclick = async () => {
    const input = document.getElementById("observer-input");
    const txt = input.value.trim();
    if (!txt) return showToast("請先輸入觀察者事件內容");
    const box = document.getElementById("gatekeeper-verdict-box");
    box.className = "gatekeeper-box";
    box.textContent = "⚖️ 世界觀守門員正在審核事件是否符合劇本法則⋯⋯";

    const res = await fetch("/api/observer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: txt }),
    });
    const data = await res.json();
    const gk = data.gatekeeper || {};
    const verdict = gk.verdict || "REJECTED";
    box.className = `gatekeeper-box ${verdict}`;

    if (verdict === "APPROVED") {
      box.innerHTML = `<strong>✅ 審核通過（已排入下一回佇列）</strong><div>${esc(gk.reason || "")}</div>`;
      input.value = "";
      await loadFullState(true);
      renderObserverQueue();
    } else if (verdict === "NEEDS_REVISION") {
      box.innerHTML = `
        <strong>⚠️ 需微調以符合世界觀（NEEDS_REVISION）</strong>
        <div style="margin:4px 0;">${esc(gk.reason || "")}</div>
        <div style="background:rgba(255,255,255,0.65);padding:7px;border-radius:6px;margin:6px 0;">
          <strong>建議修正版本：</strong>${esc(gk.suggested_revision || "")}
        </div>
        <button id="btn-adopt-revision" class="primary-btn" type="button" style="background:#b45309;">一鍵採用修正版本並排入佇列</button>
      `;
      document.getElementById("btn-adopt-revision").onclick = async () => {
        const aRes = await fetch("/api/observer/adopt_revision", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revised_text: gk.suggested_revision }),
        });
        if (aRes.ok) {
          input.value = "";
          box.className = "gatekeeper-box APPROVED";
          box.innerHTML = `<strong>✅ 已採用修正版本並排入下一回佇列！</strong>`;
          await loadFullState(true);
          renderObserverQueue();
        }
      };
    } else {
      box.innerHTML = `<strong>🚫 違反世界觀憲章（已攔截）</strong><div>${esc(gk.reason || "")}</div>`;
    }
  };

  // Request Next Tick
  document.getElementById("btn-next-tick").onclick = async () => {
    const res = await fetch("/api/request_tick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run_now: false }),
    });
    if (res.ok) {
      showToast("⏭️ 已發出下一回合推進請求！可在 Antigravity 對話直接說「推進下一回合」執行常駐代理人與海報演化！");
    }
  };

  // Backdrop click closes modal
  document.querySelectorAll(".modal-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) {
        bd.classList.add("hidden");
        if (bd.id === "character-modal") state.selectedCharacterId = null;
      }
    });
  });

  initSvgPanAndPinch();
}

async function startPolling() {
  const intervalMs = state.staticMode ? 60000 : 4000;
  setInterval(async () => {
    try {
      if (state.staticMode) {
        const res = await fetch(`data/manifest.json?_=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) return;
        const m = await res.json();
        if (
          Number(m.latest_tick || 0) > state.latestTick ||
          Math.abs((m.updated_at_mtime || 0) - state.latestMtime) > 0.001
        ) {
          state.bioCache = {};
          await loadFullState(false);
          showToast(`✨ 已自動同步最新回合（Tick ${state.latestTick}）`);
        }
        return;
      }
      const res = await fetch(`/api/ping?_=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) return;
      const p = await res.json();
      if (
        p.scenario_id !== state.activeScenarioId ||
        Math.abs((p.mtime || 0) - state.latestMtime) > 0.001
      ) {
        state.bioCache = {};
        await loadFullState(false);
        showToast(`✨ 已自動同步最新回合（Tick ${state.latestTick}）`);
      }
    } catch (_) {
      // silent retry on transient network hiccup
    }
  }, intervalMs);
}

document.addEventListener("DOMContentLoaded", async () => {
  bindEvents();
  await loadFullState(false);
  startPolling();
});
