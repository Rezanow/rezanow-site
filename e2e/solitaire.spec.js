const { test, expect } = require('@playwright/test');

const card = (suit, rank, faceUp = true) => {
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  return { suit, rank, value: ranks.indexOf(rank) + 1, faceUp };
};

test.describe('Russian Reserve regression tests', () => {
  test('loads cleanly with no page errors or failed debug assertions', async ({ page }) => {
    const errors = [];
    const assertionFailures = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'assert' || msg.text().includes('Assertion failed')) {
        assertionFailures.push(msg.text());
      }
    });

    await page.goto('/');
    await expect(page.locator('#appVersion')).toHaveText('v0.2.49');
    const dealSummary = await page.evaluate(() => ({
      totalCards: tableau.reduce((n, p) => n + p.length, 0) + hand.filter(Boolean).length + foundations.reduce((n, p) => n + p.length, 0),
      cardWidth: parseFloat(getComputedStyle(document.querySelector('.card')).width),
    }));
    expect(dealSummary.totalCards).toBe(52);
    expect(dealSummary.cardWidth).toBeGreaterThanOrEqual(34);
    expect(errors).toEqual([]);
    expect(assertionFailures).toEqual([]);
  });

  test('clicking empty reserve cells, foundations, and tableau columns works without ReferenceError', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.evaluate(() => {
      tableau = [
        [card('♠', 'K')],
        [],
        [],
        [],
        [],
        [],
        [],
      ];
      foundations = [
        [],
        ranks.slice(0, 12).map(r => card('♠', r)),
        [],
        [],
      ];
      hand = [null, null, null];
      selected = { type: 'pile', idx: 0, cardIdx: 0 };
      render();

      function card(suit, rank, faceUp = true) {
        return { suit, rank, value: ranks.indexOf(rank) + 1, faceUp };
      }
    });

    // Click empty foundation (not legal for K, should not throw)
    await page.locator('.foundation[data-id="0"]').click();
    expect(errors).toEqual([]);

    // Re-select King and click empty tableau pile 1
    await page.evaluate(() => {
      selected = { type: 'pile', idx: 0, cardIdx: 0 };
      render();
    });
    await page.locator('.pile[data-id="1"]').click();
    expect(errors).toEqual([]);

    const movedToPile1 = await page.evaluate(() => tableau[1].length === 1 && tableau[1][0].rank === 'K');
    expect(movedToPile1).toBe(true);

    // Click empty reserve cell with selected top card
    await page.evaluate(() => {
      selected = { type: 'pile', idx: 1, cardIdx: 0 };
      render();
    });
    await page.locator('.hand-slot[data-id="0"]').click();
    expect(errors).toEqual([]);

    const movedToCell0 = await page.evaluate(() => hand[0] && hand[0].rank === 'K');
    expect(movedToCell0).toBe(true);
  });

  test('autoPlay completes an entire 52-card game in one click', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      tableau = [[], [], [], [], [], [], []];
      foundations = [[], [], [], []];
      hand = [null, null, null];
      const allSuits = ['♠', '♥', '♦', '♣'];
      // Stack each suit K down to A so every top card is playable to foundation in sequence
      for (let s = 0; s < 4; s++) {
        for (let r = 12; r >= 0; r--) {
          tableau[s].push({ suit: allSuits[s], rank: ranks[r], value: r + 1, faceUp: true });
        }
      }
      gameFinished = false;
      runResultRecorded = false;
      render();
    });

    await page.locator('#autoBtn').click();

    const won = await page.evaluate(() => isWin());
    expect(won).toBe(true);
    await expect(page.locator('#modalWin')).toHaveClass(/active/);
  });

  test('undo keeps undoCount monotonic, preserves elapsedMs, and prevents duplicate loss logging', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.removeItem(STATS_HISTORY_KEY);
      tableau = [
        [
          { suit: '♠', rank: '5', value: 5, faceUp: true },
          { suit: '♠', rank: '4', value: 4, faceUp: true },
          { suit: '♠', rank: '3', value: 3, faceUp: true },
        ],
        [], [], [], [], [], [],
      ];
      foundations = [[], [], [], []];
      hand = [null, null, null];
      historyStack = [];
      moveCount = 0;
      undoCount = 0;
      elapsedMs = 5000;
      gameFinished = false;
      runResultRecorded = false;
      render();

      executePileToHand(0, 0);
      elapsedMs = 9000;
      executePileToHand(0, 1);
      elapsedMs = 12000;
      executePileToHand(0, 2);
      elapsedMs = 15000;
    });

    await page.locator('#undoBtn').click();
    await page.locator('#undoBtn').click();
    await page.locator('#undoBtn').click();

    const afterUndos = await page.evaluate(() => ({ undoCount, elapsedMs, moveCount }));
    expect(afterUndos.undoCount).toBe(3);
    expect(afterUndos.elapsedMs).toBeGreaterThanOrEqual(15000);
    expect(afterUndos.moveCount).toBe(0);

    // Give Up -> Undo -> Give Up should only record one loss
    await page.evaluate(() => {
      executePileToHand(0, 0);
      render();
    });
    await page.locator('#giveUpBtn').click();
    await page.locator('#modalLose button', { hasText: 'Undo' }).click();
    await page.locator('#giveUpBtn').click();

    const statsLen = await page.evaluate(() => loadStatsHistory().length);
    expect(statsLen).toBe(1);
  });

  test('switching Free Cells variant mid-game attributes abandoned loss to previous variant', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.removeItem(STATS_HISTORY_KEY);
      applyDealVariant('cells3');
      start();
      moveCount = 2;
      gameFinished = false;
      runResultRecorded = false;
    });

    await page.locator('#dealVariantSelect').selectOption('cells1');

    const recorded = await page.evaluate(() => loadStatsHistory());
    expect(recorded.length).toBe(1);
    expect(recorded[0].outcome).toBe('loss');
    expect(recorded[0].variant).toBe('cells3');
  });

  test('zoom controls clamp cleanly without floating-point drift across reloads', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      zoomLevel = 1.0;
      for (let i = 0; i < 10; i++) zoomOut();
    });
    const minZoom = await page.evaluate(() => ({
      zoomLevel,
      stored: localStorage.getItem(ZOOM_LEVEL_KEY),
    }));
    expect(minZoom.zoomLevel).toBe(0.5);
    expect(minZoom.stored).toBe('0.5');

    await page.reload();
    expect(await page.evaluate(() => zoomLevel)).toBe(0.5);

    await page.evaluate(() => {
      for (let i = 0; i < 30; i++) zoomIn();
    });
    const maxZoom = await page.evaluate(() => ({
      zoomLevel,
      stored: localStorage.getItem(ZOOM_LEVEL_KEY),
    }));
    expect(maxZoom.zoomLevel).toBe(2.5);
    expect(maxZoom.stored).toBe('2.5');

    await page.reload();
    expect(await page.evaluate(() => zoomLevel)).toBe(2.5);
  });

  test('showHint highlights empty reserve cells when only free-cell moves remain', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      tableau = [
        [
          { suit: '♣', rank: '5', value: 5, faceUp: false },
          { suit: '♠', rank: '9', value: 9, faceUp: true },
        ],
        [{ suit: '♥', rank: '4', value: 4, faceUp: true }],
        [], [], [], [], [],
      ];
      foundations = [[], [], [], []];
      hand = [null, null, null];
      render();
    });

    await page.locator('#hintBtn').click();

    const targetCells = await page.locator('.hand-slot.hint-target').count();
    expect(targetCells).toBe(3);
    await expect(page.locator('.card.hint-legal')).toHaveCount(0);
  });

  test('export and import save UI are removed while localStorage auto-save persists across reloads', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#exportBtn')).toHaveCount(0);
    await expect(page.locator('#importBtn')).toHaveCount(0);
    await expect(page.locator('#modalExport')).toHaveCount(0);
    await expect(page.locator('#modalImport')).toHaveCount(0);

    await page.evaluate(() => {
      start();
      hand[0] = null;
      executePileToHand(0, 0);
    });
    const beforeReload = await page.evaluate(() => ({
      seed: currentSeed,
      moveCount,
      hand0: hand[0] ? `${hand[0].rank}${hand[0].suit}` : null,
    }));
    expect(beforeReload.moveCount).toBe(1);
    expect(beforeReload.hand0).toBeTruthy();

    await page.reload();
    const afterReload = await page.evaluate(() => ({
      seed: currentSeed,
      moveCount,
      hand0: hand[0] ? `${hand[0].rank}${hand[0].suit}` : null,
    }));
    expect(afterReload).toEqual(beforeReload);
  });

  test('loadStatsHistory sanitizes malformed entries without losing valid stats', async ({ page }) => {
    await page.goto('/');
    const sanitized = await page.evaluate(() => {
      localStorage.setItem(STATS_HISTORY_KEY, JSON.stringify([
        { outcome: 'win', moveCount: 40, undoCount: 1, elapsedMs: 10000, finishedAt: 1700000000000, variant: 'cells3' },
        { outcome: 'invalid', moveCount: -1 },
        null,
      ]));
      return loadStatsHistory();
    });
    expect(sanitized.length).toBe(1);
    expect(sanitized[0].outcome).toBe('win');
  });

  test('touch drag ghost normalizes stacked card offsets and hides full moving stack', async ({ page }) => {
    await page.goto('/');
    const ghostInfo = await page.evaluate(() => {
      tableau = [
        [
          { suit: '♠', rank: '10', value: 10, faceUp: true },
          { suit: '♥', rank: '9', value: 9, faceUp: true },
          { suit: '♣', rank: '8', value: 8, faceUp: true },
          { suit: '♦', rank: '7', value: 7, faceUp: true },
          { suit: '♠', rank: '6', value: 6, faceUp: true },
        ],
        [], [], [], [], [], [],
      ];
      foundations = [[], [], [], []];
      hand = [null, null, null];
      render();

      const cards = document.querySelectorAll('.pile[data-id="0"] .card');
      const thirdCard = cards[2];
      const rect = thirdCard.getBoundingClientRect();

      handleTouchStart({ touches: [{ clientX: rect.left + 10, clientY: rect.top + 10 }], target: thirdCard }, 'pile', 0, 2);
      handleTouchMove({
        touches: [{ clientX: rect.left + 60, clientY: rect.top + 15 }],
        target: thirdCard,
        preventDefault() {},
      });

      const ghost = document.getElementById('drag-ghost');
      const ghostCards = Array.from(ghost.querySelectorAll('.card'));
      const draggingCount = document.querySelectorAll('.pile[data-id="0"] .card.dragging').length;
      const result = {
        ghostDisplay: ghost.style.display,
        ghostCardCount: ghostCards.length,
        firstGhostCardTop: ghostCards[0]?.style.top,
        draggingCount,
      };
      resetTouchInteraction();
      return result;
    });

    expect(ghostInfo.ghostDisplay).toBe('block');
    expect(ghostInfo.ghostCardCount).toBe(3);
    expect(ghostInfo.firstGhostCardTop).toBe('0px');
    expect(ghostInfo.draggingCount).toBe(3);
  });
});

