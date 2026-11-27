-- ====================================================================
-- OPRAVNÝ SQL SKRIPT PRO SCHÉMA BUCHY BUCH (3 TABULKY)
-- Schéma:
-- 1. uzivatele (id int8, prezdivka text, email text, heslo text, role text, created_at timestamptz)
-- 2. rooms (id int8, room_code text, host_id int8, status text, created_at timestamptz, game_status text, deck jsonb, current_turn_player_id int8, room_name text, is_public bool)
-- 3. room_players (id int8, room_code text, player_id int8, is_guest bool, is_host bool, status text, joined_at timestamptz, is_dead bool, hand jsonb)
-- ====================================================================

-- 1. ROW LEVEL SECURITY (RLS) - room_players
-- Povolí adminovi i hráčům čtení, zápis i aktualizaci všech záznamů
-- (včetně status = 'pending'), bez závislosti na auth.uid() nebo Supabase Auth.
ALTER TABLE public.room_players ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public room_players policy" ON public.room_players;
CREATE POLICY "Public room_players policy" 
ON public.room_players 
FOR ALL 
USING (true) 
WITH CHECK (true);

-- 2. ROW LEVEL SECURITY (RLS) - rooms
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public rooms policy" ON public.rooms;
CREATE POLICY "Public rooms policy" 
ON public.rooms 
FOR ALL 
USING (true) 
WITH CHECK (true);

-- 3. ROW LEVEL SECURITY (RLS) - uzivatele
ALTER TABLE public.uzivatele ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public uzivatele policy" ON public.uzivatele;
DROP POLICY IF EXISTS "Public select uzivatele" ON public.uzivatele;
CREATE POLICY "Public uzivatele policy" 
ON public.uzivatele 
FOR ALL 
USING (true) 
WITH CHECK (true);

-- 4. REPLICA IDENTITY FULL
-- Nezbytné pro Realtime notifikace: zajišťuje, že Supabase při INSERT, UPDATE i DELETE
-- posílá kompletní řádky včetně filtru na room_code.
ALTER TABLE public.rooms REPLICA IDENTITY FULL;
ALTER TABLE public.room_players REPLICA IDENTITY FULL;

-- 5. SUPABASE REALTIME PUBLIKACE
-- Přidá tabulky rooms a room_players do realtime vysílání (bezpečně i při opakovaném spuštění).
DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.rooms;
    EXCEPTION WHEN duplicate_object THEN
        NULL;
    END;

    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.room_players;
    EXCEPTION WHEN duplicate_object THEN
        NULL;
    END;
END
$$;

-- 6. INDEXY PRO MAXIMÁLNÍ VÝKON A SPOLEHLIVÉ REALTIME FILTRY
CREATE INDEX IF NOT EXISTS idx_room_players_room_code ON public.room_players(room_code);
CREATE INDEX IF NOT EXISTS idx_room_players_status ON public.room_players(status);
CREATE INDEX IF NOT EXISTS idx_room_players_player_id ON public.room_players(player_id);
CREATE INDEX IF NOT EXISTS idx_rooms_room_code ON public.rooms(room_code);
CREATE INDEX IF NOT EXISTS idx_rooms_host_id ON public.rooms(host_id);
