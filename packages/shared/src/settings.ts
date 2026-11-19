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
