export interface SettingsError {
  /** The path of the value in factory.yaml. Empty: the whole file. */
  key: string;
  message: string;
}

export interface SettingsFileDto {
  text: string;
  /** SHA-256 of the bytes of the file, in lowercase hexadecimal. */
  hash: string;
}

export interface SettingsCheckDto {
  errors: SettingsError[];
  changed: string[];
  /** The keys of `changed` that apply only after a restart. */
  restart: string[];
  /** Names of environment variables, never values. */
  missingEnv: string[];
}

export interface SettingsReloadDto extends SettingsCheckDto {
  applied: boolean;
}

export interface SettingsSaveDto extends SettingsReloadDto {
  /** SHA-256 of the new file. */
  hash: string;
}

export interface SettingsHistoryItemDto {
  name: string;
  /** ISO 8601 UTC time of the save, from the name. */
  time: string;
  /** Bytes. */
  size: number;
}

export interface SettingsHistoryFileDto {
  name: string;
  text: string;
}
