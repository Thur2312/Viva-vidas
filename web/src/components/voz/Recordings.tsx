"use client";

import { Upload } from "lucide-react";
import { useId, useState } from "react";
import { ErrorState, Skeleton } from "@/components/Block";
import { usePrivacy } from "@/components/Providers";
import { dateTime } from "@/lib/format";
import { useMe } from "@/lib/hooks";
import { DEMO } from "@/lib/flags";
import { useAnalysis, useRecordingActions, useRecordings, useTranscript, type Analysis, type Recording, type Signal } from "./recordings-api";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL } from "./upload-limit";
import { isManager } from "./voz-api";

const errorText = (e: unknown) => (e as { userMessage?: string } | null)?.userMessage ?? "Não foi possível concluir agora.";
const button = "inline-flex min-h-[44px] items-center gap-2 rounded-full border border-line bg-card px-4 text-sm font-semibold hover:bg-ink/5 disabled:opacity-60";
const field = "min-h-[44px] w-full rounded-lg border border-line bg-card px-3";

const SIGNAL: Record<Signal, string> = {
  pediu_para_parar: "Pediu para parar de ligar",
  sem_interesse: "Disse não ter interesse",
  objecao_repetida: "Repetiu a mesma objeção",
  terminou_em_objecao: "A conversa terminou em uma objeção",
  respostas_curtas: "Terminou respondendo com poucas palavras",
  participacao_caiu: "Falou bem menos no fim",
};
const CATEGORY: Record<string, string> = {
  preco: "Preço", pensar: "Quer pensar", ja_tenho: "Já tem plano", carencia: "Carência ou cobertura",
  confianca: "Desconfiança", sem_interesse: "Sem interesse", momento: "Sem tempo",
};
// "superada" no servidor significa apenas que o assunto mudou: a tela não promete mais do que isso.
const RESULT = { superada: "depois mudou de assunto", insistiu: "o contato insistiu", encerrou: "a conversa parou aí" } as const;

/** Gravações do lead (só gestor e dono: a transcrição pode conter dado de saúde). */
export function Recordings({ leadId, canImport }: { leadId: string; canImport: boolean }) {
  const id = useId();
  const manager = isManager(useMe().data?.role);
  const q = useRecordings(leadId, manager);
  const actions = useRecordingActions(leadId);
  if (!manager) return null;

  return (
    <section aria-labelledby={`${id}-t`}>
      <h3 id={`${id}-t`} className="mb-2 text-xs font-semibold uppercase tracking-wider text-mute">Gravações</h3>
      <div className="space-y-3 text-sm">
        {DEMO && <p className="font-semibold text-sinal">Demonstração: o áudio não é enviado, e a transcrição e a análise são um exemplo inventado.</p>}
        {q.isPending ? (
          <Skeleton className="h-16" />
        ) : q.isError && !q.data ? (
          <ErrorState compact error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data?.length ? (
          <p className="text-mute">Nenhuma gravação deste lead.</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {q.data.map((r) => <Item key={r.id} r={r} transcribe={actions.transcribe} />)}
          </ul>
        )}
        {canImport && <ImportForm key={q.data?.length ?? 0} importFile={actions.importFile} />}
      </div>
    </section>
  );
}

type Actions = ReturnType<typeof useRecordingActions>;

function Item({ r, transcribe }: { r: Recording; transcribe: Actions["transcribe"] }) {
  const [open, setOpen] = useState(false);
  const mine = transcribe.variables === r.id;
  const canTranscribe = r.has_recording && (r.transcript_status === "none" || r.transcript_status === "failed" || r.transcript_status === "disabled");

  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          <span className="tabular font-medium">{dateTime(r.requested_at)}</span>
          <span className="text-mute">
            {r.mode === "imported" ? " · importada" : ""}
            {!r.has_recording ? " · áudio apagado ou não guardado" : r.transcript_status === "pending" ? " · transcrevendo…" : r.transcript_status === "failed" ? " · a transcrição falhou" : ""}
          </span>
        </p>
        {canTranscribe && (
          <button type="button" onClick={() => transcribe.mutate(r.id)} disabled={mine && transcribe.isPending} className={button}>
            {r.transcript_status === "failed" ? "Tentar de novo" : "Transcrever"}
          </button>
        )}
        {r.transcript_status === "done" && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={button}>{open ? "Fechar análise" : "Ver análise"}</button>
        )}
      </div>
      {mine && transcribe.isError && <p role="alert" className="mt-1 text-bad">{errorText(transcribe.error)}</p>}
      {open && <AnalysisView callId={r.id} />}
    </li>
  );
}

