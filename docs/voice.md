# Módulo de voz / VoIP

Versão 0.1 (2026-11-12). Estado: **construído sem nenhuma chave de API. Nenhum adaptador foi testado contra um provedor real.** Tudo o que fala com Twilio, ElevenLabs ou STT foi escrito contra a documentação pública e testado só com dublês (fetch falso). Sem credenciais o módulo falha fechado e a tela `/voz` mostra "pendente".

Contexto: agente de vendas de IA do Alberto Apolinário (corretor de planos de saúde; ele é o controlador na LGPD, a Horizon é a operadora). O agente trabalha em **modo sombra**: aprende com os colaboradores humanos. A voz nasceu como "fase 2" e o proprietário quer rápido. Esta primeira entrega é **ligação assistida por operador humano (click-to-call) com gravação, aviso, transcrição e conformidade**. O agente de voz automático tem projeto e núcleo testado com dublês, sem telefonia real (seção 8).

## 1. O que existe

| Peça | Onde | Estado |
|---|---|---|
| Interface de telefonia + adaptador Twilio (REST/webhook, sem SDK) + `DisabledTelephony` | `api/src/modules/voice/telephony/` | escrito, **não testado com Twilio real** |
| TTS ElevenLabs + `DisabledTts` | `voice/providers/tts.ts` | escrito, não testado |
| STT: ElevenLabs Scribe e API compatível com OpenAI + `DisabledStt` | `voice/providers/stt.ts` | escrito, não testado |
| Portões de conformidade, máquina de estados | `voice/voice-gates.ts` | testado (unitário + banco real) |
| Serviço, webhooks, configurações | `voice/voice*.ts` | testado (HTTP com dublês + banco real em transação com rollback) |
| Migração `004_voice.sql` | `api/db/migrations/` | **aplicada no banco compartilhado** (só schema `horizon_agent`, aditiva, idempotente) |
| Ganchos LGPD (titular e retenção) | `pilot/compliance/subject-hooks.ts` + 2 pequenas edições | testado em banco real |
| Página `/voz` | `web/src/app/(app)/voz`, `web/src/components/voz` | compila; não verificada visualmente com sessão real |
| Medição e simulador de latência | `voice/latency/`, `npm run voice:latency` | testado (unitário); perfis do simulador são suposições |
| Núcleo do agente de voz (barge-in, portão de texto, passagem ao humano) | `voice/agent/` | testado só com dublês; **sem telefonia, STT, LLM ou TTS reais** |

### Escolha: Twilio sem SDK
A assinatura `X-Twilio-Signature` é HMAC-SHA1 de `URL + (chaves ordenadas, "chave+valor")`, em base64: 15 linhas, implementadas à mão em `twilio-signature.ts` com comparação em tempo constante. O SDK oficial é grande e traria dependências sem necessidade; o REST usado (`Calls.json`, `Recordings`) é pequeno. Troca de provedor = novo adaptador que implemente `TelephonyAdapter`.

### Alternativas (NÃO implementadas)
- **Zenvia Voz**: provedor brasileiro, número local mais fácil, API e preços próprios.
- **Telnyx**: API de chamadas e TeXML parecidos com o Twilio; cobertura do Brasil a confirmar.
- **Tronco SIP genérico** (operadora brasileira, ex.: via Asterisk/FreeSWITCH): custo por minuto menor e número local, em troca de operar infraestrutura; exigido se o número precisar ser de operadora específica.

## 2. Fluxo da ligação (click-to-call)

1. Gestor clica em "Ligar" em `/voz` (ou `POST /voice/calls {leadId}`).
2. O servidor roda **todos os portões** (seção 4). Falhou algum: 422 com o motivo, auditado, nada é discado.
3. Cria `voice_calls` (`queued`) e pede ao Twilio uma ligação para o **telefone do operador** (`VOICE_OPERATOR_PHONE`) com `Url = {base}/voice/webhooks/twilio/bridge?callId=…`.
4. Operador atende: o Twilio chama `/bridge`; respondemos TwiML com `<Dial record=…><Number url=…/announce…>` para o lead.
5. Lead atende: o Twilio chama `/announce` **na perna do lead antes de ligar a ponte**; tocamos o aviso (`<Say language="pt-BR">`) e gravamos no banco `recording_announced_at`, `recording_consent=true` e `consent_basis=aviso_previo:<versão>`.
6. Eventos de status chegam em `/status` e atualizam a ligação (idempotente, só avança).
7. Gravação pronta em `/recording`: **só se guarda a referência se o aviso foi entregue**; do contrário a gravação é apagada no provedor e nada é retido (evento `voice.recording.discarded`). A referência (`twilio:RE…`) é criptografada (AES-256-GCM, mesmo `CryptoService` das mensagens) e nunca é URL pública. Com STT configurado, o áudio é baixado de forma transitória, transcrito e a transcrição vai criptografada para `voice_transcripts`.

