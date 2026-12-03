import { IsIn, IsOptional } from 'class-validator';

export const OVERVIEW_PERIODS = ['day', 'week', 'month', 'year'] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

export const OVERVIEW_SCOPES = ['organization', 'all'] as const;
export type OverviewScope = (typeof OVERVIEW_SCOPES)[number];

export class OverviewQueryDto {
  @IsOptional()
  @IsIn([...OVERVIEW_PERIODS])
  period?: OverviewPeriod;

  @IsOptional()
  @IsIn([...OVERVIEW_SCOPES])
  scope?: OverviewScope;
}
