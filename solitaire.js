const SOLITAIRE_CFG = window.SOLITAIRE_CONFIG || {};

const suits = ["♠", "♥", "♦", "♣"];
const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const suitColors = { "♠": "#111111", "♥": "#c62828", "♦": "#c62828", "♣": "#111111" };
const suitClass = { "♠": "spades", "♥": "hearts", "♦": "diamonds", "♣": "clubs" };

const GAME_MODE = SOLITAIRE_CFG.gameMode || "russian_reserve";
const DECK_COUNT = SOLITAIRE_CFG.deckCount || 1;
const TABLEAU_COUNT = SOLITAIRE_CFG.tableauCount || 7;
const FOUNDATION_COUNT = SOLITAIRE_CFG.foundationCount || 4;
const STORAGE_PREFIX = SOLITAIRE_CFG.storagePrefix || "rs";

const SUIT_STYLE_KEY = `${STORAGE_PREFIX}_suitStyle_v1`;
const GAME_STATE_KEY = `${STORAGE_PREFIX}_gameState_v1`;
const STATS_HISTORY_KEY = `${STORAGE_PREFIX}_statsHistory_v1`;
const ZOOM_LEVEL_KEY = `${STORAGE_PREFIX}_zoomLevel_v1`;
const DEAL_VARIANT_KEY = `${STORAGE_PREFIX}_dealVariant_v1`;
const DEFAULT_DEAL_VARIANT_KEY = SOLITAIRE_CFG.defaultDealVariantKey || "default";
const HAS_DEAL_VARIANTS = !!SOLITAIRE_CFG.hasDealVariants;
const ALLOW_HAND_RESIZE_ON_IMPORT = !!SOLITAIRE_CFG.allowHandResizeOnImport;
const GLOBAL_STATS_VARIANT = SOLITAIRE_CFG.globalStatsVariant || null;
const MAX_STATS_HISTORY = 100000;
const APP_VERSION = SOLITAIRE_CFG.appVersion || "v0.0.0";

const DEAL_VARIANTS = SOLITAIRE_CFG.dealVariants || {
  default: {
    freeCells: 3,
    columns: [
      { total: 7, faceDown: 0 },
      { total: 7, faceDown: 1 },
      { total: 7, faceDown: 2 },
      { total: 7, faceDown: 3 },
      { total: 7, faceDown: 4 },
      { total: 7, faceDown: 5 },
      { total: 7, faceDown: 6 }
    ]
  }
};

let currentDealVariantKey = DEFAULT_DEAL_VARIANT_KEY;

function getDealVariantConfig(variantKey) {
  return DEAL_VARIANTS[variantKey] || DEAL_VARIANTS[DEFAULT_DEAL_VARIANT_KEY];
}

function getCurrentDealConfig() {
  return getDealVariantConfig(currentDealVariantKey);
}

function loadDealVariantPreference() {
  if (!HAS_DEAL_VARIANTS) {
    currentDealVariantKey = DEFAULT_DEAL_VARIANT_KEY;
    return;
  }
  try {
    const saved = localStorage.getItem(DEAL_VARIANT_KEY);
    if (saved && DEAL_VARIANTS[saved]) {
      currentDealVariantKey = saved;
      return;
    }
  } catch (e) {}
  currentDealVariantKey = DEFAULT_DEAL_VARIANT_KEY;
}

function applyDealVariant(variantKey) {
  if (!HAS_DEAL_VARIANTS || !DEAL_VARIANTS[variantKey]) return;
  currentDealVariantKey = variantKey;
  const sel = document.getElementById("dealVariantSelect");
  if (sel && sel.value !== variantKey) sel.value = variantKey;
  try { localStorage.setItem(DEAL_VARIANT_KEY, variantKey); } catch (e) {}
  scheduleFit();
}

function initDealVariantUI() {
  if (!HAS_DEAL_VARIANTS) return;
  loadDealVariantPreference();
  const sel = document.getElementById("dealVariantSelect");
  if (!sel) return;
  sel.value = currentDealVariantKey;
  sel.addEventListener("change", () => {
    if (hasActiveRunToRecordAsLoss()) recordGameResult('loss');
    applyDealVariant(sel.value);
    start();
  });
}

function applySuitStyle(style) {
  const clsPrefix = "suit-style-";
  document.body.className = document.body.className
    .split(/\s+/)
    .filter(c => c && !c.startsWith(clsPrefix))
    .join(" ");
  document.body.classList.add(clsPrefix + style);

  const sel = document.getElementById("suitStyleSelect");
  if (sel && sel.value !== style) sel.value = style;

  try { localStorage.setItem(SUIT_STYLE_KEY, style); } catch (e) {}
  scheduleFit();
}

function loadSuitStyle() {
  let style = "normal";
  try { style = localStorage.getItem(SUIT_STYLE_KEY) || "normal"; } catch (e) {}

  // Map removed legacy styles to closest current options.
  if (style === "dark") style = "cb";
  if (style === "border") style = "color";

  const allowed = new Set([
    "normal", "color", "multicolor", "watermark", "watermark-hc",
    "pattern", "pattern-hc", "corners", "cb", "cb-corners"
  ]);
  if (!allowed.has(style)) style = "normal";
  applySuitStyle(style);
}

function initSuitStyleUI() {
  const sel = document.getElementById("suitStyleSelect");
  if (sel) {
    sel.addEventListener("change", () => applySuitStyle(sel.value));
  }
  loadSuitStyle();
}

function renderAppVersion() {
  const versionEl = document.getElementById("appVersion");
  if (!versionEl) return;
  const resolvedVersion = (typeof APP_VERSION === "string" ? APP_VERSION.trim() : "");
  versionEl.textContent = resolvedVersion || "v0.0.0";
}

let tableau = Array.from({ length: TABLEAU_COUNT }, () => []);
let foundations = Array.from({ length: FOUNDATION_COUNT }, () => []);
let hand = [];
let historyStack = [];
let selected = null;
let moveCount = 0;
let undoCount = 0;
let elapsedMs = 0;
let timerInterval = null;
let lastTickTs = Date.now();
let timerActive = false;
let gameFinished = false;
let runResultRecorded = false;
let currentSeed = null;

