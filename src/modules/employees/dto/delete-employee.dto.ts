import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

export class DeleteEmployeeDto {
  @ApiProperty({
    description: 'The 6-digit code emailed by POST /employees/:id/delete-code',
    example: '482913',
  })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}
