import { IsString, MaxLength, MinLength } from 'class-validator';

export class AcceptInvitationDto {
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token!: string;

  /** Same minimum as changing a password. */
  @IsString()
  @MinLength(12)
  @MaxLength(200)
  password!: string;
}
