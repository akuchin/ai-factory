import { errorMessage } from './format';
import { startHttp } from './http';
import { SettingsError, USAGE, readSettings } from './settings';
import { startStdio } from './stdio';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(USAGE);
    return;
  }
  const unknown = args.filter((a) => a !== '--http');
  if (unknown.length) throw new SettingsError(`Unknown argument: ${unknown[0]}. Use --help.`);
  const settings = readSettings(process.env);
  if (args.includes('--http')) await startHttp(settings);
  else await startStdio(settings);
}

main().catch((err) => {
  console.error(`ai-factory-mcp: ${errorMessage(err)}`);
  process.exit(1);
});