function normalizeSeed(rawSeed) {
  if (rawSeed === null || rawSeed === undefined) return null;
  const cleaned = String(rawSeed).trim().replace(/^#+/, '').slice(0, 32);
  return cleaned || null;
}

function generateDealSeed() {
  return String(Math.floor(1000000 + Math.random() * 9000000));
}

function hashSeedToUint32(seedStr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function createSeededRng(seedStr) {
  let state = hashSeedToUint32(seedStr) || 0x9e3779b9;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let zoomLevel = 1.0;

function loadZoomLevel() {
  try {
    const saved = localStorage.getItem(ZOOM_LEVEL_KEY);
    if (saved) {
      const parsed = parseFloat(saved);
      if (Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 2.5) {
        zoomLevel = parsed;
      }
    }
  } catch (e) {}
}

function saveZoomLevel() {
  try {
    localStorage.setItem(ZOOM_LEVEL_KEY, zoomLevel.toString());
  } catch (e) {}
}

function zoomIn() {
  const next = Math.min(2.5, Math.round((zoomLevel + 0.1) * 10) / 10);
  if (next !== zoomLevel) {
    zoomLevel = next;
    saveZoomLevel();
    scheduleFit();
  }
}

function zoomOut() {
  const next = Math.max(0.5, Math.round((zoomLevel - 0.1) * 10) / 10);
  if (next !== zoomLevel) {
    zoomLevel = next;
    saveZoomLevel();
    scheduleFit();
  }
}

const MAX_PERSISTED_HISTORY = 150;
const IMPORT_APPLY_PENDING_KEY = 'RS_IMPORT_APPLY_PENDING';
const TIMER_PERSIST_INTERVAL_TICKS = 30;
let suppressPersistenceWrites = false;
let timerTicksSincePersist = 0;

function isValidCard(c) {
  if (!c || typeof c !== 'object') return false;
  if (!suits.includes(c.suit)) return false;
  if (!ranks.includes(c.rank)) return false;
  if (typeof c.value !== 'number' || !Number.isInteger(c.value) || c.value < 1 || c.value > 13) return false;
  if (ranks[c.value - 1] !== c.rank) return false;
  if (typeof c.faceUp !== 'boolean') return false;
  return true;
}

function isValidGameState(state) {
  if (!state || typeof state !== 'object') return false;

  if (!Array.isArray(state.tableau) || state.tableau.length !== TABLEAU_COUNT) return false;
  for (const pile of state.tableau) {
    if (!Array.isArray(pile)) return false;
    for (const card of pile) {
      if (!isValidCard(card)) return false;
    }
  }

  if (!Array.isArray(state.foundations) || state.foundations.length !== FOUNDATION_COUNT) return false;
  for (const pile of state.foundations) {
    if (!Array.isArray(pile)) return false;
    for (const card of pile) {
      if (!isValidCard(card)) return false;
    }
  }

  if (!Array.isArray(state.hand)) return false;
  for (const card of state.hand) {
    if (card !== null && !isValidCard(card)) return false;
  }

  return true;
}

function sanitizeHistoryStack(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  const valid = [];
  for (const entry of rawHistory.slice(-MAX_PERSISTED_HISTORY)) {
    if (typeof entry !== 'string') continue;
    try {
      const parsed = JSON.parse(entry);
      if (isValidGameState(parsed)) valid.push(entry);
    } catch (e) {}
  }
  return valid;
}

function buildSnapshotPayload(persistedHistory) {
  const snapshot = {
    tableau,
    foundations,
    hand,
    historyStack: persistedHistory,
    moveCount,
    undoCount,
    elapsedMs,
    gameFinished,
    runResultRecorded,
    currentSeed
  };
  if (HAS_DEAL_VARIANTS) {
    snapshot.currentDealVariantKey = currentDealVariantKey;
  }
  return snapshot;
}

function persistGameState() {
  if (suppressPersistenceWrites) return;
  const persistedHistory = historyStack.slice(-MAX_PERSISTED_HISTORY);
  const snapshot = buildSnapshotPayload(persistedHistory);

  // Browsers have strict localStorage quotas; if persistence fails, shrink
  // history snapshots exponentially so current progress is never dropped.
  let keep = persistedHistory.length;
  while (true) {
    snapshot.historyStack = keep === 0 ? [] : persistedHistory.slice(-keep);
    try {
      localStorage.setItem(GAME_STATE_KEY, JSON.stringify(snapshot));
      timerTicksSincePersist = 0;
      return;
    } catch (e) {
      if (keep === 0) return;
      keep = Math.floor(keep / 2);
    }
  }
}

function applyHydratedGameState(parsed) {
  let normalizedHand = [...parsed.hand];

  if (HAS_DEAL_VARIANTS) {
    const persistedVariantKey = parsed.currentDealVariantKey && DEAL_VARIANTS[parsed.currentDealVariantKey]
      ? parsed.currentDealVariantKey
      : (parsed.hand.length >= 0 && parsed.hand.length <= 4 ? `cells${parsed.hand.length}` : DEFAULT_DEAL_VARIANT_KEY);
    const expectedFreeCells = getDealVariantConfig(persistedVariantKey).freeCells;

    if (ALLOW_HAND_RESIZE_ON_IMPORT) {
      if (normalizedHand.length > expectedFreeCells) {
        const extraCards = normalizedHand.slice(expectedFreeCells).filter(c => c !== null);
        if (extraCards.length > 0) return false;
        normalizedHand.length = expectedFreeCells;
      } else {
        while (normalizedHand.length < expectedFreeCells) normalizedHand.push(null);
      }
    } else if (normalizedHand.length !== expectedFreeCells) {
      return false;
    }

    applyDealVariant(persistedVariantKey);
  } else {
    const expectedFreeCells = getCurrentDealConfig().freeCells;
    if (normalizedHand.length !== expectedFreeCells) return false;
  }

  tableau = parsed.tableau;
  foundations = parsed.foundations;
  hand = normalizedHand;
  historyStack = sanitizeHistoryStack(parsed.historyStack);
  moveCount = Number.isFinite(parsed.moveCount) ? parsed.moveCount : 0;
  undoCount = Number.isFinite(parsed.undoCount) ? parsed.undoCount : 0;
  elapsedMs = Number.isFinite(parsed.elapsedMs) ? parsed.elapsedMs : 0;
  gameFinished = !!parsed.gameFinished;
  runResultRecorded = !!parsed.runResultRecorded;
  currentSeed = normalizeSeed(parsed.currentSeed);
  selected = null;
  return true;
}

function loadPersistedGameState() {
  try {
    const raw = localStorage.getItem(GAME_STATE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!isValidGameState(parsed)) return false;
    return applyHydratedGameState(parsed);
  } catch (e) {
    return false;
  }
}

function applyImportedSaveState(rawPayload, options = {}) {
  const { reloadAfterImport = false } = options;
  const parsed = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
  if (!isValidGameState(parsed)) {
    throw new Error('Invalid save format');
  }

  const previousSuppress = suppressPersistenceWrites;
  suppressPersistenceWrites = true;
  let applied = false;
  try {
    applied = applyHydratedGameState(parsed);
  } finally {
    suppressPersistenceWrites = previousSuppress;
  }

  if (!applied) {
    throw new Error('Imported save is incompatible with current deal configuration');
  }

  persistGameState();
  if (reloadAfterImport) {
    localStorage.setItem(IMPORT_APPLY_PENDING_KEY, '1');
  } else {
    localStorage.removeItem(IMPORT_APPLY_PENDING_KEY);
  }

  closeModals();
  clearHints();
  updateRunStatsUI();
  lastTickTs = Date.now();
  fit();
  render();
  syncTimerPresence();
}

function formatDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const mins = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const secs = (totalSeconds % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

function updateRunStatsUI() {
  const moveEl = document.getElementById('moveCountStat');
  const timeEl = document.getElementById('elapsedTimeStat');
  const undoEl = document.getElementById('undoCountStat');
  const dealEl = document.getElementById('dealSeedStat');
  if (moveEl) moveEl.textContent = `Moves: ${moveCount}`;
  if (timeEl) timeEl.textContent = `Time: ${formatDuration(elapsedMs)}`;
  if (undoEl) undoEl.textContent = `Undos: ${undoCount}`;
  if (dealEl) dealEl.textContent = currentSeed ? `Deal: #${currentSeed}` : 'Deal: Custom';

  const seedLabel = currentSeed ? `#${currentSeed}` : 'Legacy Save';
  const winDealEl = document.getElementById('winDealSeedText');
  const loseDealEl = document.getElementById('loseDealSeedText');
  if (winDealEl) winDealEl.textContent = seedLabel;
  if (loseDealEl) loseDealEl.textContent = seedLabel;
  document.querySelectorAll('.share-deal-btn').forEach(btn => {
    btn.disabled = !currentSeed;
  });
}

function startTimer() {
  if (timerInterval) clearInterval(timerInterval);
  timerTicksSincePersist = 0;
  syncTimerPresence();
  timerInterval = setInterval(() => {
    if (!timerActive || gameFinished) return;
    const now = Date.now();
    elapsedMs += now - lastTickTs;
    lastTickTs = now;
    updateRunStatsUI();
    timerTicksSincePersist++;
    if (timerTicksSincePersist >= TIMER_PERSIST_INTERVAL_TICKS) {
      persistGameState();
    }
  }, 1000);
}

function isPlayerPresent() {
  return !document.hidden && document.hasFocus();
}

function syncTimerPresence() {
  const shouldBeActive = !gameFinished && isPlayerPresent();
  if (shouldBeActive) {
    lastTickTs = Date.now();
    timerActive = true;
    return;
  }

  if (timerActive) {
    const now = Date.now();
    elapsedMs += Math.max(0, now - lastTickTs);
    timerActive = false;
    updateRunStatsUI();
    persistGameState();
  }
}

function resetRunStats() {
  moveCount = 0;
  undoCount = 0;
  elapsedMs = 0;
  gameFinished = false;
  runResultRecorded = false;
  timerActive = false;
  lastTickTs = Date.now();
  updateRunStatsUI();
}

function loadStatsHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STATS_HISTORY_KEY) || '[]');
    return sanitizeStatsHistory(Array.isArray(parsed) ? parsed : []);
  } catch (e) {
    return [];
  }
}

function saveStatsHistory(history) {
  try {
    localStorage.setItem(STATS_HISTORY_KEY, JSON.stringify(history.slice(-MAX_STATS_HISTORY)));
  } catch (e) {}
}

function isValidStatsRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.outcome !== 'win' && record.outcome !== 'loss') return false;
  if (!Number.isFinite(record.moveCount) || record.moveCount < 0) return false;
  if (!Number.isFinite(record.undoCount) || record.undoCount < 0) return false;
  if (!Number.isFinite(record.elapsedMs) || record.elapsedMs < 0) return false;
  if (!Number.isFinite(record.finishedAt) || record.finishedAt < 0) return false;
  if (record.variant !== undefined && record.variant !== null && typeof record.variant !== 'string') return false;
  return true;
}

function sanitizeStatsHistory(statsHistory) {
  if (!Array.isArray(statsHistory)) return [];
  return statsHistory.filter(isValidStatsRecord);
}

function getRecordVariant(record) {
  if (record && typeof record.variant === 'string' && record.variant.trim()) {
    return record.variant;
  }
  return DEFAULT_DEAL_VARIANT_KEY;
}

function recordGameResult(outcome) {
  if (gameFinished || runResultRecorded) return;
  syncTimerPresence();
  gameFinished = true;
  runResultRecorded = true;
  const localVariant = HAS_DEAL_VARIANTS ? currentDealVariantKey : 'default';
  const history = loadStatsHistory();
  history.push({ outcome, moveCount, undoCount, elapsedMs, finishedAt: Date.now(), variant: localVariant });
  saveStatsHistory(history);
  persistGameState();
  renderStatsModal();

  if (typeof window.logGlobalStat === 'function') {
    const statsScope = HAS_DEAL_VARIANTS
      ? history.filter(g => getRecordVariant(g) === currentDealVariantKey)
      : history;
    const computed = computeStats(statsScope);
    window.logGlobalStat({
      gameMode: GAME_MODE,
      variant: HAS_DEAL_VARIANTS ? currentDealVariantKey : (GLOBAL_STATS_VARIANT || 'double'),
      outcome,
      moveCount,
      undoCount,
      elapsedMs,
      appVersion: APP_VERSION,
      playerStats: {
        totalGames: computed.totalGames,
        winRate: computed.winRate,
        currentStreak: computed.currentStreak,
        bestStreak: computed.bestStreak,
        avgMovesOnWins: computed.avgMovesOnWins,
        avgTimeOnWins: computed.avgTimeOnWins
      }
    });
  }
}

