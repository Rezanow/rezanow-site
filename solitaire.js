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
let deadEndNoticeDismissed = false;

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
  deadEndNoticeDismissed = false;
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
  deadEndNoticeDismissed = false;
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
  clearSolverSession();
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
  if (!isExecutingSolverMove) clearSolverSession();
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
  clearSolverSession();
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
    deadEndNoticeDismissed = false;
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
  clearSolverSession();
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

const REACHABILITY_SUIT_TO_IDX = { '♠': 0, '♥': 1, '♦': 2, '♣': 3 };

function cardToReachabilityCode(c) {
  if (!c) return 0;
  const s = REACHABILITY_SUIT_TO_IDX[c.suit];
  if (s === undefined || !Number.isInteger(c.value) || c.value < 1 || c.value > 13) return 0;
  return (s << 4) | c.value;
}

function canFoundationCode(code, topCode) {
  if (!code) return false;
  if (!topCode) return (code & 15) === 1;
  return (code >> 4) === (topCode >> 4) && (code & 15) === (topCode & 15) + 1;
}

function canTableauCode(code, targetCode) {
  if (!code || !targetCode) return false;
  return (code >> 4) === (targetCode >> 4) && (code & 15) === (targetCode & 15) - 1;
}

function isDominantFoundationCode(code, foundationsArr) {
  const v = code & 15;
  if (v === 1) return true;
  const s = code >> 4;
  const neededPrev = v - 1;
  let coveredCount = 0;
  for (let f = 0; f < foundationsArr.length; f++) {
    const top = foundationsArr[f];
    if (top && (top >> 4) === s && (top & 15) >= neededPrev) {
      coveredCount++;
      if (coveredCount >= DECK_COUNT) return true;
    }
  }
  return false;
}

function isSolvedReachabilityNode(node) {
  for (let h = 0; h < node.hand.length; h++) {
    if (node.hand[h] !== 0) return false;
  }
  for (let i = 0; i < node.cols.length; i++) {
    if (node.cols[i].fd > 0 || node.cols[i].up.length > 0) return false;
  }
  return true;
}

function cloneReachabilityNode(node) {
  return {
    foundations: node.foundations.slice(),
    hand: node.hand.slice(),
    cols: node.cols.map(col => ({ fd: col.fd, up: col.up.slice() }))
  };
}

function collapseDominantFoundations(node, goalMode) {
  let moved = true;
  while (moved) {
    moved = false;
    for (let h = 0; h < node.hand.length; h++) {
      const code = node.hand[h];
      if (!code || !isDominantFoundationCode(code, node.foundations)) continue;
      for (let f = 0; f < node.foundations.length; f++) {
        if (canFoundationCode(code, node.foundations[f])) {
          node.foundations[f] = code;
          node.hand[h] = 0;
          moved = true;
          if (goalMode === 'win' && isSolvedReachabilityNode(node)) return true;
          break;
        }
      }
    }
    for (let i = 0; i < node.cols.length; i++) {
      const col = node.cols[i];
      if (!col.up.length) continue;
      const top = col.up[col.up.length - 1];
      if (!isDominantFoundationCode(top, node.foundations)) continue;
      for (let f = 0; f < node.foundations.length; f++) {
        if (canFoundationCode(top, node.foundations[f])) {
          col.up.pop();
          node.foundations[f] = top;
          moved = true;
          if (goalMode === 'reveal' && col.up.length === 0 && col.fd > 0) return true;
          if (goalMode === 'win' && isSolvedReachabilityNode(node)) return true;
          break;
        }
      }
    }
  }
  return false;
}

function serializeReachabilityNode(node) {
  const fKey = node.foundations.slice().sort((a, b) => a - b).join(',');
  const hKey = node.hand.filter(c => c !== 0).sort((a, b) => a - b).join(',');
  const tParts = [];
  for (let i = 0; i < node.cols.length; i++) {
    const col = node.cols[i];
    if (col.fd === 0 && col.up.length === 0) continue;
    tParts.push(`${col.fd}:${col.up.join(',')}`);
  }
  tParts.sort();
  return `${fKey}/${hKey}/${tParts.join('|')}`;
}

/**
 * Budgeted BFS reachability check over visible cards (never inspects face-down identities).
 * Returns:
 * - { status: 'alive', goalType: 'reveal'|'win', steps, firstMove, visitedCount }
 * - { status: 'dead_end', goalType, steps: null, firstMove: null, visitedCount } (exhaustively proven)
 * - { status: 'unknown', goalType, steps: null, firstMove: null, visitedCount } (budget hit -> assume alive)
 */