test.describe('Double Russian Reserve regression tests', () => {
  test('loads cleanly and autoPlay completes all 104 cards in one click', async ({ page }) => {
    const errors = [];
    const assertionFailures = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'assert' || msg.text().includes('Assertion failed')) {
        assertionFailures.push(msg.text());
      }
    });

    await page.goto('/double_russian_reserve.html');
    await expect(page.locator('#appVersion')).toHaveText('v0.1.13');
    const dealSummary = await page.evaluate(() => ({
      totalCards: tableau.reduce((n, p) => n + p.length, 0) + hand.filter(Boolean).length + foundations.reduce((n, p) => n + p.length, 0),
      cardWidth: parseFloat(getComputedStyle(document.querySelector('.card')).width),
    }));
    expect(dealSummary.totalCards).toBe(104);
    expect(dealSummary.cardWidth).toBeGreaterThanOrEqual(34);
    expect(errors).toEqual([]);
    expect(assertionFailures).toEqual([]);

    // Clicking empty pile/foundation/cell should not throw
    await page.evaluate(() => {
      tableau = Array.from({ length: 14 }, () => []);
      foundations = Array.from({ length: 8 }, () => []);
      hand = [null, null, null, null, null, null];
      render();
    });
    await page.locator('.pile[data-id="0"]').click();
    await page.locator('.foundation[data-id="0"]').click();
    await page.locator('.hand-slot[data-id="0"]').click();
    expect(errors).toEqual([]);

    // Auto-play all 104 cards in a single click
    await page.evaluate(() => {
      tableau = Array.from({ length: 14 }, () => []);
      foundations = Array.from({ length: 8 }, () => []);
      hand = [null, null, null, null, null, null];
      const allSuits = ['♠', '♥', '♦', '♣'];
      for (let copy = 0; copy < 2; copy++) {
        for (let s = 0; s < 4; s++) {
          const pileIdx = copy * 4 + s;
          for (let r = 12; r >= 0; r--) {
            tableau[pileIdx].push({ suit: allSuits[s], rank: ranks[r], value: r + 1, faceUp: true });
          }
        }
      }
      gameFinished = false;
      runResultRecorded = false;
      render();
    });

    await page.locator('#autoBtn').click();

    const won = await page.evaluate(() => isWin());
    expect(won).toBe(true);
    await expect(page.locator('#modalWin')).toHaveClass(/active/);
  });
});