function computeStats(history) {
  const totalGames = history.length;
  const wins = history.filter(g => g.outcome === 'win');
  const winRate = totalGames ? (wins.length / totalGames) * 100 : 0;

  let currentStreak = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].outcome !== 'win') break;
    currentStreak++;
  }

  let bestStreak = 0;
  let running = 0;
  for (const game of history) {
    if (game.outcome === 'win') {
      running++;
      if (running > bestStreak) bestStreak = running;
    } else {
      running = 0;
    }
  }

  const avgMovesOnWins = wins.length ? Math.round(wins.reduce((sum, g) => sum + g.moveCount, 0) / wins.length) : 0;
  const avgTimeOnWins = wins.length ? Math.round(wins.reduce((sum, g) => sum + g.elapsedMs, 0) / wins.length) : 0;

  return { totalGames, winRate, currentStreak, bestStreak, avgMovesOnWins, avgTimeOnWins };
}

let toastTimeout = null;

function showToast(message, variant = 'info') {
  let toast = document.getElementById('toastBanner');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toastBanner';
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.toggle('toast-error', variant === 'error');
  toast.classList.add('visible');
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.classList.remove('visible');
    toastTimeout = null;
  }, 3000);
}

function updateStatsVariantFilterCounts(allHistory) {
  const filterEl = document.getElementById('statsVariantFilter');
  if (!filterEl) return;
  const counts = {};
  for (const game of allHistory) {
    const key = getRecordVariant(game);
    counts[key] = (counts[key] || 0) + 1;
  }
  for (const opt of filterEl.options) {
    if (!opt.dataset.baseLabel) {
      opt.dataset.baseLabel = opt.textContent.replace(/\s*\(\d+\)$/, '');
    }
    const count = opt.value === 'all' ? allHistory.length : (counts[opt.value] || 0);
    opt.textContent = `${opt.dataset.baseLabel} (${count})`;
  }
}

function renderStatsModal() {
  const grid = document.getElementById('statsGrid');
  if (!grid) return;
  const allHistory = loadStatsHistory();
  updateStatsVariantFilterCounts(allHistory);
  const filterEl = document.getElementById('statsVariantFilter');
  const selectedVariant = filterEl ? filterEl.value : 'all';
  const scopedHistory = selectedVariant && selectedVariant !== 'all'
    ? allHistory.filter(g => getRecordVariant(g) === selectedVariant)
    : allHistory;
  const stats = computeStats(scopedHistory);
  grid.innerHTML = `
    <span>Total games</span><strong>${stats.totalGames}</strong>
    <span>Win rate</span><strong>${stats.winRate.toFixed(1)}%</strong>
    <span>Current streak</span><strong>${stats.currentStreak}</strong>
    <span>Best streak</span><strong>${stats.bestStreak}</strong>
    <span>Avg moves (wins)</span><strong>${stats.avgMovesOnWins}</strong>
    <span>Avg time (wins)</span><strong>${formatDuration(stats.avgTimeOnWins)}</strong>
  `;
}

function exportSave() {
  if (timerActive && !gameFinished) {
    const now = Date.now();
    elapsedMs += Math.max(0, now - lastTickTs);
    lastTickTs = now;
  }

  const gameState = buildSnapshotPayload([]);

  if (!isValidGameState(gameState)) {
    showToast("Unable to export: game state is invalid.", "error");
    return;
  }

  const encoded = btoa(encodeURIComponent(JSON.stringify(gameState)));
  document.getElementById('exportSaveData').value = encoded;
  document.getElementById('modalExport').classList.add('active');
}

async function copyExportData() {
  const input = document.getElementById('exportSaveData');
  const btn = document.getElementById('copyExportBtn');
  const oldText = btn.textContent;

  const setButtonTextTemporarily = (text) => {
    btn.textContent = text;
    setTimeout(() => { btn.textContent = oldText; }, 2000);
  };

  if (!input.value.trim()) {
    setButtonTextTemporarily("No code yet");
    return;
  }

  let copied = false;
  if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(input.value);
      copied = true;
    } catch (e) {
      copied = false;
    }
  }

  if (!copied) {
    try {
      input.focus();
      input.select();
      input.setSelectionRange(0, input.value.length);
      copied = document.execCommand('copy');
    } catch (e) {
      copied = false;
    }
  }

  setButtonTextTemporarily(copied ? "Copied!" : "Copy failed");
}

function showImportModal() {
  document.getElementById('importSaveData').value = '';
  document.getElementById('modalImport').classList.add('active');
}

function importSave() {
  const input = document.getElementById('importSaveData').value.trim();
  if (!input) return;

  try {
    let normalized = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const paddingLength = normalized.length % 4;
    if (paddingLength) {
      normalized += '='.repeat(4 - paddingLength);
    }

    const decoded = decodeURIComponent(atob(normalized));
    const parsed = JSON.parse(decoded);

    let gameStateToImport = null;
    if (isValidGameState(parsed)) {
      gameStateToImport = parsed;
    } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.gameState !== undefined) {
      if (!isValidGameState(parsed.gameState)) {
        throw new Error("Invalid save format");
      }
      gameStateToImport = parsed.gameState;
    } else {
      throw new Error("Invalid save format");
    }

    applyImportedSaveState(gameStateToImport);
    renderStatsModal();
    showToast("Save imported successfully (game only).");
  } catch (e) {
    showToast("Invalid save data. Please check the code and try again.", "error");
  }
}

function closeExportModal() {
  document.getElementById('modalExport').classList.remove('active');
}

function closeImportModal() {
  document.getElementById('modalImport').classList.remove('active');
}

function makeDeck() {
  const d = [];
  for (let copy = 0; copy < DECK_COUNT; copy++) {
    for (const s of suits) {
      for (let r = 0; r < ranks.length; r++) {
        d.push({ suit: s, rank: ranks[r], value: r + 1, faceUp: true });
      }
    }
  }
  return d;
}

function shuffle(a, rng = Math.random) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}

function buildDealShareUrl(seed = currentSeed) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  if (seed) {
    url.searchParams.set('deal', seed);
    if (HAS_DEAL_VARIANTS) {
      url.searchParams.set('variant', currentDealVariantKey);
    }
  }
  return url.toString();
}

function clearDealQueryFromUrl() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('deal') || url.searchParams.has('seed')) {
      url.searchParams.delete('deal');
      url.searchParams.delete('seed');
      url.searchParams.delete('variant');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
  } catch (e) {}
}

function showDealModal() {
  const modal = document.getElementById('modalDeal');
  if (!modal) return;
  const seedTextEl = document.getElementById('currentDealSeedText');
  const inputEl = document.getElementById('customDealSeedInput');
  const copyBtn = document.getElementById('copyDealLinkBtn');
  if (seedTextEl) {
    seedTextEl.textContent = currentSeed ? `#${currentSeed}` : 'Legacy / Custom Save';
  }
  if (inputEl) inputEl.value = '';
  if (copyBtn) copyBtn.disabled = !currentSeed;
  modal.classList.add('active');
}

function closeDealModal() {
  const modal = document.getElementById('modalDeal');
  if (modal) modal.classList.remove('active');
}

async function copyDealLink() {
  if (!currentSeed) {
    showToast('No shareable seed for this legacy save.', 'error');
    return;
  }
  const shareUrl = buildDealShareUrl(currentSeed);
  let copied = false;
  if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(shareUrl);
      copied = true;
    } catch (e) {
      copied = false;
    }
  }
  if (!copied) {
    try {
      const temp = document.createElement('textarea');
      temp.value = shareUrl;
      temp.style.position = 'fixed';
      temp.style.opacity = '0';
      document.body.appendChild(temp);
      temp.focus();
      temp.select();
      copied = document.execCommand('copy');
      temp.remove();
    } catch (e) {
      copied = false;
    }
  }
  showToast(copied ? `Copied link for Deal #${currentSeed}!` : 'Copy failed.', copied ? 'info' : 'error');
}

function playCustomDeal() {
  const inputEl = document.getElementById('customDealSeedInput');
  const seed = normalizeSeed(inputEl ? inputEl.value : '');
  if (!seed) {
    showToast('Enter a deal number or seed first.', 'error');
    inputEl?.focus();
    return;
  }
  start({ seed });
  showToast(`Loaded Deal #${seed}.`);
}

