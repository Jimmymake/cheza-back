import { IsUUID, Matches } from 'class-validator';

export class VerifyLoginDto {
  @IsUUID()
  challengeId!: string;

  /** The six digits from the email. */
  @Matches(/^\d{6}$/, { message: 'The code is six digits' })
  code!: string;
}

export class ResendCodeDto {
  @IsUUID()
  challengeId!: string;
}
