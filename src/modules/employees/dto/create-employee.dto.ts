import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
} from 'class-validator';
import { EmploymentStatus } from '@prisma/client';

export class CreateEmployeeDto {
  /** Leave out to have the system assign the next number (EMP-0001, ...). */
  @IsOptional()
  @IsString()
  @MinLength(2)
  employeeNumber?: string;

  @IsString()
  @MinLength(2)
  firstName!: string;

  @IsString()
  @MinLength(2)
  lastName!: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  /**
   * The employee's designation. When set, `jobTitle` is filled from its name.
   * Send `null` on update to remove it.
   */
  @IsOptional()
  @IsUUID()
  designationId?: string | null;

  /** Free-text title, used only when no designation is given. */
  @IsOptional()
  @IsString()
  jobTitle?: string;

  @IsOptional()
  @IsEnum(EmploymentStatus)
  employmentStatus?: EmploymentStatus;

  @IsOptional()
  @IsDateString()
  hireDate?: string;

  @IsOptional()
  @IsUUID()
  managerId?: string;
}
