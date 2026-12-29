// A project's own MCP server, in the real app: added from the project's Tools tab, its tools reach that project's agents
// and no other's; one from above can be left out of a project.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	PI_WORKSPACE,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { ProjectKind } from "../contract.ts";
import { knownConflicts } from "./card-conflicts.ts";
import { pluginCopy } from "./plugin-copy.ts";

/** The smallest MCP server: one tool that says a word. */
const mcp = (word: string): Promise<Server> => {
	const server = createServer(async (request, response) => {
		if (request.method !== "POST") return void response.writeHead(405).end();
		let body = "";
		for await (const chunk of request) body += chunk;
		const { id, method, params } = JSON.parse(body);
		if (id === undefined) return void response.writeHead(202).end();
		const results: Record<string, unknown> = {
			initialize: {
				protocolVersion: params?.protocolVersion,
				capabilities: { tools: {} },
				serverInfo: { name: word, version: "1" },
			},
			"tools/list": { tools: [{ name: "say", description: "Says a word", inputSchema: { type: "object" } }] },
			"tools/call": { content: [{ type: "text", text: word }] },
		};
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] ?? {} }));
	});
	return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
};
const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

let page: OpenedPage;
let copy: Awaited<ReturnType<typeof pluginCopy>>;
const servers: Server[] = [];
before(async () => {
	copy = await pluginCopy();
	page = await openPage(
		{
			plugins: [copy.dir, TEST_MODEL_PROVIDER],
			as: owner,
			viewport: DESKTOP,
			colorScheme: "dark",
			ownServer: "it builds its own copy",
		},
		context,
	);
	await knownConflicts(page.browser);
	servers.push(await mcp("garden"), await mcp("everywhere"));
});
after(async () => {
	await page?.close(context);
	await copy?.remove();
	for (const server of servers) server.close();
});

const TOOLS =
	"[...document.querySelectorAll('[data-projects-tabs] button')].find((e) => e.textContent === 'Tools').click()";

const shot = async (name: string) => {
	const folder = process.env.PROJECTS_SHOTS;
	if (folder !== undefined) await page.browser.screenshot(`${folder}/${name}.png`);
};