function restartDeal() {
  clearHints();
  if (currentSeed) {
    const seedToReplay = currentSeed;
    start({ seed: seedToReplay, keepUrlParam: true });
    showToast(`Restarted Deal #${seedToReplay}.`);
    return;
  }

  // Fallback for legacy persisted games that predate deal seeds.
  if (historyStack.length > 0) {
    try {
      const initial = JSON.parse(historyStack[0]);
      if (isValidGameState(initial)) {
        if (hasActiveRunToRecordAsLoss()) recordGameResult('loss');
        closeModals();
        tableau = initial.tableau;
        foundations = initial.foundations;
        hand = initial.hand;
        historyStack = [];
        selected = null;
        resetRunStats();
        persistGameState();
        startTimer();
        fit();
        render();
        showToast('Restarted current deal.');
        return;
      }
    } catch (e) {}
  }

  closeModals();
  showToast('Already at the start of this deal.');
}

function save() {
  const entry = {
    tableau,
    foundations,
    hand,
    moveCount,
    undoCount,
    elapsedMs,
    gameFinished,
    runResultRecorded,
    currentSeed
  };
  if (HAS_DEAL_VARIANTS) entry.currentDealVariantKey = currentDealVariantKey;
  historyStack.push(JSON.stringify(entry));
}

function undo() {
  closeModals();
  clearHints();
  if (historyStack.length > 0) {
    const prev = JSON.parse(historyStack.pop());
    if (timerActive && !gameFinished) {
      const now = Date.now();
      elapsedMs += Math.max(0, now - lastTickTs);
    }
    tableau = prev.tableau;
    foundations = prev.foundations;
    hand = prev.hand;
    moveCount = Number.isFinite(prev.moveCount) ? prev.moveCount : moveCount;
    gameFinished = typeof prev.gameFinished === 'boolean' ? prev.gameFinished : false;
    runResultRecorded = runResultRecorded || (typeof prev.runResultRecorded === 'boolean' ? prev.runResultRecorded : false);
    selected = null;
    undoCount++;
    lastTickTs = Date.now();
    syncTimerPresence();
    persistGameState();
    updateRunStatsUI();
    fit();
    render();
  }
}

function start(options = {}) {
  const opts = (options && typeof options === 'object' && !('isTrusted' in options)) ? options : {};
  const requestedSeed = normalizeSeed(opts.seed);
  if (hasActiveRunToRecordAsLoss()) recordGameResult('loss');
  closeModals();
  clearHints();
  const config = getCurrentDealConfig();
  currentSeed = requestedSeed || generateDealSeed();
  if (!opts.keepUrlParam) clearDealQueryFromUrl();
  tableau = Array.from({ length: TABLEAU_COUNT }, () => []);
  foundations = Array.from({ length: FOUNDATION_COUNT }, () => []);
  hand = Array(config.freeCells).fill(null);
  historyStack = [];
  selected = null;
  resetRunStats();
  const deck = makeDeck();
  shuffle(deck, createSeededRng(currentSeed));
  for (let i = 0; i < TABLEAU_COUNT; i++) {
    const col = config.columns[i];
    for (let d = 0; d < col.faceDown; d++) {
      const c = deck.pop();
      c.faceUp = false;
      tableau[i].push(c);
    }
    for (let u = 0; u < col.total - col.faceDown; u++) {
      const c = deck.pop();
      c.faceUp = true;
      tableau[i].push(c);
    }
  }
  for (let k = 0; k < hand.length; k++) hand[k] = deck.pop();
  persistGameState();
  startTimer();
  fit();
  render();
}

function canTableau(c, t) {
  return c.suit === t.suit && c.value === t.value - 1;
}

function canFoundation(c, p) {
  if (!p.length) return c.value === 1;
  return c.suit === p[p.length - 1].suit && c.value === p[p.length - 1].value + 1;
}

function executePileToPile(srcI, j, destI) {
  if (srcI === destI) return false;

  const moving = tableau[srcI].slice(j);
  const destPile = tableau[destI];
  if (!moving.length) return false;
  if (!moving[0].faceUp) return false;

  if (!destPile.length) {
    if (moving[0].rank !== "K") return false;
  } else {
    if (!canTableau(moving[0], destPile[destPile.length - 1])) return false;
  }

  save();
  moveCount++;
  tableau[srcI] = tableau[srcI].slice(0, j);
  destPile.push(...moving);
  flipTop(srcI);
  persistGameState();
  return true;
}

function executeHandToPile(handIdx, destI) {
  const c = hand[handIdx];
  if (!c) return false;
  const destPile = tableau[destI];
  if (!destPile.length) {
    if (c.rank !== "K") return false;
  } else {
    if (!canTableau(c, destPile[destPile.length - 1])) return false;
  }
  save();
  moveCount++;
  hand[handIdx] = null;
  destPile.push(c);
  persistGameState();
  return true;
}

function executeMoveToFoundation(c, srcType, srcIdx, foundationIdx) {
  if (!c || !canFoundation(c, foundations[foundationIdx])) return false;
  save();
  moveCount++;
  foundations[foundationIdx].push(c);
  if (srcType === "pile") {
    tableau[srcIdx].pop();
    flipTop(srcIdx);
  } else if (srcType === "hand") {
    hand[srcIdx] = null;
  }
  persistGameState();
  return true;
}

function tryFoundation(c, srcType, srcIdx) {
  for (let f = 0; f < FOUNDATION_COUNT; f++) {
    if (executeMoveToFoundation(c, srcType, srcIdx, f)) return true;
  }
  return false;
}

function executePileToHand(srcI, handIdx) {
  if (hand[handIdx]) return false;
  const p = tableau[srcI];
  if (!p.length) return false;
  save();
  moveCount++;
  hand[handIdx] = p.pop();
  flipTop(srcI);
  persistGameState();
  return true;
}

function moveCardToAnyFoundation(type, idx, cardIdx) {
  if (type === 'pile') {
    if (cardIdx !== tableau[idx].length - 1) return false;
    return tryFoundation(tableau[idx][cardIdx], 'pile', idx);
  }
  if (type === 'hand') {
    const c = hand[idx];
    if (!c) return false;
    return tryFoundation(c, 'hand', idx);
  }
  return false;
}

function moveCardToAnyTableau(type, idx, cardIdx) {
  let movingCard;
  if (type === 'pile') {
    const pile = tableau[idx];
    if (!pile[cardIdx] || !pile[cardIdx].faceUp) return false;
    movingCard = pile[cardIdx];
  } else if (type === 'hand') {
    movingCard = hand[idx];
    if (!movingCard) return false;
  } else {
    return false;
  }

  // Deterministic target selection policy:
  // 1) Prefer non-empty tableau piles where canTableau(movingCard, topCard) is valid.
  // 2) Only if none exist, allow moving a King to an empty tableau pile.
  // 3) In either case, choose the leftmost valid tableau index.
  let targetIdx = -1;
  for (let t = 0; t < TABLEAU_COUNT; t++) {
    if (type === 'pile' && t === idx) continue;
    const targetPile = tableau[t];
    if (targetPile.length && canTableau(movingCard, targetPile[targetPile.length - 1])) {
      targetIdx = t;
      break;
    }
  }

  if (targetIdx === -1 && movingCard.rank === 'K') {
    for (let t = 0; t < TABLEAU_COUNT; t++) {
      if (type === 'pile' && t === idx) continue;
      if (!tableau[t].length) {
        targetIdx = t;
        break;
      }
    }
  }

  if (targetIdx === -1) return false;
  if (type === 'pile') return executePileToPile(idx, cardIdx, targetIdx);
  return executeHandToPile(idx, targetIdx);
}

function moveCardToAnyCell(type, idx, cardIdx) {
  if (type !== 'pile') return false;
  if (cardIdx !== tableau[idx].length - 1) return false;
  for (let h = 0; h < hand.length; h++) {
    if (!hand[h]) return executePileToHand(idx, h);
  }
  return false;
}

function tryAutoMoveFromTap(type, idx, cardIdx) {
  if (type === 'pile' && cardIdx !== tableau[idx].length - 1) {
    return moveCardToAnyTableau(type, idx, cardIdx);
  }
  return (
    moveCardToAnyFoundation(type, idx, cardIdx) ||
    moveCardToAnyTableau(type, idx, cardIdx) ||
    moveCardToAnyCell(type, idx, cardIdx)
  );
}

function hasActiveRunToRecordAsLoss() {
  if (gameFinished) return false;
  if (moveCount > 0 || undoCount > 0 || elapsedMs > 0) return true;
  if (historyStack.length > 0) return true;
  return foundations.some(p => p.length > 0);
}

function flipTop(i) {
  const p = tableau[i];
  if (p.length && !p[p.length - 1].faceUp) p[p.length - 1].faceUp = true;
}

function autoPlay() {
  clearHints();
  let moved = true;
  let loops = 0;
  let totalMoved = 0;
  const previousSuppress = suppressPersistenceWrites;
  suppressPersistenceWrites = true;
  try {
    while (moved && loops < 120) {
      moved = false;
      loops++;
      for (let h = 0; h < hand.length; h++) {
        if (hand[h] && tryFoundation(hand[h], "hand", h)) { moved = true; totalMoved++; break; }
      }
      if (moved) continue;
      for (let t = 0; t < TABLEAU_COUNT; t++) {
        const p = tableau[t];
        if (p.length) {
          const c = p[p.length - 1];
          if (tryFoundation(c, "pile", t)) { moved = true; totalMoved++; break; }
        }
      }
    }
  } finally {
    suppressPersistenceWrites = previousSuppress;
  }
  if (totalMoved > 0) {
    persistGameState();
    render();
    checkGameState();
  }
}

