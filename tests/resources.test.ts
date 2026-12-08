// ABOUTME: Exercises exact-name resource selection and CLI response validation.
// ABOUTME: Verifies ambiguous or malformed results cannot imply confirmed absence.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readResource, selectResource } from "../deployment/resources.ts";

const resource = {
	id: "11111111-1111-4111-8111-111111111111",
	name: "deployment-check",
	project_id: "22222222-2222-4222-8222-222222222222",
};

function select(value: unknown) {
	return selectResource(
		value,
		"project_id",
		resource.project_id,
		resource.name,
	);
}

test("selects only the exact configured name", () => {
	const partialMatch = { ...resource, name: `${resource.name}-other` };
	assert.equal(select([partialMatch, resource]), resource);
	assert.equal(select([partialMatch]), undefined);
});

test("a successful empty list confirms absence", () => {
	assert.equal(select([]), undefined);
});

test("duplicate exact names are ambiguous", () => {
	assert.throws(() => select([resource, resource]), /Ambiguous/);
});

test("out-of-scope resources are rejected", () => {
	assert.throws(() => select([{ ...resource, project_id: "other" }]), /scope/);
	assert.throws(
		() =>
			selectResource([resource], "namespace_id", resource.id, resource.name),
		/scope/,
	);
});

test("invalid lists cannot be mistaken for absence", () => {
	for (const value of [null, {}, "", [null], [{ name: resource.name }]]) {
		assert.throws(() => select(value), /resource/i);
	}
});

test("resource responses require a nonempty ID and name", () => {
	assert.equal(readResource(resource), resource);
	for (const value of [
		null,
		{},
		{ ...resource, id: "" },
		{ ...resource, name: 1 },
	]) {
		assert.throws(() => readResource(value), /resource/i);
	}
});
