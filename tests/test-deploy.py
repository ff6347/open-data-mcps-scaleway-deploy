# ABOUTME: Exercises deployment input validation without cloud API calls.
# ABOUTME: Runs the actual shell entrypoint with isolated configuration files.

import os
import pathlib
import shlex
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "deploy.sh"
CONFIG = {
    "ORGANIZATION_ID": "22222222-2222-4222-8222-222222222222",
    "PROJECT_ID": "11111111-1111-4111-8111-111111111111",
    "REGION": "fr-par",
    "NAMESPACE_ID": "",
    "NAMESPACE_NAME": "deployment-check",
    "CONTAINER_NAME": "deployment-check",
    "IMAGE": "ghcr.io/technologiestiftung/berlin-open-data-mcp:test",
    "PRIVACY": "private",
    "MVCPU_LIMIT": "1000",
    "MEMORY_LIMIT_BYTES": "2048000000",
    "PORT": "8080",
    "MIN_SCALE": "0",
    "MAX_SCALE": "2",
    "CONCURRENT_REQUESTS": "1",
    "TIMEOUT_SECONDS": "120",
    "HEALTH_PATH": "/health",
}


class DeploymentValidation(unittest.TestCase):
    def run_command(self, command="check", changes=None):
        config = CONFIG | (changes or {})
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            shutil.copyfile(SCRIPT, root / "deploy.sh")
            (root / "deploy.conf").write_text(
                "".join(
                    f"{key}={shlex.quote(value)}\n" for key, value in config.items()
                )
            )
            return subprocess.run(
                ["bash", str(root / "deploy.sh"), command],
                cwd=root,
                env=os.environ
                | {
                    "SCW_CONFIG_PATH": str(root / "scw.yaml"),
                    "SCW_ACCESS_KEY": "",
                    "SCW_SECRET_KEY": "",
                    "SCW_PROFILE": "",
                    "SCW_API_URL": "http://127.0.0.1:1",
                },
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )

    def assert_rejected(self, changes, message, command="check"):
        result = self.run_command(command, changes)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn(message, result.stderr)

    def test_namespace_can_be_selected_by_name(self):
        result = self.run_command()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "Configuration valid.\n")
        self.assertEqual(result.stderr, "")

    def test_namespace_id_does_not_require_a_name(self):
        result = self.run_command(
            changes={"NAMESPACE_ID": CONFIG["PROJECT_ID"], "NAMESPACE_NAME": ""}
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")

    def test_required_inputs_are_checked_before_cloud_commands(self):
        for command in ("create", "deploy"):
            for field in (
                "ORGANIZATION_ID",
                "PROJECT_ID",
                "REGION",
                "CONTAINER_NAME",
                "IMAGE",
                "PRIVACY",
            ):
                with self.subTest(command=command, field=field):
                    self.assert_rejected({field: ""}, field, command)

    def test_namespace_selection_is_required(self):
        self.assert_rejected({"NAMESPACE_NAME": ""}, "NAMESPACE_ID or NAMESPACE_NAME")

    def test_uuid_inputs_are_validated(self):
        for field in ("ORGANIZATION_ID", "PROJECT_ID", "NAMESPACE_ID"):
            with self.subTest(field=field):
                self.assert_rejected({field: "invalid"}, field)

    def test_privacy_must_be_explicit(self):
        self.assert_rejected({"PRIVACY": "default"}, "PRIVACY")

    def test_numeric_inputs_must_be_nonnegative_integers(self):
        for field in (
            "MVCPU_LIMIT",
            "MEMORY_LIMIT_BYTES",
            "PORT",
            "MIN_SCALE",
            "MAX_SCALE",
            "CONCURRENT_REQUESTS",
            "TIMEOUT_SECONDS",
        ):
            for value in ("-1", "1.5", "text"):
                with self.subTest(field=field, value=value):
                    self.assert_rejected({field: value}, field)

    def test_resource_limits_must_be_positive(self):
        for field in (
            "MVCPU_LIMIT",
            "MEMORY_LIMIT_BYTES",
            "PORT",
            "MAX_SCALE",
            "CONCURRENT_REQUESTS",
            "TIMEOUT_SECONDS",
        ):
            with self.subTest(field=field):
                self.assert_rejected({field: "0"}, field)

    def test_scale_and_port_bounds(self):
        self.assert_rejected({"MIN_SCALE": "3"}, "MIN_SCALE")
        self.assert_rejected({"PORT": "65536"}, "PORT")

    def test_liveness_path_must_be_absolute(self):
        self.assert_rejected({"HEALTH_PATH": "health"}, "HEALTH_PATH")

    def test_failed_namespace_lookup_stops_before_mutation(self):
        for command in ("create", "deploy"):
            for namespace_id in ("", CONFIG["PROJECT_ID"]):
                with self.subTest(command=command, namespace_id=namespace_id):
                    result = self.run_command(command, {"NAMESPACE_ID": namespace_id})
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, "")
                    self.assertEqual(
                        result.stderr,
                        '{"error":"scaleway-sdk-go: access key cannot be empty"}\n',
                    )

    def test_unknown_command_is_rejected(self):
        self.assert_rejected({}, "Usage:", "delete")


if __name__ == "__main__":
    unittest.main()
