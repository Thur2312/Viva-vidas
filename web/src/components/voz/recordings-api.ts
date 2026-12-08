"use client";
// Gravações de um lead: importar, transcrever e ler a análise. Fala só com o BFF.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionError, getJson, goLogin, sendJson, type ActionMessages } from "@/lib/client";
import { DEMO } from "@/lib/flags";
import type { CallDetail, CallRow, CallsPage, Segment } from "./voz-api";

export type Recording = CallRow & { mode?: "operator" | "agent" | "imported" };

export type Speaker = { speaker: string; words: number; share: number; wordsPerMinute: number | null; sample: string };
export type Signal = "pediu_para_parar" | "sem_interesse" | "objecao_repetida" | "terminou_em_objecao" | "respostas_curtas" | "participacao_caiu";
export type Objection = { turnIndex: number; category: string; leadText: string; result: "superada" | "insistiu" | "encerrou" };
export type Analysis = {
  speakers: Speaker[];
  speakersSeparated: boolean;
  leadSpeaker: string | null;
  lead: { questions: string[]; objections: Objection[]; signals: Signal[] } | null;
  suggestedBlock: "pausa" | "bloqueio" | null;
  containsSensitive: boolean;
};

// ───── Demonstração (sem API): nada é enviado; guarda só na memória da aba. ─────
const demo = new Map<string, Recording[]>();
const demoList = (leadId: string) => demo.get(leadId) ?? [];
const demoAnalysis = (leadSpeaker: string | null): Analysis => ({
  speakers: [
    { speaker: "speaker_0", words: 52, share: 0.6, wordsPerMinute: 150, sample: "Bom dia, posso falar sobre o seu plano de saúde?" },
    { speaker: "speaker_1", words: 35, share: 0.4, wordsPerMinute: 130, sample: "Pode falar. Quanto custa?" },
  ],
  speakersSeparated: true,
  leadSpeaker,
  lead: leadSpeaker
    ? { questions: ["Quanto custa?"], objections: [{ turnIndex: 1, category: "preco", leadText: "Acho caro.", result: "superada" }], signals: ["sem_interesse"] }
    : null,
  suggestedBlock: leadSpeaker ? "pausa" : null,
  containsSensitive: false,
});

export function useRecordings(leadId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["voz", "recordings", leadId],
    enabled,
    queryFn: async ({ signal }) => {
      if (DEMO) return demoList(leadId);
      const page = await getJson<CallsPage>(`/api/pilot/voice/calls?leadId=${encodeURIComponent(leadId)}&pageSize=50`, signal);
      return (page.data as Recording[]).filter((c) => c.has_recording || c.mode === "imported");
    },
    staleTime: 10_000,
    // Só consulta sozinho enquanto alguma transcrição estiver em andamento.
    refetchInterval: (q) => (q.state.data?.some((c) => c.transcript_status === "pending") ? 4000 : false),
  });
}

export function useAnalysis(callId: string, leadSpeaker: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["voz", "analysis", callId, leadSpeaker],
    enabled,
    queryFn: ({ signal }) =>
      DEMO
        ? Promise.resolve(demoAnalysis(leadSpeaker))
        : getJson<Analysis>(`/api/pilot/voice/calls/${callId}/analysis${leadSpeaker ? `?leadSpeaker=${encodeURIComponent(leadSpeaker)}` : ""}`, signal),
    // Cada leitura fica registrada na auditoria: não repetir à toa.
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

const demoSegments: Segment[] = [
  { start: 0, end: 5, speaker: "speaker_0", text: "Bom dia, posso falar sobre o seu plano de saúde?" },
  { start: 5, end: 8, speaker: "speaker_1", text: "Pode falar. Quanto custa?" },
  { start: 8, end: 14, speaker: "speaker_0", text: "Depende do perfil. Posso montar um estudo sem compromisso." },
  { start: 14, end: 17, speaker: "speaker_1", text: "Acho caro." },
];

/** Texto inteiro da conversa. Só é pedido quando a pessoa abre: cada leitura fica na auditoria. */
export function useTranscript(callId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["voz", "transcript", callId],
    enabled,
    queryFn: async ({ signal }) =>
      DEMO ? demoSegments : (await getJson<CallDetail>(`/api/pilot/voice/calls/${callId}`, signal)).transcript?.segments ?? [],
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

const MESSAGES: ActionMessages = {
  network: "Sem conexão com o servidor. Nada foi enviado.",
  fallback: "Não foi possível concluir agora.",
  byStatus: { 401: "Sessão expirada.", 403: "Seu perfil não permite esta ação.", 413: "Arquivo grande demais." },
  byCode: {
    armazenamento_nao_configurado: "O armazenamento de gravações ainda não está configurado no servidor.",
    transcricao_nao_configurada: "A transcrição ainda não está configurada no servidor.",
  },
};

async function upload(form: FormData): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/pilot/voice/recordings/import", { method: "POST", credentials: "same-origin", body: form });
  } catch {
    throw new ActionError(0, "network", MESSAGES.network);
  }
  if (res.ok) return;
  if (res.status === 401) goLogin();
  const j = await res.json().catch(() => null);
  const code = typeof j?.error === "string" ? j.error : `http_${res.status}`;
  const server = typeof j?.message === "string" ? j.message : "";
  throw new ActionError(res.status, code, MESSAGES.byCode?.[code] ?? (server || MESSAGES.byStatus?.[res.status] || MESSAGES.fallback));
}

export function useRecordingActions(leadId: string) {
  const client = useQueryClient();
  const onSettled = () => client.invalidateQueries({ queryKey: ["voz", "recordings", leadId] });
  return {
    importFile: useMutation({
      mutationFn: async (v: { file: File; recordedAt?: string }) => {
        if (DEMO) {
          const now = new Date().toISOString();
          demo.set(leadId, [{
            id: `demo-${leadId}-${demoList(leadId).length + 1}`, lead_id: leadId, lead_name: null, phone_masked: null, direction: "outbound",
            status: "completed", failure_reason: null, requested_at: v.recordedAt ?? now, started_at: now, answered_at: now, ended_at: null,
            duration_sec: null, has_recording: true, recording_consent: true, transcript_status: "none", retention_until: null, cost_cents: null, mode: "imported",
          }, ...demoList(leadId)]);
          return;
        }
        const form = new FormData();
        form.set("leadId", leadId);
        form.set("recordingNoticeConfirmed", "true");
        if (v.recordedAt) form.set("recordedAt", v.recordedAt);
        form.set("audio", v.file);
        await upload(form);
      },
      onSettled,
    }),
    transcribe: useMutation({
      mutationFn: async (callId: string) => {
        if (DEMO) {
          demo.set(leadId, demoList(leadId).map((c) => (c.id === callId ? { ...c, transcript_status: "done" as const } : c)));
          return;
        }
        await sendJson("POST", `/api/pilot/voice/calls/${callId}/transcribe`, {}, MESSAGES);
      },
      onSettled,
    }),
  };
}
