import type { IngestSourceKind } from '@kitsuneos/core';
import { KitsuneEngine } from '@kitsuneos/core';
import { parseIngestSource } from './ingest-parse.js';
import { APP_URL, OWNER_URL } from './postgres.js';
import { resolveCliWorkspace } from './workspace.js';

function flagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx < 0) return undefined;
  const value = args[idx + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function parseMap(raw: string | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const map: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const eq = part.indexOf('=');
    const target = eq > 0 ? part.slice(0, eq).trim() : '';
    const source = eq > 0 ? part.slice(eq + 1).trim() : '';
    if (!target || !source) {
      throw new Error(`Invalid --map entry: ${part} (expected target=source)`);
    }
    map[target] = source;
  }
  return map;
}

export async function ingestCommand(args: string[]): Promise<void> {
  const source = flagValue(args, '--source');
  const path = flagValue(args, '--path');
  const collection = flagValue(args, '--collection');
  const mapRaw = flagValue(args, '--map');
  const modeRaw = flagValue(args, '--mode') ?? 'auto';

  if (
    !source ||
    !path ||
    !collection ||
    !['cms', 'crm', 'kb', 'tickets'].includes(source)
  ) {
    console.error(`Usage: kitsuneos ingest --source cms|crm|kb|tickets --path <file-or-dir> --collection NAME [--map target=source,...] [--mode auto|propose|direct]

  kb/cms:  markdown folder or .md/.json
  crm/tickets: .csv or .json with optional --map name=Name,email=Email`);
    process.exitCode = 1;
    return;
  }

  if (!['auto', 'propose', 'direct'].includes(modeRaw)) {
    console.error(`Invalid --mode ${modeRaw} (expected auto|propose|direct)`);
    process.exitCode = 1;
    return;
  }

  const batch = parseIngestSource({
    source: source as IngestSourceKind,
    path,
    collection,
    fieldMap: parseMap(mapRaw),
  });

  const engine = new KitsuneEngine({
    config: { ownerUrl: OWNER_URL, appUrl: APP_URL },
  });
  try {
    const { workspaceId, principalId } = resolveCliWorkspace();
    const result = await engine.ingest(workspaceId, principalId, {
      collection: batch.collection,
      records: batch.records,
      mode: modeRaw as 'auto' | 'propose' | 'direct',
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.errors.length > 0) process.exitCode = 1;
  } finally {
    await engine.close();
  }
}