function analyzeBoardReachability(rawState = null, { maxStates = 2500, maxDurationMs = 20 } = {}) {
  const gameState = rawState || { tableau, hand, foundations };
  const root = {
    foundations: Array.from({ length: FOUNDATION_COUNT }, (_, f) => {
      const pile = (gameState.foundations && gameState.foundations[f]) || [];
      return pile.length ? cardToReachabilityCode(pile[pile.length - 1]) : 0;
    }),
    hand: (gameState.hand || []).map(cardToReachabilityCode),
    cols: Array.from({ length: TABLEAU_COUNT }, (_, i) => {
      const pile = (gameState.tableau && gameState.tableau[i]) || [];
      let fd = 0;
      const up = [];
      for (let j = 0; j < pile.length; j++) {
        if (pile[j] && pile[j].faceUp) {
          const code = cardToReachabilityCode(pile[j]);
          if (code) up.push(code);
        } else {
          fd++;
        }
      }
      return { fd, up };
    })
  };

  const hasFaceDown = root.cols.some(col => col.fd > 0);
  const goalMode = hasFaceDown ? 'reveal' : 'win';
  if (goalMode === 'win' && isSolvedReachabilityNode(root)) {
    return { status: 'alive', goalType: 'win', steps: 0, firstMove: null, visitedCount: 1 };
  }

  const visited = new Set([serializeReachabilityNode(root)]);
  const queue = [{ node: root, depth: 0, firstMove: null }];
  const startTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

  const tryEnqueue = (child, parentItem, candidateMove, directGoal) => {
    const firstMove = parentItem.firstMove || candidateMove;
    const steps = parentItem.depth + 1;
    if (directGoal || collapseDominantFoundations(child, goalMode)) {
      return { status: 'alive', goalType: goalMode, steps, firstMove, visitedCount: visited.size };
    }
    const key = serializeReachabilityNode(child);
    if (visited.has(key)) return null;
    visited.add(key);
    if (visited.size > maxStates) {
      return { status: 'unknown', goalType: goalMode, steps: null, firstMove: null, visitedCount: visited.size };
    }
    queue.push({ node: child, depth: steps, firstMove });
    return null;
  };

  let head = 0;
  while (head < queue.length) {
    if ((head & 63) === 0) {
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (now - startTime >= maxDurationMs) {
        return { status: 'unknown', goalType: goalMode, steps: null, firstMove: null, visitedCount: visited.size };
      }
    }

    const item = queue[head++];
    const node = item.node;
    let firstEmptyCol = -1;
    for (let i = 0; i < node.cols.length; i++) {
      if (node.cols[i].fd === 0 && node.cols[i].up.length === 0) {
        firstEmptyCol = i;
        break;
      }
    }
    const firstEmptyHand = node.hand.indexOf(0);

    // 1. Hand -> Foundation
    const seenHandForFoundation = new Set();
    for (let h = 0; h < node.hand.length; h++) {
      const code = node.hand[h];
      if (!code || seenHandForFoundation.has(code)) continue;
      seenHandForFoundation.add(code);
      const seenFoundationTop = new Set();
      for (let f = 0; f < node.foundations.length; f++) {
        const top = node.foundations[f];
        if (seenFoundationTop.has(top) || !canFoundationCode(code, top)) continue;
        seenFoundationTop.add(top);
        const child = cloneReachabilityNode(node);
        child.foundations[f] = code;
        child.hand[h] = 0;
        const directGoal = goalMode === 'win' && isSolvedReachabilityNode(child);
        const res = tryEnqueue(child, item, {
          type: 'hand_to_foundation',
          source: { handIdx: h },
          target: { foundationIdx: f }
        }, directGoal);
        if (res) return res;
      }
    }

    // 2. Pile Top -> Foundation
    for (let i = 0; i < node.cols.length; i++) {
      const col = node.cols[i];
      if (!col.up.length) continue;
      const topCard = col.up[col.up.length - 1];
      const seenFoundationTop = new Set();
      for (let f = 0; f < node.foundations.length; f++) {
        const fTop = node.foundations[f];
        if (seenFoundationTop.has(fTop) || !canFoundationCode(topCard, fTop)) continue;
        seenFoundationTop.add(fTop);
        const child = cloneReachabilityNode(node);
        child.cols[i].up.pop();
        child.foundations[f] = topCard;
        const directGoal =
          (goalMode === 'reveal' && child.cols[i].up.length === 0 && child.cols[i].fd > 0) ||
          (goalMode === 'win' && isSolvedReachabilityNode(child));
        const res = tryEnqueue(child, item, {
          type: 'pile_to_foundation',
          source: { pileIdx: i, cardIdx: col.fd + col.up.length - 1 },
          target: { foundationIdx: f }
        }, directGoal);
        if (res) return res;
      }
    }

    // 3. Hand -> Tableau
    const seenHandForTableau = new Set();
    for (let h = 0; h < node.hand.length; h++) {
      const code = node.hand[h];
      if (!code || seenHandForTableau.has(code)) continue;
      seenHandForTableau.add(code);
      if ((code & 15) === 13) {
        if (firstEmptyCol !== -1) {
          const child = cloneReachabilityNode(node);
          child.cols[firstEmptyCol].up.push(code);
          child.hand[h] = 0;
          const res = tryEnqueue(child, item, {
            type: 'hand_to_tableau',
            source: { handIdx: h },
            target: { pileIdx: firstEmptyCol, targetCardIdx: null }
          }, false);
          if (res) return res;
        }
      } else {
        for (let t = 0; t < node.cols.length; t++) {
          const destCol = node.cols[t];
          if (!destCol.up.length) continue;
          if (!canTableauCode(code, destCol.up[destCol.up.length - 1])) continue;
          const child = cloneReachabilityNode(node);
          child.cols[t].up.push(code);
          child.hand[h] = 0;
          const res = tryEnqueue(child, item, {
            type: 'hand_to_tableau',
            source: { handIdx: h },
            target: { pileIdx: t, targetCardIdx: destCol.fd + destCol.up.length - 1 }
          }, false);
          if (res) return res;
        }
      }
    }

    // 4. Pile -> Tableau
    for (let i = 0; i < node.cols.length; i++) {
      const col = node.cols[i];
      for (let j = 0; j < col.up.length; j++) {
        const code = col.up[j];
        if ((code & 15) === 13) {
          if (firstEmptyCol !== -1 && (j > 0 || col.fd > 0)) {
            const child = cloneReachabilityNode(node);
            const moving = child.cols[i].up.splice(j);
            child.cols[firstEmptyCol].up.push(...moving);
            const directGoal = goalMode === 'reveal' && j === 0 && col.fd > 0;
            const res = tryEnqueue(child, item, {
              type: 'pile_to_tableau',
              source: { pileIdx: i, cardIdx: col.fd + j },
              target: { pileIdx: firstEmptyCol, targetCardIdx: null }
            }, directGoal);
            if (res) return res;
          }
        } else {
          for (let t = 0; t < node.cols.length; t++) {
            if (t === i) continue;
            const destCol = node.cols[t];
            if (!destCol.up.length) continue;
            if (!canTableauCode(code, destCol.up[destCol.up.length - 1])) continue;
            const child = cloneReachabilityNode(node);
            const moving = child.cols[i].up.splice(j);
            child.cols[t].up.push(...moving);
            const directGoal = goalMode === 'reveal' && j === 0 && col.fd > 0;
            const res = tryEnqueue(child, item, {
              type: 'pile_to_tableau',
              source: { pileIdx: i, cardIdx: col.fd + j },
              target: { pileIdx: t, targetCardIdx: destCol.fd + destCol.up.length - 1 }
            }, directGoal);
            if (res) return res;
          }
        }
      }
    }

    // 5. Pile Top -> Hand (first empty reserve cell only; empty cells are symmetric)
    if (firstEmptyHand !== -1) {
      for (let i = 0; i < node.cols.length; i++) {
        const col = node.cols[i];
        if (!col.up.length) continue;
        const child = cloneReachabilityNode(node);
        const movedCard = child.cols[i].up.pop();
        child.hand[firstEmptyHand] = movedCard;
        const directGoal = goalMode === 'reveal' && child.cols[i].up.length === 0 && child.cols[i].fd > 0;
        const res = tryEnqueue(child, item, {
          type: 'pile_to_hand',
          source: { pileIdx: i, cardIdx: col.fd + col.up.length - 1 },
          target: { handIdx: firstEmptyHand }
        }, directGoal);
        if (res) return res;
      }
    }
  }

  return { status: 'dead_end', goalType: goalMode, steps: null, firstMove: null, visitedCount: visited.size };
}

