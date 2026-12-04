-- Gravacoes IMPORTADAS: ligacao feita fora do sistema, com o audio enviado pelo painel e guardado em
-- object storage nosso (Cloudflare R2, bucket proprio, separado do backup).
-- mode 'imported' = nenhuma ligacao foi discada por esta API.
-- audio_key_enc: chave do objeto no storage, cifrada na aplicacao (enc:v<N>:...), nunca URL publica.
--   E separada de recording_url_ref, que continua sendo a referencia da gravacao NO PROVEDOR de telefonia.
-- audio_sha256: impede importar duas vezes o mesmo arquivo para o mesmo lead (idempotencia).
-- ATENCAO: o ON DELETE CASCADE de lead_id apaga a linha, mas NAO o arquivo no storage. A aplicacao precisa
--   apagar o objeto antes (ganchos de eliminacao, anonimizacao e retencao em voice.service.ts).
-- A numero 014 pertence a branch feat/voz-aprendizado-objecoes; esta migration nao depende dela.
-- Aditiva e idempotente, so schema horizon_agent.
-- Reversivel (apague antes as linhas com mode = 'imported' e os arquivos no storage):
--   DROP INDEX horizon_agent.voice_calls_audio_sha_uidx;
--   ALTER TABLE horizon_agent.voice_calls DROP CONSTRAINT voice_calls_audio_consent_chk,
--     DROP COLUMN audio_key_enc, DROP COLUMN audio_sha256, DROP COLUMN audio_mime, DROP COLUMN audio_bytes,
--     DROP COLUMN audio_deleted_at, DROP CONSTRAINT voice_calls_mode_chk,
--     ADD CONSTRAINT voice_calls_mode_chk CHECK (mode IN ('operator','agent'));

BEGIN;

ALTER TABLE horizon_agent.voice_calls ADD COLUMN IF NOT EXISTS audio_key_enc text;
ALTER TABLE horizon_agent.voice_calls ADD COLUMN IF NOT EXISTS audio_sha256 text;
ALTER TABLE horizon_agent.voice_calls ADD COLUMN IF NOT EXISTS audio_mime text;
ALTER TABLE horizon_agent.voice_calls ADD COLUMN IF NOT EXISTS audio_bytes integer;
ALTER TABLE horizon_agent.voice_calls ADD COLUMN IF NOT EXISTS audio_deleted_at timestamptz;

-- Aceita o novo modo. Recriar a constraint torna a reexecucao segura.
ALTER TABLE horizon_agent.voice_calls DROP CONSTRAINT IF EXISTS voice_calls_mode_chk;
ALTER TABLE horizon_agent.voice_calls ADD CONSTRAINT voice_calls_mode_chk
  CHECK (mode IN ('operator','agent','imported'));

-- Defesa no banco: nenhum audio guardado sem consentimento de gravacao registrado.
ALTER TABLE horizon_agent.voice_calls DROP CONSTRAINT IF EXISTS voice_calls_audio_consent_chk;
ALTER TABLE horizon_agent.voice_calls ADD CONSTRAINT voice_calls_audio_consent_chk
  CHECK (audio_key_enc IS NULL OR (recording_consent AND consent_basis IS NOT NULL));

CREATE UNIQUE INDEX IF NOT EXISTS voice_calls_audio_sha_uidx
  ON horizon_agent.voice_calls (tenant, lead_id, audio_sha256) WHERE audio_sha256 IS NOT NULL;

-- RLS ja esta ligado em voice_calls (004); colunas novas herdam a protecao.

COMMIT;
