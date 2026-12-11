import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { LossBandDto } from '../../workforce/dto/payroll.dto';
import { VALID_UOMS } from '../entities/product.entity';

export class UpdateProductDto {
  @ApiProperty()
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ enum: VALID_UOMS })
  @IsOptional()
  @IsIn(VALID_UOMS)
  baseUom?: string;

  @ApiPropertyOptional({ minimum: 0, nullable: true, description: 'A reference only: orders are priced from the last actual price' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  basePrice?: number | null;

  @ApiPropertyOptional({ description: 'Eggs: pieces to a tray (default 30)' })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(1000)
  packSize?: number;

  @ApiPropertyOptional({ nullable: true, description: 'Shrinkage or breakage accepted, %; null = the business default' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  lossTolerancePct?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'What one unit weighs (kg), for a product not sold by weight — an egg ≈ 0.06; its KG share of trip costs (Master Spec v3 P5)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(1000)
  unitWeightKg?: number | null;

  @ApiPropertyOptional({ type: [LossBandDto], nullable: true, description: "Its own loss bands for the driver's quality incentive, rising; null: the company's" })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => LossBandDto)
  qualityBands?: LossBandDto[] | null;
}
