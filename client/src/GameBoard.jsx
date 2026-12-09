import { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from './supabaseClient';
import Avatar from './Avatar';
import {
    CARD_TYPES,
    CATEGORY_META,
    MAX_TONGS_DURABILITY,
    normalizeGameState,
    mapRoomPlayerToPlayer,
    getNextAlivePlayerId,
    shuffleCards
} from './alchyvalkaModel';
import './GameBoard.css';

// Čistá SVG ikona Dřevěných kleští
function TongsIcon({ size = 14 }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M7 3l4.5 9.5L8 21" />
            <path d="M17 3l-4.5 9.5L16 21" />
            <circle cx="12" cy="12" r="2" />
        </svg>
    );
}

// Minimalistická SVG grafika Společného magického kotle (bez rámečku a pozadí)
function CauldronGraphic({ isActive }) {
    return (
        <svg
            className="cauldron-svg"
            viewBox="0 0 80 76"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
        >
            {/* Bubliny stoupající z kotle */}
            <circle cx="33" cy="12" r="3" fill={isActive ? '#34d399' : '#4b5563'} opacity={isActive ? '0.9' : '0.45'} />
            <circle cx="46" cy="8" r="2.2" fill={isActive ? '#10b981' : '#4b5563'} opacity={isActive ? '0.8' : '0.4'} />
            <circle cx="41" cy="16" r="2" fill={isActive ? '#6ee7b7' : '#6b7280'} opacity={isActive ? '0.85' : '0.4'} />

            {/* Hladina lektvaru */}
            <ellipse
                cx="40"
                cy="27"
                rx="22"
                ry="6"
                fill={isActive ? '#10b981' : '#1f2937'}
                fillOpacity={isActive ? '0.35' : '0.6'}
            />

            {/* Tělo kotle */}
            <path
                d="M16 28C16 24 26 22 40 22C54 22 64 24 64 28C66 36 66 49 60 57C55 64 48 67 40 67C32 67 25 64 20 57C14 49 14 36 16 28Z"
                fill="#161925"
                stroke={isActive ? '#10b981' : '#3b4259'}
                strokeWidth="2.5"
            />

            {/* Okraj kotle */}
            <ellipse
                cx="40"
                cy="27"
                rx="24"
                ry="5.5"
                fill="#1c2030"
                stroke={isActive ? '#34d399' : '#4b526d'}
                strokeWidth="2.2"
            />
            <ellipse
                cx="40"
                cy="27"
                rx="18"
                ry="3"
                fill={isActive ? '#10b981' : '#252a3d'}
                fillOpacity={isActive ? '0.75' : '0.8'}
            />

            {/* Boční úchyty */}
            <path d="M15 35C10 35 9 43 15 44" stroke={isActive ? '#10b981' : '#3b4259'} strokeWidth="2.2" strokeLinecap="round" />
            <path d="M65 35C70 35 71 43 65 44" stroke={isActive ? '#10b981' : '#3b4259'} strokeWidth="2.2" strokeLinecap="round" />

            {/* Nožičky kotle */}
            <path d="M25 63L22 71" stroke={isActive ? '#10b981' : '#3b4259'} strokeWidth="2.8" strokeLinecap="round" />
            <path d="M55 63L58 71" stroke={isActive ? '#10b981' : '#3b4259'} strokeWidth="2.8" strokeLinecap="round" />
        </svg>
    );
}

