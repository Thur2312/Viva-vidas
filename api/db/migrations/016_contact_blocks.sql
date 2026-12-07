-- Pausa e bloqueio de contato por telefone, separados do opt_out (que vale para todos os canais e é permanente).
-- 'pausa' tem data para acabar ("agora não"); 'bloqueio' não tem ("não me ligue mais").
-- phone_hash faz o bloqueio sobreviver à anonimização e à eliminação do lead (lead_id vira NULL) e valer para um
-- novo cadastro do mesmo número. Nunca guarda o número.
-- Aditiva e idempotente, só schema horizon_agent. Reversível: DROP TABLE horizon_agent.contact_blocks;

BEGIN;

CREATE TABLE IF NOT EXISTS horizon_agent.contact_blocks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant          text NOT NULL,
  lead_id         uuid REFERENCES horizon_agent.leads(id) ON DELETE SET NULL,
  phone_hash      text NOT NULL,
  channel         text NOT NULL DEFAULT 'telefone' CHECK (channel IN ('telefone')),
  kind            text NOT NULL CHECK (kind IN ('pausa','bloqueio')),
  until           timestamptz,
  source          text NOT NULL CHECK (source IN ('ligacao','mensagem','outro')),
  call_id         uuid REFERENCES horizon_agent.voice_calls(id) ON DELETE SET NULL,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  notice_sent_at  timestamptz,
  notice_sent_by  text,
  revoked_at      timestamptz,
  revoked_by      text,
  revoke_reason   text CHECK (revoke_reason IN ('titular_pediu_contato','registrado_por_engano')),
  CONSTRAINT contact_blocks_until_chk CHECK ((kind = 'pausa') = (until IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS contact_blocks_phone_idx ON horizon_agent.contact_blocks (tenant, phone_hash) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS contact_blocks_lead_idx ON horizon_agent.contact_blocks (lead_id, created_at DESC);

ALTER TABLE horizon_agent.contact_blocks ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON horizon_agent.contact_blocks FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON horizon_agent.contact_blocks FROM authenticated';
  END IF;
END $$;

COMMIT;
