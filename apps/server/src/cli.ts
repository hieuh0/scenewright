#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { databasePath } from './config/paths.js';
import { openDatabase } from './db/database.js';
import { importFlowkit, type ImportReport } from './import/flowkit-import.js';
import { runPairExtension } from './pair-extension-cli.js';
import { authorizeChannel } from './publishing/youtube.js';
import { runCli as runQueueCli } from './queue-cli.js';
import { runSelfCheckCli } from './selfcheck-cli.js';

const USAGE = `Usage: scenewright <command> [options]

Commands:
  import-flowkit <flow_agent.db>   Import Flow Kit projects (the source is backed up first and opened read-only)
      --target <path>              Scenewright database (default: $SCENEWRIGHT_DB or ~/.scenewright/scenewright.db)
      --project <id>               Import only this project; repeat for several
      --backup-dir <dir>           Where the source backup goes (default: ~/.scenewright/backups)
      --flowkit-output <dir>       Flow Kit output/ directory with downloaded clips (default: next to the database)
      --json                       Print the full report as JSON
  queue status|pause [reason]|resume  Control the Flow job queue of the running server
  pair-extension [<id>]            Trust the Scenewright Chrome extension with this id (from chrome://extensions);
                                   without an id, show the paired id (or, before pairing, the unverified ids seen)
  selfcheck [--project <id>] [--json]  Check that the extension finds every Flow control it needs (no clicks)
  youtube-auth <channel>           Authorise a YouTube channel (needs client_secrets.json in its channel directory)
  help                             Show this message
`;

function printImport(report: ImportReport): void {
  console.log(`Backup: ${report.backup_path}`);
  for (const p of report.projects) {
    if (p.status === 'skipped') {
      console.log(`- ${p.name} (${p.id}): skipped, ${p.reason ?? ''}`);
      continue;
    }
    console.log(
      `- ${p.name} (${p.id}): ${p.entities} entities (+${p.entities_linked_existing} already present), ${p.videos} videos, ${p.scenes} scenes; ` +
        `${p.local_media} local files, ${p.needs_redownload} need re-download, ${p.missing_local_files} missing local files`,
    );
    for (const warning of p.warnings) console.log(`    warning: ${warning}`);
  }
}

async function importCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      target: { type: 'string' },
      project: { type: 'string', multiple: true },
      'backup-dir': { type: 'string' },
      'flowkit-output': { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const [source] = positionals;
  if (!source || positionals.length > 1) {
    console.error('import-flowkit needs exactly one database path\n');
    console.error(USAGE);
    return 2;
  }
  const target = openDatabase(values.target ?? databasePath());
  try {
    const report = await importFlowkit({
      source,
      target,
      ...(values.project ? { projectIds: values.project } : {}),
      ...(values['backup-dir'] ? { backupDir: values['backup-dir'] } : {}),
      ...(values['flowkit-output'] ? { flowkitOutputDir: values['flowkit-output'] } : {}),
    });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else printImport(report);
    return 0;
  } finally {
    target.close();
  }
}

async function youtubeAuthCommand(args: string[]): Promise<number> {
  const [channel] = args;
  if (!channel) {
    console.error('youtube-auth needs a channel name');
    return 2;
  }
  const tokenPath = await authorizeChannel(channel, (url) => {
    console.log(`Open this URL in a browser signed in to the channel's Google account:\n\n${url}\n`);
  });
  console.log(`Saved token: ${tokenPath}`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'import-flowkit':
      return importCommand(rest);
    case 'youtube-auth':
      return youtubeAuthCommand(rest);
    case 'pair-extension': {
      const db = openDatabase(databasePath());
      try {
        return runPairExtension(rest, { db, env: process.env, out: (line) => console.log(line), err: (line) => console.error(line) });
      } finally {
        db.close();
      }
    }
    case 'queue':
      return runQueueCli(argv, {
        baseUrl: `http://127.0.0.1:${process.env.SCENEWRIGHT_PORT || '8787'}`,
        fetch,
        out: (line) => console.log(line),
        err: (line) => console.error(line),
      });
    case 'selfcheck':
      return runSelfCheckCli(rest, {
        baseUrl: `http://127.0.0.1:${process.env.SCENEWRIGHT_PORT || '8787'}`,
        fetch,
        out: (line) => console.log(line),
        err: (line) => console.error(line),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE);
      return command === undefined ? 2 : 0;
    default:
      console.error(`Unknown command: ${command}\n`);
      console.error(USAGE);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
