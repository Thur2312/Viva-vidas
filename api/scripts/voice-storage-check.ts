/**
 * Teste manual do armazenamento de gravações: grava um arquivo falso cifrado no bucket, lê, decifra, apaga e
 * confere que sumiu. Não usa banco e não envia dado real. Rodar: npm run voice:storage-check
 */
import 'dotenv/config'
import { randomBytes, randomUUID } from 'crypto'
import { CryptoService } from '../src/modules/pilot/compliance/crypto.service'
import { resolveRecordingStorage } from '../src/modules/voice/storage/recording-storage'

/** Só o nome e o status HTTP: a mensagem do SDK pode trazer endereço e identificador da chave. */
const describe = (e: any) => `${e?.name ?? 'Erro'}${e?.$metadata?.httpStatusCode ? ` (HTTP ${e.$metadata.httpStatusCode})` : ''}`

async function main() {
  const storage = resolveRecordingStorage()
  const status = storage.status()
  if (!status.ready) throw new Error(`Faltam variáveis no api/.env: ${status.missing.join(', ')}`)

  const crypto = new CryptoService()
  const original = randomBytes(2048)
  const sealed = crypto.encryptBytes(original)
  const key = `teste/${randomUUID()}`

  await storage.put(key, sealed)
  console.log('1. gravou o arquivo cifrado')
  try {
    const back = await storage.get(key)
    if (back.includes(original)) throw new Error('o arquivo no bucket está em claro')
    if (!crypto.decryptBytes(back).equals(original)) throw new Error('o conteúdo lido é diferente do gravado')
    console.log('2. leu e decifrou: conteúdo idêntico')
  } finally {
    await storage.delete(key)
    console.log('3. apagou')
  }

  const gone = await storage.get(key).then(() => false, (e) => e?.name === 'NoSuchKey')
  if (!gone) throw new Error('não confirmei que o arquivo sumiu')
  console.log('4. confirmado: o arquivo não existe mais\nArmazenamento OK.')
}

main().catch((e) => {
  console.error(`Falhou: ${e?.$metadata ? describe(e) : e?.message ?? describe(e)}`)
  process.exit(1)
})
