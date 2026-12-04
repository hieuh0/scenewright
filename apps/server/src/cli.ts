#!/usr/bin/env node
import { databasePath } from './config/paths.js';
import { openDatabase } from './db/database.js';
import { runPairExtension } from './pair-extension-cli.js';
import { runCli as runQueueCli } from './queue-cli.js';
import { runSelfCheckCli } from './selfcheck-cli.js';

const USAGE = `Usage: scenewright <command> [options]

Commands:
  queue status|pause [reason]|resume  Control the Flow job queue of the running server
  pair-extension [<id>]            Trust the Scenewright Chrome extension with this id (from chrome://extensions);
                                   without an id, show the paired id (or, before pairing, the unverified ids seen)
  selfcheck [--project <id>] [--json]  Check that the extension finds every Flow control it needs (no clicks)
  help                             Show this message
`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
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
