import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SCHEMA_STUB = `{
  "collections": [
    {
      "name": "accounts",
      "fields": [
        { "name": "name", "type": "text", "nullable": false },
        { "name": "industry", "type": "text" }
      ]
    },
    {
      "name": "contacts",
      "fields": [
        {
          "name": "account_id",
          "type": "relation",
          "relationTarget": "accounts",
          "nullable": false
        },
        { "name": "name", "type": "text", "nullable": false },
        { "name": "email", "type": "text" }
      ]
    },
    {
      "name": "opportunities",
      "fields": [
        {
          "name": "account_id",
          "type": "relation",
          "relationTarget": "accounts",
          "nullable": false
        },
        { "name": "name", "type": "text", "nullable": false },
        { "name": "amount", "type": "number" },
        {
          "name": "stage",
          "type": "enum",
          "nullable": false,
          "enumValues": ["prospecting", "negotiation", "closed_won", "closed_lost"],
          "indexed": true
        },
        { "name": "next_step", "type": "prose" }
      ]
    }
  ]
}
`;

const ENV_EXAMPLE = `KITSUNE_OWNER_URL=postgresql://kitsune_owner:kitsune_owner@localhost:5432/kitsune
KITSUNE_APP_URL=postgresql://kitsune_app:kitsune_app@localhost:5432/kitsune
KITSUNE_WORKSPACE_ID=
KITSUNE_PRINCIPAL_ID=
`;

export function init(cwd = process.cwd(), force = false): string[] {
  const written: string[] = [];
  const targets: Array<[string, string]> = [
    [resolve(cwd, 'kitsune.schema.json'), SCHEMA_STUB],
    [resolve(cwd, '.env.example'), ENV_EXAMPLE],
  ];
  for (const [path, contents] of targets) {
    if (existsSync(path) && !force) {
      console.log(`Skipped ${path} (exists; use --force to overwrite)`);
      continue;
    }
    writeFileSync(path, contents);
    written.push(path);
    console.log(`Wrote ${path}`);
  }
  return written;
}
