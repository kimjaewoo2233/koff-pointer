#!/usr/bin/env node
import { KoffPointerClient, SnapshotOptimizer } from '@koff-pointer/core';
import { CLI_COMMANDS, CliArgs } from './commands.js';
import { maybeTriggerBackgroundUpdateCheck, readCachedUpdateNotice } from './update-notifier.js';
import { readLocalVersionInfo } from './updater.js';

function printHelp(): void {
  process.stdout.write(`koff-pointer v0.6.0 — Cross-Platform (macOS & Windows) 120Hz Virtual Cursor & Token-Frugal Agent CLI

Commands:
  status
  version [--json]
  update|upgrade [--check] [--edge] [--channel <stable|edge>] [--target-version <X.Y.Z>] [--rebuild] [--no-setup] [--force] [--json]
  daemon <start|stop|status>
  doctor [--check-update] [--json]
  permissions|grant [--ocr] [--reset] [--persist] [--no-open] [--no-wait] [--timeout <sec>] [--json]
  setup [--apply] [--uninstall] [--dry-run] [--targets <csv>] [--socket <path>] [--json]
  cursor list
  cursor demo [--multi] [--session <id>]
  cursor skin [--session <id>] [--preset-skin <name>] [--shape <arrow|glass|ring|dot|custom-svg>] [--primary <#hex>] [--secondary <#hex>] [--size <16-48>] [--trail <0-24>] [--label <text>] [--motion <human|precise|swift|instant>]
  cursor move <x> <y> [--session <id>] [--label <text>] [--motion <preset>]
  cursor click <x> <y> [--session <id>] [--ref <@eN|@vN>] [--label <text>] [--physical]   (--physical: disabled on macOS & Windows)
  cursor hide [--session <id>]
  session lock <app> [--session <id>] [--window-id <wid>] [--ttl <sec>] [--wait-ms <ms>]
  session unlock [<app>] [--session <id>] [--window-id <wid>]
  session locks
  session pause
  session resume
  app list
  app windows <name>
  app launch <name>                                                                       (background launch; foreground activation disabled)
  app snapshot <name> [--session <id>] [--all] [--ocr] [--ocr-mode <off|auto|force>] [--ocr-region <x,y,w,h>] [--root-ref <@eN>] [--ax-wake <off|auto|force>] [--window-id <wid>] [--depth <N>] [--max-visited <N>] [--format <json|auto|compact|diff|topk|raw>] [--query <q>] [--k <N>]
  app click <name> [<@eN|@vN>] [--anchor <query>] [--role <role>] [--window-id <wid>] [--all] [--session <id>]
  batch [--session <id>] [--app <name>] [--window-id <wid>] [--wait-ms <ms>] [--no-heal] --steps '<json>'
  benchmark <app> [--query <q>]

Notes (Cross-Platform Non-Intrusive Policy):
  - Physical cursor warping and foreground focus stealing are disabled on both macOS and Windows.
  - --physical (click) and foreground activation fail closed (blocked-physical-mode-disabled / blocked-foreground-activation).
  - key, type (without ref), and coordinate actions (click, double_click, right_click, scroll) require --app <name> (or step.appName).
  - scroll with dx=0, dy=0 and @eN ref performs semantic scroll_into_view; stale refs auto-heal once locally unless --no-heal is passed.
`);
}

async function main(): Promise<void> {
  const args = new CliArgs(process.argv.slice(2));
  const group = args.group;

  if (!group || group === 'help' || group === '--help' || group === '-h') {
    printHelp();
    return;
  }

  if (group === '--version' || group === '-v') {
    const ctx = {
      client: new KoffPointerClient(),
      optimizer: new SnapshotOptimizer(),
    };
    await CLI_COMMANDS.version!(new CliArgs(['version', ...args.raw.slice(1)]), ctx);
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

  if (
    handled &&
    !args.has('--json') &&
    group !== 'update' &&
    group !== 'upgrade' &&
    group !== 'version' &&
    group !== 'permissions' &&
    group !== 'grant'
  ) {
    const info = readLocalVersionInfo();
    if (process.stderr.isTTY) {
      const notice = readCachedUpdateNotice(info.version);
      if (notice) {
        process.stderr.write(
          `\nUpdate available: v${notice.currentVersion} -> v${notice.latestVersion}. Run: koff-pointer update\n`,
        );
      }
    }
    maybeTriggerBackgroundUpdateCheck();
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
