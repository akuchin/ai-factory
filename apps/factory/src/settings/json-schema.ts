import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import type { SettingsSchemaDto } from '@ai-factory/shared';
import { DEFAULTS_PATH, FileSchema } from '../config';

type Json = Record<string, unknown>;

const asMap = (v: unknown): Json | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined;
const asList = (v: unknown): Json[] => (Array.isArray(v) ? v.map(asMap).filter((x): x is Json => x !== undefined) : []);

function acceptsNull(schema: Json): boolean {
  if (schema.type === 'null') return true;
  return [...asList(schema.anyOf), ...asList(schema.oneOf)].some(acceptsNull);
}

function layer(schema: Json, defaults: Json | undefined, power?: Json): Json {
  const out: Json = { ...schema };
  const properties = asMap(schema.properties);
  if (properties) {
    const given = (key: string) => {
      if (!defaults || !(key in defaults)) return false;
      return defaults[key] !== null || acceptsNull(asMap(properties[key]) ?? {});
    };
    if (Array.isArray(schema.required)) {
      const required = (schema.required as string[]).filter((key) => !given(key));
      if (required.length > 0) out.required = required;
      else delete out.required;
    }
    out.properties = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [
        key,
        layer(asMap(value) ?? {}, key === 'power' && power ? power : asMap(defaults?.[key])),
      ]),
    );
  }
  const extra = asMap(schema.additionalProperties);
  if (extra) out.additionalProperties = layer(extra, undefined);
  for (const key of ['anyOf', 'oneOf'] as const) {
    if (Array.isArray(schema[key])) out[key] = asList(schema[key]).map((branch) => layer(branch, defaults));
  }
  return out;
}

function withoutRequired(schema: Json): Json {
  const { required: _required, ...rest } = schema;
  const out: Json = { ...rest };
  const properties = asMap(schema.properties);
  if (properties) {
    out.properties = Object.fromEntries(
      Object.entries(properties).map(([k, v]) => [k, withoutRequired(asMap(v) ?? {})]),
    );
  }
  const items = asMap(schema.items);
  if (items) out.items = withoutRequired(items);
  const extra = asMap(schema.additionalProperties);
  if (extra) out.additionalProperties = withoutRequired(extra);
  for (const key of ['anyOf', 'oneOf'] as const) {
    if (Array.isArray(schema[key])) out[key] = asList(schema[key]).map(withoutRequired);
  }
  return out;
}

function build(): SettingsSchemaDto {
  const raw = z.toJSONSchema(FileSchema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' }) as Json;
  const defaults = asMap(parse(readFileSync(DEFAULTS_PATH, 'utf8'))) ?? {};
  const itemDefaults = asMap(defaults.defaults) ?? {};
  const properties = asMap(raw.properties) ?? {};
  const itemOf = (key: string) => asMap(asMap(properties[key])?.items) ?? {};

  const repositoryDefaults = { ...asMap(itemDefaults.repository), pipelineLimits: defaults.pipelineLimits };
  const repository = layer(itemOf('repositories'), repositoryDefaults);
  const runner = layer(itemOf('runners'), asMap(itemDefaults.runner), asMap(itemDefaults.power));
  const authProvider = layer(itemOf('authProviders'), asMap(itemDefaults.authProvider));
  const environment = layer(
    asMap(asMap(properties.environments)?.additionalProperties) ?? {},
    asMap(itemDefaults.environment),
  );
  const smtp = layer(
    asMap(asMap(asMap(asMap(asMap(properties.notifications)?.properties)?.email)?.properties)?.smtp) ?? {},
    asMap(itemDefaults.smtp),
  );
  const power = layer(asMap(asMap(itemOf('runners').properties)?.power) ?? {}, asMap(itemDefaults.power));

  const file = layer(raw, defaults);
  const fileProperties = asMap(file.properties) ?? {};
  const notifications = asMap(fileProperties.notifications);
  const email = asMap(asMap(notifications?.properties)?.email);
  if (notifications && email) {
    fileProperties.notifications = {
      ...notifications,
      properties: {
        ...asMap(notifications.properties),
        email: { ...email, properties: { ...asMap(email.properties), smtp } },
      },
    };
  }
  const itemProperties: Record<string, Json> = {
    repositories: { ...asMap(fileProperties.repositories), items: repository },
    runners: { ...asMap(fileProperties.runners), items: runner },
    authProviders: { ...asMap(fileProperties.authProviders), items: authProvider },
    environments: { ...asMap(fileProperties.environments), additionalProperties: environment },
  };
  const description = (key: string) => asMap(fileProperties[key])?.description;
  file.properties = {
    ...fileProperties,
    ...Object.fromEntries(
      Object.entries(itemProperties).map(([key, value]) => [key, { ...value, description: description(key) }]),
    ),
    defaults: {
      type: 'object',
      description: 'The values of each item of a list or a map.',
      properties: {
        repository: withoutRequired(repository),
        environment: withoutRequired(environment),
        runner: withoutRequired(runner),
        authProvider: withoutRequired(authProvider),
        power: withoutRequired(power),
        smtp: withoutRequired(smtp),
      },
      additionalProperties: false,
    },
  };
  return { file, repository: { $schema: raw.$schema, ...repository } };
}

let cached: SettingsSchemaDto | null = null;

export function settingsJsonSchema(): SettingsSchemaDto {
  cached ??= build();
  return cached;
}
