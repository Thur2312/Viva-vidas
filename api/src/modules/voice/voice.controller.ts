import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { Throttle } from '@nestjs/throttler'
import { NoTenant } from '../auth/no-tenant.decorator'
import { Roles } from '../panel-auth/roles.decorator'
import { ROLE_RANK, isPanelRole } from '../panel-auth/panel-roles'
import { requestCtx } from '../pilot/compliance/audit.service'
import { VoiceService } from './voice.service'
import { VoiceSettingsService } from './voice-settings.service'
import { AnalysisQuery, CreateContactBlockDto, RevokeContactBlockDto, ImportRecordingDto, ListCallsQuery, PlaceCallDto, UpdateSettingsDto } from './voice.dto'
import { VoiceImportService } from './voice-import.service'
import { VoiceAnalysisService } from './voice-analysis.service'
import { ContactBlockService } from './contact-block.service'
import { MAX_AUDIO_BYTES, UploadedAudio } from './audio-file'

/**
 * Painel de voz (JWT + papéis). Servido em `/voice/*` e também em `/pilot/voice/*`, que é o prefixo
 * que o BFF do painel (`/api/pilot/[...path]`) encaminha ao backend.
 */
@Controller(['voice', 'pilot/voice'])
@NoTenant()
export class VoiceController {
  constructor(private readonly voice: VoiceService, private readonly settings: VoiceSettingsService, private readonly imports: VoiceImportService, private readonly conversations: VoiceAnalysisService, private readonly blocks: ContactBlockService) {}

  @Roles('viewer') @Get('status')
  status() {
    return this.voice.status()
  }

  @Roles('viewer') @Get('calls')
  list(@Query() q: ListCallsQuery) {
    return this.voice.list(q)
  }

  @Roles('viewer') @Get('calls/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const role = req?.user?.role
    // Transcrição = dado de saúde potencial (LGPD art. 11): só manager+; a leitura é auditada no serviço.
    const canSee = isPanelRole(role) && ROLE_RANK[role] >= ROLE_RANK.manager
    return this.voice.get(id, requestCtx(req), canSee)
  }

  @Roles('manager') @Post('calls')
  place(@Body() dto: PlaceCallDto, @Req() req: any) {
    return this.voice.placeCall(dto.leadId, requestCtx(req))
  }

  /** Ligação conduzida pelo agente de voz (IA). Mesmos portões de conformidade da ligação normal. */
  @Roles('manager') @Post('agent-calls')
  placeAgent(@Body() dto: PlaceCallDto, @Req() req: any) {
    return this.voice.placeCall(dto.leadId, requestCtx(req), undefined, new Date(), 'agent')
  }

  /** Gravação de uma conversa feita fora do sistema. O login é conferido antes de o arquivo ser lido. */
  @Roles('manager') @Throttle({ default: { limit: 20, ttl: 60_000 } }) @Post('recordings/import')
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 5 } }))
  importRecording(@UploadedFile() file: UploadedAudio | undefined, @Body() dto: ImportRecordingDto, @Req() req: any) {
    return this.imports.import(dto, file, requestCtx(req))
  }

  /** Envia a gravação ao provedor de transcrição (tem custo). Responde na hora; o resultado aparece na ligação. */
  @Roles('manager') @Throttle({ default: { limit: 20, ttl: 60_000 } }) @Post('calls/:id/transcribe') @HttpCode(202)
  transcribe(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    return this.conversations.requestTranscription(id, requestCtx(req))
  }

  /** Leitura da conversa (perguntas, objeções, ritmo, sinais). Só manager+, como a transcrição. */
  @Roles('manager') @Get('calls/:id/analysis')
  analysis(@Param('id', ParseUUIDPipe) id: string, @Query() q: AnalysisQuery, @Req() req: any) {
    return this.conversations.analysis(id, q.leadSpeaker, requestCtx(req))
  }

  /** Registra que o contato pediu para não receber ligações. A resposta traz o aviso para uma pessoa enviar. */
  @Roles('manager') @Post('contact-blocks')
  createBlock(@Body() dto: CreateContactBlockDto, @Req() req: any) {
    return this.blocks.create(dto, requestCtx(req))
  }

  @Roles('viewer') @Get('leads/:leadId/contact-blocks')
  listBlocks(@Param('leadId', ParseUUIDPipe) leadId: string) {
    return this.blocks.list(leadId)
  }

  @Roles('manager') @Post('contact-blocks/:id/notice-sent') @HttpCode(200)
  noticeSent(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    return this.blocks.markNoticeSent(id, requestCtx(req))
  }

  /** Voltar a ligar para quem pediu para parar é decisão do dono da conta. */
  @Roles('owner') @Post('contact-blocks/:id/revoke') @HttpCode(200)
  revokeBlock(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RevokeContactBlockDto, @Req() req: any) {
    return this.blocks.revoke(id, dto.reason, requestCtx(req))
  }

  @Roles('viewer') @Get('settings')
  getSettings() {
    return this.settings.get()
  }

  @Roles('owner') @Put('settings')
  putSettings(@Body() dto: UpdateSettingsDto, @Req() req: any) {
    return this.settings.put(dto, requestCtx(req))
  }
}