test.describe('UX polish features', () => {
  test('Reset Stats requires two-step confirmation and filters stats per variant (including legacy 3-cell records)', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem(STATS_HISTORY_KEY, JSON.stringify([
        { outcome: 'win', moveCount: 30, undoCount: 0, elapsedMs: 12000, finishedAt: 1700000001000, variant: 'cells3' },
        { outcome: 'loss', moveCount: 20, undoCount: 1, elapsedMs: 8000, finishedAt: 1700000002000, variant: 'cells0' },
        { outcome: 'win', moveCount: 25, undoCount: 0, elapsedMs: 10000, finishedAt: 1700000003000, variant: 'cells3' },
        // Legacy record from before variants were stored should map to default (cells3)
        { outcome: 'win', moveCount: 28, undoCount: 0, elapsedMs: 11000, finishedAt: 1700000004000 },
      ]));
    });

    await page.locator('#statsBtn').click();
    await expect(page.locator('#modalStats')).toHaveClass(/active/);
    await expect(page.locator('#statsGrid strong').first()).toHaveText('4');
    await expect(page.locator('#statsVariantFilter option[value="all"]')).toHaveText('All Variants (4)');
    await expect(page.locator('#statsVariantFilter option[value="cells3"]')).toHaveText('3 Free Cells (3)');
    await expect(page.locator('#statsVariantFilter option[value="cells0"]')).toHaveText('0 Free Cells (1)');

    await page.locator('#statsVariantFilter').selectOption('cells3');
    await expect(page.locator('#statsGrid strong').first()).toHaveText('3');
    await expect(page.locator('#statsGrid strong').nth(1)).toHaveText('100.0%');

    await page.locator('#statsVariantFilter').selectOption('cells0');
    await expect(page.locator('#statsGrid strong').first()).toHaveText('1');
    await expect(page.locator('#statsGrid strong').nth(1)).toHaveText('0.0%');

    // First click arms confirmation without wiping stats
    await page.locator('#resetStatsBtn').click();
    await expect(page.locator('#resetStatsBtn')).toHaveText('Confirm Reset?');
    expect(await page.evaluate(() => loadStatsHistory().length)).toBe(4);

    // Second click actually wipes stats and shows non-blocking toast
    await page.locator('#resetStatsBtn').click();
    expect(await page.evaluate(() => loadStatsHistory().length)).toBe(0);
    await expect(page.locator('#resetStatsBtn')).toHaveText('Reset Stats');
    await expect(page.locator('#toastBanner')).toHaveClass(/visible/);
    await expect(page.locator('#toastBanner')).toHaveText('Stats cleared.');
  });

  test('Escape and backdrop clicks close Stats, Deal, and Rules modals', async ({ page }) => {
    await page.goto('/');

    await page.locator('#statsBtn').click();
    await expect(page.locator('#modalStats')).toHaveClass(/active/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#modalStats')).not.toHaveClass(/active/);

    await page.locator('#rulesBtn').click();
    await expect(page.locator('#rulesModal')).not.toHaveClass(/hidden/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#rulesModal')).toHaveClass(/hidden/);

    await page.locator('#dealSeedStat').click();
    await expect(page.locator('#modalDeal')).toHaveClass(/active/);
    await page.locator('#modalDeal').click({ position: { x: 5, y: 5 } });
    await expect(page.locator('#modalDeal')).not.toHaveClass(/active/);
  });

  test('keyboard shortcuts (H, A, Ctrl+Z) work in play and are ignored in form fields', async ({ page }) => {
    const dialogs = [];
    page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); });

    await page.goto('/');
    await page.evaluate(() => {
      tableau = [
        [
          { suit: '♠', rank: '2', value: 2, faceUp: true },
          { suit: '♠', rank: 'A', value: 1, faceUp: true },
        ],
        [], [], [], [], [], [],
      ];
      foundations = [[], [], [], []];
      hand = [null, null, null];
      historyStack = [];
      moveCount = 0;
      undoCount = 0;
      gameFinished = false;
      runResultRecorded = false;
      render();
    });

    // H triggers Hint
    await page.keyboard.press('h');
    expect(await page.locator('.card.hint-legal').count()).toBeGreaterThan(0);

    // A triggers Auto (moves A♠ and 2♠ to foundation; triggers Out of Moves modal since board has no moves left)
    await page.keyboard.press('a');
    expect(await page.evaluate(() => foundations[0].length)).toBe(2);

    // Ctrl+Z triggers Undo even from the Out of Moves modal (restores 2♠ back to tableau and closes modal)
    await page.keyboard.press('Control+z');
    expect(await page.evaluate(() => foundations[0].length)).toBe(1);
    await expect(page.locator('#modalLose')).not.toHaveClass(/active/);

    // Typing 'h'/'a' inside form inputs does not trigger game shortcuts, and invalid submit uses non-blocking toast
    await page.locator('#dealSeedStat').click();
    await page.locator('#customDealSeedInput').click();
    await page.keyboard.type('ha');
    expect(await page.evaluate(() => foundations[0].length)).toBe(1);
    await page.locator('#customDealSeedInput').fill('');
    await page.locator('#modalDeal button', { hasText: 'Play Deal' }).click();
    await expect(page.locator('#toastBanner')).toHaveClass(/toast-error/);
    expect(dialogs).toEqual([]);
  });

  test('header link navigates via relative URL to Double Russian Reserve', async ({ page }) => {
    await page.goto('/');
    const href = await page.locator('a.header-link-btn', { hasText: 'Double Russian Reserve' }).getAttribute('href');
    expect(href).toBe('double_russian_reserve.html');
    await page.locator('a.header-link-btn', { hasText: 'Double Russian Reserve' }).click();
    await expect(page).toHaveURL(/\/double_russian_reserve(\.html)?$/);
    await expect(page.locator('#appVersion')).toHaveText('v0.1.13');
  });
});

