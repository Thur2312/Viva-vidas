import { NextResponse } from "next/server";
import { authedFetch, guard, sameOrigin, UpstreamError } from "@/lib/api";
import { MAX_UPLOAD_BYTES } from "@/components/voz/upload-limit";

// Envio de arquivo: o proxy genérico só aceita JSON pequeno, por isso esta rota é separada.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const FIELDS = ["leadId", "recordingNoticeConfirmed", "recordedAt"] as const;
const PASS = [400, 403, 409, 413, 422, 502, 503];

export function POST(req: Request) {
  return guard(async () => {
    if (!sameOrigin(req)) throw new UpstreamError(403, "forbidden_origin");
    // Recusa pelo tamanho declarado antes de ler o corpo (folga para os demais campos do formulário).
    if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES + 64 * 1024) throw new UpstreamError(413, "payload_too_large");
    const incoming = await req.formData().catch(() => null);
    const audio = incoming?.get("audio");
    if (!incoming || !(audio instanceof File)) throw new UpstreamError(400, "arquivo_ausente");
    if (audio.size > MAX_UPLOAD_BYTES) throw new UpstreamError(413, "payload_too_large");

    // Monta o formulário de novo: só os campos conhecidos seguem para a API, e o nome do arquivo não vai junto.
    const form = new FormData();
    for (const k of FIELDS) {
      const v = incoming.get(k);
      if (typeof v === "string" && v && v.length <= 100) form.set(k, v);
    }
    form.set("audio", audio, "gravacao");

    const res = await authedFetch("/voice/recordings/import", { method: "POST", body: form, signal: AbortSignal.timeout(55_000) });
    const j = await res.json().catch(() => null);
    if (res.ok) return NextResponse.json(j ?? {}, { status: res.status, headers: { "cache-control": "no-store" } });
    if (!PASS.includes(res.status)) throw new UpstreamError(res.status >= 500 ? 502 : res.status, `upstream_${res.status}`);
    const raw = Array.isArray(j?.message) ? j.message.join(" ") : j?.message;
    return NextResponse.json(
      { error: typeof j?.code === "string" ? j.code : `upstream_${res.status}`, message: typeof raw === "string" ? raw.slice(0, 300) : undefined },
      { status: res.status, headers: { "cache-control": "no-store" } },
    );
  });
}
