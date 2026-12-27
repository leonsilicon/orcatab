# OrcaTab

Run builds and dev servers in [Orca](https://orca.dev) tabs, each with its own status row in Orca's sidebar.

```sh
npx orcatab "Build: website" 'npm run build'
```

Orca's sidebar shows what your agents are doing, but not the builds and servers they start: `orca terminal create` opens a
tab without a row. OrcaTab opens the same tab and reports whether the command is working, done, stopped or failed.

- **You see what agents run.** A build gets a tab you can watch, instead of running hidden in an agent's shell.
- **Failures stay visible.** Orca drops a row when its program ends. An OrcaTab row stays until you press Enter in the tab or close it.
- **Agents get the exit code.** Orca doesn't report the exit code of a tab, so OrcaTab writes it to a file.
- **It stays out of the way.** The tab opens beside the project's main checkout, also from a worktree, and never takes the focus.

## Install

```sh
npm install --global orcatab
```

It needs Node 22 or later, Orca with its `orca` command on PATH, and macOS or Linux. It has no dependencies. It has been tried on macOS
with Orca 1.4.324. On Linux only its tests run, without Orca. Windows isn't supported yet.

## Use

```sh
orcatab <title> <command> [--in <folder>] [--exit-file <file>]
```

The command is one argument, for your shell. OrcaTab returns at once and prints two lines:

```
terminal term_855e458a-084c-4c8e-a2de-33008d3d2d86
exit-file /tmp/orcatab-x1y2z3/exit
```

The exit file is empty while the command runs, and then has `EXIT <code>`:

```sh
until [ -s "$exit_file" ]; do sleep 2; done; cat "$exit_file"
```

Read the output with `orca terminal read --terminal <handle>`, and close the tab with `orca terminal close --terminal <handle>`.

### Say what the command is doing

A script that runs in such a tab can change its row. Elsewhere, this does nothing:

```sh
orcatab status working "Waiting for the database"
orcatab status blocked "Unlock the phone"
```

The states are `idle`, `working`, `blocked`, `done` and `error`.

### Tell your agents

Put this in your `AGENTS.md` or `CLAUDE.md`:

```md
Run builds and dev servers in an Orca tab, never in your own shell: `orcatab "Build: <what>" '<command>'`, or
`"Server: <what>"` for a server. Wait for the exit file it prints in the background, and read the output with
`orca terminal read --terminal <handle>`. Close the tab once a build has succeeded. Leave it open after a failure.
```

### From code

```ts
import { newExitFile, openTab, reportStatus } from "orcatab";

const exitFile = newExitFile();
const handle = openTab({ title: "Build: website", command: "npm run build", cwd: process.cwd(), exitFile });

// In a program that runs in such a tab:
reportStatus("working", "Compiling 12 of 80");
```

## How it works

The command runs in a small wrapper that prints [program status reports](https://www.superlogical.com/rex/docs/build/program-status)
(`OSC 7501`) to the terminal. Orca reads them, but doesn't document that, so an update of Orca could break the rows. The tab, the command
and the exit file don't depend on it.

OrcaTab is not an official Orca project.

## Development

```sh
bun install
bun run typecheck
bun run test
```

## License

[MIT](LICENSE)
