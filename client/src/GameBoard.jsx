import { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from './supabaseClient';
import Avatar from './Avatar';
import './GameBoard.css';

export default function GameBoard({ roomCode, roomName, user, isHost, players: initialPlayers = [], onLeaveRoom, onResetToLobby, showToast }) {
    // Seznam hráčů v místnosti (udržovaný v reálném čase)
    const [players, setPlayers] = useState(initialPlayers);

    // Kdo je zrovna na tahu (ID hráče z rooms.current_turn_player_id)
    const [currentTurnPlayerId, setCurrentTurnPlayerId] = useState(null);

    // Aktuální balíček karet (pole 'safe' a 'killer' z rooms.deck)
    const [deck, setDeck] = useState([]);

    // Stav hry: 'waiting' | 'playing' | 'finished' (z rooms.game_status)
    const [gameStatus, setGameStatus] = useState('playing');

    // Příznak probíhajícího lízání (zabraňuje vícenásobnému kliknutí)
    const [isDrawing, setIsDrawing] = useState(false);

    // Stav otočení karty: null | { card: 'safe' | 'killer', isFlipped: boolean }
    const [flippedCard, setFlippedCard] = useState(null);

    // Příznak postupného zmizení otočené karty z balíčku (opacity: 0, transition: opacity 0.25s)
    const [isCardFading, setIsCardFading] = useState(false);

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

    // Spuštění 3D otočení karty
    const triggerCardFlip = useCallback((cardType) => {
        setFlippedCard({ card: cardType, isFlipped: false });
        setTimeout(() => {
            setFlippedCard({ card: cardType, isFlipped: true });
        }, 20);
    }, []);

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

    const triggerCardFlipRef = useRef(triggerCardFlip);
    useEffect(() => {
        triggerCardFlipRef.current = triggerCardFlip;
    }, [triggerCardFlip]);

    const playersRef = useRef(players);
    useEffect(() => {
        playersRef.current = players;
    }, [players]);

    const currentTurnPlayerIdRef = useRef(null);
    useEffect(() => {
        currentTurnPlayerIdRef.current = currentTurnPlayerId;
    }, [currentTurnPlayerId]);

    // Obsluha animace otočení karty pro soupeře
    const handleOpponentCardFlip = useCallback((cardType) => {
        triggerCardFlip(cardType);
        if (cardType === 'safe') {
            setTimeout(() => {
                setIsCardFading(true);
                setTimeout(() => {
                    setFlippedCard(null);
                    setIsCardFading(false);
                }, 250);
            }, 400);
        } else {
            setTimeout(() => {
                setFlippedCard(null);
            }, 1700);
        }
    }, [triggerCardFlip]);

    const handleOpponentCardFlipRef = useRef(handleOpponentCardFlip);
    useEffect(() => {
        handleOpponentCardFlipRef.current = handleOpponentCardFlip;
    }, [handleOpponentCardFlip]);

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

        // Načtení dat místnosti (balíček, stav hry, kdo je na tahu)
        const fetchRoomData = async () => {
            try {
                const activeRoom = roomCodeRef.current || roomCode;
                const { data, error } = await supabase
                    .from('rooms')
                    .select('*')
                    .eq('room_code', activeRoom)
                    .maybeSingle();

                if (!isCancelled && !error && data) {
                    if (data.current_turn_player_id !== undefined && data.current_turn_player_id !== null) {
                        const newTurnId = Number(data.current_turn_player_id);
                        setCurrentTurnPlayerId(newTurnId);
                        prevTurnPlayerIdRef.current = newTurnId;
                    }
                    if (Array.isArray(data.deck)) {
                        setDeck(data.deck);
                    }
                    if (data.game_status) {
                        setGameStatus(data.game_status);
                    }
                }
            } catch (err) {
                console.error('Chyba při načítání stavu místnosti:', err);
            }
        };

        // Načtení aktuálních hráčů z tabulky room_players (včetně is_dead)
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
                    setPlayers(data);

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
            // A) Broadcast: Otočení karty v reálném čase pro soupeře
            .on('broadcast', { event: 'card_flip' }, ({ payload }) => {
                if (payload?.card) {
                    handleOpponentCardFlipRef.current?.(payload.card);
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

                    const target = playersRef.current.find((p) => {
                        if (payload.old?.id && p.id === payload.old.id) return true;
                        if (playerIdKey && String(p.player_id) === playerIdKey) return true;
                        return false;
                    });

                    playersRef.current = playersRef.current.filter((p) => {
                        if (payload.old?.id && p.id === payload.old.id) return false;
                        if (playerIdKey && String(p.player_id) === playerIdKey) return false;
                        return true;
                    });
                    setPlayers([...playersRef.current]);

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

            // E) Realtime Postgres Changes: změny v tabulce rooms (deck, current_turn_player_id, game_status)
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
                        if (payload.new.current_turn_player_id !== undefined && payload.new.current_turn_player_id !== null) {
                            const newTurnId = Number(payload.new.current_turn_player_id);
                            setCurrentTurnPlayerId(newTurnId);

                            // Notifikace, pokud tah právě přešel na mě
                            const myId = Number(userRef.current?.id);
                            if (newTurnId === myId && prevTurnPlayerIdRef.current !== myId) {
                                notifyRef.current?.('Jsi na tahu!', 'info');
                            }
                            prevTurnPlayerIdRef.current = newTurnId;
                            setFlippedCard(null);
                        }
                        if (Array.isArray(payload.new.deck)) {
                            setDeck(payload.new.deck);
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
    // ODVOZENÉ STAVY PRO UI A RELATIVNÍ ROZMÍSTĚNÍ U STOLU (UNO STYL)
    // =========================================================
    const approvedPlayers = players.filter((p) => p.status === 'approved' || !p.status);
    const myPlayer = approvedPlayers.find((p) => Number(p.player_id) === Number(user.id))
        || players.find((p) => Number(p.player_id) === Number(user.id));
    const myHand = Array.isArray(myPlayer?.hand) ? myPlayer.hand : [];
    const isMeDead = Boolean(myPlayer?.is_dead);
    const isMyTurn = currentTurnPlayerId !== null && Number(currentTurnPlayerId) === Number(user.id);
    const alivePlayers = approvedPlayers.filter((p) => !p.is_dead);

    // Přeskládání hráčů relativně vůči lokálnímu hráči (lokální hráč je vždy dole, ostatní po směru hodinových ručiček)
    const myIndex = approvedPlayers.findIndex((p) => Number(p.player_id) === Number(user.id));
    const opponents = myIndex >= 0
        ? [...approvedPlayers.slice(myIndex + 1), ...approvedPlayers.slice(0, myIndex)]
        : approvedPlayers.filter((p) => Number(p.player_id) !== Number(user.id));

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

    // Kdo je zrovna na tahu podle jména
    const currentTurnPlayer = players.find((p) => Number(p.player_id) === Number(currentTurnPlayerId));
    const currentTurnPlayerName = currentTurnPlayer?.uzivatele?.prezdivka || 'Soupeř';

    // Určení vítěze (jediný hráč v room_players, který má is_dead === false)
    const winnerPlayer = alivePlayers.length === 1 ? alivePlayers[0] : (alivePlayers[0] || null);
    const winnerName = winnerPlayer?.uzivatele?.prezdivka || 'Přeživší alchymista';
    const isMeWinner = winnerPlayer && Number(winnerPlayer.player_id) === Number(user.id);

    // =========================================================
    // HERNÍ LOGIKA: LÍZNUTÍ A OTOČENÍ KARTY (CARD FLIP)
    // =========================================================
    const handleDrawCard = async () => {
        // Kontrola oprávnění: pouze hráč na tahu, nesmí být mrtev, hra nesmí být u konce, nesmí probíhat lízání
        if (!isMyTurn || isMeDead || gameStatus !== 'playing' || isDrawing || flippedCard) {
            return;
        }

        // a) Zablokuj další klikání, aby nešlo líznout vícekrát za sebou
        setIsDrawing(true);

        try {
            // Stáhni aktuální deck z tabulky rooms
            const { data: roomData, error: fetchErr } = await supabase
                .from('rooms')
                .select('*')
                .eq('room_code', roomCode)
                .single();

            if (fetchErr || !roomData) {
                notify('Chyba při stahování balíčku: ' + (fetchErr?.message || 'Nenalezena místnost'), 'error');
                setIsDrawing(false);
                return;
            }

            const currentDeck = Array.isArray(roomData.deck) ? [...roomData.deck] : [];
            if (currentDeck.length === 0) {
                notify('Balíček karet je prázdný!', 'info');
                setIsDrawing(false);
                return;
            }

            // Vezmi první kartu (index 0) a odstraň ji z pole
            const drawnCard = currentDeck.shift();

            // b) Spusť animaci otočení vrchní karty:
            // 1. Broadcast pro soupeře v místnosti
            if (channelRef.current) {
                channelRef.current.send({
                    type: 'broadcast',
                    event: 'card_flip',
                    payload: {
                        card: drawnCard,
                        playerId: Number(user.id)
                    }
                });
            }

            // 2. Lokální animace otočení
            triggerCardFlip(drawnCard);

            // c) Vyhodnocení typu karty
            if (drawnCard === 'killer') {
                // b) Pokud je karta 'killer' (💀): Zůstane otočená na balíčku, nepřesouvá se do ruky a po 1500 ms se hra ukončí jako dosud.
                await new Promise((resolve) => setTimeout(resolve, 1500));

                await supabase
                    .from('room_players')
                    .update({ is_dead: true })
                    .eq('room_code', roomCode)
                    .eq('player_id', Number(user.id));

                await supabase
                    .from('rooms')
                    .update({
                        deck: currentDeck,
                        game_status: 'finished'
                    })
                    .eq('room_code', roomCode);

                setDeck(currentDeck);
                setGameStatus('finished');
                setPlayers((prev) =>
                    prev.map((p) =>
                        Number(p.player_id) === Number(user.id) ? { ...p, is_dead: true } : p
                    )
                );

                // Aktualizace statistik v tabulce uzivatele pro všechny schválené hráče
                try {
                    const currentApproved = playersRef.current.filter((p) => p.status === 'approved');
                    const approvedUserIds = currentApproved.map((p) => Number(p.player_id)).filter(Boolean);

                    if (approvedUserIds.length > 0) {
                        const { data: dbUsers, error: usersErr } = await supabase
                            .from('uzivatele')
                            .select('id, games_played, games_won, skulls_drawn')
                            .in('id', approvedUserIds);

                        if (!usersErr && Array.isArray(dbUsers)) {
                            // Přeživší vítěz (hráč s is_dead === false a není to ten, kdo právě vytáhl killer)
                            const survivors = currentApproved.filter(
                                (p) => Number(p.player_id) !== Number(user.id) && !p.is_dead
                            );
                            const winnerId = survivors.length === 1 ? Number(survivors[0].player_id) : null;
                            const deadId = Number(user.id);

                            for (const u of dbUsers) {
                                const uId = Number(u.id);
                                const isSkullDrawer = uId === deadId;
                                const isWinner = winnerId && uId === winnerId;

                                await supabase
                                    .from('uzivatele')
                                    .update({
                                        games_played: (Number(u.games_played) || 0) + 1,
                                        skulls_drawn: (Number(u.skulls_drawn) || 0) + (isSkullDrawer ? 1 : 0),
                                        games_won: (Number(u.games_won) || 0) + (isWinner ? 1 : 0)
                                    })
                                    .eq('id', uId);
                            }
                        }
                    }
                } catch (statsErr) {
                    console.error('Chyba při aktualizaci statistik po skončení hry:', statsErr);
                }
            } else {
                // c) Pokud je karta 'safe' (prázdná):
                // Po otočení počkej cca 400 ms:
                await new Promise((resolve) => setTimeout(resolve, 400));

                // Poté kartu na balíčku plynule nech zmizet (opacity: 0, transition: opacity 0.25s ease)
                setIsCardFading(true);
                await new Promise((resolve) => setTimeout(resolve, 250));

                // Vyčisti kartu z balíčku
                setFlippedCard(null);
                setIsCardFading(false);

                // d) Ihned poté přidej novou kartu do ruky hráče s animací dosednutí (@keyframes cardSettle)
                const currentHand = Array.isArray(myPlayer?.hand) ? myPlayer.hand : [];
                const updatedHand = [...currentHand, 'safe'];

                // Nastav index nově dosedající karty pro CSS animaci
                setSettlingCardIndex(currentHand.length);
                setTimeout(() => {
                    setSettlingCardIndex(null);
                }, 400);

                // Okamžitě aktualizuj ruku v lokálním stavu
                setPlayers((prev) =>
                    prev.map((p) =>
                        Number(p.player_id) === Number(user.id) ? { ...p, hand: updatedHand } : p
                    )
                );

                // Načti aktuální schválené hráče a urči dalšího hráče na tahu
                let { data: latestPlayers, error: playersErr } = await supabase
                    .from('room_players')
                    .select('*, uzivatele(prezdivka)')
                    .eq('room_code', roomCode)
                    .order('joined_at', { ascending: true });

                if (playersErr) {
                    console.warn('Líznutí fetch latestPlayers join selhal, zkouším čistý select:', playersErr);
                    const fallback = await supabase
                        .from('room_players')
                        .select('*')
                        .eq('room_code', roomCode)
                        .order('joined_at', { ascending: true });
                    latestPlayers = fallback.data;
                }

                const playerList = latestPlayers || playersRef.current;
                const eligible = playerList.filter((p) => p.status === 'approved' && !p.is_dead);

                let nextPlayerId = Number(user.id);
                if (eligible.length > 0) {
                    const currentIndex = eligible.findIndex(
                        (p) => Number(p.player_id) === Number(user.id)
                    );
                    const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % eligible.length : 0;
                    const nextPlayer = eligible[nextIndex];
                    nextPlayerId = Number(nextPlayer.player_id);
                }

                // Ulož aktualizovanou ruku a nový tah do Supabase
                const { error: handErr } = await supabase
                    .from('room_players')
                    .update({ hand: updatedHand })
                    .eq('room_code', roomCode)
                    .eq('player_id', Number(user.id));

                if (handErr) {
                    console.error('Chyba při aktualizaci ruky hráče:', handErr);
                }

                const { error: roomErr } = await supabase
                    .from('rooms')
                    .update({
                        deck: currentDeck,
                        current_turn_player_id: nextPlayerId
                    })
                    .eq('room_code', roomCode);

                if (roomErr) {
                    console.error('Chyba při aktualizaci tahu v místnosti:', roomErr);
                }

                setDeck(currentDeck);
                setCurrentTurnPlayerId(nextPlayerId);
                currentTurnPlayerIdRef.current = nextPlayerId;
            }
        } catch (err) {
            console.error('Chyba při lízání karty:', err);
            notify('Chyba při lízání karty: ' + err.message, 'error');
        } finally {
            setFlippedCard(null);
            setIsCardFading(false);
            setIsDrawing(false);
        }
    };

    // =========================================================
    // NÁVRAT DO ČEKÁRNY / HRÁT ZNOVU (HOST ACTION PO SKONČENÍ HRY)
    // =========================================================
    const handleResetToLobby = async () => {
        if (!isHostRef.current) return;
        try {
            // 1. V tabulce room_players nastav všem hráčům v místnosti is_dead: false a vyprázdni jim ruku (hand: [])
            await supabase
                .from('room_players')
                .update({
                    is_dead: false,
                    hand: []
                })
                .eq('room_code', roomCode);

            // 2. V tabulce rooms nastav stav game_status: 'waiting', status: 'waiting' a vyprázdni balíček (deck: [])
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
                setDeck([]);
                setFlippedCard(null);
                if (onResetToLobbyRef.current) {
                    onResetToLobbyRef.current();
                }
            }
        } catch (err) {
            console.error('Chyba při návratu do čekárny:', err);
            notify('Chyba při návratu do čekárny.', 'error');
        }
    };

    // Vykreslení jednoho protihráče na příslušném okraji stolu (left | top | right)
    const renderOpponentSeat = (opp, position) => {
        if (!opp) return null;
        const oppName = opp.uzivatele?.prezdivka || 'Soupeř';
        const isOppTurn = Number(opp.player_id) === Number(currentTurnPlayerId);
        const isOppDead = Boolean(opp.is_dead);
        const isDisconnected = disconnectedPlayers[opp.player_id] !== undefined;
        const remainingSeconds = disconnectedPlayers[opp.player_id];
        const oppHandCount = Array.isArray(opp.hand) ? opp.hand.length : 0;

        return (
            <div
                key={opp.id || opp.player_id}
                className={`opponent-seat seat-${position}`}
                aria-label={`Soupeř ${oppName}`}
            >
                {/* Vějíř / řada karet protihráče otočených rubem nahoru */}
                <div
                    className={`opponent-cards-fan is-${position} ${isOppDead ? 'is-dead' : ''}`}
                    style={{
                        '--card-count': oppHandCount,
                        '--card-steps': Math.max(1, oppHandCount - 1)
                    }}
                    title={`${oppName}: ${oppHandCount} ${oppHandCount === 1 ? 'karta' : (oppHandCount >= 2 && oppHandCount <= 4 ? 'karty' : 'karet')} v ruce`}
                >
                    {Array.from({ length: oppHandCount }).map((_, cardIdx) => (
                        <div
                            key={cardIdx}
                            className={`opponent-mini-card is-${position}`}
                            style={{ zIndex: cardIdx + 1 }}
                        >
                            <div className="opponent-mini-card-inner">
                                <span className="opponent-mini-sigil">✨</span>
                            </div>
                        </div>
                    ))}
                </div>

                {/* Profilový štítek protihráče */}
                <div
                    className={`opponent-card ${isOppTurn && !isOppDead ? 'is-turn' : ''} ${isOppDead ? 'is-dead' : ''} ${isDisconnected ? 'is-disconnected' : ''}`}
                >
                    <div className="opponent-header">
                        <div className="opponent-name-group">
                            {isOppTurn && !isOppDead && (
                                <span className="turn-dot-pulse" title="Na tahu"></span>
                            )}
                            <Avatar
                                avatarUrl={opp.uzivatele?.avatar_url}
                                name={oppName}
                                size={24}
                                className="opponent-avatar"
                            />
                            <span className={`opponent-name ${isOppDead ? 'text-dead' : ''}`}>
                                {opp.is_host ? '👑 ' : ''}
                                {oppName}
                            </span>
                        </div>

                        {isOppDead ? (
                            <span className="opponent-dead-badge">💀 MRTEV</span>
                        ) : isDisconnected ? (
                            <span className="disconnect-countdown">
                                Odpojen ({remainingSeconds}s)
                            </span>
                        ) : null}
                    </div>

                    <div className="opponent-meta">
                        <span className="opponent-hand-count">🂠 {oppHandCount} v ruce</span>
                    </div>
                </div>
            </div>
        );
    };

    return (
        <div className="gameboard-container">
            {/* Horní lišta herní desky: vlevo hráč, vpravo čisté tlačítko Opustit hru */}
            <header className="gameboard-topbar">
                <div className="topbar-user-badge">
                    <Avatar
                        avatarUrl={user.avatar_url}
                        name={user.prezdivka}
                        size={28}
                        className="topbar-avatar"
                    />
                    <span className="topbar-label">Alchymista:</span>
                    <strong className={`topbar-player-name ${isMeDead ? 'text-dead' : ''}`}>
                        {user.prezdivka}
                    </strong>
                    {isHost && <span className="badge-host-crown">👑 Správce</span>}
                    {isMeDead ? (
                        <span className="topbar-dead-badge">💀 MRTEV</span>
                    ) : isMyTurn ? (
                        <span className="topbar-turn-badge">
                            <span className="turn-dot-pulse"></span> Na tahu
                        </span>
                    ) : null}
                </div>

                <button
                    type="button"
                    onClick={onLeaveRoom}
                    className="btn-topbar-leave"
                    title="Opustit hru"
                >
                    Opustit hru
                </button>
            </header>

            {/* Hlavní rozvržení: Herní stůl přes celou šířku obrazovky (UNO styl) */}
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

                    {/* 3. Středová zóna: Balíček s 3D flip animací líznuté karty */}
                    <section className="roulette-center-zone" aria-label="Balíček karet">
                        <div className="roulette-frame">
                            <div className="roulette-header">
                                <span className="roulette-deck-count">
                                    🂠 {deck.length} {deck.length === 1 ? 'karta' : (deck.length >= 2 && deck.length <= 4 ? 'karty' : 'karet')} v balíčku
                                </span>
                            </div>

                            {/* Vizuál balíčku karet s 3D flip animací */}
                            <div className="roulette-deck-display">
                                <div className="card-flip-wrap">
                                    {/* Spodní vrstvy balíčku pro fyzický efekt stohu karet */}
                                    {deck.length > 2 && <div className="card-layer layer-back-2"></div>}
                                    {deck.length > 1 && <div className="card-layer layer-back-1"></div>}

                                    {/* a) Spodní vrstva (podklad balíčku): statická karta otočená rubem, dokud zbývá v balíčku více než 1 karta */}
                                    {deck.length > 1 && (
                                        <div className="card-static-base" aria-hidden="true">
                                            <div className="card-side card-side-back">
                                                <div className="card-sigil">✨</div>
                                                <div className="card-label">TAJEMNÁ KARTA</div>
                                            </div>
                                        </div>
                                    )}

                                    {/* b) Vrchní vrstva (lízací karta): provádí 3D flip a fade-out */}
                                    {deck.length > 0 && (
                                        <div
                                            key={deck.length}
                                            className={`card-3d-flipper ${flippedCard?.isFlipped ? 'is-flipped' : ''} ${isCardFading ? 'is-fading' : ''} ${isMyTurn && !isMeDead && gameStatus !== 'finished' && !isDrawing && !flippedCard ? 'is-clickable' : 'not-clickable'}`}
                                            onClick={isMyTurn && !isMeDead && gameStatus !== 'finished' && !isDrawing && !flippedCard ? handleDrawCard : undefined}
                                            role={isMyTurn && !isMeDead && gameStatus !== 'finished' ? 'button' : undefined}
                                            tabIndex={isMyTurn && !isMeDead && gameStatus !== 'finished' ? 0 : undefined}
                                            title={isMyTurn && !isMeDead && gameStatus !== 'finished' && !flippedCard ? 'Klikni pro líznutí karty' : undefined}
                                        >
                                            {/* Zadní strana karty (rub: tajemná karta se sigilem) */}
                                            <div className="card-side card-side-back">
                                                <div className="card-sigil">✨</div>
                                                <div className="card-label">TAJEMNÁ KARTA</div>
                                            </div>

                                            {/* Přední strana karty (líc: po otočení - prázdná pro safe, 💀 pro killer) */}
                                            <div className={`card-side card-side-front ${flippedCard?.card === 'killer' ? 'is-killer' : 'is-safe'}`}>
                                                {flippedCard?.card === 'killer' && (
                                                    <div className="card-killer-skull" aria-label="Smrtící karta">
                                                        💀
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Informační stavový řádek pouze pro smrtící kartu (žádné nápovědní texty) */}
                            {flippedCard?.isFlipped && flippedCard.card === 'killer' && (
                                <div className="roulette-status-info">
                                    <p className="status-note dead">💀 Smrtící karta!</p>
                                </div>
                            )}
                        </div>
                    </section>

                    {/* 4. Pravá zóna: Pravý soupeř (u 3 nebo 4 hráčů) */}
                    <section className="table-zone-right" aria-label="Pravý soupeř u stolu">
                        {renderOpponentSeat(rightOpponent, 'right')}
                    </section>

                    {/* 5. Spodní zóna: Moje ruka a profil hráče */}
                    <section className="my-zone" aria-label="Moje ruka a profil">
                        {/* Ruka hráče */}
                        <div className="my-hand-container">
                            <div className="my-hand-cards">
                                {myHand.map((cardType, idx) => {
                                    const isSettling = settlingCardIndex === idx;
                                    return (
                                        <div
                                            key={idx}
                                            className={`my-hand-card ${isDealingAnimation ? 'deal-fly-in' : ''} ${isSettling ? 'card-settle' : ''}`}
                                            style={{
                                                animationDelay: isDealingAnimation ? `${idx * 220}ms` : undefined,
                                                zIndex: idx + 1
                                            }}
                                            title={`Bezpečná karta (${idx + 1}/${myHand.length})`}
                                        >
                                            <div className="hand-card-inner"></div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        <div className={`my-card ${isMyTurn && !isMeDead ? 'is-turn' : ''} ${isMeDead ? 'is-dead' : ''}`}>
                            <div className="my-card-header">
                                <div className="my-name-wrap">
                                    {isMyTurn && !isMeDead && <span className="turn-dot-pulse" title="Na tahu"></span>}
                                    <Avatar
                                        avatarUrl={user.avatar_url}
                                        name={user.prezdivka}
                                        size={28}
                                        className="my-card-avatar"
                                    />
                                    <span className={`my-name ${isMeDead ? 'text-dead' : ''}`}>
                                        {user.prezdivka} (Ty)
                                    </span>
                                    {isHost && <span className="host-badge">👑 Správce</span>}
                                </div>

                                <div className="my-meta-right">
                                    <span className="my-hand-counter">
                                        🂠 {myHand.length} {myHand.length === 1 ? 'karta' : (myHand.length >= 2 && myHand.length <= 4 ? 'karty' : 'karet')} v ruce
                                    </span>
                                    {isMeDead && (
                                        <span className="dead-tag">💀 VYŘAZEN</span>
                                    )}
                                </div>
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
                                    avatarUrl={winnerPlayer?.uzivatele?.avatar_url}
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