test.describe('Restart Deal & Seeded Deals', () => {
  test('URL seed loads deterministic deal + variant, resumes on reload, and Restart Deal replays exact board', async ({ page }) => {
    await page.goto('/?deal=4829173&variant=cells2');
    await expect(page.locator('#dealSeedStat')).toHaveText('Deal: #4829173');
    await expect(page.locator('#winDealSeedText')).toHaveText('#4829173');
    await expect(page.locator('#loseDealSeedText')).toHaveText('#4829173');
    await expect(page.locator('#modalWin .share-deal-btn')).toBeEnabled();
    await expect(page.locator('#modalLose .share-deal-btn')).toBeEnabled();
    expect(await page.evaluate(() => currentDealVariantKey)).toBe('cells2');

    const initialBoard = await page.evaluate(() => JSON.stringify({ tableau, hand, foundations }));

    // Make a legal move (move a card from a pile to an empty reserve cell if any, or clear a cell then move)
    await page.evaluate(() => {
      // Simulate a move so board + moveCount change
      const movedCard = tableau[0].pop();
      hand[0] = movedCard;
      moveCount = 3;
      persistGameState();
      render();
    });
    const afterMoveBoard = await page.evaluate(() => JSON.stringify({ tableau, hand, foundations }));
    expect(afterMoveBoard).not.toBe(initialBoard);

    // Reloading the exact same ?deal=... URL resumes in-progress game rather than wiping it
    await page.reload();
    expect(await page.evaluate(() => moveCount)).toBe(3);
    expect(await page.evaluate(() => JSON.stringify({ tableau, hand, foundations }))).toBe(afterMoveBoard);

    // Clicking Restart Deal replays the exact initial shuffle for Deal #4829173
    await page.locator('#restartBtn').click();
    expect(await page.evaluate(() => moveCount)).toBe(0);
    expect(await page.evaluate(() => currentSeed)).toBe('4829173');
    expect(await page.evaluate(() => JSON.stringify({ tableau, hand, foundations }))).toBe(initialBoard);
    await expect(page.locator('#toastBanner')).toHaveText('Restarted Deal #4829173.');
  });

  test('Deal & Seed modal loads custom seeds deterministically and closes with Escape', async ({ page }) => {
    await page.goto('/');
    await page.locator('#dealSeedStat').click();
    await expect(page.locator('#modalDeal')).toHaveClass(/active/);

    // Enter a custom seed and press Enter
    await page.locator('#customDealSeedInput').fill('daily-2026');
    await page.locator('#customDealSeedInput').press('Enter');

    await expect(page.locator('#modalDeal')).not.toHaveClass(/active/);
    await expect(page.locator('#dealSeedStat')).toHaveText('Deal: #daily-2026');
    const firstDeal = await page.evaluate(() => JSON.stringify({ tableau, hand }));

    // Deal a different random game, then reload the same custom seed via modal
    await page.evaluate(() => start());
    expect(await page.evaluate(() => currentSeed)).not.toBe('daily-2026');

    await page.locator('#dealSeedStat').click();
    await page.locator('#customDealSeedInput').fill('#daily-2026');
    await page.locator('#modalDeal button', { hasText: 'Play Deal' }).click();
    expect(await page.evaluate(() => JSON.stringify({ tableau, hand }))).toBe(firstDeal);

    // Escape closes the Deal modal
    await page.locator('#dealSeedStat').click();
    await expect(page.locator('#modalDeal')).toHaveClass(/active/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#modalDeal')).not.toHaveClass(/active/);
  });

  test('Double Russian Reserve supports deterministic URL seeds and Restart Deal', async ({ page }) => {
    await page.goto('/double_russian_reserve?deal=double42');
    await expect(page.locator('#dealSeedStat')).toHaveText('Deal: #double42');

    const initialBoard = await page.evaluate(() => JSON.stringify({ tableau, hand }));
    await page.evaluate(() => {
      tableau[0].pop();
      moveCount = 2;
      render();
    });

    await page.locator('#restartBtn').click();
    expect(await page.evaluate(() => moveCount)).toBe(0);
    expect(await page.evaluate(() => JSON.stringify({ tableau, hand }))).toBe(initialBoard);
  });
});

test.describe('Dark mode high-contrast preservation', () => {
  test('opts cards out of auto-darkening and keeps 4 distinct high-contrast suit colors in dark mode', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/?deal=darktest42');
    await page.evaluate(() => {
      applySuitStyle('cb-corners');
      // Place one face-up card of each suit into the first 4 tableau columns so all 4 suits are guaranteed rendered
      tableau[0] = [{ s: '♠', v: 1, faceUp: true }];
      tableau[1] = [{ s: '♥', v: 1, faceUp: true }];
      tableau[2] = [{ s: '♦', v: 1, faceUp: true }];
      tableau[3] = [{ s: '♣', v: 1, faceUp: true }];
      render();
    });

    const styles = await page.evaluate(() => {
      const meta = document.querySelector('meta[name="color-scheme"]');
      const rootScheme = getComputedStyle(document.documentElement).colorScheme;
      const spades = document.querySelector('.card.face.suit-spades');
      const hearts = document.querySelector('.card.face.suit-hearts');
      const diamonds = document.querySelector('.card.face.suit-diamonds');
      const clubs = document.querySelector('.card.face.suit-clubs');
      const modalBox = document.querySelector('#modalDeal .modal-box');
      return {
        metaContent: meta ? meta.getAttribute('content') : null,
        rootScheme,
        cardScheme: getComputedStyle(spades).colorScheme,
        spadesBg: getComputedStyle(spades).backgroundColor,
        heartsBg: getComputedStyle(hearts).backgroundColor,
        diamondsBg: getComputedStyle(diamonds).backgroundColor,
        clubsBg: getComputedStyle(clubs).backgroundColor,
        modalBg: getComputedStyle(modalBox).backgroundColor,
        modalColor: getComputedStyle(modalBox).color,
      };
    });

    expect(styles.metaContent).toBe('light dark');
    expect(styles.rootScheme).toBe('light dark');
    expect(styles.cardScheme).toMatch(/^(only light|light only)$/);
    expect(styles.spadesBg).toBe('rgb(21, 101, 192)');
    expect(styles.heartsBg).toBe('rgb(211, 47, 47)');
    expect(styles.diamondsBg).toBe('rgb(255, 213, 79)');
    expect(styles.clubsBg).toBe('rgb(18, 125, 85)');
    expect(new Set([styles.spadesBg, styles.heartsBg, styles.diamondsBg, styles.clubsBg]).size).toBe(4);
    expect(styles.modalBg).toBe('rgb(30, 36, 33)');
    expect(styles.modalColor).toBe('rgb(238, 243, 239)');
  });
});

