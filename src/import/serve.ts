// Brings projects from a file on the server's machine (`~/.config/pi/projects-import.json`): each becomes a session
// that is a project, with its instructions, memory and documents, its old chats resolved threads in it. What is done is
// written down after each step (`projects-import.done.json` in the Pi's data directory), so a Pi that stops halfway goes
// on where it was, and the same project or chat is never brought twice. The file is renamed once all of it is here.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	type Context,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	sessionOf,
	sleep,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { checkValue, makeThing, makeWorkspace, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ProjectContext, ProjectContexts } from "../../contexts.ts";
import { projectsPlugin } from "../../plugin.ts";
import { type ImportedProject, ImportFile, ImportThread } from "./contract.ts";

/** How often the file is looked for; `BENV_PROJECTS_IMPORT_MS` for tests. */
const EVERY_MS = Number(process.env.BENV_PROJECTS_IMPORT_MS) || 15_000;

type Done = {
	readonly session: string;
	readonly documents: Record<string, string>;
	readonly chats: Record<string, string>;
	whole?: true;
};

export function serveImport(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, projectsPlugin.id("import"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.onLive(async (ctx) => {
			let failed: string | undefined;
			while (!ctx.abortSignal?.aborted) {
				try {
					await look(runtime.value, ctx);
					failed = undefined;
				} catch (error) {
					if (ctx.abortSignal?.aborted) return;
					// Said once: a wrong file stays wrong until someone changes it.
					if (failed !== String(error)) reportError("projects: the import stopped; trying again", error, ctx);
					failed = String(error);
				}
				await sleep(EVERY_MS, ctx);
			}
		});
		return {};
	});
}

async function look(runtime: ServerRuntime, ctx: Context): Promise<void> {
	const file = join(runtime.home, ".config", "pi", "projects-import.json");
	const asked = await readJson(file);
	if (asked === undefined) return;
	const wrong = checkValue(ImportFile, asked);
	if (wrong !== undefined) throw new Error(`projects: ${file}: ${wrong}`);
	const { from, projects } = asked as ImportFile;
	const record = join(runtime.dataDir, "projects-import.done.json");
	const done = ((await readJson(record)) ?? {}) as Record<string, Done>;
	const save = () => writeJson(record, done);
	for (const project of projects) await bring(runtime, from, project, done, save, ctx);
	await rename(file, `${file}.done`);
}

async function bring(
	{ host }: ServerRuntime,
	from: string,
	project: ImportedProject,
	all: Record<string, Done>,
	save: () => Promise<void>,
	context: Context,
): Promise<void> {
	const key = `${from}:${project.id}`;
	if (all[key]?.whole) return;
	const owner = await host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return { person: await things.owner({}, ctx), pi: await things.pi({}, ctx) };
	}, context);
	const by = { kind: "person", person: owner.person } as const;
	if (all[key] === undefined && project.into !== undefined) {
		if ((await contextOf(host, project.into, context)) === null)
			throw new Error(`projects: ${project.into} is no project here`);
		all[key] = { session: project.into, documents: {}, chats: {} };
		await save();
	}
	if (all[key] === undefined) {
		const { workspace } = await host.root(
			async (ctx) =>
				makeWorkspace(
					await ctx.get(Things, {}),
					SessionWorkspace,
					{ workspace: owner.pi, name: project.name, input: { shared: false }, by },
					ctx,
				),
			context,
		);
		all[key] = { session: sessionOf(workspace), documents: {}, chats: {} };
		await save();
	}
	const done = all[key]!;
	const session = done.session as SessionId;
	const workspace = session as string as WorkspaceId;
	for (const { id, name, markdown } of project.documents) {
		if (done.documents[id] !== undefined) continue;
		const { thing } = await host.root(
			async (ctx) =>
				makeThing(
					await ctx.get(Things, {}),
					DocumentKind,
					// Kept by its key: made once, also when the Pi stops before it is written down.
					{ workspace, name, input: { markdown }, by, key: `projects-import:${key}:${id}` },
					ctx,
				),
			context,
		);
		done.documents[id] = thing;
		await save();
	}
	for (const { id, name, turns } of project.chats) {
		if (done.chats[id] !== undefined) continue;
		const { conversation } = await host.root(
			async (ctx) =>
				(await ctx.get(ImportThread, { session })).add({ name, from, person: owner.person, by: "You", turns }, ctx),
			context,
		);
		done.chats[id] = conversation;
		await save();
	}
	const lines = project.chats.flatMap(({ id, line, turns }) =>
		line === undefined ? [] : [[done.chats[id] as ConversationKey, { line, at: turns.at(-1)!.at }] as const],
	);
	const brought: ProjectContext = {
		goal: project.instructions,
		memory: project.memory,
		reacts: true,
		notes: Object.fromEntries(lines),
		plans: {},
		outputs: {},
		files: [],
		pins: [],
		artifacts: project.documents.map(({ id, name }) => ({ thing: done.documents[id] as ThingId, name })),
		views: [],
		places: [],
	};
	const had = project.into === undefined ? null : await contextOf(host, session, context);
	const next = had === null ? brought : added(had, brought);
	await host.root(async (ctx) => (await ctx.get(ProjectContexts, {})).write({ session, context: next }, ctx), context);
	done.whole = true;
	await save();
}

const contextOf = (host: ServerRuntime["host"], session: SessionId, context: Context) =>
	host.root(async (ctx) => (await ctx.get(ProjectContexts, {})).read({ session }, ctx), context);

/** A project with what was brought to it: its own comes first, and nothing of it goes. */
function added(had: ProjectContext, brought: ProjectContext): ProjectContext {
	const both = (a: string, b: string) => [a, b].filter((text) => text.trim() !== "").join("\n\n");
	return {
		...had,
		goal: both(had.goal, brought.goal),
		memory: both(had.memory, brought.memory),
		notes: { ...brought.notes, ...had.notes },
		artifacts: [...had.artifacts, ...brought.artifacts],
	};
}

async function readJson(file: string): Promise<unknown> {
	const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
	return text === undefined ? undefined : JSON.parse(text);
}

async function writeJson(file: string, value: unknown): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	await writeFile(`${file}.tmp`, JSON.stringify(value), { mode: 0o600, flush: true });
	await rename(`${file}.tmp`, file);
}