function clearHints() {
  document.querySelectorAll('.hint-legal, .hint-target').forEach(el => {
    el.classList.remove('hint-legal');
    el.classList.remove('hint-target');
  });
}

function announceHint(message) {
  const announcer = document.getElementById('hintAnnouncement');
  if (!announcer) return;
  announcer.textContent = '';
  setTimeout(() => { announcer.textContent = message; }, 20);
}

function showHint() {
  clearHints();
  const legalMoves = enumerateMoves({
    includeCellShuffles: true,
    includeAllCellMoves: true
  });

  if (!legalMoves.length) {
    announceHint('No legal moves available.');
    showToast('No legal moves available.');
    return;
  }

  const highlightedCount = highlightLegalMoves(legalMoves);
  if (highlightedCount === 0) {
    for (let h = 0; h < hand.length; h++) {
      if (!hand[h]) highlightHand(h, 'target');
    }
    announceHint('Only reserve-cell moves are available.');
    showToast('Only reserve-cell moves are available.');
    return;
  }

  announceHint(`Showing ${highlightedCount} playable card${highlightedCount === 1 ? '' : 's'}.`);
}

function canFinalizeLoss() {
  return historyStack.length === 0;
}

function restorePostLoadModalState() {
  if (!gameFinished) return;
  if (isWin()) {
    document.getElementById('modalWin').classList.add('active');
  } else {
    document.getElementById('modalLose').classList.add('active');
  }
}

/* --- GAME STATE CHECKS --- */
function checkGameState() {
  if (isWin()) {
    celebrate();
    recordGameResult('win');
    document.getElementById('modalWin').classList.add('active');
  } else {
    const moveState = getMoveAvailabilityState();
    if (!moveState.hasLegalMoves) {
      if (canFinalizeLoss()) recordGameResult('loss');
      setLoseModalContent({
        title: 'Out of Moves',
        message: 'No legal moves remain.'
      });
      document.getElementById('modalLose').classList.add('active');
    }
  }
}

function getMoveAvailabilityState({ state = null } = {}) {
  const gameState = state || { tableau, hand, foundations };
  const legalMoves = enumerateMoves({
    includeCellShuffles: true,
    includeAllCellMoves: true,
    state: gameState
  });

  return {
    hasLegalMoves: legalMoves.length > 0,
    hasPracticalMoves: legalMoves.length > 0,
    legalMoves,
    practicalMoves: legalMoves
  };
}

function setLoseModalContent({ title, message }) {
  const titleEl = document.getElementById('modalLoseTitle');
  const messageEl = document.getElementById('modalLoseMessage');
  if (titleEl) titleEl.textContent = title;
  if (messageEl) messageEl.textContent = message;
}

function enumerateMoves({ includeCellShuffles = true, state = null } = {}) {
  const gameState = state || { tableau, hand, foundations };
  const moves = [];
  const pushMove = (type, source, target) => moves.push({ type, source, target });

  // 1. Hand -> Foundation
  for (let i = 0; i < gameState.hand.length; i++) {
    if (gameState.hand[i]) {
      for (let f = 0; f < FOUNDATION_COUNT; f++) {
        if (canFoundation(gameState.hand[i], gameState.foundations[f])) {
          pushMove('hand_to_foundation', { handIdx: i }, { foundationIdx: f });
        }
      }
    }
  }

  // 2. Pile Top -> Foundation
  for (let i = 0; i < TABLEAU_COUNT; i++) {
    if (gameState.tableau[i].length) {
      const c = gameState.tableau[i][gameState.tableau[i].length - 1];
      for (let f = 0; f < FOUNDATION_COUNT; f++) {
        if (canFoundation(c, gameState.foundations[f])) {
          pushMove('pile_to_foundation', { pileIdx: i, cardIdx: gameState.tableau[i].length - 1 }, { foundationIdx: f });
        }
      }
    }
  }

  // 3. Hand -> Tableau
  for (let i = 0; i < gameState.hand.length; i++) {
    if (gameState.hand[i]) {
      for (let t = 0; t < TABLEAU_COUNT; t++) {
        const tp = gameState.tableau[t];
        if (!tp.length) {
          if (gameState.hand[i].rank === 'K') {
            pushMove('hand_to_tableau', { handIdx: i }, { pileIdx: t, targetCardIdx: null });
          }
        } else if (canTableau(gameState.hand[i], tp[tp.length - 1])) {
          pushMove('hand_to_tableau', { handIdx: i }, { pileIdx: t, targetCardIdx: tp.length - 1 });
        }
      }
    }
  }

  // 4. Pile -> Tableau (Deep moves allowed; regular moves before king-to-empty)
  const enumeratePileToTableauMoves = ({ includeRegular, includeKingToEmpty }) => {
    for (let i = 0; i < TABLEAU_COUNT; i++) {
      const p = gameState.tableau[i];
      for (let j = 0; j < p.length; j++) {
        if (!p[j].faceUp) continue;
        const c = p[j];
        for (let t = 0; t < TABLEAU_COUNT; t++) {
          if (i === t) continue;
          const tp = gameState.tableau[t];
          if (!tp.length) {
            if (includeKingToEmpty && c.rank === 'K' && j > 0) {
              pushMove('pile_to_tableau', { pileIdx: i, cardIdx: j }, { pileIdx: t, targetCardIdx: null });
            }
          } else if (includeRegular && canTableau(c, tp[tp.length - 1])) {
            pushMove('pile_to_tableau', { pileIdx: i, cardIdx: j }, { pileIdx: t, targetCardIdx: tp.length - 1 });
          }
        }
      }
    }
  };

  enumeratePileToTableauMoves({ includeRegular: true, includeKingToEmpty: false });
  enumeratePileToTableauMoves({ includeRegular: false, includeKingToEmpty: true });

  if (!includeCellShuffles) return moves;

  // 5. Pile Top -> Hand
  for (let h = 0; h < gameState.hand.length; h++) {
    if (gameState.hand[h]) continue;
    for (let i = 0; i < TABLEAU_COUNT; i++) {
      if (!gameState.tableau[i].length) continue;
      pushMove('pile_to_hand', { pileIdx: i, cardIdx: gameState.tableau[i].length - 1 }, { handIdx: h });
    }
  }

  return moves;
}

function getMoveSourceKey(move) {
  if (move.type === 'hand_to_foundation' || move.type === 'hand_to_tableau') {
    return `hand:${move.source.handIdx}`;
  }
  if (move.type === 'pile_to_foundation' || move.type === 'pile_to_tableau' || move.type === 'pile_to_hand') {
    return `pile:${move.source.pileIdx}:${move.source.cardIdx}`;
  }
  return null;
}

function highlightLegalMoves(moves) {
  const moveTypesBySource = new Map();
  for (const move of moves) {
    const sourceKey = getMoveSourceKey(move);
    if (!sourceKey) continue;
    if (!moveTypesBySource.has(sourceKey)) moveTypesBySource.set(sourceKey, new Set());
    moveTypesBySource.get(sourceKey).add(move.type);
  }

  const seenSources = new Set();
  let highlightedCount = 0;
  for (const move of moves) {
    const sourceKey = getMoveSourceKey(move);
    if (!sourceKey || seenSources.has(sourceKey)) continue;
    seenSources.add(sourceKey);

    if (move.type === 'hand_to_foundation' || move.type === 'hand_to_tableau') {
      highlightHand(move.source.handIdx, 'legal');
      highlightedCount++;
      continue;
    }

    if (move.type === 'pile_to_hand') {
      const sourceMoveTypes = moveTypesBySource.get(sourceKey);
      const hasNonCellDestination = sourceMoveTypes && Array.from(sourceMoveTypes).some(type => type !== 'pile_to_hand');
      if (!hasNonCellDestination) continue;
    }

    if (move.type === 'pile_to_foundation' || move.type === 'pile_to_tableau' || move.type === 'pile_to_hand') {
      highlightPileCard(move.source.pileIdx, move.source.cardIdx, 'legal');
      highlightedCount++;
    }
  }
  return highlightedCount;
}

function isWin() {
  return foundations.length === FOUNDATION_COUNT && foundations.every(f => f.length === 13);
}

function celebrate() {
  for (let i = 0; i < 50; i++) {
    const c = document.createElement('div');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.animationDuration = (Math.random() * 2 + 2) + 's';
    c.style.background = `hsl(${Math.random() * 360}, 100%, 50%)`;
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 4000);
  }
}

function closeModals() {
  document.querySelectorAll('.modal-overlay').forEach(el => el.classList.remove('active'));
}

/* --- HIGHLIGHTERS --- */
function highlightHand(idx, type) {
  const el = document.querySelector(`.hand-slot[data-id="${idx}"] .card`);
  if (el) {
    el.classList.add('hint-' + type);
  } else if (type === 'target') {
    const slotEl = document.querySelector(`.hand-slot[data-id="${idx}"]`);
    if (slotEl) slotEl.classList.add('hint-' + type);
  }
}