function showHint() {
  clearHints();
  const moveState = getMoveAvailabilityState();
  const legalMoves = moveState.legalMoves;

  if (!legalMoves.length) {
    announceHint('No legal moves available.');
    showToast('No legal moves available.');
    return;
  }

  if (moveState.isDeadEnd) {
    const msg = 'No path forward — remaining moves cannot uncover face-down cards or win. Try Undo or Restart Deal.';
    announceHint(msg);
    showToast(msg);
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
    return;
  }

  const moveState = getMoveAvailabilityState();
  if (!moveState.hasLegalMoves) {
    if (canFinalizeLoss()) recordGameResult('loss');
    setLoseModalContent({
      title: 'Out of Moves',
      message: 'No legal moves remain.',
      allowKeepPlaying: false
    });
    document.getElementById('modalLose').classList.add('active');
  } else if (moveState.isDeadEnd && !deadEndNoticeDismissed) {
    if (canFinalizeLoss()) recordGameResult('loss');
    setLoseModalContent({
      title: 'No Path Forward',
      message: 'Remaining moves cannot uncover any face-down cards or finish the game.',
      allowKeepPlaying: true
    });
    document.getElementById('modalLose').classList.add('active');
  }
}

function getMoveAvailabilityState({ state = null, checkReachability = true } = {}) {
  const gameState = state || { tableau, hand, foundations };
  const legalMoves = enumerateMoves({
    includeCellShuffles: true,
    state: gameState
  });

  const reachability = (legalMoves.length > 0 && checkReachability)
    ? analyzeBoardReachability(gameState)
    : { status: legalMoves.length > 0 ? 'unknown' : 'dead_end', goalType: null, steps: null, firstMove: null, visitedCount: 0 };

  const isDeadEnd = legalMoves.length === 0 || reachability.status === 'dead_end';

  return {
    hasLegalMoves: legalMoves.length > 0,
    hasPracticalMoves: !isDeadEnd,
    isDeadEnd,
    reachability,
    legalMoves,
    practicalMoves: isDeadEnd ? [] : legalMoves
  };
}