test.describe('Dead-end detection & multi-step reserve hints', () => {
  test('detects dead end with open free cells (exact blocked face-down trap), allows Keep Playing, and updates Hint', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(() => {
      const ranks = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const mk = (suit, value, faceUp = true) => ({ suit, rank: ranks[value], value, faceUp });
      const mkRun = (suit, from, to) => {
        const out = [];
        for (let v = from; v <= to; v++) out.push(mk(suit, v, true));
        return out;
      };

      // Exact board from user report: 3 empty reserve cells, but 5 diamonds block 3 face-down cards
      // and clearing 5♠-K♠ strands 3♦ and 4♦ in 2 reserve cells with no path to uncover face-down cards.
      foundations = [
        mkRun('♣', 1, 13),
        mkRun('♥', 1, 13),
        mkRun('♦', 1, 1),
        mkRun('♠', 1, 4),
      ];
      hand = [null, null, null];
      tableau = [
        [
          mk('♠', 13), mk('♠', 12), mk('♠', 11), mk('♠', 10), mk('♠', 9),
          mk('♠', 8), mk('♠', 7), mk('♠', 6), mk('♠', 5),
          mk('♦', 4), mk('♦', 3),
        ],
        [],
        [mk('♦', 13), mk('♦', 12)],
        [
          mk('♦', 11, false), mk('♦', 5, false), mk('♦', 2, false),
          mk('♦', 10), mk('♦', 9), mk('♦', 8), mk('♦', 7), mk('♦', 6),
        ],
        [],
        [],
        [],
      ];
      historyStack = [JSON.stringify({ tableau, foundations, hand, moveCount: 71, undoCount: 2, elapsedMs: 187000, gameFinished: false, runResultRecorded: false, currentSeed: '7426084' })];
      deadEndNoticeDismissed = false;
      gameFinished = false;
      runResultRecorded = false;
      render();

      const reachability = analyzeBoardReachability();
      checkGameState();
      return reachability;
    });

    expect(result.status).toBe('dead_end');
    expect(result.goalType).toBe('reveal');

    // Modal should pop up as "No Path Forward" with Keep Playing visible
    await expect(page.locator('#modalLose')).toHaveClass(/active/);
    await expect(page.locator('#modalLoseTitle')).toHaveText('No Path Forward');
    await expect(page.locator('#keepPlayingBtn')).toBeVisible();

    // Clicking Keep Playing dismisses the notice and does not re-nag on a subsequent shuffle
    await page.locator('#keepPlayingBtn').click();
    await expect(page.locator('#modalLose')).not.toHaveClass(/active/);

    await page.evaluate(() => {
      executePileToHand(3, 0);
      render();
      checkGameState();
    });
    await expect(page.locator('#modalLose')).not.toHaveClass(/active/);

    // Hint should report no path forward instead of highlighting useless free-cell shuffles
    await page.locator('#hintBtn').click();
    await expect(page.locator('.card.hint-legal')).toHaveCount(0);
    await expect(page.locator('.hand-slot.hint-target')).toHaveCount(0);
    await expect(page.locator('#toastBanner')).toContainText('No path forward');

    // Undo resets deadEndNoticeDismissed so dead-end detection can warn again
    await page.locator('#undoBtn').click();
    expect(await page.evaluate(() => deadEndNoticeDismissed)).toBe(false);
  });

  test('keeps reserve-cell Hint neutral on solvable boards and triggers dead end after a bad reserve-cell move', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(() => {
      const ranks = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const mk = (suit, value, faceUp = true) => ({ suit, rank: ranks[value], value, faceUp });

      // 2 face-up diamonds on top of 1 face-down card with 2 empty reserve cells -> solvable in 2 steps!
      foundations = [[], [], [], []];
      hand = [null, null, mk('♣', 8)];
      tableau = [
        [mk('♦', 2, false), mk('♦', 10), mk('♦', 9)],
        [mk('♠', 7)],
        [], [], [], [], [],
      ];
      deadEndNoticeDismissed = false;
      gameFinished = false;
      render();

      const reachability = analyzeBoardReachability();
      checkGameState();
      return reachability;
    });

    expect(result.status).toBe('alive');
    expect(result.goalType).toBe('reveal');
    expect(result.steps).toBe(2);

    // Must NOT open #modalLose
    await expect(page.locator('#modalLose')).not.toHaveClass(/active/);

    // Clicking Hint highlights the 2 empty reserve cells neutrally without picking a specific card
    await page.locator('#hintBtn').click();
    await expect(page.locator('.card.hint-legal')).toHaveCount(0);
    await expect(page.locator('.hand-slot.hint-target')).toHaveCount(2);
    await expect(page.locator('#toastBanner')).toHaveText('Only reserve-cell moves are available.');

    // After the player makes a bad move (parking 7♠ in a reserve cell, leaving only 1 cell for 2 blocking diamonds),
    // only tableau <-> free-cell loops remain and dead-end detection triggers immediately.
    await page.evaluate(() => {
      executePileToHand(1, 0);
      render();
      checkGameState();
    });
    await expect(page.locator('#modalLose')).toHaveClass(/active/);
    await expect(page.locator('#modalLoseTitle')).toHaveText('No Path Forward');
  });

  test('Double Russian Reserve detects proven dead ends with open reserve cells', async ({ page }) => {
    await page.goto('/double_russian_reserve');
    const result = await page.evaluate(() => {
      const ranks = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const mk = (suit, value, faceUp = true) => ({ suit, rank: ranks[value], value, faceUp });

      // 7 face-up cards blocking a face-down card with 6 empty reserve cells and no tableau/foundation targets -> dead end
      foundations = Array.from({ length: 8 }, () => []);
      hand = [null, null, null, null, null, null];
      tableau = Array.from({ length: 14 }, () => []);
      tableau[0] = [
        mk('♦', 2, false),
        mk('♦', 10), mk('♦', 9), mk('♦', 8), mk('♦', 7), mk('♦', 6), mk('♦', 5), mk('♦', 4),
      ];
      deadEndNoticeDismissed = false;
      gameFinished = false;
      render();

      const reachability = analyzeBoardReachability();
      checkGameState();
      return reachability;
    });

    expect(result.status).toBe('dead_end');
    await expect(page.locator('#modalLose')).toHaveClass(/active/);
    await expect(page.locator('#modalLoseTitle')).toHaveText('No Path Forward');
  });
});

