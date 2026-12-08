"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ErrorState, Skeleton } from "@/components/Block";
import { isManager } from "@/components/voz/voz-api";
import { getJson, sendJson, type ActionMessages } from "@/lib/client";
import { DEMO } from "@/lib/flags";
import { useMe } from "@/lib/hooks";

// Consentimento de ATENDIMENTO do lead: sem ele a API recusa ligar e importar gravação.

type ConsentRow = { purpose: string; legal_basis: string; source: string | null; granted_at: string; revoked_at: string | null };
type Basis = "procedimentos_preliminares" | "consentimento";
type Grant = { legalBasis: Basis; source: string };

const MESSAGES: ActionMessages = {
  network: "Sem conexão com o servidor. Nada foi alterado.",
  fallback: "Não foi possível salvar agora.",
  byStatus: { 401: "Sessão expirada.", 403: "Seu perfil não permite esta ação.", 409: "Este contato não pode receber autorização (pediu para sair ou foi anonimizado)." },
};

// Demonstração (sem API): guarda só na memória da aba, separado por lead.
const demo = new Map<string, ConsentRow[]>();

const day = (iso: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(new Date(iso));
const errorText = (e: unknown) => (e as { userMessage?: string } | null)?.userMessage ?? "Não foi possível salvar agora.";
const field = "min-h-[44px] w-full rounded-lg border border-line bg-card px-3";
const button = "inline-flex min-h-[44px] items-center rounded-full border border-line bg-card px-4 text-sm font-semibold hover:bg-ink/5 disabled:opacity-60";

export function Consent({ leadId, blocked }: { leadId: string; blocked: boolean }) {
  const manager = isManager(useMe().data?.role);
  const client = useQueryClient();
  const key = ["consents", leadId];
  const path = `/api/pilot/leads/${encodeURIComponent(leadId)}/consents`;
  const q = useQuery({ queryKey: key, queryFn: ({ signal }) => (DEMO ? Promise.resolve(demo.get(leadId) ?? []) : getJson<ConsentRow[]>(path, signal)) });
  const onSettled = () => client.invalidateQueries({ queryKey: key });

  const grant = useMutation({
    mutationFn: async (v: Grant) => {
      if (DEMO) {
        demo.set(leadId, [...(demo.get(leadId) ?? []), { purpose: "atendimento", legal_basis: v.legalBasis, source: v.source, granted_at: new Date().toISOString(), revoked_at: null }]);
        return;
      }
      await sendJson("POST", path, { purpose: "atendimento", ...v }, MESSAGES);
    },
    onSettled,
  });
  const revoke = useMutation({
    mutationFn: async () => {
      if (DEMO) {
        demo.set(leadId, (demo.get(leadId) ?? []).map((c) => (c.revoked_at ? c : { ...c, revoked_at: new Date().toISOString() })));
        return;
      }
      await sendJson("POST", `${path}/revoke`, { purpose: "atendimento" }, MESSAGES);
    },
    onSettled,
  });

  if (q.isPending) return <Skeleton className="mt-3 h-12" />;
  if (q.isError && !q.data) return <ErrorState compact error={q.error} onRetry={() => q.refetch()} />;
  const active = q.data?.find((c) => c.purpose === "atendimento" && !c.revoked_at);

  return (
    <div className="mt-3 space-y-2 text-sm">
      {active ? (
        <p>
          <span className="font-semibold">Autorizou o atendimento</span>
          <span className="text-mute"> · registrado em {day(active.granted_at)}{active.source ? ` · ${active.source}` : ""}</span>
        </p>
      ) : (
        <p className="font-semibold text-sinal">Sem autorização de atendimento registrada. Não dá para ligar nem importar gravação.</p>
      )}

      {manager && !active && !blocked && <GrantForm grant={grant} />}

      {manager && active && (
        <details>
          <summary className="min-h-[44px] cursor-pointer py-3 text-mute">A pessoa retirou a autorização</summary>
          <p className="mb-2 text-mute">Novas ligações e importações passam a ser recusadas. As gravações já guardadas continuam até o fim do prazo.</p>
          <button type="button" onClick={() => revoke.mutate()} disabled={revoke.isPending} className={button}>
            {revoke.isPending ? "Registrando…" : "Registrar a retirada"}
          </button>
          {revoke.isError && <p role="alert" className="mt-2 text-bad">{errorText(revoke.error)}</p>}
        </details>
      )}
    </div>
  );
}

function GrantForm({ grant }: { grant: { mutate: (v: Grant) => void; isPending: boolean; isError: boolean; error: unknown } }) {
  const id = useId();
  const [basis, setBasis] = useState<Basis | "">("");
  const [reference, setReference] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const ready = !!basis && reference.trim().length >= 5 && confirmed;

  return (
    <details>
      <summary className="min-h-[44px] cursor-pointer py-3 font-semibold text-brand-ink">Registrar autorização</summary>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) grant.mutate({ legalBasis: basis, source: `painel: ${reference.trim()}` });
        }}
      >
        <fieldset>
          <legend className="mb-1 font-medium">O que aconteceu?</legend>
          {([["procedimentos_preliminares", "A pessoa pediu o contato (formulário, anúncio, mensagem)"], ["consentimento", "A pessoa autorizou quando perguntamos"]] as const).map(([value, label]) => (
            <label key={value} className="flex min-h-[44px] items-center gap-3">
              <input type="radio" name={`${id}-base`} checked={basis === value} onChange={() => setBasis(value)} className="h-4 w-4 accent-[rgb(var(--brand))]" />
              {label}
            </label>
          ))}
        </fieldset>
        <label className="block">
          <span className="mb-1 block font-medium">Onde está a prova?</span>
          <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={150} placeholder="Ex.: mensagem no WhatsApp em 05/12" className={field} />
          <span className="mt-1 block text-xs text-mute">Sem CPF, doença ou outro dado pessoal.</span>
        </label>
        <label className="flex min-h-[44px] items-center gap-3">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="h-4 w-4 accent-[rgb(var(--brand))]" />
          Confirmo que isso aconteceu. O registro fica no meu nome.
        </label>
        <button type="submit" disabled={!ready || grant.isPending} className="inline-flex min-h-[44px] items-center rounded-full bg-brand px-5 text-sm font-semibold text-on-brand disabled:opacity-60">
          {grant.isPending ? "Registrando…" : "Registrar"}
        </button>
        {grant.isError && <p role="alert" className="text-bad">{errorText(grant.error)}</p>}
      </form>
    </details>
  );
}
