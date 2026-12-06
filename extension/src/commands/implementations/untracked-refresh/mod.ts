import type { AbstractRepository } from "../../../repository/repository-class/AbstractRepository.js";
import { makeCommandId, type ScmCommand, type ScmCommandOptions } from "../../helpers.js";

const options: ScmCommandOptions = { repository: true };

export function createToggleCommand(): ScmCommand<"toggleUntrackedRefresh"> {
    return {
        commandId: makeCommandId("toggleUntrackedRefresh"),
        async method(repository: AbstractRepository): Promise<void> {
            await repository.setUntrackedRefreshLinked(!repository.untrackedRefreshLinked);
        },
        options,
    };
}

export function createRefreshCommand(): ScmCommand<"refreshUntracked"> {
    return {
        commandId: makeCommandId("refreshUntracked"),
        async method(repository: AbstractRepository): Promise<void> {
            await repository.refreshUntracked();
        },
        options,
    };
}