test.describe('AI Solver (Web Worker)', () => {
  test('Find Winning Move, Step 1 Move, and Watch AI Finish complete a solvable board to Victory', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const r = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const mk = (suit, value, faceUp = true) => ({ suit, rank: r[value], value, faceUp });
      const mkRun = (suit, from, to) => {
        const out = [];
        for (let v = from; v <= to; v++) out.push(mk(suit, v, true));
        return out;
      };

      // Near-endgame board requiring 1 reserve-cell unblock (10♦ -> cell) to free J♠ -> foundation and finish all 52 cards
      foundations = [
        mkRun('♣', 1, 13),
        mkRun('♥', 1, 13),
        mkRun('♦', 1, 9),
        mkRun('♠', 1, 10),
      ];
      hand = [null, null, null];
      tableau = [
        [mk('♠', 13, false), mk('♠', 12, true), mk('♠', 11, true), mk('♦', 10, true)],
        [mk('♦', 13, false), mk('♦', 12, true), mk('♦', 11, true)],
        [], [], [], [], [],
      ];
      historyStack = [];
      moveCount = 0;
      gameFinished = false;
      runResultRecorded = false;
      render();
    });

    // Open Solver and run Find Winning Move
    await page.locator('#solverBtn').click();
    await expect(page.locator('#modalSolver')).toHaveClass(/active/);
    await page.locator('#solverFindMoveBtn').click();

    // Modal closes on solution, floating AI bar appears, and move is highlighted
    await expect(page.locator('#modalSolver')).not.toHaveClass(/active/);
    await expect(page.locator('#aiPlaybackBar')).toBeVisible();
    await expect(page.locator('.card.hint-legal')).toHaveCount(1);
    await expect(page.locator('.hint-target')).toHaveCount(1);

    // Step 1 Move executes legally
    await page.locator('#aiBarStepBtn').click();
    expect(await page.evaluate(() => moveCount)).toBe(1);

    // Watch AI Finish completes the game to Victory
    await page.locator('#aiBarWatchBtn').click();
    await expect(page.locator('#modalWin')).toHaveClass(/active/, { timeout: 10000 });
    await expect(page.locator('#aiPlaybackBar')).toBeHidden();
  });

  test('New Solvable Deal finds a verified winnable deal even on 0 Free Cells', async ({ page }) => {
    await page.goto('/');
    await page.locator('#dealVariantSelect').selectOption('cells0');
    const prevSeed = await page.evaluate(() => currentSeed);

    await page.locator('#solverBtn').click();
    await page.locator('#solverNewDealBtn').click();

    await expect(page.locator('#modalSolver')).not.toHaveClass(/active/, { timeout: 10000 });
    await expect(page.locator('#toastBanner')).toContainText('Loaded guaranteed solvable Deal #');
    const newSeed = await page.evaluate(() => currentSeed);
    expect(newSeed).toBeTruthy();
    expect(newSeed).not.toBe(prevSeed);

    // Confirm Find Winning Move solves the freshly dealt 0-cell board
    await page.locator('#solverBtn').click();
    await page.locator('#solverFindMoveBtn').click();
    await expect(page.locator('#aiPlaybackBar')).toBeVisible({ timeout: 10000 });
  });

  test('Double Russian Reserve requires confirmation before running solver and can cancel or proceed cleanly', async ({ page }) => {
    await page.goto('/double_russian_reserve');

    await page.locator('#solverBtn').click();
    await expect(page.locator('#modalSolver')).toHaveClass(/active/);
    await page.locator('#solverFindMoveBtn').click();

    // Confirmation warning must appear BEFORE launching the worker, hiding main action buttons
    await expect(page.locator('#solverDoubleConfirm')).toBeVisible();
    await expect(page.locator('#solverMainActions')).toBeHidden();
    await expect(page.locator('#solverDoubleConfirmText')).toContainText('104-card');
    await expect(page.locator('#solverProgress')).toBeHidden();

    // Cancel returns to main solver actions without searching
    await page.locator('#solverDoubleConfirm button', { hasText: 'Cancel' }).click();
    await expect(page.locator('#solverDoubleConfirm')).toBeHidden();
    await expect(page.locator('#solverMainActions')).toBeVisible();

    // New Solvable Deal also asks for confirmation, then loads a verified solvable Double deal on Continue
    await page.locator('#solverNewDealBtn').click();
    await expect(page.locator('#solverDoubleConfirm')).toBeVisible();
    await page.locator('#solverConfirmProceedBtn').click();

    await expect(page.locator('#modalSolver')).not.toHaveClass(/active/, { timeout: 12000 });
    await expect(page.locator('#toastBanner')).toContainText('Loaded guaranteed solvable Deal #');
  });

  test('clicking Step 1 Move directly auto-solves and executes 1 move without showing Board changed', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const r = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const mk = (suit, value, faceUp = true) => ({ suit, rank: r[value], value, faceUp });
      const mkRun = (suit, from, to) => {
        const out = [];
        for (let v = from; v <= to; v++) out.push(mk(suit, v, true));
        return out;
      };

      foundations = [
        mkRun('♣', 1, 13),
        mkRun('♥', 1, 13),
        mkRun('♦', 1, 9),
        mkRun('♠', 1, 10),
      ];
      hand = [null, null, null];
      tableau = [
        [mk('♠', 13, false), mk('♠', 12, true), mk('♠', 11, true), mk('♦', 10, true)],
        [mk('♦', 13, false), mk('♦', 12, true), mk('♦', 11, true)],
        [], [], [], [], [],
      ];
      historyStack = [];
      moveCount = 0;
      gameFinished = false;
      runResultRecorded = false;
      clearSolverSession();
      render();
    });

    // Click Step 1 Move directly without clicking Find Winning Move first
    await page.locator('#solverBtn').click();
    await page.locator('#solverStepBtn').click();

    await expect(page.locator('#modalSolver')).not.toHaveClass(/active/, { timeout: 10000 });
    expect(await page.evaluate(() => moveCount)).toBe(1);
    await expect(page.locator('#aiPlaybackBar')).toBeVisible();
    await expect(page.locator('#aiBarStopBtn')).toBeHidden();
    await expect(page.locator('#aiBarStepBtn')).toBeVisible();
  });

  test('scheduleFit preserves active highlights when dimensions do not change and toast clears AI playback bar', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const r = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const mk = (suit, value, faceUp = true) => ({ suit, rank: r[value], value, faceUp });
      const mkRun = (suit, from, to) => {
        const out = [];
        for (let v = from; v <= to; v++) out.push(mk(suit, v, true));
        return out;
      };

      foundations = [
        mkRun('♣', 1, 13),
        mkRun('♥', 1, 13),
        mkRun('♦', 1, 9),
        mkRun('♠', 1, 10),
      ];
      hand = [null, null, null];
      tableau = [
        [mk('♠', 13, false), mk('♠', 12, true), mk('♠', 11, true), mk('♦', 10, true)],
        [mk('♦', 13, false), mk('♦', 12, true), mk('♦', 11, true)],
        [], [], [], [], [],
      ];
      historyStack = [];
      moveCount = 0;
      gameFinished = false;
      runResultRecorded = false;
      clearSolverSession();
      render();
    });

    await page.locator('#solverBtn').click();
    await page.locator('#solverFindMoveBtn').click();

    await expect(page.locator('#aiPlaybackBar')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#toastBanner')).toHaveClass(/visible/);
    await expect(page.locator('.card.hint-legal')).toHaveCount(1);
    await expect(page.locator('.hint-target')).toHaveCount(1);

    // Toast must be lifted above the AI playback bar without overlapping it
    const overlapCheck = await page.evaluate(() => {
      const toastRect = document.getElementById('toastBanner').getBoundingClientRect();
      const barRect = document.getElementById('aiPlaybackBar').getBoundingClientRect();
      return {
        hasBodyClass: document.body.classList.contains('ai-bar-visible'),
        toastBottom: toastRect.bottom,
        barTop: barRect.top,
      };
    });
    expect(overlapCheck.hasBodyClass).toBe(true);
    expect(overlapCheck.toastBottom).toBeLessThanOrEqual(overlapCheck.barTop + 1);

    // Triggering scheduleFit without changing card dimensions must NOT wipe active highlights
    await page.evaluate(async () => {
      scheduleFit();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await expect(page.locator('.card.hint-legal')).toHaveCount(1);
    await expect(page.locator('.hint-target')).toHaveCount(1);
  });

  test('Watch AI batches localStorage writes and Give Up stops playback cleanly', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const r = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const mk = (suit, value, faceUp = true) => ({ suit, rank: r[value], value, faceUp });
      const mkRun = (suit, from, to) => {
        const out = [];
        for (let v = from; v <= to; v++) out.push(mk(suit, v, true));
        return out;
      };

      foundations = [
        mkRun('♣', 1, 13),
        mkRun('♥', 1, 13),
        mkRun('♦', 1, 9),
        mkRun('♠', 1, 10),
      ];
      hand = [null, null, null];
      tableau = [
        [mk('♠', 13, false), mk('♠', 12, true), mk('♠', 11, true), mk('♦', 10, true)],
        [mk('♦', 13, false), mk('♦', 12, true), mk('♦', 11, true)],
        [], [], [], [], [],
      ];
      historyStack = [];
      moveCount = 0;
      gameFinished = false;
      runResultRecorded = false;
      clearSolverSession();
      render();
    });

    await page.locator('#solverBtn').click();
    await page.locator('#solverFindMoveBtn').click();
    await expect(page.locator('#aiPlaybackBar')).toBeVisible({ timeout: 10000 });

    // Count localStorage writes to GAME_STATE_KEY during Watch AI playback
    await page.evaluate(() => {
      window.__stateWrites = 0;
      const origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === GAME_STATE_KEY) window.__stateWrites++;
        return origSetItem.call(this, k, v);
      };
    });

    await page.locator('#aiBarWatchBtn').click();

    // Wait until at least 2 moves have been played by Watch AI
    await page.waitForFunction(() => moveCount >= 2 && isAiPlaying, null, { timeout: 5000 });
    const writesDuringPlayback = await page.evaluate(() => window.__stateWrites);
    expect(writesDuringPlayback).toBe(0);

    // Give Up must immediately halt Watch AI, flush state once, and hide the bar
    await page.locator('#giveUpBtn').click();
    await expect(page.locator('#modalLose')).toHaveClass(/active/);
    await expect(page.locator('#aiPlaybackBar')).toBeHidden();

    const afterGiveUp = await page.evaluate(() => ({
      isAiPlaying,
      moves: moveCount,
      writes: window.__stateWrites,
      hasBodyClass: document.body.classList.contains('ai-bar-visible'),
    }));
    expect(afterGiveUp.isAiPlaying).toBe(false);
    expect(afterGiveUp.hasBodyClass).toBe(false);
    expect(afterGiveUp.writes).toBeGreaterThanOrEqual(1);

    // Confirm no stray AI ticks fire after Give Up
    await page.waitForTimeout(350);
    expect(await page.evaluate(() => moveCount)).toBe(afterGiveUp.moves);
  });
});