function AnalysisView({ callId }: { callId: string }) {
  const id = useId();
  const { hide } = usePrivacy();
  const [speaker, setSpeaker] = useState<string | null>(null);
  const q = useAnalysis(callId, speaker, true);
  const blur = hide ? "sensitive" : "";

  if (q.isPending) return <Skeleton className="mt-3 h-24" />;
  if (q.isError) return <ErrorState compact error={q.error} onRetry={() => q.refetch()} />;
  const a: Analysis = q.data;

  if (!a.speakersSeparated)
    return (
      <div className="mt-3">
        <p className="text-mute">A transcrição não conseguiu separar as vozes, então não há análise do contato.</p>
        <FullTranscript callId={callId} speakers={[]} leadSpeaker={null} />
      </div>
    );

  return (
    <div className="mt-3 space-y-3 border-l-2 border-line pl-3">
      <fieldset>
        <legend className="mb-1 font-medium">Qual dessas vozes é do contato?</legend>
        {hide && <p className="text-mute">Os trechos estão ocultos. Para ler e reconhecer a voz, clique no ícone de olho no topo.</p>}
        {a.speakers.map((s, i) => (
          <label key={s.speaker} className="flex min-h-[44px] items-start gap-3 py-2">
            <input type="radio" name={`${id}-voz`} checked={a.leadSpeaker === s.speaker} onChange={() => setSpeaker(s.speaker)} className="mt-1 h-4 w-4 accent-[rgb(var(--brand))]" />
            <span>
              <span className="font-medium">Voz {i + 1}</span>
              <span className="text-mute"> · {Math.round(s.share * 100)}% da conversa{s.wordsPerMinute ? ` · ${s.wordsPerMinute} palavras por minuto` : ""}</span>
              <span className={`block text-mute ${blur}`}>“{s.sample}”</span>
            </span>
          </label>
        ))}
      </fieldset>

      {a.lead && (
        <>
          {a.suggestedBlock && (
            <p role="status" className="font-semibold text-sinal">
              {a.suggestedBlock === "bloqueio" ? "O contato parece ter pedido para não receber mais ligações." : "O contato parece sem interesse agora."} Confira a conversa e, se for o caso, registre em “Ligações”.
            </p>
          )}
          <List title="Sinais" empty="Nenhum sinal de alerta encontrado." items={a.lead.signals.map((s) => SIGNAL[s] ?? s)} />
          <List title="Perguntas do contato" empty="Nenhuma pergunta identificada." items={a.lead.questions} className={blur} />
          <List title="Objeções" empty="Nenhuma objeção identificada." items={a.lead.objections.map((o) => `${CATEGORY[o.category] ?? o.category}: “${o.leadText}” (${RESULT[o.result]})`)} className={blur} />
          <p className="text-xs text-mute">A análise procura palavras, não entende a frase. Use como pista e confira.</p>
        </>
      )}
      <FullTranscript callId={callId} speakers={a.speakers.map((s) => s.speaker)} leadSpeaker={a.leadSpeaker} />
      {a.containsSensitive && <p className="text-xs text-mute">Esta conversa pode conter informação de saúde.</p>}
    </div>
  );
}

function FullTranscript({ callId, speakers, leadSpeaker }: { callId: string; speakers: string[]; leadSpeaker: string | null }) {
  const { hide } = usePrivacy();
  const [open, setOpen] = useState(false);
  const q = useTranscript(callId, open);
  const who = (s: string | null) => (leadSpeaker && s === leadSpeaker ? "Contato" : s && speakers.includes(s) ? `Voz ${speakers.indexOf(s) + 1}` : "Voz");

  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="min-h-[44px] font-semibold text-brand-ink">
        {open ? "Fechar conversa completa" : "Ver conversa completa"}
      </button>
      {open &&
        (q.isPending ? (
          <Skeleton className="h-24" />
        ) : q.isError ? (
          <ErrorState compact error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data.length ? (
          <p className="text-mute">A transcrição não está mais disponível.</p>
        ) : (
          <ol className="max-h-80 space-y-2 overflow-y-auto" tabIndex={0} aria-label="Conversa completa">
            {q.data.map((s, i) => (
              <li key={i}>
                <span className="font-medium">{who(s.speaker)}: </span>
                <span className={hide ? "sensitive" : ""}>{s.text}</span>
              </li>
            ))}
          </ol>
        ))}
    </div>
  );
}

function List({ title, items, empty, className = "" }: { title: string; items: string[]; empty: string; className?: string }) {
  return (
    <div>
      <p className="font-medium">{title}</p>
      {items.length ? (
        <ul className={`list-disc pl-5 ${className}`}>{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
      ) : (
        <p className="text-mute">{empty}</p>
      )}
    </div>
  );
}

function ImportForm({ importFile }: { importFile: Actions["importFile"] }) {
  const [file, setFile] = useState<File | null>(null);
  const [day, setDay] = useState("");
  const [noticed, setNoticed] = useState(false);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const tooBig = !!file && file.size > MAX_UPLOAD_BYTES;

  return (
    <details>
      <summary className="min-h-[44px] cursor-pointer py-3 font-semibold text-brand-ink">Importar gravação</summary>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!file || tooBig || !noticed) return;
          // Hoje (ou vazio) = agora; um dia anterior vai como meio-dia de Brasília.
          importFile.mutate({ file, recordedAt: day && day < today ? `${day}T12:00:00-03:00` : undefined });
        }}
      >
        <label className="block">
          <span className="mb-1 block font-medium">Áudio (mp3, wav, m4a ou ogg, até {MAX_UPLOAD_LABEL})</span>
          <input type="file" accept="audio/*,.mp3,.wav,.m4a,.mp4,.ogg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="min-h-[44px] w-full py-2" />
        </label>
        {tooBig && <p role="alert" className="text-bad">Este arquivo passa de {MAX_UPLOAD_LABEL}. Envie um trecho menor ou com qualidade mais baixa.</p>}
        <label className="block">
          <span className="mb-1 block font-medium">Dia da conversa (vazio = hoje)</span>
          <input type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} className={field} />
        </label>
        <label className="flex min-h-[44px] items-center gap-3">
          <input type="checkbox" checked={noticed} onChange={(e) => setNoticed(e.target.checked)} className="h-4 w-4 accent-[rgb(var(--brand))]" />
          Confirmo que o contato foi avisado de que a conversa era gravada.
        </label>
        <button type="submit" disabled={!file || tooBig || !noticed || importFile.isPending} className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-brand px-5 text-sm font-semibold text-on-brand disabled:opacity-60">
          <Upload size={16} aria-hidden="true" />
          {importFile.isPending ? "Enviando…" : "Importar"}
        </button>
        {importFile.isError && <p role="alert" className="text-bad">{errorText(importFile.error)}</p>}
      </form>
    </details>
  );
}
