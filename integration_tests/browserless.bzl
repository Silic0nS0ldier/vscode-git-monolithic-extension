"""
Rules supporting an external browserless instance for integration tests.
"""

load("@bazel_skylib//rules:common_settings.bzl", "BuildSettingInfo")

def _executable_hash_impl(ctx: Ctx):
    target_info: Any = ctx.attr.target[DefaultInfo]
    inputs = depset(
        transitive = [
            target_info.files,
            target_info.default_runfiles.files,
        ],
    )
    out = ctx.actions.declare_file(ctx.label.name + ".sha256")

    out_args = ctx.actions.args()
    out_args.add(out)

    file_list = ctx.actions.args()
    file_list.use_param_file("%s", use_always = True)
    file_list.set_param_file_format("multiline")
    file_list.add_all(inputs, expand_directories = True)

    # Hash only the sorted file digests (stripping output-config path prefixes) so the
    # access key is deterministic across configurations and changes whenever the
    # executable or any of its runfiles change.
    ctx.actions.run_shell(
        arguments = [out_args, file_list],
        command = "set -euo pipefail; LC_ALL=C sort -u \"$2\" | xargs -d '\\n' sha256sum -- | awk '{print $1}' | sha256sum | awk '{print $1}' > \"$1\"",
        inputs = inputs,
        mnemonic = "ExecutableHash",
        outputs = [out],
        progress_message = "Hashing %{label}",
    )
    return [DefaultInfo(files = depset([out]))]

executable_hash = rule(
    implementation = _executable_hash_impl,
    attrs = {
        "target": attr.label(
            executable = True,
            cfg = "target",
            mandatory = True,
            doc = "Executable target whose files and runfiles are hashed.",
        ),
    },
    doc = "Computes a deterministic SHA-256 digest of an executable target and its runfiles.",
)

def _string_flag_file_impl(ctx: Ctx):
    flag_info: Any = ctx.attr.flag[BuildSettingInfo]
    out = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.write(
        output = out,
        content = flag_info.value,
    )
    return [DefaultInfo(files = depset([out]))]

string_flag_file = rule(
    implementation = _string_flag_file_impl,
    attrs = {
        "flag": attr.label(
            mandatory = True,
            providers = [BuildSettingInfo],
            doc = "String build setting whose value is written to the output file.",
        ),
    },
    doc = "Writes the value of a string_flag to a file so tests can read it from runfiles.",
)
