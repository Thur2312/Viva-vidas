import { VOICE_SYSTEM_PROMPT } from './gemini-reply-generator'

describe('prompt do agente de voz', () => {
  it('mantém as regras de segurança e o estilo de ligação', () => {
    for (const re of [/assistente virtual/, /dados de saúde/, /atendente humano/, /Não invente preços/, /duas frases curtas/, /parar de ligar/])
      expect(VOICE_SYSTEM_PROMPT).toMatch(re)
    expect(VOICE_SYSTEM_PROMPT.length).toBeLessThan(2200) // prompt curto = primeira palavra mais rápida
  })
})
