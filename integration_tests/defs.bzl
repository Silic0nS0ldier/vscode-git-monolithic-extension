"""
Declares the browser-driven integration test suites.
"""

load("@aspect_rules_js//js:defs.bzl", "js_test")
load("@rules_itest//:itest.bzl", "itest_task", "service_test")
load("//build_defs/lint:linters.bzl", "eslint_test")

# The services bind to the host loopback (`runc_binary` containers share the host network
# namespace), so every suite is Linux-only.
LINUX_ONLY: list[str] = ["@platforms//os:linux"]

# browserless generates one if unset, and the test needs to know it up front.
BROWSERLESS_TOKEN: str = "git-monolithic-itest"

def _scm_itest_impl(
        name: str,
        visibility: list[Label],
        fixture: Label,
        lib: Label,
        entry_point: select[Label],
        package_json: Label,
        size: str,
        untrusted: bool,
        watchman: bool) -> None:
    workspace_subdir = "git-monolithic-itest-" + name

    eslint_test(
        name = name + "_eslint",
        srcs = [lib],
        size = "small",
    )

    native.genrule(
        name = name + "_fixture",
        srcs = [fixture],
        outs = [name + "_fixture.tar"],
        cmd = " ".join([
            "$(execpath :build_workspace_fixture)",
            "$(execpath //build_defs/git_bin:git)",
            workspace_subdir,
            "$(execpath %s)" % fixture,
            "$@",
            "$(BSDTAR_BIN)",
        ]),
        toolchains = ["@bsd_tar_toolchains//:resolved_toolchain"],
        tools = [
            ":build_workspace_fixture",
            "//build_defs/git_bin:dist",
            "//build_defs/git_bin:git",
        ],
        target_compatible_with = LINUX_ONLY,
    )

    itest_task(
        name = name + "_fixture_task",
        args = [
            "$(rootpath //build_defs/git_bin:git)",
            "$(rootpath :%s_fixture)" % name,
        ],
        data = [
            ":" + name + "_fixture",
            "//build_defs/git_bin:git",
        ],
        exe = ":workspace_fixture",
        hygienic = False,
    )

    service_test(
        name = name + "_fixture_task_hygiene_test",
        size = "large",
        timeout = "moderate",
        services = [":" + name + "_fixture_task"],
        test = "@rules_itest//:exit0",
    )

    js_test(
        name = name + "_test_bin",
        data = [
            package_json,
            lib,
        ] + select({
            # Its source maps map coverage (`bazel coverage`) back to the sources.
            ":coverage_enabled": ["//extension:bundle"],
            "//conditions:default": [],
        }),
        entry_point = entry_point,
        env = select({
            ":coverage_enabled": {"ITEST_BUNDLE": "$(rlocationpaths //extension:bundle)"},
            "//conditions:default": {},
        }),
        node_options = [
            "--test-reporter=spec",
            "--test-reporter-destination=stdout",
            "--test-reporter=junit",
            "--test-reporter-destination=$${XML_OUTPUT_FILE}",
        ],
        tags = ["manual"],
        target_compatible_with = LINUX_ONLY,
    )

    coder_service_label = ":code_server_service"
    if untrusted:
        coder_service_label = ":untrusted_code_server_service"
    elif watchman:
        coder_service_label = ":watchman_code_server_service"

    if untrusted and watchman:
        fail("A suite cannot be both untrusted and use the Watchman backend.")

    service_test(
        name = name + "_test",
        size = size,
        # A suite takes 30-50s on CI, too close to the 60s a small test gets. The harness caps
        # every wait to this, less service overhead, so a stuck wait reports itself first.
        timeout = "moderate",
        data = select({
            ":internal_browserless": [],
            "//conditions:default": [
                ":browserless_chromium_token",
                ":external_browserless_endpoint",
            ],
        }),
        env = {
            "ITEST_WORKSPACE_SUBDIR": workspace_subdir,
        } | select({
            ":internal_browserless": {
                "BROWSERLESS_TOKEN": BROWSERLESS_TOKEN,
            },
            "//conditions:default": {
                "BROWSERLESS_ENDPOINT_FILE": "$(rlocationpath :external_browserless_endpoint)",
                "BROWSERLESS_TOKEN_FILE": "$(rlocationpath :browserless_chromium_token)",
            },
        }),
        services = [
            coder_service_label,
            ":" + name + "_fixture_task",
        ] + select({
            ":internal_browserless": [
                ":browserless_chromium_service",
            ],
            "//conditions:default": [],
        }),
        target_compatible_with = LINUX_ONLY,
        test = ":" + name + "_test_bin",
        visibility = visibility,
        exec_properties = {

            # Chromium is heavy, a custom resource keeps overall load manageable.
            "test.resources:chromium_load": "1",
        } | select({
            ":internal_browserless": {
                # At least 2 spare CPU cores for the test to run smoothly.
                "test.resources:cpu": "2",
                # Conservative estimate for memory usage of the test.
                # Ensures hosts with limited memory are not overloaded.
                "test.resources:memory": "4096",
            },
            "//conditions:default": {
                # Browserless and Chromium run outside the test sandbox.
                "test.resources:cpu": "1.5",
                "test.resources:memory": "1024",
            },
        }),
        flaky = True,
    )

scm_itest = macro(
    doc = """
        Declares one browser-driven suite: its repository, its editor and its test.

        Each suite gets its own repository and its own code-server instance, so suites cannot
        observe each other's git state. The suite itself runs as `<name>_test`.
    """,
    implementation = _scm_itest_impl,
    attrs = {
        "entry_point": attr.label(
            doc = "Compiled test entry point, produced by `lib`.",
            mandatory = True,
        ),
        "fixture": attr.label(
            allow_single_file = True,
            configurable = False,
            doc = """
                Script shaping the suite's repository. Run with the git binary and the
                workspace directory as arguments, once `build-workspace-fixture.sh` has
                initialised the repository. The directory is relative to the fixture tree;
                use relative URLs for sibling remotes so the archive can be relocated.
            """,
            mandatory = True,
        ),
        "lib": attr.label(
            configurable = False,
            doc = """
                The suite's own compiled test file. Kept out of this macro because a
                symbolic macro may not declare `dist/*.js` outputs.
            """,
            mandatory = True,
        ),
        "package_json": attr.label(
            allow_single_file = True,
            configurable = False,
            default = "package.json",
            doc = "Manifest anchoring the test's `node_modules` resolution.",
        ),
        "size": attr.string(
            configurable = False,
            default = "small",
            doc = "Size of the generated `service_test`. Its timeout is fixed at `moderate`.",
        ),
        "untrusted": attr.bool(
            configurable = False,
            default = False,
            doc = """
                Opens the workspace in Restricted Mode, for suites covering the
                discovery path the extension takes when `workspace.isTrusted` is false.
            """,
        ),
        "watchman": attr.bool(
            configurable = False,
            doc = "Opens the workspace with the pinned Watchman binary on PATH.",
        ),
    },
)
