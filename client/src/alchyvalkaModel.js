// =========================================================
// DATOVÝ MODEL A HERNÍ ENTITIES PRO PROJEKT ALCHYVÁLKA (FÁZE 1)
// =========================================================

export const CARD_TYPES = {
    INGREDIENT: 'INGREDIENT',
    POTION: 'POTION',
    PHILOSOPHER_STONE: 'PHILOSOPHER_STONE'
};

export const INGREDIENT_CATEGORIES = {
    PLANT: 'PLANT',
    ANIMAL: 'ANIMAL',
    LIQUID: 'LIQUID',
    MINERAL: 'MINERAL'
};

export const CATEGORY_META = {
    PLANT: { label: 'Rostlina', icon: '🌿', color: '#10b981' },
    ANIMAL: { label: 'Živočich', icon: '🦴', color: '#f59e0b' },
    LIQUID: { label: 'Tekutina', icon: '💧', color: '#38bdf8' },
    MINERAL: { label: 'Minerál', icon: '💎', color: '#a78bfa' }
};

export const MAX_TONGS_DURABILITY = 2;
export const DEFAULT_TONGS_DURABILITY = 1;

const INGREDIENT_CATALOG = [
    // PLANT
    { category: 'PLANT', name: 'Mandragora' },
    { category: 'PLANT', name: 'Měsíční bylina' },
    { category: 'PLANT', name: 'Krvavý kořen' },
    { category: 'PLANT', name: 'Kapradinový květ' },
    // ANIMAL
    { category: 'ANIMAL', name: 'Dračí šupina' },
    { category: 'ANIMAL', name: 'Soví pírko' },
    { category: 'ANIMAL', name: 'Pavoučí oko' },
    { category: 'ANIMAL', name: 'Roh jednorožce' },
    // LIQUID
    { category: 'LIQUID', name: 'Dračí slza' },
    { category: 'LIQUID', name: 'Ranní rosa' },
    { category: 'LIQUID', name: 'Fénixův nektar' },
    { category: 'LIQUID', name: 'Stříbrná rtuť' },
    // MINERAL
    { category: 'MINERAL', name: 'Krystal křemene' },
    { category: 'MINERAL', name: 'Obsidiánový střep' },
    { category: 'MINERAL', name: 'Měsíční kámen' },
    { category: 'MINERAL', name: 'Sírový prach' }
];

let cardUidCounter = 0;

