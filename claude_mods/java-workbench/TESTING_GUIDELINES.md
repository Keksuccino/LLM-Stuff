# Testing Guidelines

## The engine's checks

```bash
claude plugin validate .
claude plugin test .
```

- `validate` reads the manifest and the hooks module the way the engine does. Every engine call has to be spelled `$.noun.method(...)` inside `hooks/register.tsx`: `$` itself never leaves that file. The other modules reach the engine through the `Engine` closures it builds (`hooks/host.ts`).
- `tests/workbench.test.tsx` runs the mod inside the engine's test kit, on the desktop and the terminal surface. A fake agent root with two workspaces lives in memory there. The tests answer the mod's file reads, git commands and process calls from it, then draw every tab, start a run, send console input and stop it. The kit rejects any tree a surface can't draw, so a passing test also means every element and prop is valid there.
- Never test the wording of texts. Find elements by `key` and by data such as names, versions and hashes.

## The live harness

`dev/harness` runs the mod's own logic modules (detection, git, the runner, the console parser) in Node, against real projects, real git and real processes. `engine.mjs` stands in for the closures `register.tsx` builds over `$`. Use it for anything the test kit can't show: how Gradle, the game and the daemons really behave.

```bash
cd dev/harness && tsc -p .
node --import ./loader.mjs detect.mjs "<project folder>"
node --import ./loader.mjs run-target.mjs "<workspace folder>" <agent root prefix or -> "<target label>" [console line]
```

- `tsc -p .` compiles the logic modules to `out/` (git ignores it). `loader.mjs` resolves the modules' extensionless imports. Compile again after every change.
- `detect.mjs` prints the project, its workspaces and every run target the sidebar finds.
- `run-target.mjs` starts a target the way the Run tab does. It waits until the game is up (other programs get five seconds), sends the optional console line, presses Stop and reports whether the run's program is gone. A custom target's main class comes from `MAIN` (`MAIN=demo.App`).

## Staying out of the way

- Test runs never open a window: use a dedicated server target (headless) or the project's own off-screen client script (see the project's own `TESTING_GUIDELINES.md`), never a normal client.
- A server needs `eula=true` in its run folder. Only use run folders where it is already accepted: accepting the EULA is the person's decision.
- Gradle daemons are shared with IntelliJ and other sessions. Never stop them from a test; let them expire.
- Check `pgrep -fl <workspace path>` after a run test: Stop and Kill must leave no process of the run behind.
- Never commit or push in the person's repositories from a test. Git tests use a throwaway repository with a local bare remote.
