#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { exportWorkspace } from './export.js';
import { history } from './history.js';
import { ingestCommand } from './ingest.js';
import { init } from './init.js';
import { queryCommand } from './query.js';
import { quickstart } from './quickstart.js';
import { review } from './review.js';
import { schemaCommand } from './schema.js';
import { lsCommand, readCommand } from './vfs.js';

const HELP = `KitsuneOS CLI

  pnpm quickstart                          set up Postgres, migrate, seed the demo workspace
  kitsuneos init [--force]                 write kitsune.schema.json and .env.example (skips existing files)
  kitsuneos schema diff | push [--allow-drop]   compare, or apply kitsune.schema.json (drops need --allow-drop)
  kitsuneos query --collection NAME        run an engine query as JSON
  kitsuneos ls [path]                      list virtual filesystem path (grant-filtered)
  kitsuneos read <path> [--json]           read a virtual field file
  kitsuneos ingest --source … --path …     import markdown/CSV/JSON into a collection
  kitsuneos changesets                     alias of review (list open change sets)
  pnpm review [change-set-id] [...]        list, review and apply pending change sets
  pnpm history <collection> <id>           show attributed revision history
  kitsuneos export                         dump grant-filtered schema and rows
`;

const [command, ...args] = process.argv.slice(2);

async function main(): Promise<void> {
  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return;
    case 'quickstart':
      await quickstart();
      return;
    case 'init':
      init(process.cwd(), args.includes('--force'));
      return;
    case 'schema':
      await schemaCommand(args);
      return;
    case 'query':
      await queryCommand(args);
      return;
    case 'ls':
      await lsCommand(args);
      return;
    case 'read':
      await readCommand(args);
      return;
    case 'ingest':
      await ingestCommand(args);
      return;
    case 'review':
    case 'changesets':
      await review(args);
      return;
    case 'history':
      await history(args);
      return;
    case 'export':
      await exportWorkspace();
      return;
    default:
      if (command === undefined) {
        console.log(HELP);
        return;
      }
      console.error(`Unknown command: ${command}`);
      console.error(HELP);
      process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
