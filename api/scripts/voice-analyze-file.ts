/**
 * Teste manual: transcreve um arquivo de áudio (ElevenLabs) e mostra a leitura da conversa. Não usa banco nem R2.
 * ENVIA O ÁUDIO a um provedor externo e tem custo: só use gravação de teste, com dados inventados.
 *
 *   npm run voice:analyze -- "C:\caminho\audio.mp4"            transcreve e mostra os falantes
 *   npm run voice:analyze -- "C:\caminho\audio.mp4" speaker_1  mostra também a leitura do lead
 *
 * A transcrição fica em <audio>.transcricao.json, ao lado do áudio, e é reaproveitada. Para refazer, apague o arquivo.
 */
import 'dotenv/config'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { analyzeConversation } from '../src/modules/voice/analysis/conversation-analysis'
import { sniffAudioMime } from '../src/modules/voice/audio-file'
import { ElevenLabsStt, SttResult } from '../src/modules/voice/providers/stt'

async function main() {
  const [file, leadSpeaker] = process.argv.slice(2)
  if (!file) throw new Error('Informe o caminho do áudio: npm run voice:analyze -- "C:\\caminho\\audio.mp4"')
  const cache = `${file}.transcricao.json`

  let result: SttResult
  if (existsSync(cache)) {
    result = JSON.parse(readFileSync(cache, 'utf8'))
    console.log(`Transcrição reaproveitada de ${cache}`)
  } else {
    const audio = readFileSync(file)
    const mime = sniffAudioMime(audio)
    if (!mime) throw new Error('Formato não aceito. Use mp3, wav, m4a, mp4 de áudio ou ogg.')
    const stt = new ElevenLabsStt()
    if (!stt.status().ready) throw new Error('Preencha STT_API_KEY no arquivo api/.env')
    console.log('Enviando o áudio para a ElevenLabs...')
    result = await stt.transcribe(audio, { mime, language: 'pt' })
    writeFileSync(cache, JSON.stringify(result, null, 2), 'utf8')
  }

  console.log('\n=== TRANSCRIÇÃO ===')
  for (const s of result.segments) console.log(`[${s.speaker ?? '?'}] ${s.text}`)

  const analysis = analyzeConversation(result.segments, leadSpeaker)
  console.log('\n=== FALANTES ===')
  console.table(analysis.speakers.map(({ sample: _sample, ...s }) => s))
  if (!analysis.speakersSeparated) console.log('A transcrição NÃO separou as vozes: não há leitura do lead.')
  else if (!analysis.lead) console.log(`Quem é o cliente? Rode de novo informando: ${analysis.speakers.map((s) => s.speaker).join(' ou ')}`)
  else {
    console.log(`\n=== LEITURA DO CLIENTE (${analysis.leadSpeaker}) ===`)
    console.log('Perguntas:', analysis.lead.questions)
    console.log('Objeções:', analysis.lead.objections.map((o) => `${o.category} (${o.result}): ${o.leadText}`))
    console.log('Pediu para parar:', analysis.lead.stopRequested ? 'SIM' : 'não')
    console.log('Sinais:', analysis.lead.signals)
  }
}

main().catch((e) => {
  console.error(`Erro: ${e instanceof Error ? e.message : 'desconhecido'}`)
  process.exit(1)
})
