import type { QueryRequest } from '@kitsuneos/core';
import { KitsuneEngine } from '@kitsuneos/core';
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

export async function queryCommand(args: string[]): Promise<void> {
  const collection = flagValue(args, '--collection');
  const rawJson = flagValue(args, '--json');
  if (!collection) {
    console.error(
      'Usage: kitsuneos query --collection NAME [--json \'{ "fields": ["name"] }\']',
    );
    process.exitCode = 1;
    return;
  }
  let extra: Omit<QueryRequest, 'collection'> = {};
  if (rawJson) {
    try {
      extra = JSON.parse(rawJson) as Omit<QueryRequest, 'collection'>;
    } catch {
      console.error('--json must be valid JSON');
      process.exitCode = 1;
      return;
    }
  }
  const engine = new KitsuneEngine({
    config: { ownerUrl: OWNER_URL, appUrl: APP_URL },
  });
  try {
    const { workspaceId, principalId } = resolveCliWorkspace();
    const rows = await engine.query(workspaceId, principalId, {
      ...extra,
      collection,
    });
    console.log(JSON.stringify(rows, null, 2));
  } finally {
    await engine.close();
  }
}
