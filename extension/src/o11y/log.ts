import type { LogOutputChannel } from "vscode";
import { type Callsite, isSelected } from "./callsite.js";

// NOTE: Implicitly uses `text/x-code-log-output` as the MIME type, which affects syntax highlighting in the output channel.
let outputChannel: LogOutputChannel | undefined;
export function setOutputChannel(oc: LogOutputChannel) {
    outputChannel = oc;
}
export function unsetOutputChannel() {
    outputChannel = undefined;
}

export function trace(msg: string, callsite?: Callsite) {
    if (isSelected(callsite)) outputChannel?.trace(msg);
}

export function debug(msg: string, callsite?: Callsite) {
    if (isSelected(callsite)) outputChannel?.debug(msg);
}

export function info(msg: string, callsite?: Callsite) {
    if (isSelected(callsite)) outputChannel?.info(msg);
}

export function warn(msg: string, callsite?: Callsite) {
    if (isSelected(callsite)) outputChannel?.warn(msg);
}

export function error(msg: string, callsite?: Callsite) {
    if (isSelected(callsite)) outputChannel?.error(msg);
}
