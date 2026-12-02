"""
VSIX package rule.
"""

load("@aspect_bazel_lib//lib:copy_to_directory.bzl", "copy_to_directory_bin_action")
load("@aspect_bazel_lib//lib:stamping.bzl", "STAMP_ATTRS", "maybe_stamp")

def _vscode_ext_transition_impl(_settings: dict[str, Any], _attr: struct) -> dict[str, str]:
    return {
        "//command_line_option:platforms": str(Label(":vscode_ext")),
    }

_vscode_ext_transition = transition(
    implementation = _vscode_ext_transition_impl,
    inputs = [],
    outputs = ["//command_line_option:platforms"],
)

def _vsix_package_impl(ctx: Ctx):
    inputs_dir = ctx.actions.declare_directory(ctx.label.name + "_inputs_dir")

    # The type checker does not yet know that `ToolchainContext` is indexable.
    # # https://github.com/bazelbuild/bazel/issues/32443
    toolchains: Any = ctx.toolchains
    copy_to_directory_bin = toolchains["@aspect_bazel_lib//lib:copy_to_directory_toolchain_type"].copy_to_directory_info.bin
    copy_to_directory_bin_action(
        ctx,
        name = ctx.label.name,
        dst = inputs_dir,
        files = ctx.files.srcs,
        copy_to_directory_bin = copy_to_directory_bin,
    )

    out = ctx.actions.declare_file("%s.vsix" % ctx.label.name)

    # Built from `File` objects rather than `.path` strings so that the command line
    # survives `--experimental_output_paths=strip`. `expand_directories` has to be off,
    # otherwise `inputs_dir` is replaced by the files it contains.
    arguments = ctx.actions.args()
    arguments.add_all(["--in-dir", inputs_dir], expand_directories = False)
    arguments.add_all(["--out-file", out])
    if ctx.attr.verbose:
        arguments.add("--verbose")

    inputs = [inputs_dir]
    env = {
        "BAZEL_BINDIR": ctx.bin_dir.path,
    }
    stamp = maybe_stamp(ctx)
    if stamp:
        inputs.append(stamp.volatile_status_file)
        env["BAZEL_VOLATILE_STATUS_FILE"] = stamp.volatile_status_file.path

    ctx.actions.run(
        executable = ctx.executable._packaging_tool,
        arguments = [arguments],
        env = env,
        inputs = inputs,
        outputs = [out],
        mnemonic = "VsixPackage",
    )
    return [DefaultInfo(files = depset([out]))]

vsix_package = rule(
    implementation = _vsix_package_impl,
    attrs = dict({
        "srcs": attr.label_list(
            mandatory = True,
            allow_files = True,
            doc = "A list of source files to bundle.",
        ),
        "verbose": attr.bool(
            default = False,
            doc = "Show vsce output.",
        ),
        "_packaging_tool": attr.label(
            default = Label(":bin"),
            executable = True,
            cfg = "exec",
        ),
    }, **STAMP_ATTRS),
    toolchains = ["@aspect_bazel_lib//lib:copy_to_directory_toolchain_type"],
    cfg = _vscode_ext_transition,
    doc = """
        Create a Visual Studio Code extension package.
    """,
)
