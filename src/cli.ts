#!/usr/bin/env node
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { newExitFile, openTab, reportStatus, runHere, tabStates } from "./tab.ts";

const usage = `Run builds and dev servers in Orca tabs, each with its own status row in Orca's sidebar.

  orcatab <title> <command> [--in <folder>] [--exit-file <file>]
      Opens a tab beside the project's main checkout, runs the command there and returns at once, without taking the
      focus. Prints the terminal's handle and the exit file, which gets "EXIT <code>" when the command ends.
        orcatab "Build: website" 'npm run build'

  orcatab status <${tabStates.join("|")}> <message>
      From a command that runs in such a tab: says in the sidebar what it is doing. Does nothing elsewhere.
        orcatab status working "Waiting for the database"

Options:
  --in <folder>       Where to run the command (default: this folder)
  --exit-file <file>  Where to write the exit code (default: a new temporary file)
  --here              Run the command in this terminal instead of a new tab
  -h, --help          Show this
  -v, --version       Show the version`;

class UsageError extends Error {}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      in: { type: "string" },
      "exit-file": { type: "string" },
      here: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.version) {
    console.log(createRequire(import.meta.url)("../package.json").version);
    return 0;
  }
  if (values.help || positionals.length === 0) {
    console.log(usage);
    return values.help ? 0 : 2;
  }

  if (positionals[0] === "status") {
    const [, name, message] = positionals;
    const state = tabStates.find((it) => it === name);
    if (state === undefined || !message || positionals.length > 3)
      throw new UsageError(`Use: orcatab status <${tabStates.join("|")}> <message>`);
    reportStatus(state, message);
    return 0;
  }

  const [title, command] = positionals;
  if (!title || !command || positionals.length > 2)
    throw new UsageError("Pass a title and the command as one argument each: orcatab \"Build\" 'npm run build'");
  const tab = {
    title,
    command,
    cwd: resolve(values.in ?? "."),
    exitFile: values["exit-file"] === undefined ? newExitFile() : resolve(values["exit-file"]),
  };
  if (values.here) return await runHere(tab);
  console.log(`terminal ${openTab(tab)}\nexit-file ${tab.exitFile}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  const isUsage =
    error instanceof UsageError ||
    (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"));
  console.error(`orcatab: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = isUsage ? 2 : 1;
}
