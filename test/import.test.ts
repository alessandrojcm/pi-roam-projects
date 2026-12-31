// A file of another app's projects, brought into a real Pi: each a project with its context, its chats resolved threads
// that go on when someone writes in them.
import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { ProjectContexts } from "../contexts.ts";
import { pluginCopy } from "./plugin-copy.ts";

process.env.BENV_PROJECTS_IMPORT_MS = "200";

const FILE = {
	from: "Claude",
	projects: [
		{
			id: "p1",
			name: "Garden",
			instructions: "Answer as a gardener.",
			memory: "- Clay soil",
			documents: [{ id: "d1", name: "Beds.md", markdown: "# Beds\n\nTwo." }],
			chats: [
				{
					id: "c1",
					name: "Tomatoes",
					line: "Claude chat from 1 May 2025",
					turns: [
						{ role: "user", text: "When do I sow?", at: 1_746_090_000_000 },
						{ role: "assistant", text: "In March, indoors.", at: 1_746_090_060_000 },
					],
				},
				{ id: "c2", name: "Slugs", turns: [{ role: "user", text: "Help", at: 1_746_090_000_000 }] },
			],
		},
	],
};

let t: TestServer;
let person: PagePerson;
let model: { provider: never; model: never; thinking: "off" };
let copy: Awaited<ReturnType<typeof pluginCopy>>;
before(async () => {
	copy = await pluginCopy();
	t = await testServer({ plugins: [copy.dir, TEST_MODEL_PROVIDER] }, context);
	person = await owner(t, context);
	const workspace = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(t, { workspace, by: person, script: ["Still in March."] }, context);
	model = { provider: provider as never, model: ids.model("faux-1") as never, thinking: "off" };
	await mkdir(join(t.home, ".config", "pi"), { recursive: true });
});
after(async () => {
	await t?.close(context);
	await copy?.remove();
});

const as = async <T>(step: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
	(await t.client(person, context)).root(step, context);
const file = () => join(t.home, ".config", "pi", "projects-import.json");

/** Writes the file and waits until it was brought. */
async function bring(
	asked: object = FILE,
): Promise<Record<string, { session: SessionId; chats: Record<string, string> }>> {
	await writeFile(file(), JSON.stringify(asked));
	while (
		await access(file()).then(
			() => true,
			() => false,
		)
	)
		await new Promise((done) => setTimeout(done, 100));
	return JSON.parse(await readFile(join(t.dataDir, "projects-import.done.json"), "utf8"));
}
async function agentOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const { rows } = await until(things.list, (list) => list.rows.length > 0, ctx);
	return ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, rows[0]!)! });
}

it("brings a project with its context, and its chats as resolved threads that go on", async () => {
	const { session, chats } = (await bring())["Claude:p1"]!;
	const project = await t.host.root(
		async (ctx) => (await ctx.get(ProjectContexts, {})).read({ session }, ctx),
		context,
	);
	assert.deepEqual([project!.goal, project!.memory], ["Answer as a gardener.", "- Clay soil"]);
	assert.deepEqual(project!.notes[chats.c1!], { line: "Claude chat from 1 May 2025", at: 1_746_090_060_000 });
	await as(async (ctx) => {
		const [pinned] = project!.artifacts;
		const document = await ctx.get(DocumentKind.contract, {
			workspace: session as string as WorkspaceId,
			thing: pinned!.thing as never,
		});
		assert.equal((await withTicks(document, "read")!.readText({}, ctx)).markdown, "# Beds\n\nTwo.");
		const agent = await agentOf(session, ctx);
		const resolved = await until(agent.archivedSubagents, ({ rows }) => rows.length === 2, ctx);
		assert.deepEqual(resolved.rows.map(({ name }) => name).sort(), ["Slugs", "Tomatoes"]);
		const conversation = chats.c1 as never;
		const feed = await ctx.get(AgentConversation, { session, conversation });
		const read = withTicks(feed, "read")!;
		const all = async () =>
			(await read.entries({ limit: 100, order: "ascending" }, ctx)).items as { model?: { timestamp: number }[] }[];
		const before = await all();
		assert.deepEqual(
			before.map(({ model }) => model![0]!.timestamp),
			[1_746_090_000_000, 1_746_090_060_000],
		);
		await withTicks(agent, "configure")!.setModel({ conversation, model }, ctx);
		await withTicks(agent, "archive")!.archiveAgent({ conversation, archived: false }, ctx);
		await withTicks(feed, "send")!.submit({ parts: ["Really?"], whenBusy: "followUp", requestId: uuidv7() }, ctx);
		while (!JSON.stringify(await all()).includes("Still in March."))
			await new Promise((done) => setTimeout(done, 100));
	});
});

it("brings nothing twice", async () => {
	const first = await bring();
	assert.deepEqual(await bring(), first);
	await as(async (ctx) => {
		const agent = await agentOf(first["Claude:p1"]!.session, ctx);
		const count = async (which: "subagents" | "archivedSubagents") => {
			const list = await agent[which].watch(ctx);
			await list.stop();
			return list.value.rows.length;
		};
		assert.equal((await count("subagents")) + (await count("archivedSubagents")), 2);
	});
	assert.deepEqual(t.errors, []);
});

it("adds to a project that is here, and keeps what it has", async () => {
	const { session } = (await bring())["Claude:p1"]!;
	const read = () => t.host.root(async (ctx) => (await ctx.get(ProjectContexts, {})).read({ session }, ctx), context);
	const had = (await read())!;
	const turns = [{ role: "user", text: "And leeks?", at: 1_760_000_000_000 }];
	const chats = [{ id: "g1", name: "Leeks", line: "ChatGPT chat", turns }];
	const more = {
		id: "p9",
		name: "Garden",
		into: session,
		instructions: "",
		memory: "- Leeks too",
		documents: [],
		chats,
	};
	const done = (await bring({ from: "ChatGPT", projects: [more] }))["ChatGPT:p9"]!;
	assert.equal(done.session, session);
	const now = (await read())!;
	assert.deepEqual(now, {
		...had,
		memory: "- Clay soil\n\n- Leeks too",
		notes: { ...had.notes, [done.chats.g1!]: { line: "ChatGPT chat", at: 1_760_000_000_000 } },
	});
	await as(async (ctx) => {
		const agent = await agentOf(session, ctx);
		const resolved = await until(
			agent.archivedSubagents,
			({ rows }) => rows.some((row) => row.name === "Leeks"),
			ctx,
		);
		assert.ok(resolved.rows.some(({ name }) => name === "Slugs"));
	});
	assert.deepEqual(t.errors, []);
});
