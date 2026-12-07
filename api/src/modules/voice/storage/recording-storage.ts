import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { ProviderStatus } from '../voice.types'

/**
 * Onde ficam os áudios que SÃO NOSSOS (importados). Separado do `modules/files`, que publica arquivos com
 * leitura pública: gravação de conversa nunca tem URL pública. O conteúdo já chega cifrado pela aplicação.
 */
export interface RecordingStorage {
  status(): ProviderStatus
  put(key: string, body: Buffer): Promise<void>
  get(key: string): Promise<Buffer>
  /** Idempotente: apagar o que não existe conta como apagado. Lança se não conseguir apagar. */
  delete(key: string): Promise<void>
}

export const R2_VARS = ['VOICE_R2_ENDPOINT', 'VOICE_R2_BUCKET', 'VOICE_R2_ACCESS_KEY_ID', 'VOICE_R2_SECRET_ACCESS_KEY'] as const

export class StorageNotConfiguredError extends Error {
  constructor(public readonly missing: string[]) { super(`Armazenamento de gravações não configurado: ${missing.join(', ')}`) }
}

export class DisabledRecordingStorage implements RecordingStorage {
  constructor(private readonly missing: string[] = [...R2_VARS]) {}
  status(): ProviderStatus { return { provider: 'disabled', configured: false, ready: false, missing: this.missing } }
  async put(): Promise<never> { throw new StorageNotConfiguredError(this.missing) }
  async get(): Promise<never> { throw new StorageNotConfiguredError(this.missing) }
  /** Falha alto de propósito: uma eliminação LGPD não pode dar por apagado o que não alcançou. */
  async delete(): Promise<never> { throw new StorageNotConfiguredError(this.missing) }
}

type S3Like = { send(command: any): Promise<any> }

/** Cloudflare R2 pela API compatível com S3. Sem ACL: o bucket é privado. */
export class R2RecordingStorage implements RecordingStorage {
  constructor(private readonly bucket: string, private readonly s3: S3Like) {}
  status(): ProviderStatus { return { provider: 'r2', configured: true, ready: true, missing: [] } }
  async put(key: string, body: Buffer) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: 'application/octet-stream' }))
  }
  async get(key: string) {
    const out = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
    return Buffer.from(await out.Body.transformToByteArray())
  }
  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
  }
}

export function resolveRecordingStorage(): RecordingStorage {
  const env = (k: string) => (process.env[k] ?? '').trim()
  const missing = R2_VARS.filter((k) => !env(k))
  if (missing.length) return new DisabledRecordingStorage(missing)
  const endpoint = env('VOICE_R2_ENDPOINT').replace(/\/+$/, '')
  if (!endpoint.startsWith('https://')) return new DisabledRecordingStorage(['VOICE_R2_ENDPOINT (precisa ser https://)'])
  return new R2RecordingStorage(env('VOICE_R2_BUCKET'), new S3Client({
    region: 'auto',
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: env('VOICE_R2_ACCESS_KEY_ID'), secretAccessKey: env('VOICE_R2_SECRET_ACCESS_KEY') },
    // O R2 não aceita os checksums que o SDK passou a enviar por padrão.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  }))
}
