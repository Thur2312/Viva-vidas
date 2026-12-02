-- Objecoes ditas nas ligacoes do agente de voz, ligadas a ligacao (e, por ela, a transcricao).
-- Alimenta o aprendizado: o agente ve, no proximo prompt, como objecoes parecidas foram superadas.
-- Texto so e guardado (cifrado e com PII redigida) quando o lead consentiu `aprendizado_agente`; sem consentimento
-- fica so categoria e resultado. Aditiva e idempotente. Reversao: DROP TABLE horizon_agent.voice_objections;
BEGIN;

CREATE TABLE IF NOT EXISTS horizon_agent.voice_objections (
  id              bigserial PRIMARY KEY,
  tenant          text NOT NULL DEFAULT 'alberto',
  call_id         uuid NOT NULL REFERENCES horizon_agent.voice_calls(id) ON DELETE CASCADE,
  lead_id         uuid NOT NULL REFERENCES horizon_agent.leads(id) ON DELETE CASCADE,
  turn_index      integer NOT NULL,
  category        text NOT NULL CHECK (category IN ('preco','pensar','ja_tenho','carencia','confianca','sem_interesse','momento')),
  result          text NOT NULL CHECK (result IN ('superada','insistiu','encerrou')),
  lead_text_enc   text,
  agent_reply_enc text,
  use_in_prompt   boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id, turn_index)
);
CREATE INDEX IF NOT EXISTS voice_objections_learn_idx ON horizon_agent.voice_objections (tenant, category, result, created_at DESC);

ALTER TABLE horizon_agent.voice_objections ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON horizon_agent.voice_objections FROM anon';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA horizon_agent FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON horizon_agent.voice_objections FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA horizon_agent FROM authenticated';
  END IF;
END $$;

COMMIT;
