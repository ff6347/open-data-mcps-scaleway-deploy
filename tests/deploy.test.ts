// ABOUTME: Runs deployment validation and authentication failure paths without cloud access.
// ABOUTME: Exercises the actual TypeScript entrypoint and Scaleway executable.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const validConfig = {
	organizationId: "22222222-2222-4222-8222-222222222222",
	projectId: "11111111-1111-4111-8111-111111111111",
	region: "fr-par",
	namespaceId: "",
	namespaceName: "deployment-check",
	containerName: "deployment-check",
	image: "ghcr.io/technologiestiftung/berlin-open-data-mcp:test",
	privacy: "private",
	mvCpuLimit: 1000,
	memoryLimitBytes: 2048000000,
	port: 8080,
	minScale: 0,
	maxScale: 2,
	concurrentRequests: 1,
	timeoutSeconds: 120,
	healthPath: "/health",
};

function runCommand(
	command = "check",
	changes: Record<string, unknown> = {},
	environment: Record<string, string> = {},
) {
	const directory = mkdtempSync(join(tmpdir(), "scaleway-deploy-"));
	try {
		for (const path of ["deploy.ts", "deployment"]) {
			cpSync(new URL(`../${path}`, import.meta.url), join(directory, path), {
				recursive: true,
			});
		}
		writeFileSync(
			join(directory, "config.json"),
			JSON.stringify({ ...validConfig, ...changes }),
		);
		return spawnSync(
			process.execPath,
			[join(directory, "deploy.ts"), command],
			{
				cwd: directory,
				env: {
					...process.env,
					SCW_DEFAULT_ORGANIZATION_ID: undefined,
					SCW_DEFAULT_PROJECT_ID: undefined,
					SCW_DEFAULT_REGION: undefined,
					SCW_ACCESS_KEY: "",
					SCW_SECRET_KEY: "",
					...environment,
					SCW_CONFIG_PATH: join(directory, "scw.yaml"),
					SCW_PROFILE: "",
					SCW_API_URL: "http://127.0.0.1:1",
				},
				encoding: "utf8",
				timeout: 10000,
			},
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

function assertRejected(
	changes: Record<string, unknown>,
	message: string,
	command = "check",
	environment: Record<string, string> = {},
) {
	const result = runCommand(command, changes, environment);
	assert.ifError(result.error);
	assert.notEqual(result.status, 0);
	assert.equal(result.stdout, "");
	assert.ok(result.stderr.includes(message), result.stderr);
}

test("namespace can be selected by name or by ID without a name", () => {
	for (const changes of [
		{},
		{ namespaceId: validConfig.projectId, namespaceName: "" },
	]) {
		const result = runCommand("check", changes);
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, "Configuration valid.\n");
		assert.equal(result.stderr, "");
	}
});

test("required settings are checked before cloud commands", () => {
	for (const command of ["create", "deploy"]) {
		for (const field of [
			"organizationId",
			"projectId",
			"region",
			"containerName",
			"image",
			"privacy",
		]) {
			assertRejected({ [field]: "" }, field, command);
		}
	}
});

test("namespace selection and valid IDs are required", () => {
	assertRejected({ namespaceName: "" }, "namespaceId or namespaceName");
	for (const field of ["organizationId", "projectId", "namespaceId"]) {
		assertRejected({ [field]: "invalid" }, field);
	}
});

test("privacy, region and liveness path are validated", () => {
	assertRejected({ privacy: "default" }, "privacy");
	assertRejected({ region: "unknown" }, "region");
	assertRejected({ healthPath: "health" }, "healthPath");
});

test("numeric settings must be safe nonnegative integers", () => {
	for (const field of [
		"mvCpuLimit",
		"memoryLimitBytes",
		"port",
		"minScale",
		"maxScale",
		"concurrentRequests",
		"timeoutSeconds",
	]) {
		for (const value of [-1, 1.5, "1000", null, Number.MAX_SAFE_INTEGER + 1]) {
			assertRejected({ [field]: value }, field);
		}
		if (field !== "minScale") assertRejected({ [field]: 0 }, field);
	}
	assertRejected({ minScale: 3 }, "minScale");
	assertRejected({ port: 65536 }, "port");
});

test("failed namespace lookup stops before mutation", () => {
	for (const command of ["create", "deploy"]) {
		for (const namespaceId of ["", validConfig.projectId]) {
			const result = runCommand(command, { namespaceId });
			assert.ifError(result.error);
			assert.notEqual(result.status, 0);
			assert.equal(result.stdout, "");
			assert.equal(
				result.stderr,
				'Error: {"error":"scaleway-sdk-go: access key cannot be empty"}\n',
			);
		}
	}
});

test("environment overrides are resolved before validation", () => {
	const result = runCommand(
		"check",
		{ organizationId: "invalid", projectId: "invalid", region: "invalid" },
		{
			SCW_DEFAULT_ORGANIZATION_ID: validConfig.organizationId,
			SCW_DEFAULT_PROJECT_ID: validConfig.projectId,
			SCW_DEFAULT_REGION: "nl-ams",
		},
	);
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout, "Configuration valid.\n");
	assert.equal(result.stderr, "");
});

test("invalid or empty environment overrides do not fall back to JSON", () => {
	for (const [variable, field] of [
		["SCW_DEFAULT_ORGANIZATION_ID", "organizationId"],
		["SCW_DEFAULT_PROJECT_ID", "projectId"],
		["SCW_DEFAULT_REGION", "region"],
	]) {
		for (const value of ["invalid", ""]) {
			assertRejected({}, field, "check", { [variable]: value });
		}
	}
});

test("the CLI request uses the environment project and region", () => {
	const projectId = "33333333-3333-4333-8333-333333333333";
	const result = runCommand("create", {}, {
		SCW_ACCESS_KEY: "SCW11111111111111111",
		SCW_SECRET_KEY: validConfig.projectId,
		SCW_DEFAULT_ORGANIZATION_ID: validConfig.organizationId,
		SCW_DEFAULT_PROJECT_ID: projectId,
		SCW_DEFAULT_REGION: "nl-ams",
	});
	assert.ifError(result.error);
	assert.notEqual(result.status, 0);
	assert.equal(result.stdout, "");
	const failure: unknown = JSON.parse(result.stderr.replace(/^Error: /, ""));
	assert.ok(
		typeof failure === "object" && failure !== null &&
		"error" in failure && typeof failure.error === "string",
	);
	assert.match(failure.error, /connection refused/);
	const match = failure.error.match(/Get "([^"]+)"/);
	assert.ok(match, failure.error);
	const url = new URL(match[1]);
	assert.equal(url.origin, "http://127.0.0.1:1");
	assert.equal(url.pathname, "/containers/v1/regions/nl-ams/namespaces");
	assert.equal(url.searchParams.get("project_id"), projectId);
});

test("unknown commands are rejected", () => {
	assertRejected({}, "Usage:", "delete");
});
