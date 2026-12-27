import { randomUUID } from "node:crypto";

export type AnyValue =
    | { readonly stringValue: string }
    | { readonly intValue: string };

export interface KeyValue {
    readonly key: string;
    readonly value: AnyValue;
}

export interface InstrumentationScope {
    readonly name: string;
    readonly version?: string;
}

export interface ObservabilitySession {
    readonly id: string;
    readonly resourceAttributes: readonly KeyValue[];
    readonly scope: InstrumentationScope;
    readonly filePrefix: string;
}

export interface ObservabilitySessionOptions {
    readonly serviceName?: string;
    readonly serviceVersion?: string;
}

export function createObservabilitySession(options: ObservabilitySessionOptions = {}): ObservabilitySession {
    const serviceName = options.serviceName ?? "git-monolithic";
    const id = randomUUID();
    const resourceAttributes: KeyValue[] = [
        { key: "service.name", value: { stringValue: serviceName } },
        { key: "service.instance.id", value: { stringValue: id } },
        { key: "process.pid", value: { intValue: process.pid.toString() } },
    ];
    if (options.serviceVersion !== undefined) {
        resourceAttributes.push({ key: "service.version", value: { stringValue: options.serviceVersion } });
    }

    const startedAt = new Date().toISOString().replace(/[:.]/g, "");
    return {
        id,
        resourceAttributes,
        scope: options.serviceVersion === undefined
            ? { name: `${serviceName}.extension` }
            : { name: `${serviceName}.extension`, version: options.serviceVersion },
        filePrefix: `${serviceName.replace(/[^a-zA-Z0-9._-]/g, "_")}-${startedAt}-${id}`,
    };
}
