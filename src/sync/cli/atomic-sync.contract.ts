import { describe, expect, it } from "vitest";
import { runSync } from "./atomic-sync.fixture";

function expectUnconfirmed(result: Awaited<ReturnType<typeof runSync>>) {
	expect.soft(result.status, "CLI exit status").toBe(1);
	expect.soft(result.changedBase, "persisted hashes advanced without confirmation").toHaveLength(0);
	expect.soft(new Set(result.next), "next sync against the unchanged remote").toEqual(new Set(["push"]));
}

describe("CLI whole-run atomicity", () => {
	it.each([
		{ status: 413, attempts: 1 },
		{ status: 503, attempts: 10 },
	])("does not commit after the second upload fails with HTTP $status", async ({ status, attempts }) => {
		const result = await runSync({ secondFileFailures: Array<number>(attempts).fill(status) });
		expect(result.batches).toEqual([["note-0.md"]]);
		expect(result.uploads).toEqual(["first.png", ...Array<string>(attempts).fill("second.png")]);
		expect.soft(result.commits).toBe(0);
		expectUnconfirmed(result);
	});

	it.each(["reject", "lose reply"] as const)("keeps the previous base after commit: %s", async (commit) => {
		const result = await runSync({ commit });
		expect(result.batches).toEqual([["note-0.md"]]);
		expect(result.uploads).toEqual(["first.png", "second.png"]);
		expect(result.commits).toBe(1);
		expectUnconfirmed(result);
	});

	it("does not claim an unacknowledged commit or resend the accepted edit on restart", { timeout: 8000 }, async () => {
		const result = await runSync({ commit: "accept and lose reply" });
		expect(result.next).toEqual(["unchanged"]);
		expect(result.commits, "total commit requests across both invocations").toBe(1);
		expect(result).toMatchObject({ retryStatus: 0, batches: [["note-0.md"]], uploads: ["first.png", "second.png"] });
		expect.soft(result.status, "CLI exit status before confirmation").toBe(1);
		expect.soft(result.changedBase, "persisted hashes before restart").toEqual([]);
	});

	it.each(["omit second note", "list both but update one"] as const)(
		"commits neither edit when only one update is confirmed: %s",
		async (push) => {
			const result = await runSync({ push });
			expect(result.batches).toHaveLength(1);
			expect(result.batches[0].sort()).toEqual(["note-0.md", "note-1.md"]);
			expect.soft(result.commits).toBe(0);
			expectUnconfirmed(result);
		}
	);

	it("does not commit the first 100 edits when the second batch is rejected", async () => {
		const result = await runSync({ push: "reject second batch" });
		expect(result.batches.map((batch) => batch.length)).toEqual([100, 1]);
		expect(new Set(result.batches.flat()).size).toBe(101);
		expect.soft(result.commits).toBe(0);
		expectUnconfirmed(result);
	});
});