export default function GameBoard({
    roomCode,
    roomName,
    user,
    isHost,
    players: initialPlayers = [],
    onLeaveRoom,
    onResetToLobby,
    showToast
}) {
    // Surové DB záznamy hráčů z tabulky room_players
    const [rawPlayers, setRawPlayers] = useState(initialPlayers);

    // Strukturovaný stav hry (cauldronQueue, discardPile, currentPlayerId, direction, drawsRemaining, tongsByPlayer)
    const [gameState, setGameState] = useState(() =>
        normalizeGameState(null, null, initialPlayers)
    );

    // Kdo je zrovna na tahu (ID hráče z rooms.current_turn_player_id)
    const [currentTurnPlayerId, setCurrentTurnPlayerId] = useState(null);

    // Stav hry: 'waiting' | 'playing' | 'finished' (z rooms.game_status)
    const [gameStatus, setGameStatus] = useState('playing');

    // Příznak probíhajícího lízání z kotle (zabraňuje vícenásobnému kliknutí)
    const [isDrawing, setIsDrawing] = useState(false);

    // Právě vytažená karta z kotle pro vizuální náhled: null | { card, outcome, isVisible }
    const [drawnReveal, setDrawnReveal] = useState(null);

    // Index nově přidané karty v ruce pro animaci dosednutí (@keyframes cardSettle)
    const [settlingCardIndex, setSettlingCardIndex] = useState(null);

    // Příznak úvodní animace rozdání 5 karet
    const [isDealingAnimation, setIsDealingAnimation] = useState(true);

    // Sledování odpojených hráčů a jejich zbývajícího času { [playerId]: seconds }
    const [disconnectedPlayers, setDisconnectedPlayers] = useState({});

    // Reference pro časovače odpojení
    const disconnectTimers = useRef({});
    const disconnectIntervals = useRef({});

    // Reference na Realtime kanál
    const channelRef = useRef(null);

    // Příznak, zda hra někdy měla alespoň 2 hráče (pro Last Player Standing)
    const hasHadMultiplePlayersRef = useRef(
        initialPlayers.filter((p) => p.status === 'approved').length >= 2
    );

    // Zabraňuje opakovanému zrušení hry
    const isCancellingRef = useRef(false);

    // Sledování předchozího stavu tahu pro notifikaci "Jsi na tahu"
    const prevTurnPlayerIdRef = useRef(null);

    const notify = useCallback((msg, type = 'info') => {
        if (showToast) {
            showToast(msg, type);
        } else {
            console.log(`[Toast ${type}]:`, msg);
        }
    }, [showToast]);

    // Stabilní reference pro callbacky a hodnoty uvnitř Realtime listenerů
    const userRef = useRef(user);
    useEffect(() => {
        userRef.current = user;
    }, [user]);

    const isHostRef = useRef(isHost);
    useEffect(() => {
        isHostRef.current = isHost;
    }, [isHost]);

    const roomCodeRef = useRef(roomCode);
    useEffect(() => {
        roomCodeRef.current = roomCode;
    }, [roomCode]);

    const onLeaveRoomRef = useRef(onLeaveRoom);
    useEffect(() => {
        onLeaveRoomRef.current = onLeaveRoom;
    }, [onLeaveRoom]);

    const onResetToLobbyRef = useRef(onResetToLobby);
    useEffect(() => {
        onResetToLobbyRef.current = onResetToLobby;
    }, [onResetToLobby]);

    const notifyRef = useRef(notify);
    useEffect(() => {
        notifyRef.current = notify;
    }, [notify]);

    const playersRef = useRef(rawPlayers);
    useEffect(() => {
        playersRef.current = rawPlayers;
    }, [rawPlayers]);

    const currentTurnPlayerIdRef = useRef(null);
    useEffect(() => {
        currentTurnPlayerIdRef.current = currentTurnPlayerId;
    }, [currentTurnPlayerId]);

    // Zobrazení náhledu karty vytažené z kotle (lokálně i pro soupeře)
    const showDrawnReveal = useCallback((card, outcome = 'drawn') => {
        const duration = card?.type === CARD_TYPES.PHILOSOPHER_STONE ? 1500 : 750;
        setDrawnReveal({ card, outcome, isVisible: true });
        setTimeout(() => {
            setDrawnReveal((prev) => (prev ? { ...prev, isVisible: false } : null));
            setTimeout(() => {
                setDrawnReveal(null);
            }, 220);
        }, duration);
    }, []);

    const showDrawnRevealRef = useRef(showDrawnReveal);
    useEffect(() => {
        showDrawnRevealRef.current = showDrawnReveal;
    }, [showDrawnReveal]);

    // Úvodní animace rozdání 5 karet při startu hry
    useEffect(() => {
        if (gameStatus === 'playing') {
            setIsDealingAnimation(true);
            const timer = setTimeout(() => {
                setIsDealingAnimation(false);
            }, 2200);
            return () => clearTimeout(timer);
        }
    }, [gameStatus]);

    // =========================================================
    // 1. SUPABASE REALTIME: PRESENCE, BROADCAST & POSTGRES CHANGES
    // =========================================================
    useEffect(() => {
        if (!roomCode || !user?.id) return;

        let isCancelled = false;

        // Načtení dat místnosti (cauldronQueue / GameState, stav hry, kdo je na tahu)
        const fetchRoomData = async () => {
            try {
                const activeRoom = roomCodeRef.current || roomCode;
                const { data, error } = await supabase
                    .from('rooms')
                    .select('*')
                    .eq('room_code', activeRoom)
                    .maybeSingle();

                if (!isCancelled && !error && data) {
                    const turnId =
                        data.current_turn_player_id !== undefined && data.current_turn_player_id !== null
                            ? Number(data.current_turn_player_id)
                            : null;
                    if (turnId !== null) {
                        setCurrentTurnPlayerId(turnId);
                        prevTurnPlayerIdRef.current = turnId;
                    }
                    setGameState(normalizeGameState(data.deck, turnId, playersRef.current));
                    if (data.game_status) {
                        setGameStatus(data.game_status);
                    }
                }
            } catch (err) {
                console.error('Chyba při načítání stavu místnosti:', err);
            }
        };

        // Načtení aktuálních hráčů z tabulky room_players
        const fetchPlayers = async () => {
            try {
                const activeRoom = roomCodeRef.current || roomCode;
                let { data, error } = await supabase
                    .from('room_players')
                    .select('*, uzivatele(prezdivka)')
                    .eq('room_code', activeRoom)
                    .order('joined_at', { ascending: true });

                if (error) {
                    console.warn('GameBoard fetchPlayers join selhal, zkouším čistý select:', error);
                    const fallback = await supabase
                        .from('room_players')
                        .select('*')
                        .eq('room_code', activeRoom)
                        .order('joined_at', { ascending: true });
                    data = fallback.data;
                    error = fallback.error;
                }

                if (!isCancelled && !error && data) {
                    playersRef.current = data;
                    setRawPlayers(data);

                    const me = data.find((p) => Number(p.player_id) === Number(userRef.current?.id));
                    if (me) {
                        isHostRef.current = Boolean(me.is_host);
                    }

                    const approved = data.filter((p) => p.status === 'approved');
                    if (approved.length >= 2) {
                        hasHadMultiplePlayersRef.current = true;
                    }

                    // Last Player Standing: zrušení místnosti, pokud zbyl jen host sám
                    if (hasHadMultiplePlayersRef.current && approved.length <= 1 && !isCancellingRef.current) {
                        const remainingPlayer = approved[0];
                        const isMe = remainingPlayer ? Number(remainingPlayer.player_id) === Number(userRef.current?.id) : false;
                        const isRemainingHost = isHostRef.current || Boolean(remainingPlayer?.is_host);

                        if (isMe && isRemainingHost) {
                            isCancellingRef.current = true;
                            notifyRef.current?.('Hra byla zrušena, všichni ostatní alchymisté odešli.', 'error');

                            try {
                                await supabase.from('rooms').delete().eq('room_code', roomCode);
                            } catch (err) {
                                console.error('Chyba při mazání prázdné laboratoře:', err);
                            }

                            if (onLeaveRoomRef.current) {
                                onLeaveRoomRef.current(true);
                            }
                        }
                    }
                }
            } catch (err) {
                console.error('Chyba při načítání hráčů:', err);
            }
        };

        fetchRoomData();
        fetchPlayers();

        // Jednotný realtime kanál pro místnost s podporou Presence i Broadcastu
        const channel = supabase.channel(`game_room_${roomCode}`, {
            config: {
                presence: {
                    key: String(user.id)
                },
                broadcast: {
                    self: false
                }
            }
        });
        channelRef.current = channel;

        channel
            // A) Broadcast: Vytažení karty z magického kotle v reálném čase pro soupeře
            .on('broadcast', { event: 'cauldron_draw' }, ({ payload }) => {
                if (payload?.card) {
                    showDrawnRevealRef.current?.(payload.card, payload.outcome);
                }
            })

            // B) Presence: odpojení hráče
            .on('presence', { event: 'leave' }, ({ key, leftPresences }) => {
                const currentUserId = userRef.current?.id;
                if (Number(key) === Number(currentUserId)) return;

                const foundPlayer = playersRef.current.find((p) => String(p.player_id) === String(key));
                if (!foundPlayer) return;

                const targetName = leftPresences?.[0]?.prezdivka || foundPlayer?.uzivatele?.prezdivka || 'Alchymista';

                notifyRef.current?.(`Hráč ${targetName} se odpojil. Čekáme 60 sekund...`, 'error');

                setDisconnectedPlayers((prev) => ({ ...prev, [key]: 60 }));

                if (disconnectTimers.current[key]) {
                    clearTimeout(disconnectTimers.current[key]);
                }
                if (disconnectIntervals.current[key]) {
                    clearInterval(disconnectIntervals.current[key]);
                }

                disconnectIntervals.current[key] = setInterval(() => {
                    setDisconnectedPlayers((prev) => {
                        const currentVal = prev[key];
                        if (currentVal === undefined) return prev;
                        if (currentVal <= 1) {
                            clearInterval(disconnectIntervals.current[key]);
                            delete disconnectIntervals.current[key];
                            const copy = { ...prev };
                            delete copy[key];
                            return copy;
                        }
                        return { ...prev, [key]: currentVal - 1 };
                    });
                }, 1000);

                disconnectTimers.current[key] = setTimeout(async () => {
                    delete disconnectTimers.current[key];
                    if (disconnectIntervals.current[key]) {
                        clearInterval(disconnectIntervals.current[key]);
                        delete disconnectIntervals.current[key];
                    }

                    setDisconnectedPlayers((prev) => {
                        const copy = { ...prev };
                        delete copy[key];
                        return copy;
                    });

                    if (isHostRef.current) {
                        try {
                            const playerId = Number(key);
                            const currentRoom = roomCodeRef.current || roomCode;
                            await supabase
                                .from('room_players')
                                .delete()
                                .eq('player_id', playerId)
                                .eq('room_code', currentRoom);
                        } catch (err) {
                            console.error('Chyba při odstraňování odpojeného hráče:', err);
                        }
                    }
                }, 60000);
            })

            // C) Presence: návrat hráče
            .on('presence', { event: 'join' }, ({ key }) => {
                const currentUserId = userRef.current?.id;
                if (Number(key) === Number(currentUserId)) return;

                if (disconnectTimers.current[key]) {
                    clearTimeout(disconnectTimers.current[key]);
                    delete disconnectTimers.current[key];

                    if (disconnectIntervals.current[key]) {
                        clearInterval(disconnectIntervals.current[key]);
                        delete disconnectIntervals.current[key];
                    }

                    setDisconnectedPlayers((prev) => {
                        const copy = { ...prev };
                        delete copy[key];
                        return copy;
                    });

                    const target = playersRef.current.find((p) => String(p.player_id) === String(key));
                    const targetName = target?.uzivatele?.prezdivka || 'Alchymista';
                    notifyRef.current?.(`Hráč ${targetName} se vrátil zpět do hry.`, 'success');
                }
            })

            // D) Realtime Postgres Changes: změny hráčů
            .on(
                'postgres_changes',
                {
                    event: 'DELETE',
                    schema: 'public',
                    table: 'room_players',
                    filter: `room_code=eq.${roomCode}`
                },
                (payload) => {
                    const deletedId = payload.old?.player_id;
                    const playerIdKey = deletedId ? String(deletedId) : null;

                    if (playerIdKey) {
                        if (disconnectTimers.current[playerIdKey]) {
                            clearTimeout(disconnectTimers.current[playerIdKey]);
                            delete disconnectTimers.current[playerIdKey];
                        }
                        if (disconnectIntervals.current[playerIdKey]) {
                            clearInterval(disconnectIntervals.current[playerIdKey]);
                            delete disconnectIntervals.current[playerIdKey];
                        }
                        setDisconnectedPlayers((prev) => {
                            const copy = { ...prev };
                            delete copy[playerIdKey];
                            return copy;
                        });
                    }

                    playersRef.current = playersRef.current.filter((p) => {
                        if (payload.old?.id && p.id === payload.old.id) return false;
                        if (playerIdKey && String(p.player_id) === playerIdKey) return false;
                        return true;
                    });
                    setRawPlayers([...playersRef.current]);
                    fetchPlayers();
                }
            )
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'room_players',
                    filter: `room_code=eq.${roomCode}`
                },
                () => {
                    fetchPlayers();
                }
            )
            .on(
                'postgres_changes',
                {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'room_players',
                    filter: `room_code=eq.${roomCode}`
                },
                () => {
                    fetchPlayers();
                }
            )

            // E) Realtime Postgres Changes: změny v tabulce rooms (deck/GameState, current_turn_player_id, game_status)
            .on(
                'postgres_changes',
                {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'rooms',
                    filter: `room_code=eq.${roomCode}`
                },
                (payload) => {
                    if (payload.new) {
                        const nextTurnId =
                            payload.new.current_turn_player_id !== undefined && payload.new.current_turn_player_id !== null
                                ? Number(payload.new.current_turn_player_id)
                                : currentTurnPlayerIdRef.current;

                        if (payload.new.current_turn_player_id !== undefined && payload.new.current_turn_player_id !== null) {
                            setCurrentTurnPlayerId(nextTurnId);

                            const myId = Number(userRef.current?.id);
                            if (nextTurnId === myId && prevTurnPlayerIdRef.current !== myId) {
                                notifyRef.current?.('Jsi na tahu!', 'info');
                            }
                            prevTurnPlayerIdRef.current = nextTurnId;
                        }

                        if (payload.new.deck !== undefined) {
                            setGameState(normalizeGameState(payload.new.deck, nextTurnId, playersRef.current));
                        }

                        if (payload.new.game_status) {
                            setGameStatus(payload.new.game_status);
                        }
                    }
                }
            )
            .on(
                'postgres_changes',
                {
                    event: 'DELETE',
                    schema: 'public',
                    table: 'rooms',
                    filter: `room_code=eq.${roomCode}`
                },
                () => {
                    if (!isCancellingRef.current) {
                        isCancellingRef.current = true;
                        notifyRef.current?.('Hra byla zrušena, místnost byla smazána.', 'error');
                        if (onLeaveRoomRef.current) {
                            onLeaveRoomRef.current(true);
                        }
                    }
                }
            )

            // Přihlášení do přítomnosti (Presence)
            .subscribe(async (status) => {
                if (status === 'SUBSCRIBED') {
                    await channel.track({
                        player_id: Number(userRef.current?.id || user?.id),
                        prezdivka: userRef.current?.prezdivka || 'Alchymista',
                        online_at: new Date().toISOString()
                    });
                }
            });

        return () => {
            isCancelled = true;
            Object.values(disconnectTimers.current).forEach(clearTimeout);
            Object.values(disconnectIntervals.current).forEach(clearInterval);
            disconnectTimers.current = {};
            disconnectIntervals.current = {};
            supabase.removeChannel(channel);
        };
    }, [roomCode, user?.id]);

    // =========================================================
    // ODVOZENÉ ENTITY (Player[], GameState) A ROZMÍSTĚNÍ U STOLU
    // =========================================================
    const approvedRawPlayers = rawPlayers.filter((p) => p.status === 'approved' || !p.status);
    const mappedPlayers = approvedRawPlayers.map((p) => mapRoomPlayerToPlayer(p, gameState));

    const myIdStr = String(user.id);
    const myPlayer = mappedPlayers.find((p) => p.id === myIdStr)
        || mapRoomPlayerToPlayer({ player_id: user.id, uzivatele: { prezdivka: user.prezdivka }, is_host: isHost, hand: [] }, gameState);

    const myHand = myPlayer.hand;
    const isMeAlive = myPlayer.isAlive;
    const myTongsDurability = myPlayer.tongsDurability;
    const isMyTurn = currentTurnPlayerId !== null && String(currentTurnPlayerId) === myIdStr;
    const alivePlayers = mappedPlayers.filter((p) => p.isAlive);

    // Přeskládání hráčů relativně vůči lokálnímu hráči (lokální hráč je vždy dole)
    const myIndex = mappedPlayers.findIndex((p) => p.id === myIdStr);
    const opponents = myIndex >= 0
        ? [...mappedPlayers.slice(myIndex + 1), ...mappedPlayers.slice(0, myIndex)]
        : mappedPlayers.filter((p) => p.id !== myIdStr);

    // Rozmístění soupeřů kolem stolu (2 hráči: nahoře | 3 hráči: vlevo, vpravo | 4 hráči: vlevo, nahoře, vpravo)
    let leftOpponent = null;
    let topOpponents = [];
    let rightOpponent = null;

    if (opponents.length === 1) {
        topOpponents = [opponents[0]];
    } else if (opponents.length === 2) {
        leftOpponent = opponents[0];
        rightOpponent = opponents[1];
    } else if (opponents.length >= 3) {
        leftOpponent = opponents[0];
        topOpponents = opponents.slice(1, opponents.length - 1);
        rightOpponent = opponents[opponents.length - 1];
    }

    // Určení vítěze (jediný přeživší hráč)
    const winnerPlayer = alivePlayers.length === 1 ? alivePlayers[0] : (alivePlayers[0] || null);
    const winnerName = winnerPlayer?.name || 'Přeživší alchymista';

    // =========================================================
    // FÁZE 1: ZÁKLADNÍ HERNÍ SMYČKA (DOBÍRÁNÍ Z MAGICKÉHO KOTLE)
    // =========================================================
    const handleDrawFromCauldron = async () => {
        if (!isMyTurn || !isMeAlive || gameStatus !== 'playing' || isDrawing || drawnReveal) {
            return;
        }

        setIsDrawing(true);

        try {
            // 1. Načteme nejnovější stav místnosti z DB
            const { data: roomData, error: fetchErr } = await supabase
                .from('rooms')
                .select('*')
                .eq('room_code', roomCode)
                .single();

            if (fetchErr || !roomData) {
                notify('Chyba při komunikaci s Magickým kotlem: ' + (fetchErr?.message || 'Nenalezena místnost'), 'error');
                setIsDrawing(false);
                return;
            }

            // Načteme i aktuální seznam hráčů pro přesné určení dalšího tahu
            let { data: latestRawPlayers, error: playersErr } = await supabase
                .from('room_players')
                .select('*, uzivatele(prezdivka)')
                .eq('room_code', roomCode)
                .order('joined_at', { ascending: true });

            if (playersErr) {
                const fallback = await supabase
                    .from('room_players')
                    .select('*')
                    .eq('room_code', roomCode)
                    .order('joined_at', { ascending: true });
                latestRawPlayers = fallback.data;
            }

            const currentRawPlayers = latestRawPlayers || rawPlayers;
            const latestGameState = normalizeGameState(roomData.deck, roomData.current_turn_player_id, currentRawPlayers);

            const currentQueue = [...latestGameState.cauldronQueue];
            if (currentQueue.length === 0) {
                notify('Společný magický kotel je prázdný!', 'info');
                setIsDrawing(false);
                return;
            }

            // 2. Odebereme první kartu z cauldronQueue
            const drawnCard = currentQueue.shift();

            const updatedTongsByPlayer = { ...latestGameState.tongsByPlayer };
            const myLatestRaw = currentRawPlayers.find((p) => String(p.player_id) === myIdStr);
            const currentHand = Array.isArray(myLatestRaw?.hand)
                ? mapRoomPlayerToPlayer(myLatestRaw, latestGameState).hand
                : myHand;

            let updatedHand = [...currentHand];
            let nextIsAlive = true;
            let nextQueue = [...currentQueue];
            let outcome = 'drawn';

            if (drawnCard.type === CARD_TYPES.PHILOSOPHER_STONE) {
                const currentTongs = updatedTongsByPlayer[myIdStr] ?? 1;

                if (currentTongs > 0) {
                    // Hráč má kleště -> odečte se 1 durability a Kámen mudrců se zamíchá zpět do fronty kotle
                    updatedTongsByPlayer[myIdStr] = currentTongs - 1;
                    nextQueue = shuffleCards([...currentQueue, drawnCard]);
                    outcome = 'saved_by_tongs';
                    notify(`Dřevěné kleště tě zachránily (${currentTongs - 1}/${MAX_TONGS_DURABILITY})! Kámen mudrců se vrátil do kotle.`, 'info');
                } else {
                    // Hráč nemá kleště (0) -> vyřazení ze hry a Kámen mudrců se odstraní ze hry
                    nextIsAlive = false;
                    outcome = 'eliminated';
                    notify('Vytáhl jsi Kámen mudrců bez kleští! Jsi vyřazen ze hry.', 'error');
                }
            } else {
                // INGREDIENT nebo POTION -> přidá se hráči do hand
                updatedHand = [...currentHand, drawnCard];
                outcome = 'added_to_hand';
            }

            // Vysíláme událost soupeřům a zobrazíme náhled vytažené karty
            if (channelRef.current) {
                channelRef.current.send({
                    type: 'broadcast',
                    event: 'cauldron_draw',
                    payload: {
                        card: drawnCard,
                        outcome,
                        playerId: Number(user.id)
                    }
                });
            }
            showDrawnReveal(drawnCard, outcome);

            // Krátká pauza pro čitelnost vytažené karty před uložením/dosednutím
            await new Promise((resolve) =>
                setTimeout(resolve, drawnCard.type === CARD_TYPES.PHILOSOPHER_STONE ? 1100 : 450)
            );

            // Pokud karta přešla do ruky, spustíme animaci dosednutí
            if (outcome === 'added_to_hand') {
                setSettlingCardIndex(currentHand.length);
                setTimeout(() => {
                    setSettlingCardIndex(null);
                }, 400);
            }

            // 3. Aktualizujeme stav hráče (hand / is_dead) v tabulce room_players
            const playerUpdatePayload = nextIsAlive
                ? { hand: updatedHand }
                : { is_dead: true };

            const { error: playerUpdateErr } = await supabase
                .from('room_players')
                .update(playerUpdatePayload)
                .eq('room_code', roomCode)
                .eq('player_id', Number(user.id));

            if (playerUpdateErr) {
                console.error('Chyba při aktualizaci hráče v room_players:', playerUpdateErr);
            }

            // Připravíme aktualizovaný seznam hráčů pro vyhodnocení konce hry / dalšího tahu
            const updatedRawPlayers = currentRawPlayers.map((p) =>
                String(p.player_id) === myIdStr
                    ? { ...p, hand: updatedHand, is_dead: !nextIsAlive }
                    : p
            );
            const updatedMappedPlayers = updatedRawPlayers
                .filter((p) => p.status === 'approved' || !p.status)
                .map((p) => mapRoomPlayerToPlayer(p, { ...latestGameState, tongsByPlayer: updatedTongsByPlayer }));

            const remainingAlive = updatedMappedPlayers.filter((p) => p.isAlive);
            const isGameFinished = !nextIsAlive && remainingAlive.length <= 1;

            // 4. Snížení drawsRemaining; při 0 (nebo vyřazení hráče) posun tahu podle direction a reset na 1
            let nextDrawsRemaining = nextIsAlive ? Math.max(0, latestGameState.drawsRemaining - 1) : 0;
            let nextPlayerIdStr = myIdStr;

            if (!isGameFinished && nextDrawsRemaining === 0) {
                nextPlayerIdStr = getNextAlivePlayerId(
                    updatedMappedPlayers,
                    myIdStr,
                    latestGameState.direction
                );
                nextDrawsRemaining = 1;
            }

            const nextGameState = {
                cauldronQueue: nextQueue,
                discardPile: latestGameState.discardPile,
                currentPlayerId: nextPlayerIdStr,
                direction: latestGameState.direction,
                drawsRemaining: nextDrawsRemaining,
                tongsByPlayer: updatedTongsByPlayer
            };

            const nextTurnNumber = Number(nextPlayerIdStr);

            const roomUpdatePayload = {
                deck: nextGameState,
                current_turn_player_id: nextTurnNumber,
                ...(isGameFinished ? { game_status: 'finished', status: 'finished' } : {})
            };

            const { error: roomUpdateErr } = await supabase
                .from('rooms')
                .update(roomUpdatePayload)
                .eq('room_code', roomCode);

            if (roomUpdateErr) {
                console.error('Chyba při aktualizaci rooms:', roomUpdateErr);
            }

            // Lokální aktualizace React stavů
            playersRef.current = updatedRawPlayers;
            setRawPlayers(updatedRawPlayers);
            setGameState(nextGameState);
            setCurrentTurnPlayerId(nextTurnNumber);
            currentTurnPlayerIdRef.current = nextTurnNumber;

            if (isGameFinished) {
                setGameStatus('finished');
            }
        } catch (err) {
            console.error('Chyba při dobírání z Magického kotle:', err);
            notify('Chyba při dobírání z Magického kotle: ' + err.message, 'error');
        } finally {
            setIsDrawing(false);
        }
    };

    // =========================================================
    // NÁVRAT DO ČEKÁRNY / HRÁT ZNOVU (HOST ACTION PO SKONČENÍ HRY)
    // =========================================================
    const handleResetToLobby = async () => {
        if (!isHostRef.current) return;
        try {
            await supabase
                .from('room_players')
                .update({
                    is_dead: false,
                    hand: []
                })
                .eq('room_code', roomCode);

            const { error } = await supabase
                .from('rooms')
                .update({
                    deck: [],
                    game_status: 'waiting',
                    status: 'waiting'
                })
                .eq('room_code', roomCode);

            if (error) {
                console.error('Chyba při návratu do čekárny:', error);
                notify('Chyba: ' + error.message, 'error');
            } else {
                setGameStatus('waiting');
                setGameState(normalizeGameState([], null, rawPlayers));
                setDrawnReveal(null);
                if (onResetToLobbyRef.current) {
                    onResetToLobbyRef.current();
                }
            }
        } catch (err) {
            console.error('Chyba při návratu do čekárny:', err);
            notify('Chyba při návratu do čekárny.', 'error');
        }
    };

    // Vykreslení jedné karty v ruce majitele (lícem nahoru)
    const renderMyCard = (card, idx) => {
        const isSettling = settlingCardIndex === idx;
        const isPotion = card.type === CARD_TYPES.POTION;
        const isStone = card.type === CARD_TYPES.PHILOSOPHER_STONE;
        const catMeta = card.category ? CATEGORY_META[card.category] : null;
        const icon = isPotion ? '🧪' : (isStone ? '💎' : (catMeta?.icon || '🌿'));
        const subLabel = isPotion ? 'Lektvar' : (isStone ? 'Kámen' : (catMeta?.label || 'Surovina'));
        const catClass = card.category ? `cat-${card.category.toLowerCase()}` : (isPotion ? 'cat-potion' : 'cat-stone');

        return (
            <div
                key={card.id || idx}
                className={`my-hand-card ${catClass} ${isDealingAnimation ? 'deal-fly-in' : ''} ${isSettling ? 'card-settle' : ''}`}
                style={{
                    animationDelay: isDealingAnimation ? `${idx * 180}ms` : undefined,
                    zIndex: idx + 1
                }}
                title={`${card.name} (${subLabel})`}
            >
                <div className="hand-card-inner">
                    <span className="hand-card-icon">{icon}</span>
                    <span className="hand-card-name">{card.name}</span>
                    <span className="hand-card-cat">{subLabel}</span>
                </div>
            </div>
        );
    };

    // Vykreslení jednoho protihráče na příslušném okraji stolu (left | top | right)
    const renderOpponentSeat = (opp, position) => {
        if (!opp) return null;
        const isOppTurn = opp.id === String(currentTurnPlayerId);
        const isOppDead = !opp.isAlive;
        const isDisconnected = disconnectedPlayers[opp.id] !== undefined;
        const remainingSeconds = disconnectedPlayers[opp.id];
        const oppHand = Array.isArray(opp.hand) ? opp.hand : [];
        const oppHandCount = oppHand.length;
        const tongsClass = opp.tongsDurability === 0 ? 'is-empty' : (opp.tongsDurability >= MAX_TONGS_DURABILITY ? 'is-full' : 'is-mid');

        return (
            <div
                key={opp.id}
                className={`opponent-seat seat-${position}`}
                aria-label={`Soupeř ${opp.name}`}
            >
                {/* Vějíř / řada karet protihráče otočených rubem nahoru (lektvar má na rubu malou baňku) */}
                <div
                    className={`opponent-cards-fan is-${position} ${isOppDead ? 'is-dead' : ''}`}
                    style={{
                        '--card-count': oppHandCount,
                        '--card-steps': Math.max(1, oppHandCount - 1)
                    }}
                    title={`${opp.name}: ${oppHandCount} ${oppHandCount === 1 ? 'karta' : (oppHandCount >= 2 && oppHandCount <= 4 ? 'karty' : 'karet')} v ruce`}
                >
                    {oppHand.map((card, cardIdx) => {
                        const isPotion = card?.type === CARD_TYPES.POTION;
                        return (
                            <div
                                key={card?.id || cardIdx}
                                className={`opponent-mini-card is-${position} ${isPotion ? 'has-potion' : ''}`}
                                style={{ zIndex: cardIdx + 1 }}
                            >
                                <div className="opponent-mini-card-inner">
                                    <span className="opponent-mini-sigil">
                                        {isPotion ? '🧪' : '✨'}
                                    </span>
                                </div>
                            </div>
                        );
                    })}
                </div>

                {/* Kompaktní řádek soupeře bez obdélníkového boxu: Avatar + Jméno + Kleště */}
                <div
                    className={`opponent-info-row ${isOppTurn && !isOppDead ? 'is-turn' : ''} ${isOppDead ? 'is-dead' : ''} ${isDisconnected ? 'is-disconnected' : ''}`}
                >
                    <Avatar
                        avatarUrl={opp.avatarUrl}
                        name={opp.name}
                        size={24}
                        className="opponent-avatar"
                    />
                    <span className={`opponent-name ${isOppDead ? 'text-dead' : ''}`}>
                        {opp.isHost ? '👑 ' : ''}
                        {opp.name}
                    </span>
                    <span
                        className={`tongs-inline ${tongsClass}`}
                        title={`Dřevěné kleště: ${opp.tongsDurability}/${MAX_TONGS_DURABILITY}`}
                    >
                        <TongsIcon size={12} />
                        <span>{opp.tongsDurability}/{MAX_TONGS_DURABILITY}</span>
                    </span>
                    {isOppDead ? (
                        <span className="opponent-dead-icon" title="Vyřazen">💀</span>
                    ) : isDisconnected ? (
                        <span className="disconnect-countdown">
                            {remainingSeconds}s
                        </span>
                    ) : null}
                </div>
            </div>
        );
    };

    const queueCount = gameState.cauldronQueue.length;
    const discardCount = gameState.discardPile.length;
    const canDrawFromCauldron = isMyTurn && isMeAlive && gameStatus === 'playing' && !isDrawing && !drawnReveal && queueCount > 0;
    const myTongsClass = myTongsDurability === 0 ? 'is-empty' : (myTongsDurability >= MAX_TONGS_DURABILITY ? 'is-full' : 'is-mid');

    return (
        <div className="gameboard-container">
            {/* Plovoucí červené tlačítko pro opuštění hry v pravém horním rohu */}
            <button
                type="button"
                onClick={onLeaveRoom}
                className="btn-floating-leave"
                title="Opustit hru"
            >
                Opustit hru
            </button>

            {/* Hlavní rozvržení: Herní stůl v jednom 100dvh viewportu (UNO styl) */}
            <div className="gameboard-layout">
                <main className={`gameboard-table players-count-${Math.min(4, opponents.length + 1)}`}>
                    {/* 1. Horní zóna: Horní soupeř (u 2 nebo 4 hráčů) */}
                    <section className="table-zone-top" aria-label="Horní soupeř u stolu">
                        {opponents.length === 0 ? (
                            <div className="no-opponents-hint">
                                Žádní další alchymisté u stolu.
                            </div>
                        ) : (
                            topOpponents.map((opp) => renderOpponentSeat(opp, 'top'))
                        )}
                    </section>

                    {/* 2. Levá zóna: Levý soupeř (u 3 nebo 4 hráčů) */}
                    <section className="table-zone-left" aria-label="Levý soupeř u stolu">
                        {renderOpponentSeat(leftOpponent, 'left')}
                    </section>

                    {/* 3. Středová zóna: Čistý Magický kotel bez rámečku (+ náhled vytažené karty / odhazovací hromádka) */}
                    <section className="cauldron-center-zone" aria-label="Společný magický kotel">
                        <div className="cauldron-stage">
                            <button
                                type="button"
                                className={`magic-cauldron-btn ${canDrawFromCauldron ? 'is-clickable' : 'not-clickable'} ${isDrawing ? 'is-bubbling' : ''}`}
                                onClick={canDrawFromCauldron ? handleDrawFromCauldron : undefined}
                                disabled={!canDrawFromCauldron}
                                title={canDrawFromCauldron ? 'Klikni a dober si kartu z Magického kotle' : 'Společný magický kotel'}
                            >
                                <CauldronGraphic isActive={canDrawFromCauldron} />
                                <span className="cauldron-queue-text">Ve frontě: {queueCount}</span>
                            </button>

                            {discardCount > 0 && (
                                <div className="discard-pile-chip" title="Odhazovací hromádka">
                                    <span>Odhozeno: {discardCount}</span>
                                </div>
                            )}

                            {/* Plovoucí náhled karty vytažené z kotle */}
                            {drawnReveal && (
                                <div
                                    className={`cauldron-reveal-card ${drawnReveal.isVisible ? 'is-visible' : ''} ${
                                        drawnReveal.card?.type === CARD_TYPES.PHILOSOPHER_STONE
                                            ? (drawnReveal.outcome === 'eliminated' ? 'is-stone-fatal' : 'is-stone-saved')
                                            : 'is-safe-draw'
                                    }`}
                                >
                                    <span className="reveal-icon">
                                        {drawnReveal.card?.type === CARD_TYPES.PHILOSOPHER_STONE
                                            ? '💎'
                                            : drawnReveal.card?.type === CARD_TYPES.POTION
                                                ? '🧪'
                                                : (CATEGORY_META[drawnReveal.card?.category]?.icon || '🌿')}
                                    </span>
                                    <span className="reveal-name">{drawnReveal.card?.name}</span>
                                    <span className="reveal-outcome">
                                        {drawnReveal.outcome === 'saved_by_tongs'
                                            ? '🛡️ Zachráněn kleštěmi!'
                                            : drawnReveal.outcome === 'eliminated'
                                                ? '💀 Bez kleští – vyřazen!'
                                                : 'Přidáno do ruky'}
                                    </span>
                                </div>
                            )}
                        </div>
                    </section>

                    {/* 4. Pravá zóna: Pravý soupeř (u 3 nebo 4 hráčů) */}
                    <section className="table-zone-right" aria-label="Pravý soupeř u stolu">
                        {renderOpponentSeat(rightOpponent, 'right')}
                    </section>

                    {/* 5. Spodní zóna: Pracovní prostor lokálního hráče (status kleští + karty v ruce blízko spodního okraje) */}
                    <section className="my-zone" aria-label="Moje karty a kleště">
                        <div className="my-workspace-bar">
                            <span
                                className={`tongs-badge my-tongs-pill ${myTongsClass}`}
                                title={`Dřevěné kleště: zbývá ${myTongsDurability} z ${MAX_TONGS_DURABILITY} použití`}
                            >
                                <TongsIcon size={14} />
                                <span>Dřevěné kleště: <strong>{myTongsDurability}/{MAX_TONGS_DURABILITY}</strong></span>
                            </span>

                            {isMyTurn && isMeAlive && (
                                <span className="my-turn-pill">
                                    <span className="turn-dot-pulse"></span> Jsi na tahu
                                    {gameState.drawsRemaining > 1 ? ` (${gameState.drawsRemaining}×)` : ''}
                                </span>
                            )}

                            {!isMeAlive && (
                                <span className="dead-tag">💀 VYŘAZEN</span>
                            )}
                        </div>

                        <div className="my-hand-container">
                            <div className="my-hand-cards">
                                {myHand.map((card, idx) => renderMyCard(card, idx))}
                            </div>
                        </div>
                    </section>
                </main>
            </div>

            {/* ========================================================= */}
            {/* 4. MODAL OKNO KONCE HRY A VÍTĚZ                           */}
            {/* ========================================================= */}
            {gameStatus === 'finished' && (
                <div className="game-over-modal-overlay" role="dialog" aria-modal="true">
                    <div className="game-over-modal-card">
                        <h2 className="game-over-heading">Konec hry</h2>

                        <div className="game-over-winner-box">
                            <span className="game-over-winner-label">VÍTĚZ</span>
                            <div className="game-over-winner-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', marginTop: '6px' }}>
                                <Avatar
                                    avatarUrl={winnerPlayer?.avatarUrl}
                                    name={winnerName}
                                    size={40}
                                    className="winner-avatar"
                                />
                                <h1 className="game-over-winner-name" style={{ margin: 0 }}>{winnerName}</h1>
                            </div>
                        </div>

                        <div className="game-over-actions">
                            {isHost ? (
                                <button
                                    type="button"
                                    onClick={handleResetToLobby}
                                    className="btn-return-lobby"
                                >
                                    Hrát znovu
                                </button>
                            ) : (
                                <p className="waiting-host-text">Čeká se na správce...</p>
                            )}

                            <button
                                type="button"
                                onClick={onLeaveRoom}
                                className="btn-leave-permanently"
                            >
                                Opustit hru
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
