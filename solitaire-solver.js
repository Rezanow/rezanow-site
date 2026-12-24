/* Web Worker solver for Russian Reserve & Double Russian Reserve.
 * Uses Weighted A* with canonical state deduplication and dominant foundation promotion.
 * Runs off the main thread with strict time and state caps so it never freezes or crashes the browser.
 */
(function (globalScope) {
  'use strict';

  const SUITS = ['♠', '♥', '♦', '♣'];
  const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const SUIT_TO_IDX = { '♠': 0, '♥': 1, '♦': 2, '♣': 3 };
  const FACE_UP_BIT = 64;
  const CARD_MASK = 63;

  function cardObjToRaw(c) {
    if (!c) return 0;
    const s = SUIT_TO_IDX[c.suit];
    if (s === undefined || !Number.isInteger(c.value) || c.value < 1 || c.value > 13) return 0;
    const code = (s << 4) | c.value;
    return c.faceUp ? (code | FACE_UP_BIT) : code;
  }

  function codeToLabel(code) {
    if (!code) return '';
    const v = code & 15;
    const s = (code >> 4) & 3;
    return `${RANKS[v - 1] || ''}${SUITS[s] || ''}`;
  }

  function canFoundationCode(code, topCode) {
    if (!code) return false;
    if (!topCode) return (code & 15) === 1;
    return ((code >> 4) & 3) === ((topCode >> 4) & 3) && (code & 15) === (topCode & 15) + 1;
  }

  function canTableauCode(code, targetCode) {
    if (!code || !targetCode) return false;
    return ((code >> 4) & 3) === ((targetCode >> 4) & 3) && (code & 15) === (targetCode & 15) - 1;
  }

  function isDominantFoundationCode(code, foundationsArr, deckCount) {
    const v = code & 15;
    if (v === 1) return true;
    const s = (code >> 4) & 3;
    const neededPrev = v - 1;
    let covered = 0;
    for (let f = 0; f < foundationsArr.length; f++) {
      const top = foundationsArr[f];
      if (top && ((top >> 4) & 3) === s && (top & 15) >= neededPrev) {
        covered++;
        if (covered >= deckCount) return true;
      }
    }
    return false;
  }

  function cloneState(state) {
    return {
      foundations: state.foundations.slice(),
      hand: state.hand.slice(),
      cols: state.cols.map(col => col.slice())
    };
  }

  function isSolved(state) {
    for (let h = 0; h < state.hand.length; h++) {
      if (state.hand[h] !== 0) return false;
    }
    for (let i = 0; i < state.cols.length; i++) {
      if (state.cols[i].length > 0) return false;
    }
    return true;
  }

  function flipTopIfNeeded(col) {
    if (col.length > 0) {
      col[col.length - 1] |= FACE_UP_BIT;
    }
  }

  function applyDominantFoundations(state, deckCount, recordedMoves) {
    let moved = true;
    while (moved) {
      moved = false;
      for (let h = 0; h < state.hand.length; h++) {
        const code = state.hand[h];
        if (!code || !isDominantFoundationCode(code, state.foundations, deckCount)) continue;
        for (let f = 0; f < state.foundations.length; f++) {
          if (canFoundationCode(code, state.foundations[f])) {
            state.foundations[f] = code;
            state.hand[h] = 0;
            if (recordedMoves) {
              recordedMoves.push({ type: 'hand_to_foundation', handIdx: h, foundationIdx: f, cardCode: code });
            }
            moved = true;
            break;
          }
        }
      }
      for (let i = 0; i < state.cols.length; i++) {
        const col = state.cols[i];
        if (!col.length) continue;
        const raw = col[col.length - 1];
        if ((raw & FACE_UP_BIT) === 0) {
          col[col.length - 1] = raw | FACE_UP_BIT;
        }
        const code = col[col.length - 1] & CARD_MASK;
        if (!isDominantFoundationCode(code, state.foundations, deckCount)) continue;
        for (let f = 0; f < state.foundations.length; f++) {
          if (canFoundationCode(code, state.foundations[f])) {
            const cardIdx = col.length - 1;
            col.pop();
            flipTopIfNeeded(col);
            state.foundations[f] = code;
            if (recordedMoves) {
              recordedMoves.push({ type: 'pile_to_foundation', pileIdx: i, cardIdx, foundationIdx: f, cardCode: code });
            }
            moved = true;
            break;
          }
        }
      }
    }
  }

  function serializeState(state) {
    const fKey = state.foundations.slice().sort((a, b) => a - b).join(',');
    const hKey = state.hand.filter(c => c !== 0).sort((a, b) => a - b).join(',');
    const tParts = [];
    for (let i = 0; i < state.cols.length; i++) {
      const col = state.cols[i];
      if (!col.length) continue;
      tParts.push(col.join(','));
    }
    tParts.sort();
    return `${fKey}/${hKey}/${tParts.join('|')}`;
  }

  function isCleanKingRun(col) {
    if (col.length < 2) return false;
    if ((col[0] & FACE_UP_BIT) === 0 || (col[0] & 15) !== 13) return false;
    for (let k = 1; k < col.length; k++) {
      if ((col[k] & FACE_UP_BIT) === 0) return false;
      if (!canTableauCode(col[k] & CARD_MASK, col[k - 1] & CARD_MASK)) return false;
    }
    return true;
  }

  function heuristic(state) {
    let cardsLeft = 0;
    let faceDown = 0;
    let blockers = 0;
    let seams = 0;
    let occupiedCells = 0;
    let emptyCols = 0;
    let hasMovableKing = false;

    for (let h = 0; h < state.hand.length; h++) {
      const c = state.hand[h];
      if (c !== 0) {
        occupiedCells++;
        cardsLeft++;
        if ((c & 15) === 13) hasMovableKing = true;
      }
    }

    for (let i = 0; i < state.cols.length; i++) {
      const col = state.cols[i];
      if (!col.length) {
        emptyCols++;
        continue;
      }
      cardsLeft += col.length;
      let colHasFaceDown = false;
      for (let j = 0; j < col.length; j++) {
        const raw = col[j];
        const isUp = (raw & FACE_UP_BIT) !== 0;
        if (!isUp) {
          faceDown++;
          colHasFaceDown = true;
        } else {
          if (colHasFaceDown) blockers++;
          if (j > 0 && (raw & 15) === 13) hasMovableKing = true;
          if (j > 0 && (col[j - 1] & FACE_UP_BIT) !== 0) {
            if (!canTableauCode(raw & CARD_MASK, col[j - 1] & CARD_MASK)) {
              seams++;
            }
          }
        }
      }
    }

    let score = (cardsLeft * 2) + (faceDown * 6) + (blockers * 2) + (seams * 3) + (occupiedCells * 2);
    if (hasMovableKing && emptyCols > 0) score -= 2;
    return score;
  }

  class MinHeap {
    constructor() {
      this.items = [];
    }
    get size() {
      return this.items.length;
    }
    push(node) {
      const a = this.items;
      a.push(node);
      let idx = a.length - 1;
      while (idx > 0) {
        const parent = (idx - 1) >> 1;
        if (a[parent].f <= a[idx].f) break;
        const tmp = a[parent];
        a[parent] = a[idx];
        a[idx] = tmp;
        idx = parent;
      }
    }
    pop() {
      const a = this.items;
      if (!a.length) return null;
      const top = a[0];
      const last = a.pop();
      if (a.length > 0) {
        a[0] = last;
        let idx = 0;
        const len = a.length;
        while (true) {
          const left = (idx << 1) + 1;
          const right = left + 1;
          let smallest = idx;
          if (left < len && a[left].f < a[smallest].f) smallest = left;
          if (right < len && a[right].f < a[smallest].f) smallest = right;
          if (smallest === idx) break;
          const tmp = a[idx];
          a[idx] = a[smallest];
          a[smallest] = tmp;
          idx = smallest;
        }
      }
      return top;
    }
  }

  function buildInitialState(rawBoard, deckCount) {
    const foundationCount = rawBoard.foundations.length;
    const tableauCount = rawBoard.tableau.length;
    return {
      deckCount: deckCount || 1,
      state: {
        foundations: Array.from({ length: foundationCount }, (_, f) => {
          const pile = rawBoard.foundations[f] || [];
          if (!pile.length) return 0;
          const top = pile[pile.length - 1];
          return cardObjToRaw(top) & CARD_MASK;
        }),
        hand: (rawBoard.hand || []).map(c => cardObjToRaw(c) & CARD_MASK),
        cols: Array.from({ length: tableauCount }, (_, i) => {
          const pile = rawBoard.tableau[i] || [];
          return pile.map(cardObjToRaw).filter(Boolean);
        })
      }
    };
  }

  function reconstructMoves(winNode, rootAutoMoves) {
    const chunks = [];
    let cur = winNode;
    while (cur && cur.parent !== null) {
      chunks.push(cur.stepMoves);
      cur = cur.parent;
    }
    const moves = rootAutoMoves.slice();
    for (let i = chunks.length - 1; i >= 0; i--) {
      const chunk = chunks[i];
      for (let k = 0; k < chunk.length; k++) moves.push(chunk[k]);
    }
    return moves;
  }

  function solveBoard(rawBoard, options = {}) {
    const deckCount = options.deckCount || 1;
    const maxStates = options.maxStates || (deckCount === 1 ? 60000 : 45000);
    const maxDurationMs = options.maxDurationMs || (deckCount === 1 ? 3000 : 4500);
    const weight = options.weight || 3;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

    const { state: root } = buildInitialState(rawBoard, deckCount);
    const startTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let lastProgressTime = startTime;

    const rootAutoMoves = [];
    applyDominantFoundations(root, deckCount, rootAutoMoves);
    if (isSolved(root)) {
      return {
        status: 'solved',
        moves: rootAutoMoves,
        visitedCount: 1,
        elapsedMs: Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - startTime)
      };
    }

    const visited = new Set([serializeState(root)]);
    const heap = new MinHeap();
    heap.push({
      state: root,
      g: 0,
      f: weight * heuristic(root),
      parent: null,
      stepMoves: null
    });

    let expanded = 0;

    const pushChild = (childState, parentNode, primaryMove) => {
      const stepMoves = [primaryMove];
      applyDominantFoundations(childState, deckCount, stepMoves);
      if (isSolved(childState)) {
        const solvedNode = { state: childState, parent: parentNode, stepMoves };
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        return {
          status: 'solved',
          moves: reconstructMoves(solvedNode, rootAutoMoves),
          visitedCount: visited.size,
          elapsedMs: Math.round(now - startTime)
        };
      }
      const key = serializeState(childState);
      if (visited.has(key)) return null;
      visited.add(key);
      if (visited.size > maxStates) {
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        return {
          status: 'timeout',
          reason: 'state_limit',
          moves: null,
          visitedCount: visited.size,
          elapsedMs: Math.round(now - startTime)
        };
      }
      const g = parentNode.g + 1;
      heap.push({
        state: childState,
        g,
        f: g + (weight * heuristic(childState)),
        parent: parentNode,
        stepMoves
      });
      return null;
    };

    while (heap.size > 0) {
      if ((expanded & 127) === 0) {
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (now - startTime >= maxDurationMs) {
          return {
            status: 'timeout',
            reason: 'time_limit',
            moves: null,
            visitedCount: visited.size,
            elapsedMs: Math.round(now - startTime)
          };
        }
        if (onProgress && now - lastProgressTime >= 200) {
          lastProgressTime = now;
          onProgress({ visitedCount: visited.size, elapsedMs: Math.round(now - startTime) });
        }
      }

      const node = heap.pop();
      expanded++;
      const st = node.state;

      let firstEmptyCol = -1;
      for (let i = 0; i < st.cols.length; i++) {
        if (st.cols[i].length === 0) {
          firstEmptyCol = i;
          break;
        }
      }
      const firstEmptyHand = st.hand.indexOf(0);

      // 1. Non-dominant Foundation moves (only possible in multi-deck)
      if (deckCount > 1) {
        const seenHandF = new Set();
        for (let h = 0; h < st.hand.length; h++) {
          const code = st.hand[h];
          if (!code || seenHandF.has(code)) continue;
          seenHandF.add(code);
          const seenTop = new Set();
          for (let f = 0; f < st.foundations.length; f++) {
            const top = st.foundations[f];
            if (seenTop.has(top) || !canFoundationCode(code, top)) continue;
            seenTop.add(top);
            const child = cloneState(st);
            child.foundations[f] = code;
            child.hand[h] = 0;
            const res = pushChild(child, node, { type: 'hand_to_foundation', handIdx: h, foundationIdx: f, cardCode: code });
            if (res) return res;
          }
        }
        for (let i = 0; i < st.cols.length; i++) {
          const col = st.cols[i];
          if (!col.length) continue;
          const code = col[col.length - 1] & CARD_MASK;
          const seenTop = new Set();
          for (let f = 0; f < st.foundations.length; f++) {
            const top = st.foundations[f];
            if (seenTop.has(top) || !canFoundationCode(code, top)) continue;
            seenTop.add(top);
            const child = cloneState(st);
            const cardIdx = child.cols[i].length - 1;
            child.cols[i].pop();
            flipTopIfNeeded(child.cols[i]);
            child.foundations[f] = code;
            const res = pushChild(child, node, { type: 'pile_to_foundation', pileIdx: i, cardIdx, foundationIdx: f, cardCode: code });
            if (res) return res;
          }
        }
      }

      // 2. Hand -> Tableau
      const seenHandT = new Set();
      for (let h = 0; h < st.hand.length; h++) {
        const code = st.hand[h];
        if (!code || seenHandT.has(code)) continue;
        seenHandT.add(code);
        if ((code & 15) === 13) {
          if (firstEmptyCol !== -1) {
            const child = cloneState(st);
            child.cols[firstEmptyCol].push(code | FACE_UP_BIT);
            child.hand[h] = 0;
            const res = pushChild(child, node, { type: 'hand_to_tableau', handIdx: h, destPileIdx: firstEmptyCol, cardCode: code });
            if (res) return res;
          }
        } else {
          for (let t = 0; t < st.cols.length; t++) {
            const dest = st.cols[t];
            if (!dest.length) continue;
            if (!canTableauCode(code, dest[dest.length - 1] & CARD_MASK)) continue;
            const child = cloneState(st);
            child.cols[t].push(code | FACE_UP_BIT);
            child.hand[h] = 0;
            const res = pushChild(child, node, { type: 'hand_to_tableau', handIdx: h, destPileIdx: t, cardCode: code });
            if (res) return res;
          }
        }
      }

      // 3. Pile -> Tableau
      for (let i = 0; i < st.cols.length; i++) {
        const col = st.cols[i];
        for (let j = 0; j < col.length; j++) {
          const raw = col[j];
          if ((raw & FACE_UP_BIT) === 0) continue;
          const code = raw & CARD_MASK;
          if ((code & 15) === 13) {
            if (firstEmptyCol !== -1 && j > 0) {
              const child = cloneState(st);
              const moving = child.cols[i].splice(j);
              flipTopIfNeeded(child.cols[i]);
              child.cols[firstEmptyCol].push(...moving);
              const res = pushChild(child, node, { type: 'pile_to_tableau', srcPileIdx: i, cardIdx: j, destPileIdx: firstEmptyCol, cardCode: code });
              if (res) return res;
            }
          } else {
            for (let t = 0; t < st.cols.length; t++) {
              if (t === i) continue;
              const dest = st.cols[t];
              if (!dest.length) continue;
              if (!canTableauCode(code, dest[dest.length - 1] & CARD_MASK)) continue;
              const child = cloneState(st);
              const moving = child.cols[i].splice(j);
              flipTopIfNeeded(child.cols[i]);
              child.cols[t].push(...moving);
              const res = pushChild(child, node, { type: 'pile_to_tableau', srcPileIdx: i, cardIdx: j, destPileIdx: t, cardCode: code });
              if (res) return res;
            }
          }
        }
      }

      // 4. Pile Top -> Hand
      if (firstEmptyHand !== -1) {
        for (let i = 0; i < st.cols.length; i++) {
          const col = st.cols[i];
          if (!col.length) continue;
          if (deckCount === 1 && isCleanKingRun(col)) continue;
          const child = cloneState(st);
          const cardIdx = child.cols[i].length - 1;
          const popped = child.cols[i].pop() & CARD_MASK;
          flipTopIfNeeded(child.cols[i]);
          child.hand[firstEmptyHand] = popped;
          const res = pushChild(child, node, { type: 'pile_to_hand', srcPileIdx: i, cardIdx, handIdx: firstEmptyHand, cardCode: popped });
          if (res) return res;
        }
      }
    }

    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    return {
      status: 'unsolvable',
      moves: null,
      visitedCount: visited.size,
      elapsedMs: Math.round(now - startTime)
    };
  }

  // Deterministic seeded dealing (mirrors solitaire.js exactly) for Guaranteed Solvable Deal search
  function hashSeedToUint32(seedStr) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < seedStr.length; i++) {
      h ^= seedStr.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function createSeededRng(seedStr) {
    let a = hashSeedToUint32(seedStr) || 0x9e3779b9;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildSeededBoard(seedStr, config) {
    const deckCount = config.deckCount || 1;
    const tableauCount = config.tableauCount || config.columns.length;
    const foundationCount = config.foundationCount || (deckCount * 4);
    const deck = [];
    for (let copy = 0; copy < deckCount; copy++) {
      for (const s of SUITS) {
        for (let r = 0; r < RANKS.length; r++) {
          deck.push({ suit: s, rank: RANKS[r], value: r + 1, faceUp: true });
        }
      }
    }
    const rng = createSeededRng(seedStr);
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const tableau = Array.from({ length: tableauCount }, () => []);
    for (let i = 0; i < tableauCount; i++) {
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
    const hand = Array(config.freeCells).fill(null);
    for (let k = 0; k < hand.length; k++) hand[k] = deck.pop();
    const foundations = Array.from({ length: foundationCount }, () => []);
    return { tableau, hand, foundations };
  }

  function findSolvableSeed(config, options = {}) {
    const deckCount = config.deckCount || 1;
    const maxAttempts = options.maxAttempts || (deckCount === 1 ? 60 : 12);
    const perDealMaxStates = options.perDealMaxStates || (deckCount === 1 ? 12000 : 18000);
    const perDealMaxMs = options.perDealMaxMs || (deckCount === 1 ? 350 : 1200);
    const totalBudgetMs = options.totalBudgetMs || (deckCount === 1 ? 6000 : 8000);
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const seedGenerator = typeof options.seedGenerator === 'function'
      ? options.seedGenerator
      : () => String(Math.floor(1000000 + Math.random() * 9000000));

    const startTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let attempts = 0;

    while (attempts < maxAttempts) {
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (now - startTime >= totalBudgetMs) break;
      attempts++;
      const seed = seedGenerator(attempts);
      if (onProgress) {
        onProgress({ attempt: attempts, maxAttempts, elapsedMs: Math.round(now - startTime) });
      }
      const board = buildSeededBoard(seed, config);
      const remainingMs = Math.max(50, totalBudgetMs - (now - startTime));
      const res = solveBoard(board, {
        deckCount,
        maxStates: perDealMaxStates,
        maxDurationMs: Math.min(perDealMaxMs, remainingMs)
      });
      if (res.status === 'solved') {
        const endNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        return {
          status: 'found',
          seed,
          attempts,
          solutionLength: res.moves.length,
          elapsedMs: Math.round(endNow - startTime)
        };
      }
    }

    const endNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    return {
      status: 'not_found',
      attempts,
      elapsedMs: Math.round(endNow - startTime)
    };
  }

  // Web Worker message handler
  if (typeof globalScope !== 'undefined' && typeof globalScope.postMessage === 'function' && typeof window === 'undefined') {
    globalScope.onmessage = function (e) {
      const msg = e.data || {};
      const { id, action } = msg;
      try {
        if (action === 'solve') {
          const result = solveBoard(msg.board, {
            deckCount: msg.deckCount || 1,
            maxStates: msg.maxStates,
            maxDurationMs: msg.maxDurationMs,
            onProgress: (info) => {
              globalScope.postMessage({ id, type: 'progress', ...info });
            }
          });
          globalScope.postMessage({ id, type: 'result', ...result });
        } else if (action === 'find_solvable_seed') {
          const result = findSolvableSeed(msg.config, {
            maxAttempts: msg.maxAttempts,
            perDealMaxStates: msg.perDealMaxStates,
            perDealMaxMs: msg.perDealMaxMs,
            totalBudgetMs: msg.totalBudgetMs,
            onProgress: (info) => {
              globalScope.postMessage({ id, type: 'progress', ...info });
            }
          });
          globalScope.postMessage({ id, type: 'result', ...result });
        } else {
          globalScope.postMessage({ id, type: 'error', error: 'Unknown solver action' });
        }
      } catch (err) {
        globalScope.postMessage({ id, type: 'error', error: (err && err.message) ? err.message : 'Solver error' });
      }
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      solveBoard,
      findSolvableSeed,
      buildSeededBoard,
      codeToLabel
    };
  }
})(typeof self !== 'undefined' ? self : globalThis);
