/** Teto do arquivo importado. Fica em memória durante o envio: não aumentar sem trocar para streaming. */
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024

/** O que o interceptor de upload entrega e o serviço usa. */
export interface UploadedAudio { buffer: Buffer; size: number }

/**
 * Tipo do áudio pelos primeiros bytes ("magic bytes"). Nome e Content-Type vêm do cliente e podem mentir.
 * Devolve null para o que não for mp3, wav, m4a ou ogg.
 */
export function sniffAudioMime(b: Buffer): 'audio/mpeg' | 'audio/wav' | 'audio/mp4' | 'audio/ogg' | null {
  if (b.length < 12) return null
  const ascii = (from: number, to: number) => b.toString('latin1', from, to)
  if (ascii(0, 3) === 'ID3') return 'audio/mpeg'
  // quadro MPEG sem ID3: 11 bits de sincronismo e camada III
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) === 0x02) return 'audio/mpeg'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav'
  if (ascii(4, 8) === 'ftyp' && ['M4A ', 'mp42', 'mp41', 'isom', 'iso2', '3gp4', '3gp5'].includes(ascii(8, 12))) return 'audio/mp4'
  if (ascii(0, 4) === 'OggS') return 'audio/ogg'
  return null
}
