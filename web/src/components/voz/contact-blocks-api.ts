"use client";
// Pausa e bloqueio de ligações. Fala só com o BFF.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getJson, sendJson, type ActionMessages } from "@/lib/client";
import { DEMO } from "@/lib/flags";

export type BlockKind = "pausa" | "bloqueio";
export type BlockSource = "ligacao" | "mensagem" | "outro";
export type RevokeReason = "titular_pediu_contato" | "registrado_por_engano";

export type ContactBlock = {
  id: string;
  kind: BlockKind;
  until: string | null;
  source: BlockSource;
  created_at: string;
  notice_sent_at: string | null;
  revoked_at: string | null;
  revoke_reason: RevokeReason | null;
  /** Texto para uma pessoa enviar; null depois de enviado ou desfeito. */
  notice: string | null;
};

export type NewBlock = { kind: BlockKind; source: BlockSource; months?: 1 | 2 };

export const isActive = (b: ContactBlock, now = Date.now()) => !b.revoked_at && (b.until === null || new Date(b.until).getTime() > now);

const MESSAGES: ActionMessages = {
  network: "Sem conexão com o servidor. Nada foi alterado.",
  fallback: "Não foi possível salvar agora.",
  byStatus: { 401: "Sessão expirada.", 403: "Seu perfil não permite esta ação." },
};

// Demonstração (sem API): guarda só na memória da aba, separado por lead.
const demo = new Map<string, ContactBlock[]>();
const demoList = (leadId: string) => demo.get(leadId) ?? [];
const demoCreate = (leadId: string, v: NewBlock) => {
  const list = demoList(leadId);
  const until = v.kind === "pausa" ? new Date(Date.now() + (v.months ?? 2) * 30 * 86_400_000).toISOString() : null;
  demo.set(leadId, [{
    id: `demo-${leadId}-${list.length + 1}`, kind: v.kind, until, source: v.source, created_at: new Date().toISOString(),
    notice_sent_at: null, revoked_at: null, revoke_reason: null, notice: "Texto de demonstração do aviso ao contato.",
  }, ...list]);
};
const demoUpdate = (leadId: string, id: string, patch: Partial<ContactBlock>) => {
  demo.set(leadId, demoList(leadId).map((b) => (b.id === id ? { ...b, ...patch, notice: null } : b)));
};

export function useContactBlocks(leadId: string) {
  return useQuery({
    queryKey: ["voz", "blocks", leadId],
    queryFn: ({ signal }) => (DEMO ? Promise.resolve(demoList(leadId)) : getJson<ContactBlock[]>(`/api/pilot/voice/leads/${encodeURIComponent(leadId)}/contact-blocks`, signal)),
    staleTime: 10_000,
  });
}

export function useBlockActions(leadId: string) {
  const client = useQueryClient();
  const onSettled = () => client.invalidateQueries({ queryKey: ["voz", "blocks", leadId] });
  const post = (path: string, body: unknown) => sendJson("POST", `/api/pilot/voice/${path}`, body, MESSAGES);
  return {
    create: useMutation({ mutationFn: async (v: NewBlock) => (DEMO ? demoCreate(leadId, v) : void (await post("contact-blocks", { leadId, ...v }))), onSettled }),
    noticeSent: useMutation({
      mutationFn: async (id: string) => (DEMO ? demoUpdate(leadId, id, { notice_sent_at: new Date().toISOString() }) : void (await post(`contact-blocks/${id}/notice-sent`, {}))),
      onSettled,
    }),
    revoke: useMutation({
      mutationFn: async (v: { id: string; reason: RevokeReason }) =>
        DEMO ? demoUpdate(leadId, v.id, { revoked_at: new Date().toISOString(), revoke_reason: v.reason }) : void (await post(`contact-blocks/${v.id}/revoke`, { reason: v.reason })),
      onSettled,
    }),
  };
}
