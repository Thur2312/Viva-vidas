"use client";

import { Check, Copy } from "lucide-react";
import { useId, useState } from "react";
import { ErrorState, Skeleton } from "@/components/Block";
import { usePrivacy } from "@/components/Providers";
import { useMe } from "@/lib/hooks";
import { DEMO } from "@/lib/flags";
import { isActive, useBlockActions, useContactBlocks, type BlockKind, type BlockSource, type ContactBlock, type RevokeReason } from "./contact-blocks-api";
import { isManager } from "./voz-api";

const day = (iso: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(new Date(iso));
const SOURCE: Record<BlockSource, string> = { ligacao: "em uma ligação", mensagem: "por mensagem", outro: "por outro meio" };
const REASON: Record<RevokeReason, string> = { titular_pediu_contato: "o contato pediu para voltar a ser ligado", registrado_por_engano: "registrado por engano" };

const errorText = (e: unknown) => (e as { userMessage?: string } | null)?.userMessage ?? "Não foi possível salvar agora.";
const primary = "inline-flex min-h-[44px] items-center gap-2 rounded-full bg-brand px-5 text-sm font-semibold text-on-brand disabled:opacity-60";
const secondary = "inline-flex min-h-[44px] items-center gap-2 rounded-full border border-line bg-card px-4 text-sm font-semibold hover:bg-ink/5 disabled:opacity-60";
const field = "min-h-[44px] w-full rounded-lg border border-line bg-card px-3";

/** Ligações dentro do lead: diz se pode ligar e registra o pedido de pausa ou bloqueio. Não afeta o WhatsApp. */
export function ContactBlocks({ leadId, optOut, anonymized }: { leadId: string; optOut: boolean; anonymized: boolean }) {
  const id = useId();
  const role = useMe().data?.role;
  const canRegister = isManager(role);
  const canRevoke = DEMO || role === "owner";
  const q = useContactBlocks(leadId);
  const actions = useBlockActions(leadId);

  const list = q.data ?? [];
  const active = list.filter((b) => isActive(b));
  // Bloqueio sem prazo vale mais que pausa; entre pausas, a que termina por último.
  const current = active.find((b) => b.kind === "bloqueio") ?? [...active].sort((a, b) => (b.until ?? "").localeCompare(a.until ?? ""))[0];
  const history = list.filter((b) => b !== current);

  return (
    <section aria-labelledby={`${id}-t`}>
      <h3 id={`${id}-t`} className="mb-2 text-xs font-semibold uppercase tracking-wider text-mute">Ligações</h3>
      {q.isPending ? (
        <Skeleton className="h-20" />
      ) : q.isError && !q.data ? (
        <ErrorState compact error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="space-y-3 text-sm">
          <p role="status" className={`font-semibold ${current || optOut ? "text-sinal" : "text-ink"}`}>
            {optOut
              ? "Não ligar: o contato saiu de todos os canais (opt-out)."
              : current?.kind === "bloqueio"
                ? "Não ligar: o contato pediu para não receber mais ligações."
                : current
                  ? `Não ligar até ${day(current.until!)}.`
                  : "Nenhum pedido para não receber ligações."}
          </p>

          {current && (
            <ActiveBlock block={current} canRegister={canRegister} canRevoke={canRevoke} actions={actions} />
          )}

          {!optOut && !anonymized && canRegister && current?.kind !== "bloqueio" && (
            <RegisterForm key={list.length} create={actions.create} />
          )}

          {history.length > 0 && (
            <details>
              <summary className="min-h-[44px] cursor-pointer py-3 text-mute">Pedidos anteriores ({history.length})</summary>
              <ul className="space-y-2 border-l border-line pl-4">
                {history.map((b) => (
                  <li key={b.id}>
                    <p className="font-medium">{b.kind === "bloqueio" ? "Bloqueio" : `Pausa até ${day(b.until!)}`}</p>
                    <p className="text-xs text-mute">
                      Registrado em {day(b.created_at)}, {SOURCE[b.source]}
                      {b.revoked_at ? `. Desfeito em ${day(b.revoked_at)}${b.revoke_reason ? `: ${REASON[b.revoke_reason]}` : ""}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

type Actions = ReturnType<typeof useBlockActions>;

function ActiveBlock({ block, canRegister, canRevoke, actions }: { block: ContactBlock; canRegister: boolean; canRevoke: boolean; actions: Actions }) {
  const { hide } = usePrivacy();
  const [copied, setCopied] = useState<"ok" | "erro" | null>(null);
  const [reason, setReason] = useState<RevokeReason | "">("");

  const copy = () => {
    navigator.clipboard.writeText(block.notice!).then(() => setCopied("ok"), () => setCopied("erro"));
  };

  return (
    <div className="space-y-3 border-l-2 border-sinal pl-3">
      <p className="text-mute">Pedido feito {SOURCE[block.source]}, registrado em {day(block.created_at)}. O WhatsApp continua liberado.</p>

      {block.notice ? (
        <div className="space-y-2">
          <p className="font-medium">Aviso para enviar ao contato</p>
          <p className={`select-all rounded-lg border border-line bg-card p-3 ${hide ? "sensitive" : ""}`}>{block.notice}</p>
          <p className="text-xs text-mute">O sistema não envia. Copie e mande pelo WhatsApp ou e-mail.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={copy} className={secondary}>
              {copied === "ok" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              {copied === "ok" ? "Copiado" : "Copiar aviso"}
            </button>
            {canRegister && (
              <button type="button" onClick={() => actions.noticeSent.mutate(block.id)} disabled={actions.noticeSent.isPending} className={secondary}>
                {actions.noticeSent.isPending ? "Salvando…" : "Já enviei"}
              </button>
            )}
          </div>
          {copied === "erro" && <p role="alert" className="text-bad">O navegador não deixou copiar. Selecione o texto e copie.</p>}
          {actions.noticeSent.isError && <p role="alert" className="text-bad">{errorText(actions.noticeSent.error)}</p>}
        </div>
      ) : block.notice_sent_at ? (
        <p className="text-ok">Aviso enviado em {day(block.notice_sent_at)}.</p>
      ) : null}

      {canRevoke && (
        <details>
          <summary className="min-h-[44px] cursor-pointer py-3 text-mute">Desfazer este pedido</summary>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason) actions.revoke.mutate({ id: block.id, reason });
            }}
          >
            <label className="min-w-[220px] flex-1">
              <span className="mb-1 block font-medium">Motivo</span>
              <select value={reason} onChange={(e) => setReason(e.target.value as RevokeReason | "")} className={field}>
                <option value="">Escolha o motivo</option>
                <option value="titular_pediu_contato">O contato pediu para voltar a ser ligado</option>
                <option value="registrado_por_engano">Registrei por engano</option>
              </select>
            </label>
            <button type="submit" disabled={!reason || actions.revoke.isPending} className={secondary}>
              {actions.revoke.isPending ? "Desfazendo…" : "Liberar ligações"}
            </button>
            {actions.revoke.isError && <p role="alert" className="w-full text-bad">{errorText(actions.revoke.error)}</p>}
          </form>
        </details>
      )}
    </div>
  );
}

const CHOICES = [
  { value: "pausa-1", label: "Agora não: pausar por 1 mês" },
  { value: "pausa-2", label: "Agora não: pausar por 2 meses" },
  { value: "bloqueio", label: "Não ligar mais (sem prazo)" },
] as const;

function RegisterForm({ create }: { create: Actions["create"] }) {
  const [choice, setChoice] = useState<(typeof CHOICES)[number]["value"] | "">("");
  const [source, setSource] = useState<BlockSource>("ligacao");
  const [confirmed, setConfirmed] = useState(false);
  const permanent = choice === "bloqueio";

  return (
    <details>
      <summary className="min-h-[44px] cursor-pointer py-3 font-semibold text-brand-ink">Registrar pedido para não ligar</summary>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!choice || (permanent && !confirmed)) return;
          const kind: BlockKind = permanent ? "bloqueio" : "pausa";
          create.mutate({ kind, source, ...(permanent ? {} : { months: choice === "pausa-1" ? 1 : 2 }) });
        }}
      >
        <fieldset>
          <legend className="mb-1 font-medium">O que ele pediu?</legend>
          {CHOICES.map((c) => (
            <label key={c.value} className="flex min-h-[44px] items-center gap-3">
              <input type="radio" name="pedido" value={c.value} checked={choice === c.value} onChange={() => { setChoice(c.value); setConfirmed(false); }} className="h-4 w-4 accent-[rgb(var(--brand))]" />
              {c.label}
            </label>
          ))}
        </fieldset>
        <label className="block">
          <span className="mb-1 block font-medium">Onde ele pediu?</span>
          <select value={source} onChange={(e) => setSource(e.target.value as BlockSource)} className={field}>
            <option value="ligacao">Em uma ligação</option>
            <option value="mensagem">Por mensagem</option>
            <option value="outro">Outro meio</option>
          </select>
        </label>
        {permanent && (
          <label className="flex min-h-[44px] items-center gap-3">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="h-4 w-4 accent-[rgb(var(--brand))]" />
            Confirmo: sem prazo, e só o dono da conta consegue desfazer.
          </label>
        )}
        <button type="submit" disabled={!choice || (permanent && !confirmed) || create.isPending} className={primary}>
          {create.isPending ? "Registrando…" : "Registrar pedido"}
        </button>
        {create.isError && <p role="alert" className="text-bad">{errorText(create.error)}</p>}
      </form>
    </details>
  );
}
