import { isErr, unwrap } from "monolithic-git-interop/util/result";
import { spanOutput } from "../../o11y/span-output.js";
import { span } from "../../o11y/span.js";
import { getGitErrorCode, GitError } from "../error.js";
import { exec, type IExecutionResult } from "../exec.js";
import type { SpawnOptions } from "../SpawnOptions.js";
import { internalSpawn } from "./internal-spawn.js";

let runCounter = 0;

export async function internalExec(
    gitPath: string,
    env: { [key: string]: string },
    args: string[],
    options: SpawnOptions,
): Promise<IExecutionResult<string>> {
    const invocId = `CMD_1_${runCounter++}`;
    using invocation = await span({
        name: "git.command",
        attributes: {
            "git.command.id": invocId,
            "git.command.executable": gitPath,
            "git.command.arguments": args.join(" "),
        },
        ...spanOutput({
            start: `${invocId} > ${gitPath} ${args.join(" ")}`,
            complete: completion => {
                return `${invocId} < ${completion.status === "error" ? "FAILED" : "SUCCESS"}`;
            },
        }),
    });

    const child = internalSpawn(gitPath, env, args, options);
    invocation.setAttribute("git.command.executable", child.spawnfile);
    invocation.setAttribute("git.command.arguments", child.spawnargs.join(" "));

    if (options.onSpawn) {
        options.onSpawn(child);
    }

    if (options.input) {
        if (!child.stdin) {
            throw new Error("stdin not available");
        }
        child.stdin.end(options.input, "utf8");
    }

    const pid = child.pid;
    if (pid !== undefined) invocation.setAttribute("process.pid", pid);

    const execResult = await exec(child, options.abortSignal);

    if (isErr(execResult)) {
        const error = unwrap(execResult);
        invocation.fail(error);
        throw error;
    }

    const bufferResult = unwrap(execResult);

    if (bufferResult.stderr.length > 0) {
        invocation.setAttribute("git.command.stderr", clampOutput(bufferResult.stderr));
    }
    invocation.setAttribute("git.command.stdout", clampOutput(bufferResult.stdout.toString("utf8")));

    const result: IExecutionResult<string> = {
        exitCode: bufferResult.exitCode,
        stderr: bufferResult.stderr,
        stdout: bufferResult.stdout.toString("utf-8"),
    };

    if (bufferResult.exitCode) {
        const error = new GitError({
            exitCode: result.exitCode,
            gitArgs: args,
            gitCommand: args[0],
            gitErrorCode: getGitErrorCode(result.stderr),
            message: "Failed to execute git",
            stderr: result.stderr,
            stdout: result.stdout,
        });
        invocation.fail(error);
        return Promise.reject<IExecutionResult<string>>(error);
    }

    invocation.succeed();
    return result;
}

function clampOutput(value: string): string {
    return value.length > 150 ? `${value.slice(0, 150)} (${value.length - 150} chars hidden)` : value;
}
