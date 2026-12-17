import type { RepoCheck } from './api';

export interface SettingsError {
  key: string;
  message: string;
}

export interface SettingsFileDto {
  text: string;
  hash: string;
  readOnly: boolean;
  restartNeeded: string[];
}

export interface SettingsCheckDto {
  errors: SettingsError[];
  changed: string[];
  restart: string[];
  missingEnv: string[];
}

export interface SettingsReloadDto extends SettingsCheckDto {
  applied: boolean;
}

export interface SettingsSaveDto extends SettingsReloadDto {
  hash: string;
}

export interface SettingsHistoryItemDto {
  name: string;
  time: string;
  size: number;
}

export interface SettingsHistoryFileDto {
  name: string;
  text: string;
}

export type RepositoryPreviewRefusedDto = {
  reason: string;
  tasks: { repo: string; issueKey: string; issueUrl: string }[];
};

export type RepositoryPreviewDto = SettingsCheckDto &
  (
    | { text: string; hash: string; diff: string; refused: null }
    | { text: null; hash: string; diff: null; refused: RepositoryPreviewRefusedDto }
  );

export interface InstallationListDto {
  app: string;
  installations: {
    id: number;
    account: string;
    settingsUrl: string;
    repositories: { repo: string; private: boolean }[];
  }[];
}

export interface CandidateCheckDto {
  errors: SettingsError[];
  missingEnv: string[];
  checks: RepoCheck[];
}

export interface LabelResultDto {
  label: string;
  created: boolean;
}

export interface RepositoryExportDto {
  text: string;
}

export type RepositoryImportState = 'identical' | 'changed' | 'new' | 'error';

export interface RepositoryImportRowDto {
  repo: string;
  state: RepositoryImportState;
  diff?: string;
  errors?: SettingsError[];
  missingEnv?: string[];
}

export interface RepositoryImportDto {
  rows: RepositoryImportRowDto[];
}

export interface SettingsSchemaDto {
  file: Record<string, unknown>;
  repository: Record<string, unknown>;
}

export interface ToolLockPlatformDto {
  platform: string;
  checksum: string | null;
  url: string | null;
}

export interface ToolLockDto {
  id: number;
  tool: string;
  request: string;
  version: string;
  backend: string;
  platforms: ToolLockPlatformDto[];
  lockedBy: string;
  lockedAt: string;
  replacedAt: string | null;
  floating: boolean;
}
