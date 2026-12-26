import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer, json } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { expect, vi } from "vitest";
import { classifySync } from "../classify";
import { NodeEnv } from "./env";

const text = "![[first.png]]\n![[second.png]]";
const assets = ["first.png", "second.png"];

interface Scenario {
	secondFileFailures?: readonly number[];
	commit?: "reject" | "lose reply" | "accept and lose reply";
	unchanged?: { present: string[] };
	push?: "omit second note" | "list both but update one" | "reject second batch";
}

function assetHash(path: string) {
	return createHash("sha256").update(path).digest("hex");
}

async function readUpload(req: IncomingMessage) {
	const body = new Uint8Array(await buffer(req));
	const headers = { "Content-Type": req.headers["content-type"]! };
	const form = await new Response(body, { headers }).formData();
	const { variables } = JSON.parse(form.get("operations") as string) as {
		variables: { input: { path: string; sha256Hash: string; skipCommit?: boolean } };
	};
	expect(variables.input.skipCommit, "UploadNoteAsset must defer commit").toBe(true);
	const file = form.get("0") as File;
	expect(await file.text()).toBe(variables.input.path);
	expect(variables.input.sha256Hash).toBe(assetHash(variables.input.path));
	return file.name;
}

function site(scenario: Scenario, paths: string[]) {
	const uploads: string[] = [];
	const batches: string[][] = [];
	const errors: unknown[] = [];
	const calls = { uploads, batches, discoveries: 0, commits: 0 };
	const base: Record<string, string> = {};
	const accepted: Record<string, string> = {};
	let published = false;
	const failures = scenario.secondFileFailures?.slice();

	function reference(path: string) {
		const present = published || scenario.unchanged?.present.includes(path);
		return {
			path,
			absolutePath: path,
			url: present ? `/assets/${path}` : "",
			sha256Hash: present ? assetHash(path) : null,
		};
	}

	async function respond(req: IncomingMessage, res: ServerResponse) {
		const send = (data: unknown) => res.end(JSON.stringify({ data }));
		res.setHeader("Content-Type", "application/json");
		if (req.headers["content-type"]?.startsWith("multipart/")) {
			const path = await readUpload(req);
			uploads.push(path);
			const failure = path === "second.png" && failures?.shift();
			if (failure) return res.writeHead(failure).end();
			return send({ uploadNoteAsset: { __typename: "UploadNoteAssetPayload", uploadSkipped: false } });
		}

		const { query, variables } = (await json(req)) as {
			query: string;
			variables: { input: { updates: { path: string; content: string }[]; skipCommit?: boolean } };
		};
		if (query.includes("FetchServerHashes")) {
			const hashes = published ? accepted : base;
			return send({ notePaths: paths.map((path) => ({ path, hash: hashes[path] })) });
		}
		if (query.includes("PushNotes")) {
			const { updates } = variables.input;
			for (const update of updates) expect(update.content).toBe(scenario.push ? update.path : text);
			const batch = updates.map((update) => update.path);
			if (batch.length) {
				expect(variables.input.skipCommit, "PushNotes must defer commit").toBe(true);
				batches.push(batch);
			} else {
				calls.discoveries++;
			}
			if (scenario.push === "reject second batch" && batches.length === 2) {
				return send({ pushNotes: { message: "batch rejected" } });
			}
			const partial = scenario.push === "omit second note" || scenario.push === "list both but update one";
			const confirmed = partial ? batch.slice(0, 1) : batch;
			const listed = scenario.push === "omit second note" ? confirmed : paths;
			const refs = scenario.push ? [] : assets.map(reference);
			const notes = listed.map((path, i) => ({ id: i + 1, path, assets: refs, warnings: [] }));
			const updated = confirmed.map((path) => ({ path, url: `/${path}` }));
			return send({ pushNotes: { notes, updated } });
		}
		expect(query).toContain("CommitNotes");
		calls.commits++;
		if (scenario.commit === "accept and lose reply") {
			published = true;
			return res.destroy();
		}
		if (scenario.commit === "lose reply") return res.destroy();
		if (scenario.commit === "reject") return send({ commitNotes: { message: "commit rejected" } });
		return send({ commitNotes: { success: true, updated: [] } });
	}

	const server = createServer((req, res) => {
		void respond(req, res).catch((error: unknown) => {
			errors.push(error);
			res.writeHead(500).end();
		});
	});
	return { server, calls, base, accepted, errors };
}

function cli(folder: string, apiUrl: string) {
	const loader = pathToFileURL(require.resolve("tsx")).href;
	const args = ["--import", loader, join(__dirname, "cmd.ts"), folder, "--api-url", apiUrl, "--api-key", "test"];
	const options = { cwd: folder, env: {}, timeout: 3000, killSignal: "SIGKILL" } as const;
	return new Promise<{ status: number; stderr: string }>((resolve, reject) => {
		execFile(process.execPath, args, options, (error, stdout, stderr) => {
			if (error?.killed) return reject(new Error(`CLI exceeded ${options.timeout} ms: ${stderr}`));
			if (error && error.code !== 1) return reject(new Error(error.message));
			resolve({ status: error ? 1 : 0, stderr });
		});
	});
}

export async function runSync(scenario: Scenario) {
	const count = scenario.push === "reject second batch" ? 101 : scenario.push ? 2 : 1;
	const paths = Array.from({ length: count }, (_, i) => `note-${i}.md`);
	const folder = mkdtempSync(join(tmpdir(), "sync-cli-"));
	const { server, calls, base, accepted, errors } = site(scenario, paths);
	try {
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
		const options = { folder, apiUrl, apiKey: "test", twoWaySync: false };
		const env = new NodeEnv(options);
		for (const path of paths) {
			const content = scenario.push ? path : text;
			accepted[path] = await env.computeHash(content);
			base[path] = scenario.unchanged ? accepted[path] : await env.computeHash(`old ${path}`);
			writeFileSync(join(folder, path), content);
		}
		await env.saveSyncState({ files: base });
		for (const path of assets) writeFileSync(join(folder, path), path);

		async function invoke() {
			const firstRequest = vi.fn();
			server.once("request", firstRequest);
			const { status, stderr } = await cli(folder, apiUrl);
			expect(firstRequest, `CLI exited ${status} before contacting the server: ${stderr}`).toHaveBeenCalled();
			expect(errors).toEqual([]);
			return status;
		}

		const status = await invoke();
		const restarted = new NodeEnv(options);
		const files = restarted.getSyncState().files;
		const changedBase = paths.filter((path) => files[path] !== base[path]);
		const plan = await classifySync(restarted);
		const classified = plan.classifications.map(({ path }) => path);
		expect(classified.sort(), "paths classified after restart").toEqual([...paths].sort());
		const next = plan.classifications.map(({ action }) => action);
		if (scenario.commit === "accept and lose reply") {
			const retryStatus = await invoke();
			const recovered = new NodeEnv(options);
			expect(recovered.getSyncState().files, "persisted base after recovery").toEqual(accepted);
			return { ...calls, status, changedBase, next, retryStatus };
		}
		return { ...calls, status, changedBase, next };
	} finally {
		server.close();
		rmSync(folder, { recursive: true, force: true });
	}
}
