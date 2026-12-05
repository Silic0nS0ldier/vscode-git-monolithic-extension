# Monolithic Git for VSCode

A fork of VSCode's builtin Git extension (from 2021-09-08), reworked for large repositories that Git is slow to work with. It has since been heavily refactored and does not follow upstream changes.

## Improvements

- File watching is tuned for large repositories.
  - [`git_monolithic.watcherBackend`](vscode://settings/git_monolithic.watcherBackend) selects the bundled watcher (default), VSCode's own file watcher, or [Watchman](https://facebook.github.io/watchman/) (`watchman` must be on `PATH`).
  - Paths ignored by the repository's root `.gitignore` are skipped.
    ([`microsoft/vscode#62725`](https://github.com/microsoft/vscode/issues/62725))
  - A flood of changes (e.g. pulling, switching branches) results in a single refresh once things settle, and only while no Git operation is running and the window is focused. See [`git_monolithic.autorefreshDebounce`](vscode://settings/git_monolithic.autorefreshDebounce) and [`git_monolithic.autorefreshCooldown`](vscode://settings/git_monolithic.autorefreshCooldown).
- Automatic refresh never switches off, however many changes there are. The builtin extension stops refreshing after its "too many active changes" warning.
- Git commands that only read the repository (e.g. `git status`) are stopped after [`git_monolithic.commandTimeout`](vscode://settings/git_monolithic.commandTimeout) (30 seconds by default) instead of leaving the Source Control view stuck.
- When the Source Control view updates, entries are first shown faded for [`git_monolithic.layoutShiftDelay`](vscode://settings/git_monolithic.layoutShiftDelay) (900 ms by default), so a click cannot land on the wrong file.
- Changes are split into _Merge_, _Staged_, _Tracked_ and _Untracked_ sections.
- The Source Control view shows at most 5000 changes. A section with 500 or more is labelled `(too many files)`, as some changes may not be shown.
- Every Git command is logged with its PID in the "Git Monolithic" output channel (at the trace log level), so its start and output can be matched up.

### Staging selected ranges

Staging selected lines is supported, but is more limited than the builtin extension, as the API it relies on [has not been marked as stable](https://github.com/microsoft/vscode/issues/84899).

- The file must be open in only one diff editor.
- Unstaging selected lines is not supported.

## Important

### Builtin Git extension

VSCode's builtin Git extension and Git Monolithic cannot be used together. Git Monolithic only activates when [`git.enabled`](vscode://settings/git.enabled) is `false` (and [`git_monolithic.enabled`](vscode://settings/git_monolithic.enabled) is `true`, the default).

### Windows with Git 2.25 or later

Windows is not supported with Git 2.25 or later. Handling for the changed output of `git rev-parse --show-toplevel` has not been ported to the new Git CLI wrapper yet.