function nextCardId(prefix = 'card') {
    cardUidCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${cardUidCounter}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Fisher-Yates zamíchání pole (nemutuje vstupní pole).
 */
export function shuffleCards(cards) {
    const arr = Array.isArray(cards) ? [...cards] : [];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

/**
 * Vytvoří jednu kartu suroviny nebo Kamene mudrců.
 */
export function createIngredientCard(template) {
    return {
        id: nextCardId('ing'),
        type: CARD_TYPES.INGREDIENT,
        category: template.category,
        name: template.name
    };
}

export function createPhilosopherStoneCard() {
    return {
        id: nextCardId('stone'),
        type: CARD_TYPES.PHILOSOPHER_STONE,
        name: 'Kámen mudrců'
    };
}

/**
 * Normalizuje položku karty z DB (podporuje i případná stará data).
 */
export function normalizeCard(rawCard, idx = 0) {
    if (rawCard && typeof rawCard === 'object' && rawCard.type) {
        return {
            id: rawCard.id || `card_norm_${idx}`,
            type: rawCard.type,
            ...(rawCard.category ? { category: rawCard.category } : {}),
            name: rawCard.name || (rawCard.type === CARD_TYPES.PHILOSOPHER_STONE ? 'Kámen mudrců' : 'Surovina')
        };
    }

    if (rawCard === 'killer') {
        return {
            id: `legacy_stone_${idx}`,
            type: CARD_TYPES.PHILOSOPHER_STONE,
            name: 'Kámen mudrců'
        };
    }

    const fallbackTemplate = INGREDIENT_CATALOG[idx % INGREDIENT_CATALOG.length];
    return {
        id: `legacy_ing_${idx}`,
        type: CARD_TYPES.INGREDIENT,
        category: fallbackTemplate.category,
        name: fallbackTemplate.name
    };
}

/**
 * Vygeneruje počáteční ruce (5 surovin pro každého hráče) a úvodní GameState pro novou hru.
 */
export function createInitialGameSetup(approvedPlayers, startingPlayerId) {
    const playerIds = (approvedPlayers || []).map((p) => String(p.player_id));
    const playerCount = Math.max(1, playerIds.length);

    // 1. Sestavíme dostatečnou zásobu surovin pro počáteční ruce (5 karet na hráče) + kotel
    const pool = [];
    const totalIngredientsNeeded = playerCount * 5 + 24;
    while (pool.length < totalIngredientsNeeded) {
        const batch = shuffleCards(INGREDIENT_CATALOG).map((tpl) => createIngredientCard(tpl));
        pool.push(...batch);
    }

    // 2. Rozdání 5 počátečních surovin každému schválenému hráči
    const handsByPlayer = {};
    const tongsByPlayer = {};
    let offset = 0;

    for (const pid of playerIds) {
        handsByPlayer[pid] = pool.slice(offset, offset + 5);
        offset += 5;
        tongsByPlayer[pid] = DEFAULT_TONGS_DURABILITY;
    }

    // 3. Zbylé suroviny + (počet hráčů - 1) karet PHILOSOPHER_STONE zamíchané do fronty kotle
    const remainingIngredients = pool.slice(offset, offset + 24);
    const stoneCount = Math.max(1, playerCount - 1);
    const stones = Array.from({ length: stoneCount }, () => createPhilosopherStoneCard());
    const cauldronQueue = shuffleCards([...remainingIngredients, ...stones]);

    const currentPlayerId = String(startingPlayerId || playerIds[0] || '');

    const gameState = {
        cauldronQueue,
        discardPile: [],
        currentPlayerId,
        direction: 1,
        drawsRemaining: 1,
        tongsByPlayer
    };

    return {
        handsByPlayer,
        gameState
    };
}

/**
 * Převede uloženou hodnotu z rooms.deck na strukturovaný GameState.
 */
export function normalizeGameState(rawDeck, currentTurnPlayerId, players = []) {
    const defaultTongs = {};
    for (const p of players) {
        defaultTongs[String(p.player_id)] = DEFAULT_TONGS_DURABILITY;
    }

    if (rawDeck && !Array.isArray(rawDeck) && typeof rawDeck === 'object') {
        const queue = Array.isArray(rawDeck.cauldronQueue)
            ? rawDeck.cauldronQueue.map((c, idx) => normalizeCard(c, idx))
            : [];
        const discard = Array.isArray(rawDeck.discardPile)
            ? rawDeck.discardPile.map((c, idx) => normalizeCard(c, idx))
            : [];

        const rawTongs = rawDeck.tongsByPlayer && typeof rawDeck.tongsByPlayer === 'object'
            ? rawDeck.tongsByPlayer
            : {};

        const mergedTongs = { ...defaultTongs };
        for (const [pid, val] of Object.entries(rawTongs)) {
            const num = Number(val);
            mergedTongs[String(pid)] = Number.isFinite(num)
                ? Math.max(0, Math.min(MAX_TONGS_DURABILITY, num))
                : DEFAULT_TONGS_DURABILITY;
        }

        return {
            cauldronQueue: queue,
            discardPile: discard,
            currentPlayerId: String(
                currentTurnPlayerId !== null && currentTurnPlayerId !== undefined
                    ? currentTurnPlayerId
                    : (rawDeck.currentPlayerId || '')
            ),
            direction: rawDeck.direction === -1 ? -1 : 1,
            drawsRemaining: Number(rawDeck.drawsRemaining) > 0 ? Number(rawDeck.drawsRemaining) : 1,
            tongsByPlayer: mergedTongs
        };
    }

    // Zpětná kompatibilita pro případ pole z předchozí verze
    const queue = Array.isArray(rawDeck)
        ? rawDeck.map((c, idx) => normalizeCard(c, idx))
        : [];

    return {
        cauldronQueue: queue,
        discardPile: [],
        currentPlayerId: String(currentTurnPlayerId || ''),
        direction: 1,
        drawsRemaining: 1,
        tongsByPlayer: defaultTongs
    };
}

/**
 * Převede DB záznam z room_players + GameState na entitu Player.
 */
export function mapRoomPlayerToPlayer(dbPlayer, gameState) {
    const pid = String(dbPlayer.player_id);
    const rawHand = Array.isArray(dbPlayer.hand) ? dbPlayer.hand : [];
    const hand = rawHand.map((c, idx) => normalizeCard(c, idx));
    const tongsVal = gameState?.tongsByPlayer?.[pid];
    const tongsDurability = tongsVal !== undefined
        ? Math.max(0, Math.min(MAX_TONGS_DURABILITY, Number(tongsVal)))
        : DEFAULT_TONGS_DURABILITY;

    return {
        id: pid,
        dbRowId: dbPlayer.id,
        name: dbPlayer.uzivatele?.prezdivka || 'Alchymista',
        avatarUrl: dbPlayer.uzivatele?.avatar_url,
        isHost: Boolean(dbPlayer.is_host),
        status: dbPlayer.status || 'approved',
        hand,
        tongsDurability,
        isAlive: !Boolean(dbPlayer.is_dead)
    };
}

/**
 * Najde dalšího živého hráče v pořadí podle směru hry (1 nebo -1).
 */
export function getNextAlivePlayerId(playerList, currentId, direction = 1) {
    const approved = (playerList || []).filter((p) => p.status === 'approved' || !p.status);
    if (approved.length === 0) return String(currentId);

    const step = direction === -1 ? -1 : 1;
    const currentIndex = approved.findIndex((p) => String(p.player_id ?? p.id) === String(currentId));
    const startIdx = currentIndex >= 0 ? currentIndex : 0;

    for (let offset = 1; offset <= approved.length; offset++) {
        const idx = (startIdx + offset * step + approved.length * 10) % approved.length;
        const candidate = approved[idx];
        const isCandidateAlive = candidate.isAlive !== undefined ? candidate.isAlive : !Boolean(candidate.is_dead);
        if (isCandidateAlive) {
            return String(candidate.player_id ?? candidate.id);
        }
    }

    return String(currentId);
}
