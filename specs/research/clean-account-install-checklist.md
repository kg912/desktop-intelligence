# Clean macOS account: DMG install check (D19 d, f — the user's step)

The DMG-only requirement (D19) says a user installs the app from its DMG and nothing else. This check is run by the
user, on an Apple silicon Mac, in a **new standard macOS account** (System Settings → Users & Groups → Add User), which
has no Homebrew, no Node, no `~/.microsandbox`, no `~/.di-vm` and no app data. Record the result as a progress row.

## Build (in the developer account)

1. `npm run package` (signs with the keychain identity; the codesign wrapper retries Apple's timestamp service).
2. `npm run smoke:packaged-vm` — all four lines must read `ok`.
3. Copy `dist/Desktop Intelligence-<version>-arm64.dmg` to `/Users/Shared`.

## Install and first launch (in the new account)

4. Open the DMG from `/Users/Shared`, drag the app to Applications, eject the DMG.
5. Open the app from Applications. Note any Gatekeeper prompt word for word (an Apple Development signature is not
   notarized; a "cannot be opened" prompt is expected and answered with right-click → Open, once).
6. The app window opens; no error banner other than the model connection one.
7. In a terminal in this account: `which brew node msb` prints nothing, `ls ~/.microsandbox` fails.

## Shell (VM)

8. Settings → File System Access: grant one new empty folder with write access.
9. Settings → Shell Tooling: turn on "Let agents run shell commands in a sandbox". The tab shows that the virtual
   machine is not set up yet.
10. Choose "Download and set up". Expect about 1 GB of download, then "set up · verified". Note the time it took.
11. `ls -la ~/.di-vm` shows a link into the app's data folder (`~/Library/Application Support/<app>/vm`).
12. In a chat with a tool-capable model, ask it to run `uname -a; id -u; command -v rg jq`. Approve the dialog. Expect
    a Linux `aarch64` line, `1000`, and paths for `rg` and `jq`.
13. Ask it to create `hello.txt` in the granted folder with a command. Approve. The file appears in Finder.
14. Ask it to run `curl -sI https://example.com`. Expect it to fail (the shell is offline by default).
15. Quit the app. `ps -axo command | grep msb | grep -v grep` prints nothing within 10 seconds.

## Clean up

16. Delete the test account (System Settings → Users & Groups), choosing to delete its home folder.

Report: pass or fail per step, the Gatekeeper wording of step 5, the times of steps 10 and 12, and macOS version.
