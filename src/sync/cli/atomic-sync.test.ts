import { describe, expect, it } from "vitest";
import { runSync } from "./atomic-sync.fixture";

describe("CLI attachment reconciliation", () => {
	it("retries only the missing attachment after a 503 without pushing unchanged Markdown", async () => {
		const result = await runSync({ unchanged: { present: ["first.png"] }, secondFileFailures: [503] });
		expect(result).toEqual({
			status: 0,
			batches: [],
			discoveries: 1,
			uploads: ["second.png", "second.png"],
			commits: 1,
			changedBase: [],
			next: ["unchanged"],
		});
	});

	it("does not commit when Markdown and both attachments match", async () => {
		const result = await runSync({ unchanged: { present: ["first.png", "second.png"] } });
		expect(result).toEqual({
			status: 0,
			batches: [],
			discoveries: 1,
			uploads: [],
			commits: 0,
			changedBase: [],
			next: ["unchanged"],
		});
	});
});
