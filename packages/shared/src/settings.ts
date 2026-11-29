export interface SettingsError {
  key: string;
  message: string;
}

export interface SettingsFileDto {
  text: string;
  hash: string;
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

export interface SettingsSchemaDto {
  file: Record<string, unknown>;
  repository: Record<string, unknown>;
}