function dismissDeadEndModal() {
  deadEndNoticeDismissed = true;
  document.getElementById('modalLose')?.classList.remove('active');
}

function setLoseModalContent({ title, message, allowKeepPlaying = false }) {
  const titleEl = document.getElementById('modalLoseTitle');
  const messageEl = document.getElementById('modalLoseMessage');
  const keepPlayingBtn = document.getElementById('keepPlayingBtn');
  if (titleEl) titleEl.textContent = title;
  if (messageEl) messageEl.textContent = message;
  if (keepPlayingBtn) keepPlayingBtn.hidden = !allowKeepPlaying;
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

function highlightFoundationTarget(foundationIdx) {
  const slot = document.querySelector(`.foundation[data-id="${foundationIdx}"]`);
  if (!slot) return;
  const cards = slot.querySelectorAll('.card');
  const targetEl = cards.length ? cards[cards.length - 1] : slot;
  targetEl.classList.add('hint-target');
}

function highlightTableauTarget(pileIdx) {
  const pile = document.querySelector(`.pile[data-id="${pileIdx}"]`);
  if (!pile) return;
  const cards = pile.querySelectorAll('.card');
  const targetEl = cards.length ? cards[cards.length - 1] : pile;
  targetEl.classList.add('hint-target');
}

/* --- AI SOLVER (WEB WORKER) --- */
const SOLVER_WORKER_URL = `solitaire-solver.js?v=${encodeURIComponent(APP_VERSION.replace(/^v/i, ''))}`;
let solverWorker = null;
let solverRequestId = 0;
let solverBusy = false;
let pendingDoubleSolverAction = null;
let activeSolverPlan = null;
let aiPlaybackTimer = null;
let isAiPlaying = false;
let isExecutingSolverMove = false;
let aiPlaybackDirty = false;

function getBoardSignature() {
  const fSig = foundations.map(f => (f.length ? `${f[f.length - 1].suit}${f[f.length - 1].value}` : '_')).join(',');
  const hSig = hand.map(c => (c ? `${c.suit}${c.value}` : '_')).join(',');
  const tSig = tableau.map(p => p.map(c => `${c.faceUp ? 'U' : 'D'}${c.suit}${c.value}`).join('.')).join('|');
  return `${fSig}/${hSig}/${tSig}`;
}

function solverCodeToLabel(code) {
  if (!code) return '';
  const v = code & 15;
  const s = (code >> 4) & 3;
  return `${ranks[v - 1] || ''}${suits[s] || ''}`;
}

function formatSolverMove(move) {
  if (!move) return '';
  const label = solverCodeToLabel(move.cardCode) || 'card';
  if (move.type === 'hand_to_foundation' || move.type === 'pile_to_foundation') {
    return `Move ${label} to foundation`;
  }
  if (move.type === 'pile_to_hand') {
    return `Move ${label} to a reserve cell`;
  }
  if (move.type === 'hand_to_tableau' || move.type === 'pile_to_tableau') {
    const destPile = tableau[move.destPileIdx];
    if (!destPile || !destPile.length) return `Move ${label} to an empty column`;
    const top = destPile[destPile.length - 1];
    return `Move ${label} onto ${top.rank}${top.suit}`;
  }
  return `Move ${label}`;
}

function highlightSolverMove(move) {
  clearHints();
  if (!move) return;
  if (move.type === 'hand_to_foundation') {
    highlightHand(move.handIdx, 'legal');
    highlightFoundationTarget(move.foundationIdx);
  } else if (move.type === 'pile_to_foundation') {
    highlightPileCard(move.pileIdx, move.cardIdx, 'legal');
    highlightFoundationTarget(move.foundationIdx);
  } else if (move.type === 'hand_to_tableau') {
    highlightHand(move.handIdx, 'legal');
    highlightTableauTarget(move.destPileIdx);
  } else if (move.type === 'pile_to_tableau') {
    highlightPileCard(move.srcPileIdx, move.cardIdx, 'legal');
    highlightTableauTarget(move.destPileIdx);
  } else if (move.type === 'pile_to_hand') {
    highlightPileCard(move.srcPileIdx, move.cardIdx, 'legal');
    highlightHand(move.handIdx, 'target');
  }
}

function hasValidSolverPlan() {
  return !!(
    activeSolverPlan &&
    activeSolverPlan.index < activeSolverPlan.moves.length &&
    activeSolverPlan.boardSig === getBoardSignature()
  );
}

function terminateSolverWorker() {
  if (solverWorker) {
    try { solverWorker.terminate(); } catch (e) {}
    solverWorker = null;
  }
  solverBusy = false;
}

function stopAiPlayback(keepBar = false) {
  if (aiPlaybackTimer) {
    clearTimeout(aiPlaybackTimer);
    aiPlaybackTimer = null;
  }
  isAiPlaying = false;
  if (aiPlaybackDirty) {
    aiPlaybackDirty = false;
    persistGameState();
  }
  if (!keepBar) {
    const bar = document.getElementById('aiPlaybackBar');
    if (bar) bar.hidden = true;
    document.body.classList.remove('ai-bar-visible');
  } else {
    syncAiPlaybackBar();
  }
}

function clearSolverSession() {
  terminateSolverWorker();
  stopAiPlayback(false);
  activeSolverPlan = null;
  pendingDoubleSolverAction = null;
  syncSolverModalUI();
}

function setSolverStatus(message, isError = false) {
  const statusEl = document.getElementById('solverStatusText');
  if (!statusEl) return;
  statusEl.textContent = message || '';
  statusEl.classList.toggle('solver-error', !!isError);
}

function syncAiPlaybackBar() {
  const bar = document.getElementById('aiPlaybackBar');
  if (!bar) return;
  const hasPlan = hasValidSolverPlan();
  if (!hasPlan && !isAiPlaying) {
    bar.hidden = true;
    document.body.classList.remove('ai-bar-visible');
    return;
  }
  bar.hidden = false;
  document.body.classList.add('ai-bar-visible');
  const remaining = hasPlan ? (activeSolverPlan.moves.length - activeSolverPlan.index) : 0;
  const statusEl = document.getElementById('aiPlaybackStatus');
  const stepBtn = document.getElementById('aiBarStepBtn');
  const watchBtn = document.getElementById('aiBarWatchBtn');
  const stopBtn = document.getElementById('aiBarStopBtn');
  if (statusEl) {
    statusEl.textContent = isAiPlaying
      ? `AI solving… (${remaining} left)`
      : `Winnable: ${remaining} move${remaining === 1 ? '' : 's'} left`;
  }
  if (stepBtn) stepBtn.hidden = isAiPlaying || !hasPlan;
  if (watchBtn) watchBtn.hidden = isAiPlaying || !hasPlan;
  if (stopBtn) stopBtn.hidden = !isAiPlaying;
}

function syncSolverModalUI() {
  const confirmEl = document.getElementById('solverDoubleConfirm');
  const progressEl = document.getElementById('solverProgress');
  const actionsEl = document.getElementById('solverMainActions');

  if (confirmEl) confirmEl.hidden = !pendingDoubleSolverAction;
  if (progressEl) progressEl.hidden = !solverBusy;
  if (actionsEl) actionsEl.hidden = !!pendingDoubleSolverAction || solverBusy;
  syncAiPlaybackBar();
}

function showSolverModal() {
  if (isAiPlaying) stopAiPlayback(true);
  pendingDoubleSolverAction = null;
  if (!solverBusy) {
    if (hasValidSolverPlan()) {
      const remaining = activeSolverPlan.moves.length - activeSolverPlan.index;
      setSolverStatus(`Winning line ready (${remaining} move${remaining === 1 ? '' : 's'} remaining).`);
    } else {
      setSolverStatus('');
    }
  }
  syncSolverModalUI();
  document.getElementById('modalSolver')?.classList.add('active');
}

function closeSolverModal() {
  if (solverBusy) cancelSolverSearch();
  pendingDoubleSolverAction = null;
  document.getElementById('modalSolver')?.classList.remove('active');
  syncSolverModalUI();
}

function cancelDoubleSolverConfirm() {
  pendingDoubleSolverAction = null;
  syncSolverModalUI();
}

function cancelSolverSearch() {
  solverRequestId++;
  terminateSolverWorker();
  setSolverStatus('Search canceled.');
  syncSolverModalUI();
}

function requestSolvableDealFromDealModal() {
  closeDealModal();
  showSolverModal();
  requestSolverAction('solvable_deal');
}

function requestSolverAction(action) {
  if (solverBusy) return;
  if ((action === 'find_move' || action === 'step_move' || action === 'watch_ai') && isWin()) {
    setSolverStatus('You have already won this deal!');
    return;
  }
  if (action === 'step_move' && hasValidSolverPlan()) {
    stepSolverMove();
    return;
  }
  if (action === 'watch_ai' && hasValidSolverPlan()) {
    document.getElementById('modalSolver')?.classList.remove('active');
    startAiPlayback();
    return;
  }

  if (DECK_COUNT > 1) {
    pendingDoubleSolverAction = action;
    const confirmTextEl = document.getElementById('solverDoubleConfirmText');
    if (confirmTextEl) {
      const actionDesc = action === 'solvable_deal'
        ? 'Finding a guaranteed solvable Double Russian Reserve deal'
        : 'Searching a 104-card Double Russian Reserve board';
      confirmTextEl.textContent = `${actionDesc} explores a much larger search space and may take several seconds. It runs safely in a background worker with strict time and memory caps so your browser will not freeze or crash, and you can cancel anytime.`;
    }
    setSolverStatus('');
    syncSolverModalUI();
    return;
  }

  executeSolverAction(action);
}

function confirmDoubleSolverAction() {
  const action = pendingDoubleSolverAction;
  pendingDoubleSolverAction = null;
  if (!action) {
    syncSolverModalUI();
    return;
  }
  executeSolverAction(action);
}

function runSolverWorkerTask(payload, onProgress, onDone) {
  if (typeof Worker === 'undefined') {
    onDone({ type: 'error', error: 'Web Workers are not supported in this browser.' });
    return;
  }
  terminateSolverWorker();
  const reqId = ++solverRequestId;
  solverBusy = true;
  syncSolverModalUI();

  let worker;
  try {
    worker = new Worker(SOLVER_WORKER_URL);
  } catch (err) {
    solverBusy = false;
    syncSolverModalUI();
    onDone({ type: 'error', error: 'Unable to start background solver worker.' });
    return;
  }

  solverWorker = worker;
  worker.onmessage = (e) => {
    const data = e.data || {};
    if (data.id !== reqId) return;
    if (data.type === 'progress') {
      if (onProgress) onProgress(data);
      return;
    }
    terminateSolverWorker();
    syncSolverModalUI();
    onDone(data);
  };
  worker.onerror = () => {
    if (solverRequestId !== reqId) return;
    terminateSolverWorker();
    syncSolverModalUI();
    onDone({ type: 'error', error: 'Background solver failed to load.' });
  };
  worker.postMessage({ ...payload, id: reqId });
}

function executeSolverAction(action) {
  const progressTextEl = document.getElementById('solverProgressText');
  setSolverStatus('');

  if (action === 'solvable_deal') {
    if (progressTextEl) progressTextEl.textContent = 'Searching for a guaranteed solvable deal…';
    const dealConfig = getCurrentDealConfig();
    runSolverWorkerTask(
      {
        action: 'find_solvable_seed',
        config: {
          deckCount: DECK_COUNT,
          tableauCount: TABLEAU_COUNT,
          foundationCount: FOUNDATION_COUNT,
          freeCells: dealConfig.freeCells,
          columns: dealConfig.columns
        },
        maxAttempts: DECK_COUNT === 1 ? 60 : 12,
        perDealMaxStates: DECK_COUNT === 1 ? 15000 : 18000,
        perDealMaxMs: DECK_COUNT === 1 ? 400 : 1200,
        totalBudgetMs: DECK_COUNT === 1 ? 6000 : 8000
      },
      (info) => {
        if (progressTextEl) {
          progressTextEl.textContent = `Checking deal ${info.attempt} of ${info.maxAttempts}…`;
        }
      },
      (res) => {
        if (res.type === 'error') {
          setSolverStatus(res.error || 'Solver error.', true);
          return;
        }
        if (res.status === 'found' && res.seed) {
          document.getElementById('modalSolver')?.classList.remove('active');
          start({ seed: res.seed });
          const triesNote = res.attempts > 1 ? ` (checked ${res.attempts} deals)` : '';
          showToast(`Loaded guaranteed solvable Deal #${res.seed}${triesNote}.`);
        } else {
          setSolverStatus(`Could not find a verified solvable deal within ${res.attempts || 0} tries. Try again.`, true);
        }
      }
    );
    return;
  }

  // 'find_move' or 'watch_ai'
  if (progressTextEl) progressTextEl.textContent = 'Searching for a winning line…';
  const boardSnapshot = {
    tableau: tableau.map(p => p.map(c => ({ suit: c.suit, rank: c.rank, value: c.value, faceUp: !!c.faceUp }))),
    hand: hand.map(c => (c ? { suit: c.suit, rank: c.rank, value: c.value, faceUp: true } : null)),
    foundations: foundations.map(p => p.map(c => ({ suit: c.suit, rank: c.rank, value: c.value, faceUp: true })))
  };

  runSolverWorkerTask(
    {
      action: 'solve',
      board: boardSnapshot,
      deckCount: DECK_COUNT,
      maxStates: DECK_COUNT === 1 ? 60000 : 45000,
      maxDurationMs: DECK_COUNT === 1 ? 3000 : 4500
    },
    (info) => {
      if (progressTextEl) {
        progressTextEl.textContent = `Searching… ${info.visitedCount.toLocaleString()} positions checked`;
      }
    },
    (res) => {
      if (res.type === 'error') {
        setSolverStatus(res.error || 'Solver error.', true);
        return;
      }
      if (res.status === 'solved' && Array.isArray(res.moves) && res.moves.length > 0) {
        activeSolverPlan = {
          moves: res.moves,
          index: 0,
          boardSig: getBoardSignature()
        };
        document.getElementById('modalSolver')?.classList.remove('active');
        syncSolverModalUI();

        if (action === 'watch_ai') {
          startAiPlayback();
        } else if (action === 'step_move') {
          stepSolverMove();
        } else {
          const nextMove = activeSolverPlan.moves[0];
          highlightSolverMove(nextMove);
          const msg = `Winnable in ${res.moves.length} moves — ${formatSolverMove(nextMove)}.`;
          announceHint(msg);
          showToast(msg);
        }
      } else if (res.status === 'unsolvable') {
        activeSolverPlan = null;
        syncSolverModalUI();
        setSolverStatus('No winning line exists from here even with perfect play — try Undo or Restart Deal.', true);
      } else {
        activeSolverPlan = null;
        syncSolverModalUI();
        const checked = res.visitedCount ? ` (${res.visitedCount.toLocaleString()} positions checked)` : '';
        setSolverStatus(`Search limit reached${checked}. Try making a few more moves and searching again.`, true);
      }
    }
  );
}

function executeSingleSolverMove(move) {
  if (!move) return false;
  isExecutingSolverMove = true;
  let moved = false;
  try {
    if (move.type === 'hand_to_foundation') {
      moved = executeMoveToFoundation(hand[move.handIdx], 'hand', move.handIdx, move.foundationIdx);
    } else if (move.type === 'pile_to_foundation') {
      const p = tableau[move.pileIdx];
      moved = !!(p && p[move.cardIdx] && executeMoveToFoundation(p[move.cardIdx], 'pile', move.pileIdx, move.foundationIdx));
    } else if (move.type === 'hand_to_tableau') {
      moved = executeHandToPile(move.handIdx, move.destPileIdx);
    } else if (move.type === 'pile_to_tableau') {
      moved = executePileToPile(move.srcPileIdx, move.cardIdx, move.destPileIdx);
    } else if (move.type === 'pile_to_hand') {
      moved = executePileToHand(move.srcPileIdx, move.handIdx);
    }
  } finally {
    isExecutingSolverMove = false;
  }
  return moved;
}

function stepSolverMove() {
  document.getElementById('modalSolver')?.classList.remove('active');
  if (isAiPlaying) stopAiPlayback(true);
  if (!hasValidSolverPlan()) {
    clearSolverSession();
    showToast('Board changed — run Solver again for a fresh move.');
    return false;
  }
  const move = activeSolverPlan.moves[activeSolverPlan.index];
  const moved = executeSingleSolverMove(move);
  if (!moved) {
    clearSolverSession();
    showToast('Solver plan out of sync — run Solver again.', 'error');
    return false;
  }
  activeSolverPlan.index++;
  activeSolverPlan.boardSig = getBoardSignature();
  selected = null;
  clearHints();
  updateRunStatsUI();
  render();

  if (isWin() || activeSolverPlan.index >= activeSolverPlan.moves.length) {
    clearSolverSession();
    checkGameState();
    return true;
  }

  syncSolverModalUI();
  highlightSolverMove(activeSolverPlan.moves[activeSolverPlan.index]);
  return true;
}

function startAiPlayback() {
  if (!hasValidSolverPlan()) {
    showSolverModal();
    requestSolverAction('watch_ai');
    return;
  }
  document.getElementById('modalSolver')?.classList.remove('active');
  clearHints();
  isAiPlaying = true;
  aiPlaybackDirty = false;
  syncAiPlaybackBar();

  const tick = () => {
    if (!isAiPlaying) return;
    if (!hasValidSolverPlan()) {
      clearSolverSession();
      return;
    }
    const move = activeSolverPlan.moves[activeSolverPlan.index];
    let moved = false;
    const previousSuppress = suppressPersistenceWrites;
    suppressPersistenceWrites = true;
    try {
      moved = executeSingleSolverMove(move);
    } finally {
      suppressPersistenceWrites = previousSuppress;
    }
    if (!moved) {
      clearSolverSession();
      showToast('AI playback stopped — board changed.', 'error');
      return;
    }
    aiPlaybackDirty = true;
    activeSolverPlan.index++;
    activeSolverPlan.boardSig = getBoardSignature();
    selected = null;
    updateRunStatsUI();
    render();

    if (isWin() || activeSolverPlan.index >= activeSolverPlan.moves.length) {
      clearSolverSession();
      checkGameState();
      return;
    }

    syncAiPlaybackBar();
    aiPlaybackTimer = setTimeout(tick, 180);
  };

  aiPlaybackTimer = setTimeout(tick, 140);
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
  if (isAiPlaying) stopAiPlayback(true);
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
  if (isAiPlaying) stopAiPlayback(true);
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
  if (isAiPlaying) stopAiPlayback(true);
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

let lastFitMetrics = {
  headerH: null,
  cardW: null,
  cardH: null,
  stackGap: null,
  colGap: null
};

function fit() {
  const app = document.querySelector('.app');
  if (!app) return false;

  const availW = app.clientWidth;
  const headerEl = document.querySelector('header');
  if (headerEl) {
    const hh = Math.ceil(headerEl.getBoundingClientRect().height);
    if (hh !== lastFitMetrics.headerH) {
      lastFitMetrics.headerH = hh;
      document.documentElement.style.setProperty('--header-h', hh + "px");
    }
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

  const cardMetricsChanged =
    w !== lastFitMetrics.cardW ||
    h !== lastFitMetrics.cardH ||
    g !== lastFitMetrics.stackGap ||
    cg !== lastFitMetrics.colGap;

  if (w !== lastFitMetrics.cardW) {
    lastFitMetrics.cardW = w;
    document.documentElement.style.setProperty('--card-w', w + "px");
  }
  if (h !== lastFitMetrics.cardH) {
    lastFitMetrics.cardH = h;
    document.documentElement.style.setProperty('--card-h', h + "px");
  }
  if (g !== lastFitMetrics.stackGap) {
    lastFitMetrics.stackGap = g;
    document.documentElement.style.setProperty('--stack-gap', g + "px");
  }
  if (cg !== lastFitMetrics.colGap) {
    lastFitMetrics.colGap = cg;
    document.documentElement.style.setProperty('--col-gap', cg + "px");
  }
  return cardMetricsChanged;
}

let fitRaf = 0;
function scheduleFit() {
  if (fitRaf) return;
  fitRaf = requestAnimationFrame(() => {
    fitRaf = 0;
    if (fit()) {
      render();
    }
  });
}

/* --- BOOTSTRAP & EVENT WIRING --- */
document.getElementById("undoBtn").onclick = undo;
document.getElementById("autoBtn").onclick = autoPlay;
document.getElementById("giveUpBtn").onclick = () => {
  clearSolverSession();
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
  ['modalDeal', closeDealModal],
  ['modalSolver', closeSolverModal]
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
const solverBtn = document.getElementById('solverBtn');
if (solverBtn) {
  solverBtn.addEventListener('click', showSolverModal);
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
}
try {
  const ro = new ResizeObserver(() => scheduleFit());
  ro.observe(document.querySelector('.app') || document.body);
} catch (e) {}

if (HAS_DEAL_VARIANTS) {
  loadDealVariantPreference();
  applyDealVariant(currentDealVariantKey);
}
loadZoomLevel();

const startupParams = new URLSearchParams(window.location.search);
const urlSeed = normalizeSeed(startupParams.get('deal') || startupParams.get('seed'));
const urlVariant = startupParams.get('variant');

if (urlSeed) {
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
    const dealModal = document.getElementById('modalDeal');
    if (dealModal?.classList.contains('active')) {
      closeDealModal();
      return;
    }
    const solverModal = document.getElementById('modalSolver');
    if (solverModal?.classList.contains('active')) {
      closeSolverModal();
      return;
    }
    if (isAiPlaying) {
      stopAiPlayback(true);
      return;
    }
    const loseModal = document.getElementById('modalLose');
    const keepPlayingBtn = document.getElementById('keepPlayingBtn');
    if (loseModal?.classList.contains('active') && keepPlayingBtn && !keepPlayingBtn.hidden) {
      dismissDeadEndModal();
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

['autoBtn', 'giveUpBtn', 'restartBtn', 'solverBtn'].forEach((id) => {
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
  terminateSolverWorker();
  if (timerActive && !gameFinished) {
    const now = Date.now();
    elapsedMs += Math.max(0, now - lastTickTs);
    lastTickTs = now;
  }
  persistGameState();
});
