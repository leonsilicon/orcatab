import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** A command in a tab of its own. */
export interface Tab {
  /** The tab's name, such as "Build: website". */
  title: string;
  /** For the shell. */
  command: string;
  /** The folder to run it in. */
  cwd: string;
  /** Empty until the command ends, then `EXIT <code>`: Orca doesn't report the exit code of a tab. */
  exitFile: string;
}

export interface OpenTabOptions extends Tab {
  /**
   * The `cli.js` of orcatab that the tab runs (default: this package's). For a tab that outlives this copy of the package,
   * such as one in a worktree that is about to be removed.
   */
  cli?: string | undefined;
}

export const tabStates = ["idle", "working", "blocked", "done", "error"] as const;
export type TabState = (typeof tabStates)[number];

/** Has the title of the tab, for the programs that run in it. */
const titleVariable = "ORCATAB_TITLE";

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
const quoteAll = (words: string[]) => words.map(quote).join(" ");

/** Cut by code points, so that no character is halved. */
const base64 = (text: string, length: number) =>
  Buffer.from(Array.from(text).slice(0, length).join("")).toString("base64");

/**
 * What a program prints to get a row in Orca's sidebar (OSC 7501). Orca lists only agents and programs that report their
 * status: https://www.superlogical.com/rex/docs/build/program-status
 */
export const statusReport = (title: string, state: TabState, message: string): string =>
  `\u001b]7501;state=${state}:app=build:title=${base64(title, 48)}:msg=${base64(message, 200)}\u001b\\`;

/** Not stdout, which may be recorded or piped. */
function printToTerminal(text: string): void {
  try {
    writeFileSync("/dev/tty", text);
  } catch {
    // There is no terminal, or the tab was closed.
  }
}

/** Says in the sidebar what the command in this tab is doing. Does nothing outside a tab of orcatab. */
export function reportStatus(state: TabState, message: string): void {
  const title = process.env[titleVariable];
  if (title) printToTerminal(statusReport(title, state, message));
}

/** The path of an exit file in a new temporary folder. */
export const newExitFile = (): string => join(mkdtempSync(join(tmpdir(), "orcatab-")), "exit");

function createTerminal(worktree: string, title: string, command: string): string {
  const { error, stdout, stderr } = spawnSync(
    "orca",
    ["terminal", "create", "--worktree", worktree, "--title", title, "--command", command, "--json"],
    { encoding: "utf8" },
  );
  if (error && "code" in error && error.code === "ENOENT")
    throw new Error("The `orca` command isn't on PATH. Orca installs it: https://orca.dev/docs/cli/reference");
  if (error) throw error;
  return stdout.trim() || stderr.trim();
}

function handleIn(answer: string): string | undefined {
  try {
    const handle: unknown = JSON.parse(answer)?.result?.terminal?.handle;
    return typeof handle === "string" ? handle : undefined;
  } catch {
    return undefined;
  }
}

/** The checkout that Git lists first, whichever worktree `cwd` is in, or `cwd` outside a repository. */
function mainCheckoutOf(cwd: string): string {
  const { status, stdout } = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
  return (status === 0 && /^worktree (.+)$/m.exec(stdout)?.[1]) || cwd;
}

/** Runs a command in a new Orca tab beside the main checkout, without taking the focus, and returns the terminal's handle. */
export function openTab({ title, command, cwd, exitFile, cli }: OpenTabOptions): string {
  if (process.platform === "win32") throw new Error("orcatab doesn't support Windows yet.");
  const folder = resolve(cwd);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder ${folder}.`);
  const file = resolve(exitFile);
  mkdirSync(dirname(file), { recursive: true });
  // An old result must not be read as this one's.
  writeFileSync(file, "");

  const run = quoteAll([
    process.execPath,
    cli ?? fileURLToPath(new URL("cli.js", import.meta.url)),
    ...["--here", "--in", folder, "--exit-file", file, "--", title, command],
  ]);
  // Orca drops the row once the shell shows its prompt again, and a failed build would vanish from the sidebar. So the tab
  // waits for Enter, in a process of its own whose arguments name no folder. `sh`, because the tab's own shell may be any.
  const hold = quoteAll(["sh", "-c", "printf 'Press Enter for a shell. '; read -r _"]);
  // The tab starts with this whole line, typed into its shell. Clear it, and show the command alone.
  const show = `printf '\\033[H\\033[2J$ %s\\n' ${quote(command)}`;
  const inTab = quoteAll(["sh", "-c", `trap : INT; ${show}; ${run}; exec ${hold}`]);

  let answer = createTerminal(`path:${mainCheckoutOf(folder)}`, title, inTab);
  // A folder that isn't in Orca: the tab opens in the caller's own workspace.
  if (answer.includes("selector_not_found")) answer = createTerminal("current", title, inTab);
  const handle = handleIn(answer);
  if (handle === undefined) throw new Error(`Orca opened no tab for "${title}": ${answer}`);
  return handle;
}

const stopSignals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

/** Runs the command in this terminal, reports its status to Orca, writes the exit file and returns the exit code. */
export async function runHere({ title, command, cwd, exitFile }: Tab): Promise<number> {
  process.env[titleVariable] = title;
  // Ctrl-C and closing the tab reach the command too. This stays to report how it ended.
  const ignore = () => {};
  for (const signal of stopSignals) process.on(signal, ignore);
  // Orca keeps the row of the first program that reported. A shell that reports each command it runs would hold it.
  printToTerminal("\u001b]7501;state=clear\u001b\\");
  reportStatus("working", "Running");
  const code = await new Promise<number>((done) => {
    const child = spawn(process.env["SHELL"] || "sh", ["-c", command], { cwd, stdio: "inherit" });
    child.on("error", (error) => {
      console.error(error.message);
      done(127);
    });
    // 128 and the signal's number when a signal ended it, as in a shell.
    child.on("exit", (exitCode, signal) => done(exitCode ?? 128 + constants.signals[signal ?? "SIGTERM"]));
  });
  for (const signal of stopSignals) process.off(signal, ignore);
  writeFileSync(exitFile, `EXIT ${code}\n`);
  if (code === 0) reportStatus("done", "Finished");
  else if (stopSignals.some((signal) => code === 128 + constants.signals[signal])) reportStatus("done", "Stopped");
  else reportStatus("error", `Exit code ${code}`);
  return code;
}