Pontos a **validar na primeira conta de teste** (não dá para garantir sem executar): (a) se com `<Number url>` a gravação `record-from-answer-dual` captura o aviso ou começa só na ponte (o aviso é registrado no banco de qualquer jeito); (b) o comportamento de `answerOnBridge` com o aviso; (c) formato exato dos parâmetros de `RecordingStatusCallback`; (d) `SequenceNumber` nos eventos de status.

## 3. Variáveis de ambiente (só nomes; nenhuma é obrigatória para o servidor subir)

| Variável | Para quê |
|---|---|
| `VOICE_TELEPHONY_PROVIDER` | `twilio` (padrão) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | credenciais Twilio (o token também valida os webhooks) |
| `TWILIO_VOICE_NUMBER` | número de origem, E.164 (número brasileiro exige bundle, seção 7) |
| `VOICE_OPERATOR_PHONE` | telefone do operador (perna 1), E.164 |
| `VOICE_WEBHOOK_BASE_URL` | base pública HTTPS da API, sem barra final; entra na validação da assinatura |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID` | TTS (só para o agente de voz futuro) |
| `STT_PROVIDER` (`elevenlabs` ou `openai`), `STT_API_KEY`, `STT_BASE_URL`, `STT_MODEL` | transcrição; com `elevenlabs`, `STT_API_KEY` cai para `ELEVENLABS_API_KEY` |
| `VOICE_DNC_ENABLED` | `true` liga a checagem Não Perturbe; **sem verificador plugado toda ligação é recusada** |
| `VOICE_CALL_WINDOW` | padrão da janela, ex. `1-5@09:00-18:00` ou `1-5@09:00-18:00@America/Sao_Paulo`. Valor inválido cai no padrão (seg-sex 09-18), nunca relaxa. O proprietário pode sobrescrever no painel (`PUT /voice/settings`) |
| `VOICE_RECORDING_RETENTION_DAYS` | padrão **365**, a confirmar com o cliente (ver seção 6) |
| `VOICE_TRANSCRIPT_RETENTION_DAYS` | padrão 365 |
| `PILOT_DATA_KEY*` | já existentes: chaves da criptografia de transcrição e referência de gravação |

## 4. Portões antes de qualquer ligação (todos falham fechado, `voice-gates.ts`)

Ordem fixa; o primeiro que falha é devolvido em 422 `{code, message}` e registrado em `audit_log` (`voice.call.refused`, só o código, sem nome nem telefone):

1. `lead_nao_encontrado` / `lead_anonimizado`.
2. `contato_bloqueado`: `ConsentService.canContact` falso, opt-out, ou resultado ausente.
3. `sem_consentimento_atendimento`: precisa de consentimento ativo da finalidade `atendimento`.
4. `aviso_gravacao_ausente`: texto do aviso não configurado (a chamada não é feita; a gravação também depende do aviso ter sido entregue, seção 2).
5. `telefone_invalido`.
6. `fora_da_janela`: padrão seg-sex 09:00-18:00 America/Sao_Paulo, configurável (dias, horas, fuso).
7. `dnc_sem_verificador` / `dnc_bloqueado`: com `VOICE_DNC_ENABLED=true` (ou ligado no painel; o mais restritivo vence) é preciso um `DncChecker` (token `DNC_CHECKER`, **nenhum vem implementado**); erro do verificador bloqueia; só `blocked === false` libera.
8. Fora dos portões: `ligacao_em_andamento` (não duplica ligação ativa ao mesmo lead nos últimos 15 min).

Antes dos portões: telefonia não configurada, `VOICE_WEBHOOK_BASE_URL` ou `VOICE_OPERATOR_PHONE` ausentes => **503** (auditado).

> **Não é afirmação jurídica.** A janela padrão é uma escolha conservadora, não a regra. As regras da Anatel para ligações de oferta/telemarketing (horários, identificação do chamador, prefixo do número, cadastro "Não Perturbe") e se este fluxo as atrai **precisam de confirmação do jurídico/telecom**. O "consentimento" de gravação aqui é **aviso prévio com continuidade da ligação**; se o jurídico exigir consentimento expresso (ex.: tecla para aceitar), o fluxo `/announce` precisa mudar.

## 5. API

JWT (`@NoTenant`), papéis via `@Roles`. Servida em `/voice/*` **e** em `/pilot/voice/*`. O BFF do painel (`/api/pilot/voice/...`) encaminha para `/voice/...`. O filtro global de exceções esconde o corpo de erros 5xx; por isso o motivo detalhado de "não configurado" vem de `GET /voice/status`, não do 503.

| Rota | Papel | Resposta |
|---|---|---|
| `GET /voice/status` | viewer | `{telephony:{provider,configured,ready,missing[]}, tts:{…}, stt:{…}, recording:{announcementConfigured,announcementVersion,retentionDays,retentionPendingClientConfirmation}, dnc:{enabled,configured,blocking}, callWindow:{days,start,end,tz,source}, webhookUrl, canPlaceCalls}`. `missing` só tem nomes de variáveis |
| `GET /voice/calls?page&pageSize&leadId&status&from&to` | viewer | `{data:[{id,lead_id,lead_name,phone_masked,direction,status,requested_at,started_at,answered_at,ended_at,duration_sec,has_recording,recording_consent,transcript_status,retention_until,cost_cents,failure_reason}], meta}` |
| `GET /voice/calls/:id` | viewer; transcrição só manager+ | detalhe + `events[]` + `transcript` (nulo para viewer, com `transcript_restricted:true`). Cada leitura de transcrição gera `voice.transcript.read` |
| `POST /voice/calls {leadId}` | manager | `201 {id,status}`; `422 {code,message}` bloqueio; `503` não configurado; `502` provedor recusou |
| `GET /voice/settings` | viewer | configuração efetiva (janela, DNC, texto e versão do aviso) |
| `PUT /voice/settings` | owner | `{callWindow?, dncEnabled?, announcementText?}`; versão do aviso é um hash do texto |
| `POST /voice/webhooks/:provider/status`, `/recording`, `/bridge`, `/announce` | público, **só assinatura** | status/recording: `{ok}`; bridge/announce: XML |

Webhooks: assinatura validada em tempo constante sobre `VOICE_WEBHOOK_BASE_URL + url original (com query)`; sem base ou sem token => recusa (503/403); chamada desconhecida => 200 sem revelar nada; sem log de corpo, query ou telefone; idempotentes por `(call_id, event_key)` e transição atômica no SQL.

## 6. Dados, retenção e LGPD

Tabelas (`004_voice.sql`, schema `horizon_agent`, RLS ligado e **sem policies**, `REVOKE` de `anon`/`authenticated`): `voice_calls`, `voice_call_events` (linha do tempo e idempotência), `voice_transcripts` (segmentos criptografados), `voice_settings` (singleton por tenant). `lead_id` tem `ON DELETE CASCADE`.

**Transcrições não vão para `messages`.** `messages.author` só aceita `lead|humano|agente`, o pipeline de sombra/aprendizado lê `messages` sem distinguir canal, e a transcrição de voz é dado de saúde potencial que precisa de consentimento de aprendizado e redação próprios. Ficam em `voice_transcripts` com `contains_sensitive` calculado. Para alimentar o aprendizado depois: um serviço novo lê `voice_transcripts`, **exige `ConsentService.canLearn`**, pseudonimiza (`redaction.ts`) e só então cria exemplos.

**Retenção**: gravação 365 dias por padrão (`VOICE_RECORDING_RETENTION_DAYS`). **O prazo de 1 ano vem do briefing do cliente sobre a SUSEP; é exigência do cliente a confirmar**, assim como se vale para toda venda ou só as concluídas. A rotina diária de retenção apaga a gravação **no provedor** e zera a referência; falha do provedor não derruba a rotina e a gravação fica para a próxima rodada. Transcrições vencem em `VOICE_TRANSCRIPT_RETENTION_DAYS`.

**Titular (art. 18)**: o código de `pilot/compliance` ganhou um registro de ganchos (`subject-hooks.ts`). Mudanças feitas fora do módulo de voz:
- `compliance/subject-hooks.ts` (novo): interface `SubjectDataHook` (`exportLead`, `anonymizeLead`, `eraseLead`, `purgeExpired`) e registro por nome.
- `compliance/data-subject.service.ts`: `exportLead` devolve `extensions.<módulo>`; `anonymizeLead` chama os ganchos antes de apagar o conteúdo e soma os contadores na auditoria; `eraseLead` chama os ganchos **antes** do `DELETE` (a gravação fica fora do banco e a cascata não a alcança). Se o gancho falha (ex.: não conseguiu apagar no provedor), **a eliminação falha** e o pedido fica `em_andamento` (repetir conclui).
- `compliance/retention.service.ts`: roda `purgeExpired` dos ganchos; `RetentionResult` ganhou `extensions`. Falha de um gancho vira `<nome>Erro:1` e não derruba o resto.
O módulo de voz registra o gancho em `onModuleInit`. Anonimizar apaga gravação e transcrição e mantém só metadados (duração, estado); eliminar apaga tudo.

**Auditoria** (`audit_log`, sem dado pessoal): `voice.call.place|refused|failed`, `voice.recording.stored|discarded`, `voice.transcript.created|read`, `voice.settings.update`.

**Outros pontos LGPD**
- **Art. 11 (saúde)**: conversa de venda de plano de saúde envolve dado sensível; base legal e minimização precisam constar no RIPD (`docs/lgpd/02`) e no ROPA (`01`); transcrição restrita a manager+ e auditada.
- **Art. 33 (transferência internacional)**: Twilio, ElevenLabs e provedor de STT processam voz/áudio fora do Brasil. Entram na lista de subprocessadores (`docs/lgpd/10`) com cláusulas e DPA; confirmar região de armazenamento das gravações no Twilio.
- **Aviso e consentimento**: texto do aviso validado pelo jurídico; versão registrada em cada ligação.
- Atualizar `docs/lgpd/01`, `02`, `07` e `10` com a voz quando o cliente aprovar.

## 7. O que o proprietário precisa obter e decidir

| Item | Prazo realista (estimativa de mercado, não promessa) |
|---|---|
| Conta Twilio (cartão, verificação) | minutos a 1 dia |
| **Regulatory Bundle do Brasil** + número brasileiro: documentos da empresa (CNPJ, endereço comprobatório, representante); a aprovação do Twilio é manual | de alguns dias a algumas semanas; sem isso não há número brasileiro |
| Chave ElevenLabs + escolha da voz (só para o agente de voz futuro) | minutos |
| Chave de STT (ElevenLabs Scribe ou provedor compatível) | minutos |
| URL pública HTTPS da API (`VOICE_WEBHOOK_BASE_URL`) | depende do deploy |
| Texto do aviso de gravação validado | jurídico do cliente |
| Decisões: prazo de retenção de gravação (SUSEP), regras Anatel/janela/prefixo, política Não Perturbe e qual lista, base legal da voz, operador (um telefone fixo por enquanto), se aviso basta ou precisa de consentimento expresso | cliente + jurídico |

Passo a passo do Twilio no Brasil (conferir no console, que muda): criar conta; em *Phone Numbers > Regulatory Compliance* criar o *Bundle* para o Brasil (tipo de número local/móvel conforme o caso) com os documentos pedidos e aguardar aprovação; comprar o número vinculado ao bundle; preencher as variáveis acima. Os webhooks **não precisam ser colados no console para o click-to-call**: as URLs de status e instruções vão em cada chamada. A tela `/voz` mostra a URL base de qualquer forma.

## 8. Agente de voz de baixa latência (projeto + núcleo; nada ligado a telefonia real)

Estado: existe o **núcleo testado só com dublês** (`voice/agent/`) e a **medição de latência** (`voice/latency/`). Não existe adaptador de streaming real (Twilio Media Streams, STT em streaming, LLM em streaming, TTS em μ-law): é o próximo passo.

### 8.1 Métrica e meta
**Latência percebida** = do instante em que o lead para de falar até o primeiro áudio do agente tocar. Metas de projeto (estimativas, a validar): **p50 ≤ 800 ms e p95 ≤ 1200 ms**. Acima de ~1,5 s a conversa soa travada. O orçamento por estágio fica em `latency/latency-budget.ts`.

### 8.2 Arquitetura: decisão
| Opção | Latência típica (estimativa) | Prós | Contras |
|---|---|---|---|
| **A. Cascata em streaming** (STT → LLM → TTS) | ~700 a 1000 ms | Passa por texto: dá para aplicar o portão de dado sensível e a redação antes do modelo; troca cada peça sozinha | Mais peças para ajustar; soma de três estágios |
| **B. Voz nativa** (Gemini Live: áudio entra e sai do mesmo modelo) | ~300 a 600 ms | Menor latência, sem STT/TTS separados | O áudio cru vai ao provedor **sem** portão de texto antes (art. 11 e art. 33); menos controle da fala |
| **C. Plataforma pronta** (Vapi, Retell, Pipecat gerenciado) | ~600 a 900 ms | Rápido de pôr no ar | Mais um subprocessador, custo por minuto, pouco controle sobre o filtro |

**Decisão:** **A é o caminho principal**, porque o portão de texto antes do LLM (o mesmo princípio do PR de dado sensível) só existe quando há texto no meio. **B só como protótipo em modo sombra, com dados inventados**, para medir o ganho real; promover só com parecer do jurídico sobre áudio cru de saúde. **C fica descartada por ora.**

### 8.3 Orçamento por estágio (p95, ms)
| Estágio | Teto | Tática |
|---|---|---|
| Fim de turno (`endpoint`) | 400 | VAD + detector semântico de fim de turno; silêncio curto só quando a frase parece completa |
| STT final | 250 | STT em streaming com resultado parcial; não esperar o arquivo |
| 1º token do LLM | 600 | Modelo rápido (candidato: `gemini-3.1-flash-lite`), prompt curto, contexto do lead carregado **antes** da ligação, início especulativo sobre o parcial |
| 1ª frase (`first_chunk`) | 150 | `SentenceChunker` solta a primeira fala numa vírgula, sem esperar a frase inteira |
| 1º áudio do TTS | 350 | TTS em streaming já em μ-law 8 kHz (sem reamostrar); frases curtas e comuns pré-sintetizadas |
| Tocar na linha (`playback`) | 80 | Conexões (WebSocket/TLS) abertas antes da primeira fala |

Os tetos somam mais que o total de propósito: os p95 não se somam; o que manda é o total.

### 8.4 O que mais pesa (sem medir ainda)
1. **Distância dos provedores.** A VPS é no Brasil; STT/LLM/TTS fora do país somam ~150 a 250 ms por ida e volta. No simulador, a mesma cascata sai de p50 ~1000 ms (perto) para ~1500 ms (longe). Escolher região/provedor antes de otimizar código.
2. **1º token do LLM** é o estágio dominante nos perfis simulados.
3. **Fora do caminho quente:** nada de consulta ao banco, gravação de auditoria ou `ShadowService` entre a fala e a resposta; isso roda depois, de forma assíncrona.

### 8.5 Núcleo implementado (`voice/agent/`)
- `VoiceAgentSession`: **barge-in** (a fala do lead aborta LLM/TTS e limpa o áudio pendente), **portão de texto antes do LLM** (bloqueado ou com erro => passagem ao humano; falha fechado), passagem ao humano por pedido do lead, 2 falas ininteligíveis ou erro, frase de preenchimento se o primeiro áudio demorar.
- `SentenceChunker`: frases em pt-BR (abreviações e decimais), primeira fala antecipada.
- Cada turno alimenta o `LatencyRecorder`.
- **Ainda falta:** adaptadores reais, VAD/detecção de fim de turno de verdade, política de eco, métricas por ligação no painel.

### 8.6 Como medir
`npm run voice:latency -- --turns 1000 --seed 1` roda o simulador em tempo virtual com três perfis (`cascata-br`, `cascata-eua`, `voz-nativa`). **Os perfis são suposições.** Resultado da última execução: `cascata-br` p50 ~986 ms / p95 ~1338 ms (fora da meta; domina o 1º token); `cascata-eua` p50 ~1529 ms; `voz-nativa` p50 ~639 ms / p95 ~967 ms. **A meta só é considerada atingida com medição real** (`LatencyRecorder` em ligações de teste), nunca pelo simulador.

### 8.7 Sombra, prontidão e LGPD
- **Continua em modo sombra até medir:** voz não tem botão de desfazer; erro dito ao lead é irreversível, há dado de saúde e risco regulatório (SUSEP, consumidor). A prontidão (`agent_readiness`) hoje mede texto no WhatsApp, não fala. Cada etapa começa em sombra de voz (o agente "ouve" ligações humanas gravadas e gera o que diria).
- **Passagem para humano sempre disponível:** pedido do lead, confiança baixa, assunto fora do playbook, sinal de saúde sensível, 2 falhas de entendimento ou o operador "pega" a ligação.
- **LGPD:** avisar que é assistente automatizado e que a ligação é gravada; art. 11 em toda ligação; art. 33 para cada provedor no caminho do áudio (inclusive o de voz nativa); retenção mínima do áudio bruto.
- **Antes de qualquer chamada real:** bundle regulatório do Twilio, chaves, texto do aviso validado e decisões da seção 7.

## 9. Limites conhecidos

- Nada foi executado contra Twilio, ElevenLabs ou STT reais; só dublês e a especificação. O mesmo vale para o núcleo do agente (seção 8): a latência real é desconhecida até a primeira ligação de teste.
- Um único telefone de operador por instalação (`VOICE_OPERATOR_PHONE`); sem fila de operadores nem ligação receptiva (`inbound` existe no schema, sem fluxo).
- A página de configuração (`PUT /voice/settings`) existe na API, mas o painel só **lê** o estado: o BFF não libera `PUT`. Até lá o proprietário usa a API (ou o texto do aviso fica sem como ser cadastrado pela tela).
- Custo por ligação (`cost_cents`) não é preenchido ainda (o adaptador sabe ler o preço do Twilio em `getCall`, sem rotina que o busque).
- Nenhum `DncChecker` real. Com Não Perturbe ligado e sem verificador, tudo é recusado de propósito.
- O PgService do módulo tem um pool próprio (o `PilotModule` não exporta o dele).
- Transcrição roda em `setImmediate` no mesmo processo: se o processo cair no meio, a ligação fica `pending` (sem reprocessamento automático).

## 10. Modo agente (Twilio Media Stream)

Segundo modo de ligação, além do click-to-call da seção 2: o **agente de IA conversa com o lead** sem operador na linha. Construído em 2026-12-02 e, como o resto do módulo, **testado só com dublês** (10.3). Desenho da plataforma: `docs/superpowers/specs/2026-12-02-horizon-agentes-plataforma-design.md`.

### 10.1 Fluxo da ligação

1. Gestor chama `POST /voice/agent-calls` (papel manager). Passa pelos **mesmos portões** da seção 4, mais `agente_sem_idioma_no_pais` e `aviso_ia_ausente` (10.4), e pelo teto de ligações simultâneas (10.7). Cria `voice_calls` com `mode='agent'`.
2. O Twilio liga **ao lead** (não ao operador) com `Url = {base}/voice/webhooks/twilio/agent?callId=…`.
3. O webhook `/agent` (só assinatura) devolve TwiML: fala o **aviso de IA** (`VOICE_AGENT_DISCLOSURE`) e abre `<Connect><Stream>` para `wss://<base>/voice/stream/<token>`. O `<Stream url>` do Twilio **não aceita query string**, por isso o token vai no **caminho** (e o prefixo de caminho de `VOICE_WEBHOOK_BASE_URL`, se houver, faz parte dele). O token é HMAC com validade de **5 minutos** e de **uso único**; sem `SECRETKEY` o modo agente se desliga (falha fechado).
4. O gateway WebSocket (`voice/stream/voice-stream.gateway.ts`) valida o token e **reivindica** a ligação (`UPDATE … SET stream_opened_at = now() … WHERE stream_opened_at IS NULL`, atômico) **antes do handshake**; qualquer falha (token, ligação inexistente/terminada, segunda abertura, erro de banco) vira 401 e o socket é destruído. No evento `start`, o `callSid` do Twilio precisa ser o `provider_call_sid` da ligação; se divergir, o socket é fechado.
5. Em cada turno: **VAD** detecta o fim da fala, **STT em lote** transcreve, o **portão de texto** (dado sensível) filtra, o **Gemini** responde, o **TTS** sintetiza e o áudio volta ao Twilio. **Barge-in**: se o lead fala por cima, o turno em curso (LLM/TTS) é abortado e o áudio pendente é limpo.
6. **Passagem ao humano** (pedido do lead, 2 falas ininteligíveis, erro, dado sensível): `handoffCall` redireciona a ligação pelo Twilio (`transferToNumber`) para o **telefone do operador** (`VOICE_OPERATOR_PHONE`). Só motivos de uma lista fechada são auditados (com o desfecho `transferred`); o resto vira `erro`. Se a transferência **falha**, o gateway fecha o socket (o `<Connect><Stream>` termina e a ligação cai) em vez de deixar o agente mudo.
7. Ao fim (`stop`, queda ou ociosidade), `saveAgentTranscript` grava a conversa **cifrada** em `voice_transcripts` (confere a posse por id + tenant e que o lead **não foi anonimizado**). **Este modo não grava áudio.**

Rotas novas: `POST /voice/agent-calls` (manager) e `POST /voice/webhooks/:provider/agent` (público, só assinatura). Código: `voice/stream/` (gateway e `agent-runtime.ts`) e `voice/agent/` (sessão, barge-in).

### 10.2 Migration 013 (aplicar ANTES de qualquer deploy)

`api/db/migrations/013_voice_agent_mode.sql` cria a coluna `mode` em `voice_calls` (CHECK `operator`/`agent`) e `stream_opened_at` (uso único do token do stream). O `INSERT` de `placeCall` passou a usar essa coluna, então **sem a migration `placeCall` falha também no modo operador**, não só no modo agente. Aplicar e conferir antes de subir a API nova. Não foi executada em banco real nesta entrega.

### 10.3 Limitações honestas

- **STT em lote**, não em streaming: a fala é acumulada até o VAD fechar o turno e só então transcrita. A latência real será maior que a meta da seção 8 e ainda não foi medida.
- **Nada foi testado com Twilio, ElevenLabs, STT ou Gemini reais.** O gateway foi testado com servidor `ws` real em porta efêmera, mas com dublês nos provedores. Os testes de banco do modo agente existem, porém ficaram **pulados** (sem `PILOT_TEST_DATABASE_URL`): nunca executaram.
- O **estado da ligação só é validado no upgrade**; mudanças entre o upgrade e o evento `start` não são revalidadas.
- **Uma conexão por ligação, uma única vez**: o token é de uso único; a segunda abertura (simultânea ou depois) é recusada (401).
- **Timeout de ociosidade de 30 s**: a conexão é fechada e a transcrição salva. Como o Twilio manda mídia a cada ~20 ms, esse timeout **não dispara** com a ligação ativa; o teto real é o de duração (10.7).
- **Sem detecção de caixa postal / secretária eletrônica**: o agente falaria com a gravação até o teto de duração. **Pendência** (Twilio `MachineDetection` ainda não implementado).
- **`recording` e `requiresDncCheck` das políticas (10.4) ainda NÃO são aplicados** em nenhum lugar: são dados expostos para uma fase futura. O modo agente não grava áudio, e o DNC segue governado só por `VOICE_DNC_ENABLED`.
- **SSRF cego aceito** para `VOICESTUDIO_URL`: a API faz requisição à URL configurada, mas só o owner a configura (validação: http(s), sem credenciais). Se outro papel puder configurá-la um dia, revisar.
- Medição de custo por cliente fica fora desta fase (pendência).

### 10.4 Módulo `jurisdiction` (regras por país)

`voice/jurisdiction/` decide a política da ligação pelo **país do número** (prefixo E.164; o mais longo vence). Os valores ficam em `policies.ts` e **todos estão `validated: false`**: padrão conservador, **a validar com o jurídico**; não são orientação legal.

| País (prefixo) | Gravação | Aviso de IA | Janela (seg-sex) | Fuso | DNC exigido | Validado |
|---|---|---|---|---|---|---|
| Brasil (+55) | uma parte | não exigido | 09:00-18:00 | America/Sao_Paulo | sim | não: a validar com o jurídico |
| EUA/Canadá (+1) | todas as partes | exigido | 11:00-21:00 | America/New_York: interseção conservadora dos fusos continentais (11:00 ET = 08:00 PT; o fuso real do lead não é conhecido) | sim | não: a validar com o jurídico |
| UE: DE, FR, ES, IT, PT, NL, IE (+49, +33, +34, +39, +351, +31, +353) | todas as partes | exigido | 09:00-20:00 | fuso do país | sim | não: a validar com o jurídico |

Efeito nos portões:
- **`pais_sem_politica`**: número fora da tabela é recusado (falha fechado), logo após `telefone_invalido`.
- **`agente_sem_idioma_no_pais`**: o agente fala **só pt-BR** (TwiML, STT, TTS e texto de transferência são fixos). Por isso `agentLanguage` é `'pt-BR'` só no Brasil e `null` nos demais países, e o modo agente é recusado para números fora do Brasil até existir idioma por política. O modo operador não é afetado.
- **`aviso_ia_ausente`**: no modo agente, se a política exige aviso de IA e o texto do aviso está vazio, a ligação seria recusada. **Na prática isso não ocorre hoje**: `VOICE_AGENT_DISCLOSURE` tem texto padrão (vazio cai no padrão), então o portão é só uma rede de segurança.
- **Janela**: vale a da política **E** a do painel; o painel só restringe, nunca amplia o que a política permite.
- **DNC por país NÃO está implementado.** `requiresDncCheck` é só exposto; o portão segue governado por `VOICE_DNC_ENABLED` e ainda não há verificador real (seção 9).
- Outros países exigem nova linha em `policies.ts` e parecer jurídico.

### 10.5 TTS local (VoiceStudio)

Novo provedor de TTS `local`: `TTS_PROVIDER=local` + `VOICESTUDIO_URL` (obrigatória), `VOICESTUDIO_API_KEY` e `VOICESTUDIO_VOICE` (opcionais). A API fala com o VoiceStudio **por HTTP**; ele roda como **serviço separado**. A licença dele é **AGPL: nunca copiar o código dele para este repositório**. O repositório irmão `horizon-voice` traz o Docker e o benchmark. A VPS atual (2 vCPU, sem GPU) não comporta voz local pesada com folga.

### 10.6 Variáveis novas (só nomes)

| Variável | Para quê |
|---|---|
| `VOICE_AGENT_DISCLOSURE` | texto do aviso de IA falado antes do stream |
| `VOICE_AGENT_MAX_SECONDS` | duração máxima da ligação do agente (padrão 600, mínimo 30) |
| `VOICE_AGENT_MAX_CONCURRENT` | ligações do agente simultâneas (padrão 3) |
| `TTS_PROVIDER` | `gemini`, `openai`, `google`, `elevenlabs` ou `local` |
| `VOICESTUDIO_URL`, `VOICESTUDIO_API_KEY`, `VOICESTUDIO_VOICE` | TTS local |

### 10.7 Limites de custo e duração do agente

- **Duração**: `VOICE_AGENT_MAX_SECONDS` (padrão 600 s, mínimo 30) vira o `TimeLimit` enviado ao Twilio em `placeCall` do modo agente (**nunca** no modo operador) e, além disso, um timer no gateway fecha o socket ao atingir o limite + 5 s de folga.
- **Simultaneidade**: `VOICE_AGENT_MAX_CONCURRENT` (padrão 3). Ao pedir uma ligação do agente, se já houver esse número de ligações `mode='agent'` em `queued/ringing/in_progress` iniciadas nos últimos 15 min, a API recusa com 422 `limite_de_ligacoes_do_agente` (auditado como `voice.call.refused`).
- **Pendência**: detecção de caixa postal (ver 10.3) e teto de turnos por ligação.

### 10.8 Nginx da VPS (stream WebSocket)

O nginx precisa de um `location` próprio para o stream, senão o upgrade falha. **Isto é só documentação: a VPS não foi alterada.** Exemplo:

```nginx
location /voice/stream/ {
    proxy_pass http://127.0.0.1:5002;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 3700s;   # acima do TimeLimit máximo da ligação
    proxy_send_timeout 3700s;
    access_log off;             # o token vai NO CAMINHO: o log padrão o gravaria
}
```

Se `VOICE_WEBHOOK_BASE_URL` tiver prefixo de caminho (ex.: `https://host/api`), o `location` deve usar o mesmo prefixo **e a API recebe o caminho com o prefixo** (o gateway valida `<prefixo>/voice/stream/<token>`; não remova o prefixo no `proxy_pass`). Conferir também o `error_log`/`access_log` global do `server`.

### 10.9 Antes do deploy: janelas gravadas (regressão do modo operador)

Desde esta entrega os portões exigem **a janela da política do país E a do painel**. No Brasil a política é seg-sex 09:00-18:00: uma janela do painel mais larga (ex.: sábado, ou até 20:00) **deixa de valer** no modo operador, e `pais_sem_politica` recusa números fora de BR, EUA/Canadá e UE. **Antes do deploy**, conferir `call_window` gravado em `voice_settings` e se há leads fora desses países. Esta decisão foi aceita e é só documentada.

## 11. Importar gravação

Conversa feita fora do sistema, enviada como arquivo e ligada a um lead. Nenhuma ligação é discada. **Testado só com dublês: nunca rodou contra o R2 real, e a migration 015 nunca rodou num Postgres real.**

`POST /voice/recordings/import` (ou `/pilot/voice/...`), papel manager, `multipart/form-data`:

| Campo | Conteúdo |
|---|---|
| `audio` | arquivo mp3, wav, m4a ou ogg, até 20 MB. O tipo é conferido pelo conteúdo, não pelo nome |
| `leadId` | UUID do lead |
| `recordingNoticeConfirmed` | `true`: quem importa declara que o contato foi avisado da gravação |
| `recordedAt` | opcional, ISO 8601; não pode ser futura nem mais antiga que a retenção |

Recusas (422): lead inexistente, anonimizado, com opt-out ou marketing revogado, ou sem consentimento ativo de `atendimento`. Arquivo repetido para o mesmo lead: 409. Sem storage configurado: 503.

Dados: a ligação fica com `mode='imported'`, `provider='import'`, `consent_basis='declarado_na_importacao'`. O áudio é cifrado pela aplicação (AES-256-GCM, `PILOT_DATA_KEY`) antes de ir ao bucket; o banco guarda a chave do objeto também cifrada. Anonimização, eliminação e retenção apagam o objeto; se o storage falhar, o pedido não é dado como concluído. **Perder a `PILOT_DATA_KEY` é perder os áudios.**

Antes de usar em produção:
1. Aplicar a migration `015` **antes** de subir esta versão: a listagem de ligações já usa as colunas novas.
2. Criar o bucket privado e um token restrito a ele; preencher `VOICE_R2_*`.
3. nginx: o limite padrão de corpo é 1 MB. Dar `client_max_body_size 21m;` só ao `location` da rota de importação.
4. O painel ainda não tem tela de envio. O BFF no Vercel limita o corpo (cerca de 4,5 MB), então a tela terá de resolver isso.
5. Incluir o R2 como subprocessador de gravações em `docs/lgpd/`.

Falta (etapa seguinte): transcrever e analisar a gravação importada.

## 12. Transcrever e analisar

| Rota (papel manager) | O que faz |
|---|---|
| `POST /voice/calls/:id/transcribe` | Decifra o áudio, envia ao provedor de STT e guarda a transcrição cifrada. Responde 202; o andamento fica em `transcript_status`. 409 se já feita ou em andamento |
| `GET /voice/calls/:id/analysis?leadSpeaker=` | Leitura da conversa, calculada na hora (nada novo é guardado). Auditada como leitura de transcrição |

Sem `leadSpeaker`, a resposta traz só os falantes, com um trecho de cada, para a pessoa escolher quem é o lead. O sistema não adivinha.

A análise traz, por falante: turnos, palavras, fatia da fala, segundos e palavras por minuto (`null` sem horários). Do lead: perguntas, objeções (classificador por palavras-chave), pedido para parar e sinais (`pediu_para_parar`, `sem_interesse`, `objecao_repetida`, `terminou_em_objecao`, `respostas_curtas`, `participacao_caiu`).

Limites:
- São **contagens e palavras-chave, não compreensão**. Não há leitura de tom de voz nem de emoção. `pediu_para_parar` **não bloqueia ninguém sozinho**.
- Separar quem falou depende do provedor: use `STT_PROVIDER=elevenlabs`. O adaptador compatível com OpenAI não separa falantes, e sem isso não há leitura do lead.
- O ritmo inclui as pausas dentro de cada fala. Os limiares dos sinais são escolhas iniciais, não calibradas com conversas reais.
- Se o processo cair durante a transcrição, a ligação fica `pending` (mesmo limite da seção 9).
- **O áudio vai para um provedor externo, possivelmente com dado de saúde.** Não usar com lead real antes do parecer jurídico.
- Nunca testado com provedor de STT real.

## 13. Pausa e bloqueio de ligações

Separado do `opt_out` (todos os canais, permanente). Aqui só o **telefone** é afetado; WhatsApp segue liberado.

| Tipo | Quando | Prazo |
|---|---|---|
| `pausa` | "agora não" | 1 ou 2 meses (padrão 2) |
| `bloqueio` | "não me ligue mais" | sem prazo |

Rotas (também sob `/pilot/voice`):

- `POST /voice/contact-blocks` (manager): `{ leadId, kind, source: ligacao|mensagem|outro, months?, callId? }`. A resposta traz `notice`, o texto para **uma pessoa** enviar. O sistema não envia.
- `GET /voice/leads/:leadId/contact-blocks` (viewer): histórico.
- `POST /voice/contact-blocks/:id/notice-sent` (manager): registra que o aviso foi enviado.
- `POST /voice/contact-blocks/:id/revoke` (owner): `{ reason: titular_pediu_contato|registrado_por_engano }`. A linha é mantida.

A ligação é recusada com `telefone_em_pausa` ou `telefone_bloqueado`. O bloqueio vale pelo lead **e** pelo hash do número, por isso sobrevive à eliminação dos dados e a um novo cadastro (depende de `PILOT_PHONE_SALT` não mudar). A análise da conversa devolve `suggestedBlock`; nada é bloqueado sozinho.

Antes de publicar: aplicar a migration 016 (o `deploy.sh` faz isso antes de reiniciar). Opcional: `VOICE_NOTICE_CONTACT`. Pendente de jurídico: prazos, texto do aviso e guarda do hash após a eliminação. Ainda sem tela no painel.