function highlightPileCard(pileIdx, cardIdx, type) {
  const pile = document.querySelector(`.pile[data-id="${pileIdx}"]`);
  if (!pile) return;
  const cards = pile.querySelectorAll('.card');
  if (cards[cardIdx]) cards[cardIdx].classList.add('hint-' + type);
}

/* --- INTERACTION --- */
let dragSource = null;
let dragOriginalEls = [];
let lastTouchEndTs = 0;
const TOUCH_CLICK_GUARD_MS = 400;
const TOUCH_DRAG_DISTANCE_PX = 10;
const TOUCH_PAN_DISTANCE_PX = 10;
const TOUCH_PAN_DOMINANCE_RATIO = 1.2;
const TOUCH_DRAG_HOLD_MS = 140;
let touchClone = document.getElementById('drag-ghost');
let touchStartCoords = { x: 0, y: 0 };
let touchGrabOffset = { x: 20, y: 20 };
let touchStartTs = 0;
let touchIntent = 'none';
let isDragGesture = false;
let touchOriginalEl = null;
let touchOriginalEls = [];

function shouldIgnoreClickAfterTouch() {
  return Date.now() - lastTouchEndTs < TOUCH_CLICK_GUARD_MS;
}

function getDraggingCardElements(type, idx, cardIdx, fallbackEl) {
  if (type === 'pile') {
    const pileEl = document.querySelector(`.pile[data-id="${idx}"]`);
    if (pileEl) {
      const cards = Array.from(pileEl.querySelectorAll('.card')).slice(cardIdx);
      if (cards.length) return cards;
    }
  }
  return fallbackEl ? [fallbackEl] : [];
}

function handleDragStart(e, type, idx, cardIdx) {
  clearHints();
  if (type === 'pile' && !tableau[idx][cardIdx].faceUp) { e.preventDefault(); return; }
  dragSource = { type, idx, cardIdx };
  dragOriginalEls = getDraggingCardElements(type, idx, cardIdx, e.target.closest('.card'));
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", JSON.stringify(dragSource));
  setTimeout(() => dragOriginalEls.forEach(el => el.classList.add('dragging')), 0);
}

function handleDragEnd(e) {
  dragOriginalEls.forEach(el => el.classList.remove('dragging'));
  dragOriginalEls = [];
  e.target.classList.remove('dragging');
  document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
  dragSource = null;
}

function handleDragOver(e) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }
function handleDragEnter(e) { e.currentTarget.classList.add('drag-over'); }
function handleDragLeave(e) { e.currentTarget.classList.remove('drag-over'); }

function handleDrop(e, targetType, targetIdx) {
  e.preventDefault();
  document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
  if (!dragSource) return;
  commitMove(targetType, targetIdx);
}

function resetTouchInteraction() {
  touchOriginalEls.forEach(el => el.classList.remove('dragging'));
  if (touchOriginalEl) touchOriginalEl.classList.remove('dragging');
  dragSource = null;
  touchIntent = 'none';
  isDragGesture = false;
  touchOriginalEl = null;
  touchOriginalEls = [];
  touchClone.style.display = 'none';
  touchClone.replaceChildren();
}

function handleTouchStart(e, type, idx, cardIdx) {
  clearHints();
  if (type === 'pile' && !tableau[idx][cardIdx].faceUp) return;
  const touch = e.touches[0];
  touchStartCoords = { x: touch.clientX, y: touch.clientY };
  touchStartTs = Date.now();
  touchIntent = 'pending';
  isDragGesture = false;
  dragSource = { type, idx, cardIdx };
  touchOriginalEl = e.target.closest('.card');
}

function handleTouchMove(e) {
  if (!dragSource) return;
  const touch = e.touches[0];
  const dx = touch.clientX - touchStartCoords.x;
  const dy = touch.clientY - touchStartCoords.y;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  const dist = Math.hypot(dx, dy);
  const touchElapsedMs = Date.now() - touchStartTs;

  if (!isDragGesture) {
    const isPanIntent = absY > TOUCH_PAN_DISTANCE_PX && absY > (absX * TOUCH_PAN_DOMINANCE_RATIO);
    if (isPanIntent) {
      resetTouchInteraction();
      return;
    }

    const isNonVerticalMove = absX >= absY;
    const shouldStartDrag = dist > TOUCH_DRAG_DISTANCE_PX && (touchElapsedMs >= TOUCH_DRAG_HOLD_MS || isNonVerticalMove);
    if (!shouldStartDrag) return;

    touchIntent = 'drag';
    isDragGesture = true;
    const original = touchOriginalEl || e.target.closest('.card');
    if (original) {
      const rect = original.getBoundingClientRect();
      const computedGap = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--stack-gap').trim());
      const gap = isNaN(computedGap) ? 24 : computedGap;
      touchOriginalEls = getDraggingCardElements(dragSource.type, dragSource.idx, dragSource.cardIdx, original);
      touchGrabOffset = {
        x: Math.max(0, Math.min(rect.width, touchStartCoords.x - rect.left)),
        y: Math.max(0, Math.min(rect.height, touchStartCoords.y - rect.top))
      };
      const clones = touchOriginalEls.map((cardEl, offsetIdx) => {
        const cloned = cardEl.cloneNode(true);
        cloned.classList.remove('dragging', 'selected', 'hint-legal', 'hint-target');
        cloned.style.position = 'absolute';
        cloned.style.left = '0px';
        cloned.style.top = (offsetIdx * gap) + 'px';
        return cloned;
      });
      touchClone.replaceChildren(...clones);
      touchClone.className = '';
      touchClone.style.width = rect.width + 'px';
      touchClone.style.height = (rect.height + Math.max(0, clones.length - 1) * gap) + 'px';
      touchClone.style.color = '';
      touchClone.style.background = 'transparent';
      touchClone.style.display = 'block';
      touchOriginalEls.forEach(el => el.classList.add('dragging'));
    }
  }

  if (isDragGesture) {
    e.preventDefault();
    touchClone.style.left = (touch.clientX - touchGrabOffset.x) + "px";
    touchClone.style.top = (touch.clientY - touchGrabOffset.y) + "px";
  }
}

function handleTouchEnd(e) {
  if (!dragSource) return;
  if (isDragGesture) {
    e.preventDefault();
    touchOriginalEls.forEach(el => el.classList.remove('dragging'));
    if (touchOriginalEl) touchOriginalEl.classList.remove('dragging');
    touchClone.style.display = 'none';
    const touch = e.changedTouches[0];
    const elBelow = document.elementFromPoint(touch.clientX, touch.clientY);
    const target = elBelow ? elBelow.closest('.pile, .foundation, .hand-slot') : null;
    if (target) {
      const tType = target.classList.contains('pile') ? 'pile' : (target.classList.contains('foundation') ? 'foundation' : 'hand');
      const tIdx = parseInt(target.dataset.id);
      commitMove(tType, tIdx);
    } else {
      render();
    }
    lastTouchEndTs = Date.now();
    resetTouchInteraction();
    return;
  }

  if (touchIntent === 'pending') {
    e.preventDefault();
    clearHints();
    if (tryAutoMoveFromTap(dragSource.type, dragSource.idx, dragSource.cardIdx)) {
      selected = null;
      render();
      checkGameState();
    } else {
      cardClick(dragSource.type, dragSource.idx, dragSource.cardIdx);
    }
    lastTouchEndTs = Date.now();
  }
  resetTouchInteraction();
}

function commitMove(targetType, targetIdx) {
  let success = false;
  if (targetType === 'pile') {
    if (dragSource.type === 'pile') success = executePileToPile(dragSource.idx, dragSource.cardIdx, targetIdx);
    else if (dragSource.type === 'hand') success = executeHandToPile(dragSource.idx, targetIdx);
  } else if (targetType === 'hand') {
    if (dragSource.type === 'pile' && dragSource.cardIdx === tableau[dragSource.idx].length - 1) {
      success = executePileToHand(dragSource.idx, targetIdx);
    }
  } else if (targetType === 'foundation') {
    let c;
    if (dragSource.type === 'pile') {
      if (dragSource.cardIdx !== tableau[dragSource.idx].length - 1) return;
      c = tableau[dragSource.idx][dragSource.cardIdx];
    } else {
      c = hand[dragSource.idx];
    }
    success = executeMoveToFoundation(c, dragSource.type, dragSource.idx, targetIdx);
  }
  if (success) { render(); checkGameState(); } else render();
}

