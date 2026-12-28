import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statusReport } from "../src/tab.ts";

const cli = join(import.meta.dir, "../dist/cli.js");
const root = realpathSync(mkdtempSync(join(tmpdir(), "orcatab-test-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A folder with an `orca` that writes down its arguments, and a way to run orcatab with it, as Node does. */
function setup(answer: string) {
  const dir = mkdtempSync(join(root, "case-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "orca"), `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a" >> "${dir}/calls"; done\n${answer}\n`);
  chmodSync(join(bin, "orca"), 0o755);
  const run = (args: string[], options: { cwd?: string; path?: string } = {}) =>
    spawnSync("node", [cli, ...args], {
      cwd: options.cwd ?? dir,
      encoding: "utf8",
      env: { ...process.env, SHELL: "/bin/sh", PATH: options.path ?? `${bin}:${process.env["PATH"]}` },
    });
  const calls = () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").split("\0").slice(0, -1) : []);
  return { dir, run, calls };
}
const opened = `echo '{"result":{"terminal":{"handle":"term_1"}}}'`;
const after = (words: string[], option: string) => words[words.lastIndexOf(option) + 1] ?? "";

test("a tab runs the command as it was typed, and leaves its exit code", () => {
  const { dir, run, calls } = setup(opened);
  const folder = join(dir, "it's a folder");
  mkdirSync(folder);
  const exitFile = join(dir, "new/exit");
  const command = `printf '%s|' "it's" "$PWD" '$HOME' "$ORCATAB_TITLE" > out; exit 7`;
  const { stdout, status } = run(["Build: it's", command, "--in", folder, "--exit-file", exitFile]);
  expect(status).toBe(0);
  expect(stdout).toBe(`terminal term_1\nexit-file ${exitFile}\n`);
  expect(readFileSync(exitFile, "utf8")).toBe("");
  expect(after(calls(), "--worktree")).toBe(`path:${folder}`);
  expect(after(calls(), "--title")).toBe("Build: it's");

  // What Orca types into the tab's shell.
  const tab = spawnSync("sh", ["-c", after(calls(), "--command")], { encoding: "utf8", input: "\n" });
  expect(tab.stdout).toBe(`\u001b[H\u001b[2J$ ${command}\nPress Enter for a shell. `);
  expect(readFileSync(exitFile, "utf8")).toBe("EXIT 7\n");
  expect(readFileSync(join(folder, "out"), "utf8")).toBe(`it's|${folder}|$HOME|Build: it's|`);
});

test("a tab for a worktree opens beside the main checkout", () => {
  const { dir, run, calls } = setup(opened);
  const git = (...args: string[]) => {
    const { status, stderr } = spawnSync("git", args, { cwd: join(dir, "main"), encoding: "utf8" });
    if (status !== 0) throw new Error(stderr);
  };
  mkdirSync(join(dir, "main"));
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x");
  git("worktree", "add", "-q", "../other");
  expect(run(["Build", "true"], { cwd: join(dir, "other") }).status).toBe(0);
  expect(after(calls(), "--worktree")).toBe(`path:${join(dir, "main")}`);
});

test("a folder that Orca doesn't know opens its tab in the caller's workspace", () => {
  const { run, calls } = setup(`case "$*" in *path:*) echo '{"error":{"code":"selector_not_found"}}'; exit 1;; esac\n${opened}`);
  expect(run(["Build", "true"]).stdout).toStartWith("terminal term_1\n");
  expect(after(calls(), "--worktree")).toBe("current");
});

test("what goes wrong is said in one line", () => {
  const { dir, run } = setup(`echo '{"error":{"message":"not running"}}'; exit 1`);
  const failed = (args: string[], options?: Parameters<typeof run>[1]) => {
    const { status, stderr } = run(args, options);
    expect(stderr.trim().split("\n")).toHaveLength(1);
    return { status, stderr };
  };
  expect(failed(["Build", "true"])).toMatchObject({ status: 1, stderr: expect.stringContaining("not running") });
  expect(failed(["Build", "true", "--in", join(dir, "nope")])).toMatchObject({ status: 1, stderr: expect.stringContaining("no folder") });
  expect(failed(["Build", "npm", "run"]).status).toBe(2);
  expect(failed(["Build", "true", "--wat"]).status).toBe(2);
  expect(failed(["status", "sleeping", "x"]).status).toBe(2);

  const nodeOnly = join(dir, "node-only");
  mkdirSync(nodeOnly);
  const node = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
  const { stderr, status } = spawnSync(node, [cli, "Build", "true"], { cwd: dir, encoding: "utf8", env: { PATH: nodeOnly } });
  expect({ stderr, status }).toMatchObject({ status: 1, stderr: expect.stringContaining("isn't on PATH") });
});

test("--here passes the exit code on, also that of a signal", () => {
  const { run } = setup(opened);
  expect(run(["Build", "exit 3", "--here"]).status).toBe(3);
  expect(run(["Build", "kill -TERM $$", "--here"]).status).toBe(143);
});

test("a status does nothing outside a tab", () => {
  expect(setup(opened).run(["status", "working", "Waiting"])).toMatchObject({ status: 0, stdout: "", stderr: "" });
});

test("a status report is cut by character", () => {
  const [, title, message] = /title=([^:]*):msg=([\w+/=]*)/.exec(statusReport("é".repeat(60), "working", "ok")) ?? [];
  expect(Buffer.from(title ?? "", "base64").toString()).toBe("é".repeat(48));
  expect(Buffer.from(message ?? "", "base64").toString()).toBe("ok");
});

test("a tab takes over the row of its shell, and then reports how the command ended", () => {
  const { dir } = setup(opened);
  const run = [process.execPath, cli, "--here", "--exit-file", join(dir, "exit"), "--", "Build", "exit 3"];
  // `script` gives it a terminal to print to.
  const quoted = run.map((word) => `'${word}'`).join(" ");
  const args = process.platform === "darwin" ? ["-q", "/dev/null", ...run] : ["-qec", quoted, "/dev/null"];
  const { stdout } = spawnSync("script", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHELL: "/bin/sh" } });
  expect([...stdout.matchAll(/7501;state=(\w+)/g)].map(([, state]) => state)).toEqual(["clear", "working", "error"]);
});
