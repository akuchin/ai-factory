import { describe, expect, it } from 'vitest';
import { readSettings, SettingsError } from '../src/settings';

const FACTORY_URL = 'http://127.0.0.1:8080';

describe('readSettings', () => {
  it.each([
    ['no address', {}, 'FACTORY_URL is required'],
    ['an empty address', { FACTORY_URL: '  ' }, 'FACTORY_URL is required'],
    ['a text that is not an address', { FACTORY_URL: 'factory' }, 'not a URL'],
    ['a file address', { FACTORY_URL: 'file:///etc/passwd' }, 'http://'],
    ['a port that is not a number', { FACTORY_URL, MCP_PORT: 'x' }, 'MCP_PORT'],
    ['a port that is too large', { FACTORY_URL, MCP_PORT: '65536' }, 'MCP_PORT'],
    ['a negative port', { FACTORY_URL, MCP_PORT: '-1' }, 'MCP_PORT'],
    ['a port with a fraction', { FACTORY_URL, MCP_PORT: '80.5' }, 'MCP_PORT'],
  ])('refuses %s', (_name, variables, message) => {
    expect(() => readSettings(variables)).toThrow(SettingsError);
    expect(() => readSettings(variables)).toThrow(message);
  });

  it('listens only on this computer and permits no Origin by default', () => {
    expect(readSettings({ FACTORY_URL })).toMatchObject({ host: '127.0.0.1', token: null, allowedOrigins: [] });
  });

  it('reads the values and removes the spaces and the last slashes', () => {
    const variables = {
      FACTORY_URL: ' https://factory.example/base// ',
      FACTORY_TOKEN: ' aif_x ',
      MCP_HOST: ' 0.0.0.0 ',
      MCP_PORT: '0',
      MCP_ALLOWED_ORIGINS: 'https://a.example, ,https://b.example',
    };
    expect(readSettings(variables)).toEqual({
      factoryUrl: 'https://factory.example/base',
      token: 'aif_x',
      host: '0.0.0.0',
      port: 0,
      allowedOrigins: ['https://a.example', 'https://b.example'],
    });
  });
});