function cardClick(type, idx, cardIdx) {
  clearHints();
  if (selected) {
    let success = false;
    if (type === 'foundation') {
      let c;
      if (selected.type === 'pile') {
        if (selected.cardIdx !== tableau[selected.idx].length - 1) { selected = null; render(); return; }
        c = tableau[selected.idx][selected.cardIdx];
      } else {
        c = hand[selected.idx];
      }
      success = executeMoveToFoundation(c, selected.type, selected.idx, idx);
    } else if (type === 'pile') {
      if (selected.type === 'pile') success = executePileToPile(selected.idx, selected.cardIdx, idx);
      else success = executeHandToPile(selected.idx, idx);
    } else if (type === 'hand') {
      if (selected.type === 'pile' && selected.cardIdx === tableau[selected.idx].length - 1) {
        success = executePileToHand(selected.idx, idx);
      }
    }

    if (success) { selected = null; render(); checkGameState(); return; }
    if (type === 'pile' && (!tableau[idx][cardIdx] || !tableau[idx][cardIdx].faceUp)) {
      selected = null;
      render();
      return;
    }
  }

  if (type === 'pile') {
    if (!tableau[idx][cardIdx] || !tableau[idx][cardIdx].faceUp) return;
    if (selected && selected.type === 'pile' && selected.idx === idx && selected.cardIdx === cardIdx) selected = null;
    else selected = { type: 'pile', idx, cardIdx };
  } else if (type === 'hand') {
    if (!hand[idx]) return;
    if (selected && selected.type === 'hand' && selected.idx === idx) selected = null;
    else selected = { type: 'hand', idx };
  }
  render();
}

function createCardEl(c, type, idx, cardIdx) {
  const el = document.createElement("div");
  el.className = "card";
  if (!c.faceUp) { el.classList.add("back"); return el; }
  el.classList.add("face");
  const sc = suitClass[c.suit];
  if (sc) el.classList.add(`suit-${sc}`);
  el.dataset.suitglyph = c.suit;
  el.style.color = suitColors[c.suit];
  if (selected && selected.type === type && selected.idx === idx) {
    if (type === 'hand' || (type === 'pile' && cardIdx >= selected.cardIdx)) el.classList.add('selected');
  }
  el.draggable = true;
  el.ondragstart = (e) => handleDragStart(e, type, idx, cardIdx);
  el.ondragend = handleDragEnd;
  el.ontouchstart = (e) => handleTouchStart(e, type, idx, cardIdx);
  el.ontouchmove = handleTouchMove;
  el.ontouchend = handleTouchEnd;
  el.ontouchcancel = resetTouchInteraction;
  el.onclick = (e) => {
    if (shouldIgnoreClickAfterTouch()) return;
    e.stopPropagation();
    clearHints();
    if (tryAutoMoveFromTap(type, idx, cardIdx)) {
      selected = null;
      render();
      checkGameState();
      return;
    }
    cardClick(type, idx, cardIdx);
  };
  el.innerHTML = `<div class="val-tl">${c.rank}</div><div class="suit-tr">${c.suit}</div><div class="val-center">${c.rank}</div>`;
  return el;
}

function render() {
  updateRunStatsUI();
  const computedStyle = getComputedStyle(document.documentElement);
  const gapStr = computedStyle.getPropertyValue('--stack-gap').trim();
  let gap = parseInt(gapStr);
  if (isNaN(gap)) gap = 24;

  document.querySelectorAll('.hand-slot').forEach(slot => {
    slot.innerHTML = "";
    const i = parseInt(slot.dataset.id);
    const isActiveSlot = i < hand.length;
    slot.style.display = isActiveSlot ? '' : 'none';
    if (!isActiveSlot) return;
    slot.ondragover = handleDragOver;
    slot.ondragenter = handleDragEnter;
    slot.ondragleave = handleDragLeave;
    slot.ondrop = (e) => handleDrop(e, 'hand', i);
    slot.onclick = (e) => {
      if (shouldIgnoreClickAfterTouch()) { e.preventDefault(); return; }
      cardClick('hand', i);
    };
    if (hand[i]) slot.appendChild(createCardEl(hand[i], 'hand', i));
  });

  document.querySelectorAll('.foundation').forEach(found => {
    found.innerHTML = "";
    const i = parseInt(found.dataset.id);
    found.ondragover = handleDragOver;
    found.ondragenter = handleDragEnter;
    found.ondragleave = handleDragLeave;
    found.ondrop = (e) => handleDrop(e, 'foundation', i);
    found.onclick = (e) => {
      if (shouldIgnoreClickAfterTouch()) { e.preventDefault(); return; }
      cardClick('foundation', i);
    };
    const p = foundations[i];
    if (p.length) {
      const el = createCardEl(p[p.length - 1], 'foundation', i, p.length - 1);
      el.draggable = false;
      el.onclick = null;
      el.ontouchstart = null;
      found.appendChild(el);
    }
  });

  document.querySelectorAll('.pile').forEach(pile => {
    pile.innerHTML = "";
    const i = parseInt(pile.dataset.id);
    pile.ondragover = handleDragOver;
    pile.ondragenter = handleDragEnter;
    pile.ondragleave = handleDragLeave;
    pile.ondrop = (e) => handleDrop(e, 'pile', i);
    pile.onclick = (e) => {
      if (shouldIgnoreClickAfterTouch()) { e.preventDefault(); return; }
      if (selected) {
        const moved = selected.type === 'pile'
          ? executePileToPile(selected.idx, selected.cardIdx, i)
          : executeHandToPile(selected.idx, i);
        selected = null;
        render();
        if (moved) checkGameState();
      }
    };
    const stack = tableau[i];
    const ch = parseInt(computedStyle.getPropertyValue('--card-h').trim()) || 116;
    pile.style.height = (ch + Math.max(0, stack.length - 1) * gap) + "px";
    stack.forEach((c, j) => {
      const el = createCardEl(c, 'pile', i, j);
      el.style.top = (j * gap) + "px";
      pile.appendChild(el);
    });
  });
}

function fit() {
  const app = document.querySelector('.app');
  if (!app) return;

  const availW = app.clientWidth;
  const headerEl = document.querySelector('header');
  if (headerEl) {
    const hh = Math.ceil(headerEl.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--header-h', hh + "px");
  }

  const baseW = 84;
  const baseGap = 24;
  const baseColGap = 8;
  const topRowGap = 4;
  const topSectionGap = 12;
  const cardBorder = 2;

  const needW = (W, CG) => TABLEAU_COUNT * (W + cardBorder) + (TABLEAU_COUNT - 1) * CG;
  const currentConfig = getCurrentDealConfig();
  const foundationSlots = FOUNDATION_COUNT;
  const freeCellSlots = currentConfig.freeCells;

  const foundationNeedW = foundationSlots * (baseW + cardBorder) + Math.max(0, foundationSlots - 1) * topRowGap;
  const handNeedW = freeCellSlots > 0
    ? freeCellSlots * (baseW + cardBorder) + Math.max(0, freeCellSlots - 1) * topRowGap
    : 0;
  const topSectionNeedW = foundationNeedW + handNeedW + (freeCellSlots > 0 ? topSectionGap : 0);

  const tableauNeedW = needW(baseW, baseColGap);
  const targetNeedW = Math.max(tableauNeedW, topSectionNeedW);

  const sW = targetNeedW ? (availW / targetNeedW) : 1;
  const s = Math.min(1, sW);

  const w = Math.round(Math.min(160, Math.max(34, baseW * s * zoomLevel)));
  const h = Math.round(w * 1.45);
  let g = Math.round(Math.min(60, Math.max(14, baseGap * s * zoomLevel)));
  if (window.innerWidth <= 520) {
    g = Math.round(Math.min(68, Math.max(18, baseGap * s * zoomLevel * 1.25)));
  }
  if (document.body.classList.contains('suit-style-corners') || document.body.classList.contains('suit-style-cb-corners')) {
    g = Math.round(Math.min(80, g * 1.35));
  }
  const cg = Math.round(Math.min(16, Math.max(2, baseColGap * s * zoomLevel)));

  document.documentElement.style.setProperty('--card-w', w + "px");
  document.documentElement.style.setProperty('--card-h', h + "px");
  document.documentElement.style.setProperty('--stack-gap', g + "px");
  document.documentElement.style.setProperty('--col-gap', cg + "px");
}

let fitRaf = 0;
function scheduleFit() {
  if (fitRaf) return;
  fitRaf = requestAnimationFrame(() => {
    fitRaf = 0;
    fit();
    render();
  });
}

/* --- BOOTSTRAP & EVENT WIRING --- */
document.getElementById("undoBtn").onclick = undo;
document.getElementById("autoBtn").onclick = autoPlay;
document.getElementById("giveUpBtn").onclick = () => {
  if (hasActiveRunToRecordAsLoss() && !runResultRecorded) recordGameResult('loss');
  setLoseModalContent({
    title: 'Out of Moves',
    message: 'The cards have won this round.'
  });
  document.getElementById('modalLose').classList.add('active');
};
const resetStatsBtn = document.getElementById("resetStatsBtn");
const statsVariantFilter = document.getElementById("statsVariantFilter");
let resetStatsConfirmTimer = null;

function clearResetStatsConfirmation() {
  if (resetStatsConfirmTimer) {
    clearTimeout(resetStatsConfirmTimer);
    resetStatsConfirmTimer = null;
  }
  if (resetStatsBtn) {
    delete resetStatsBtn.dataset.confirming;
    resetStatsBtn.textContent = "Reset Stats";
    resetStatsBtn.classList.remove("btn-danger");
  }
}

function closeStatsModal() {
  clearResetStatsConfirmation();
  const statsModal = document.getElementById('modalStats');
  if (statsModal) statsModal.classList.remove('active');
}

document.getElementById("statsBtn").onclick = () => {
  clearResetStatsConfirmation();
  renderStatsModal();
  document.getElementById('modalStats').classList.add('active');
};
document.getElementById("closeStatsBtn").onclick = closeStatsModal;
if (statsVariantFilter) {
  const onStatsFilterChange = () => {
    clearResetStatsConfirmation();
    renderStatsModal();
  };
  statsVariantFilter.addEventListener('change', onStatsFilterChange);
  statsVariantFilter.addEventListener('input', onStatsFilterChange);
}
if (resetStatsBtn) {
  resetStatsBtn.onclick = () => {
    if (resetStatsBtn.dataset.confirming !== 'true') {
      resetStatsBtn.dataset.confirming = 'true';
      resetStatsBtn.textContent = "Confirm Reset?";
      resetStatsBtn.classList.add("btn-danger");
      if (resetStatsConfirmTimer) clearTimeout(resetStatsConfirmTimer);
      resetStatsConfirmTimer = setTimeout(clearResetStatsConfirmation, 4000);
      return;
    }
    saveStatsHistory([]);
    clearResetStatsConfirmation();
    renderStatsModal();
    showToast("Stats cleared.");
  };
}

[
  ['modalStats', closeStatsModal],
  ['modalExport', closeExportModal],
  ['modalImport', closeImportModal],
  ['modalDeal', closeDealModal]
].forEach(([id, closer]) => {
  const overlay = document.getElementById(id);
  if (overlay) {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closer();
    });
  }
});

