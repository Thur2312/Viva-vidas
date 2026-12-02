-- Modo da ligacao: 'operator' (click-to-call com ponte) ou 'agent' (agente de voz via Media Stream).
-- stream_opened_at: o token do Media Stream e de USO UNICO (reivindicado por UPDATE atomico no upgrade).
-- Aditiva e idempotente, so schema horizon_agent. Reversivel: ALTER TABLE horizon_agent.voice_calls DROP COLUMN mode, DROP COLUMN stream_opened_at;
BEGIN;
ALTER TABLE horizon_agent.voice_calls ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'operator';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'voice_calls_mode_chk') THEN
    ALTER TABLE horizon_agent.voice_calls ADD CONSTRAINT voice_calls_mode_chk CHECK (mode IN ('operator','agent'));
  END IF;
END $$;
ALTER TABLE horizon_agent.voice_calls ADD COLUMN IF NOT EXISTS stream_opened_at timestamptz;
COMMIT;
