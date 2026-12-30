#!/usr/bin/env node
import { KoffPointerClient, SnapshotOptimizer } from '@koff-pointer/core';
import { CLI_COMMANDS, CliArgs } from './commands.js';

function printHelp(): void {
  process.stdout.write(`koff-pointer v0.5.1 — Cross-Platform (macOS & Windows) 120Hz Virtual Cursor & Token-Frugal Agent CLI

Commands:
  status
  daemon <start|stop|status>
  doctor [--json]
  setup [--apply] [--uninstall] [--dry-run] [--targets <csv>] [--socket <path>] [--json]
  cursor list
  cursor demo [--multi] [--session <id>]
  cursor skin [--session <id>] [--preset-skin <name>] [--shape <arrow|glass|ring|dot|custom-svg>] [--primary <#hex>] [--secondary <#hex>] [--size <16-48>] [--trail <0-24>] [--label <text>] [--motion <human|precise|swift|instant>]
  cursor move <x> <y> [--session <id>] [--label <text>] [--motion <preset>]
  cursor click <x> <y> [--session <id>] [--ref <@eN|@vN>] [--label <text>] [--physical]   (--physical: Windows only; disabled on macOS)
  cursor hide [--session <id>]
  session lock <app> [--session <id>] [--window-id <wid>] [--ttl <sec>] [--wait-ms <ms>]
  session unlock [<app>] [--session <id>] [--window-id <wid>]
  session locks
  session pause
  session resume
  app list
  app windows <name>
  app launch <name>                                                                       (macOS: background launch via -g; Windows: normal)
  app snapshot <name> [--session <id>] [--all] [--ocr] [--window-id <wid>] [--depth <N>] [--max-visited <N>] [--format <json|auto|compact|diff|topk|raw>] [--query <q>] [--k <N>]
  app click <name> <@eN|@vN> [--session <id>]
  batch [--session <id>] [--app <name>] [--window-id <wid>] [--wait-ms <ms>] --steps '<json>'
  benchmark <app> [--query <q>]

Notes (macOS Non-Intrusive Policy):
  - Physical cursor warping and foreground focus stealing are disabled on macOS.
  - --physical (click) and foreground activation fail closed (blocked-physical-mode-disabled / blocked-foreground-activation).
  - key and coordinate actions (click, double_click, right_click, scroll) require --app <name> (or step.appName) on macOS.
`);
}

async function main(): Promise<void> {
  const args = new CliArgs(process.argv.slice(2));
  const group = args.group;

  if (!group || group === 'help' || group === '--help' || group === '-h') {
    printHelp();
    return;
  }

  const handler = CLI_COMMANDS[group];
  if (!handler) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const ctx = {
    client: new KoffPointerClient(),
    optimizer: new SnapshotOptimizer(),
  };

  const handled = await handler(args, ctx);
  if (!handled) {
    printHelp();
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