const restartBtn = document.getElementById('restartBtn');
if (restartBtn) {
  restartBtn.addEventListener('click', restartDeal);
}
const dealSeedStatBtn = document.getElementById('dealSeedStat');
if (dealSeedStatBtn) {
  dealSeedStatBtn.addEventListener('click', showDealModal);
}
const customDealSeedInput = document.getElementById('customDealSeedInput');
if (customDealSeedInput) {
  customDealSeedInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      playCustomDeal();
    }
  });
}

window.addEventListener('resize', scheduleFit, { passive: true });
window.addEventListener('orientationchange', scheduleFit, { passive: true });
if (window.visualViewport) {
  visualViewport.addEventListener('resize', scheduleFit, { passive: true });
  visualViewport.addEventListener('scroll', scheduleFit, { passive: true });
}
try {
  const ro = new ResizeObserver(() => scheduleFit());
  ro.observe(document.body);
} catch (e) {}

if (HAS_DEAL_VARIANTS) {
  loadDealVariantPreference();
  applyDealVariant(currentDealVariantKey);
}
loadZoomLevel();

const hasImportApplyPending = localStorage.getItem(IMPORT_APPLY_PENDING_KEY) === '1';
if (hasImportApplyPending) {
  suppressPersistenceWrites = true;
}

const startupParams = new URLSearchParams(window.location.search);
const urlSeed = normalizeSeed(startupParams.get('deal') || startupParams.get('seed'));
const urlVariant = startupParams.get('variant');

if (urlSeed && !hasImportApplyPending) {
  const desiredVariant = (HAS_DEAL_VARIANTS && urlVariant && DEAL_VARIANTS[urlVariant])
    ? urlVariant
    : null;
  let resumedMatchingUrlDeal = false;
  if (loadPersistedGameState()) {
    const variantMatches = !desiredVariant || currentDealVariantKey === desiredVariant;
    if (currentSeed === urlSeed && variantMatches) {
      resumedMatchingUrlDeal = true;
    }
  }
  if (resumedMatchingUrlDeal) {
    startTimer();
    fit();
    render();
    restorePostLoadModalState();
  } else {
    if (desiredVariant) applyDealVariant(desiredVariant);
    // Do not penalize an unrelated saved game when opening a shared deal link.
    gameFinished = true;
    start({ seed: urlSeed, keepUrlParam: true });
    showToast(`Loaded Deal #${urlSeed}.`);
  }
} else if (loadPersistedGameState()) {
  startTimer();
  fit();
  render();
  restorePostLoadModalState();
} else {
  start();
}
if (hasImportApplyPending) {
  localStorage.removeItem(IMPORT_APPLY_PENDING_KEY);
  suppressPersistenceWrites = false;
}
renderStatsModal();

initSuitStyleUI();
initDealVariantUI();
renderAppVersion();

const headerEl = document.querySelector('header');
const menuToggleBtn = document.getElementById('menuToggle');
const headerControlsEl = document.getElementById('headerControls');
const mobileMenuQuery = window.matchMedia('(max-width: 520px)');

function syncMenuAccessibility() {
  if (!headerEl || !menuToggleBtn || !headerControlsEl) return;
  const isOpen = headerEl.classList.contains('menu-open');
  const shouldHideControls = mobileMenuQuery.matches && !isOpen;
  headerControlsEl.toggleAttribute('inert', shouldHideControls);
  headerControlsEl.setAttribute('aria-hidden', String(shouldHideControls));
  menuToggleBtn.setAttribute('aria-expanded', String(isOpen));
  menuToggleBtn.setAttribute('aria-label', isOpen ? 'Close menu' : 'Open menu');
}

function setMenuOpen(isOpen) {
  if (!headerEl || !menuToggleBtn || !headerControlsEl) return;
  const wasOpen = headerEl.classList.contains('menu-open');
  headerEl.classList.toggle('menu-open', isOpen);
  syncMenuAccessibility();
  if (wasOpen !== isOpen) {
    scheduleFit();
  }
}

function syncMenuForViewport() {
  if (!headerEl || !menuToggleBtn || !headerControlsEl) return;
  setMenuOpen(!mobileMenuQuery.matches);
}

if (menuToggleBtn) {
  menuToggleBtn.addEventListener('click', () => {
    setMenuOpen(!headerEl.classList.contains('menu-open'));
  });
}

function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function hasAnyOpenModal() {
  if (rulesModal && !rulesModal.classList.contains('hidden')) return true;
  return !!document.querySelector('.modal-overlay.active');
}

const rulesBtn = document.getElementById('rulesBtn');
const rulesModal = document.getElementById('rulesModal');
const closeRulesBtn = document.getElementById('closeRulesBtn');

if (rulesBtn && rulesModal) {
  rulesBtn.addEventListener('click', () => rulesModal.classList.remove('hidden'));
}
if (closeRulesBtn && rulesModal) {
  closeRulesBtn.addEventListener('click', () => rulesModal.classList.add('hidden'));
}
if (rulesModal) {
  rulesModal.addEventListener('click', (e) => {
    if (e.target === rulesModal) rulesModal.classList.add('hidden');
  });
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (rulesModal && !rulesModal.classList.contains('hidden')) {
      rulesModal.classList.add('hidden');
      return;
    }
    const statsModal = document.getElementById('modalStats');
    if (statsModal?.classList.contains('active')) {
      closeStatsModal();
      return;
    }
    const exportModal = document.getElementById('modalExport');
    if (exportModal?.classList.contains('active')) {
      closeExportModal();
      return;
    }
    const importModal = document.getElementById('modalImport');
    if (importModal?.classList.contains('active')) {
      closeImportModal();
      return;
    }
    const dealModal = document.getElementById('modalDeal');
    if (dealModal?.classList.contains('active')) {
      closeDealModal();
      return;
    }
    if (mobileMenuQuery.matches && headerEl?.classList.contains('menu-open')) {
      setMenuOpen(false);
      menuToggleBtn?.focus();
      return;
    }
    if (selected) {
      selected = null;
      clearHints();
      render();
    } else {
      clearHints();
    }
    return;
  }

  if (isEditableTarget(event.target)) return;

  const key = event.key.toLowerCase();
  const isUndoShortcut = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === 'z';
  if (isUndoShortcut) {
    const activeModals = Array.from(document.querySelectorAll('.modal-overlay.active'));
    const rulesOpen = rulesModal && !rulesModal.classList.contains('hidden');
    const onlyLoseModalOpen = !rulesOpen && activeModals.every(el => el.id === 'modalLose');
    if (onlyLoseModalOpen) {
      event.preventDefault();
      undo();
    }
    return;
  }

  if (hasAnyOpenModal()) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (key === 'h') {
    event.preventDefault();
    showHint();
  } else if (key === 'a') {
    event.preventDefault();
    autoPlay();
  }
});

['autoBtn', 'giveUpBtn', 'restartBtn'].forEach((id) => {
  const actionBtn = document.getElementById(id);
  if (!actionBtn) return;
  actionBtn.addEventListener('click', () => {
    if (mobileMenuQuery.matches) {
      setMenuOpen(false);
    }
  });
});

syncMenuForViewport();
mobileMenuQuery.addEventListener('change', syncMenuForViewport);

window.addEventListener('focus', syncTimerPresence);
window.addEventListener('blur', syncTimerPresence);
document.addEventListener('visibilitychange', syncTimerPresence);
window.addEventListener('pagehide', () => {
  if (timerActive && !gameFinished) {
    const now = Date.now();
    elapsedMs += Math.max(0, now - lastTickTs);
    lastTickTs = now;
  }
  persistGameState();
});
