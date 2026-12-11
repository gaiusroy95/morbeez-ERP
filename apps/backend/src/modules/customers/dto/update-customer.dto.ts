import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { CustomerContactDto } from './customer-contact.dto';
import { LANGUAGES } from '../../../common/languages';

// Deliberately no credit fields — limit, payment days, finance charges,
// and credit hold change only through POST .../credit-terms, under its own
// customers:credit permission (Constitution V.2).
// Deliberately no `status` field here — archiving/restoring is a distinct
// action with its own audit entry (POST .../archive, POST .../restore),
// not a side effect of a general-purpose field update.
export class UpdateCustomerDto {
  @ApiProperty({ description: 'The version last read by the caller — optimistic concurrency (Production Database, Section 03)' })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @ApiPropertyOptional({ type: CustomerContactDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomerContactDto)
  contact?: CustomerContactDto;

  @ApiPropertyOptional({ enum: LANGUAGES, description: "The customer's language for statements, reminders and WhatsApp; tax invoices stay English" })
  @IsOptional()
  @IsIn(LANGUAGES)
  preferredLanguage?: string;

  @ApiPropertyOptional({ description: 'Village or town shown under the name', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  place?: string | null;

  @ApiPropertyOptional({ description: 'Default delivery address', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string | null;

  @ApiPropertyOptional({ description: 'The route this customer is usually delivered on', nullable: true })
  @IsOptional()
  @IsUUID()
  routeId?: string | null;

  @ApiPropertyOptional({ description: 'Never called by the AI voice agent' })
  @IsOptional()
  @IsBoolean()
  doNotCall?: boolean;

  @ApiPropertyOptional({ description: 'Their WhatsApp messages are read into order suggestions' })
  @IsOptional()
  @IsBoolean()
  whatsappOrders?: boolean;

  @ApiPropertyOptional({ description: 'When they like to be called, HH:MM; null clears it', nullable: true, example: '07:30' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'callTime must be HH:MM' })
  callTime?: string | null;

  @ApiPropertyOptional({ description: 'Their crate returns earn the driver the crate incentive' })
  @IsOptional()
  @IsBoolean()
  crateIncentive?: boolean;

  @ApiPropertyOptional({ description: "Recovered from the driver per missing crate of theirs; null: the crate's replacement cost", nullable: true })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000)
  crateMissingRecovery?: number | null;

  @ApiPropertyOptional({ description: "Recovered from the driver per crate of theirs the driver damages; null: the crate's replacement cost", nullable: true })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000)
  crateDamageRecovery?: number | null;

  @ApiPropertyOptional({ description: 'How a driver finds the shop; null or blank clears it', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  landmark?: string | null;

  @ApiPropertyOptional({ description: "Where the shop is (GPS), with longitude — the customer's map pin. Both null take the pin away", nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @ApiPropertyOptional({ description: 'With latitude', nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;
}
