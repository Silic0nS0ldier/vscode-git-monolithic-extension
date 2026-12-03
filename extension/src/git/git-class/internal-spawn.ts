import * as cp from "node:child_process";
import { trace } from "../../o11y/log.js";
import { sanitizePath } from "../helpers.js";
import type { SpawnOptions } from "../SpawnOptions.js";
import { cliEnv } from "./cli-env.js";

export function internalSpawn(
    gitPath: string,
    env: { [key: string]: string },
    args: string[],
    options: SpawnOptions = {},
): cp.ChildProcess {
    if (!gitPath) {
        throw new Error("git could not be found in the system.");
    }

    if (!options.stdio && !options.input) {
        options.stdio = ["ignore", null, null]; // Unless provided, ignore stdin and leave default streams for stdout and stderr
    }

    options.env = {
        ...process.env,
        // TODO `command` argument here is sometimes/always a git subcommand.
        ...cliEnv(env, args[0] ?? "", options.env),
    };

    if (options.cwd) {
        options.cwd = sanitizePath(options.cwd);
    }

    const cmd = `git ${args.join(" ")}`;
    try {
        return cp.spawn(gitPath, args, options);
    } catch (e) {
        trace(`LAUNCH_FAILED > ${cmd}`);
        throw e;
    }
}
