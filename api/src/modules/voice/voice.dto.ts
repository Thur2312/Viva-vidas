import { IsBoolean, IsIn, IsISO8601, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator'
import { Type } from 'class-transformer'
import { CallWindow } from './voice.config'
import { CALL_STATUSES } from './voice.types'
import { BLOCK_KINDS, BLOCK_SOURCES, BlockKind, PAUSE_MONTHS, REVOKE_REASONS } from './contact-block.rules'

export class PlaceCallDto {
  @IsUUID() leadId!: string
}

/** Campos que acompanham o arquivo no envio `multipart/form-data` (todos chegam como texto). */
export class ImportRecordingDto {
  @IsUUID() leadId!: string
  /** Quem importa declara que o lead foi avisado de que a conversa era gravada. */
  @IsIn(['true'], { message: 'Confirme que o contato foi avisado da gravação.' }) recordingNoticeConfirmed!: string
  /** Quando a conversa aconteceu. Vazio = agora. */
  @IsOptional() @IsISO8601() recordedAt?: string
}

export class CreateContactBlockDto {
  @IsUUID() leadId!: string
  @IsIn(BLOCK_KINDS as unknown as string[]) kind!: BlockKind
  @IsIn(BLOCK_SOURCES as unknown as string[]) source!: string
  /** Só vale para pausa. Vazio = 2 meses. */
  @IsOptional() @IsIn(PAUSE_MONTHS as unknown as number[]) months?: number
  @IsOptional() @IsUUID() callId?: string
}

export class RevokeContactBlockDto {
  @IsIn(REVOKE_REASONS as unknown as string[]) reason!: string
}

export class AnalysisQuery {
  /** Identificador do falante que é o lead, como veio na transcrição. */
  @IsOptional() @IsString() @MaxLength(40) leadSpeaker?: string
}

export class ListCallsQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number
  @IsOptional() @IsUUID() leadId?: string
  @IsOptional() @IsIn(CALL_STATUSES as unknown as string[]) status?: string
  @IsOptional() @IsISO8601() from?: string
  @IsOptional() @IsISO8601() to?: string
}

export class UpdateSettingsDto {
  /** Validado a fundo no serviço (isValidWindow). */
  @IsOptional() @IsObject() callWindow?: CallWindow
  @IsOptional() @IsBoolean() dncEnabled?: boolean
  @IsOptional() @IsString() @MaxLength(600) announcementText?: string | null
}
