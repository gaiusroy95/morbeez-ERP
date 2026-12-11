import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { SHORTFALL_FAULTS, ShortfallFault } from '../entities/delivery-stop.entity';

/** The owner's verdict on a shortfall (driver incentives V2): only transport counts against the driver's quality incentive. */
export class JudgeShortfallDto {
  @ApiProperty({ enum: SHORTFALL_FAULTS }) @IsIn(SHORTFALL_FAULTS) fault!: ShortfallFault;
}