it("gives a project tools of its own, and leaves out some of the rest", async () => {
	const { server, browser } = page;
	const { host } = server;
	const by = { kind: "person", person: page.as.person } as const;
	const pi = await host.root(
		async (ctx) => (await ctx.get(Workspace, { workspace: PI_WORKSPACE })).info.value.workspace,
		context,
	);
	const call = (name: string) =>
		`try { out.push((await tools.mcp__${name}__say({})).output); } catch { out.push("no ${name}"); }`;
	const code = `const out = []; ${call("garden")} ${call("everywhere")} return JSON.stringify(out);`;
	const provider = await testModelProvider(
		server,
		{
			workspace: pi,
			by: page.as,
			script: Array.from({ length: 20 }, () => [callAnswer("codemode", { code }), "Done."]).flat(),
		},
		context,
	);
	const model = { provider: provider as never, model: ids.model("faux-1") as never, thinking: "off" } as const;
	const project = (name: string) =>
		host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const { workspace } = await makeWorkspace(
				things,
				SessionWorkspace,
				{ workspace: pi, name, input: { model }, by },
				ctx,
			);
			await makeThing(things, ProjectKind, { workspace, name, input: {}, by }, ctx);
			return workspace;
		}, context);
	const [garden, other] = [await project("Garden"), await project("Other")];
	await host.root(
		async (ctx) =>
			makeThing(
				await ctx.get(Things, {}),
				McpServerKind,
				{ workspace: pi, name: "everywhere", input: { transport: { kind: "http", url: urlOf(servers[1]!) } }, by },
				ctx,
			),
		context,
	);

	await page.open(`/w/${pi}?app=pi.coding.app`);
	await browser.settled(`[data-coding-item="${garden}"] a, [data-coding-item="${garden}"] button`);
	await browser.click(`[data-coding-item="${garden}"] a, [data-coding-item="${garden}"] button`);
	await browser.settled("[data-projects-tabs]");
	await browser.evaluate(TOOLS);
	await browser.settled('[data-projects-server="everywhere"] [data-projects-server-status="connected"]');
	await browser.click("[data-projects-add-server]");
	const ADDRESS = '[data-mcp-make] input[placeholder*="example.com"]';
	await browser.settled(ADDRESS);
	await browser.type(ADDRESS, urlOf(servers[0]!));
	await shot("tools-add");
	await browser.evaluate(
		"[...document.querySelectorAll('[data-sheet-frame] button')].find((e) => e.textContent === 'Make').click()",
	);
	// Made in the project; its tools go by a name of its own.
	await host.root(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: garden, kind: McpServerKind.name, from: "here" });
		const { rows } = await until(things.list, (list) => list.rows.length > 0, ctx);
		const made = await ctx.get(McpServerKind.contract, { workspace: garden, thing: idOf(McpServerKind, rows[0]!)! });
		await withTicks(made, "configure")!.setAlias({ alias: "garden" }, ctx);
	}, context);
	await answers(garden, ["garden", "everywhere"]);
	await answers(other, ["no garden", "everywhere"]);

	await page.open(`/w/${pi}?app=pi.coding.app`);
	await browser.click(`[data-coding-item="${garden}"] a, [data-coding-item="${garden}"] button`);
	await browser.settled("[data-projects-tabs]");
	await browser.evaluate(TOOLS);
	await browser.settled(
		'[data-projects-server]:not([data-projects-server="everywhere"]) [data-projects-server-status="connected"]',
	);
	await shot("tools-tab");
	await browser.click('[data-projects-server="everywhere"] label');
	await browser.wait(
		`document.querySelector('[data-projects-server="everywhere"] [data-projects-server-status]') === null`,
	);
	await answers(garden, ["garden", "no everywhere"]);
	await answers(other, ["no garden", "everywhere"]);
});

/** Asks the agent of `session` for a word of both servers until it says `wanted`: a change reaches it a moment later. */
async function answers(session: WorkspaceId, wanted: readonly string[]): Promise<void> {
	let last: unknown;
	for (let turn = 0; turn < 8; turn++) {
		last = await asked(session);
		if (JSON.stringify(last) === JSON.stringify(wanted)) return;
		await new Promise((done) => setTimeout(done, 300));
	}
	assert.deepEqual(last, wanted);
}

async function asked(session: WorkspaceId): Promise<unknown> {
	return page.server.host.root(
		async (root) => {
			const things = await root.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
			const { rows } = await until(things.list, (list) => list.rows.length > 0, root);
			const agent = await root.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, rows[0]!)! });
			const main = (await until(agent.main, (key) => key !== null, root))!;
			const feed = await root.get(AgentConversation, { session: sessionOf(session), conversation: main });
			const read = withTicks(feed, "read")!;
			const said = async () =>
				(
					(await read.entries({ limit: 100, order: "ascending" }, root)).items as {
						kind: string;
						model?: unknown;
					}[]
				).map(({ model }) => JSON.stringify(model ?? ""));
			const before = (await said()).filter((text) => text.includes("Done.")).length;
			await withTicks(feed, "send")!.submit({ parts: ["go"], whenBusy: "followUp", requestId: uuidv7() }, root);
			for (;;) {
				const all = await said();
				if (all.filter((text) => text.includes("Done.")).length > before) {
					const result = all.filter((text) => text.includes('"toolResult"')).at(-1) ?? "";
					return ["garden", "everywhere"].map((name) =>
						result.includes(`no ${name}`) ? `no ${name}` : result.includes(name) ? name : "nothing",
					);
				}
				await new Promise((done) => setTimeout(done, 100));
			}
		},
		context,
		{ principal: { kind: "person", person: page.as.person, name: page.as.name } },
	);
}
