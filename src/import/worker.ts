// `ImportThread` on a session's worker: a conversation with the old chat's messages under their own dates, registered
// as a subagent and resolved. All of it is written in one commit before it is registered, so a thread never shows half.

import {
	AssistantEntry,
	allow,
	type Context,
	constant,
	contribute,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, defineTask } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { projectsPlugin } from "../../plugin.ts";
import { ImportThread } from "./contract.ts";

const NOTHING = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/** Told to Pi of an old answer: it cost nothing here. */
const USAGE = { ...NOTHING, totalTokens: 0, cost: { ...NOTHING, total: 0 } };

/**
 * Owns an imported thread's conversation, as a spawn's anchor owns a subagent's: a conversation no task owns counts as
 * a main one. It is over at once.
 */
const Anchor = defineTask<null, { phase: "done" }, null>({
	name: projectsPlugin.id("import-anchor"),
	version: 1,
	initial: () => ({ phase: "done" }),
	phases: {
		done: (_anchor, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context),
	},
	abort: (_anchor, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

export function serveImportThread(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, projectsPlugin.id("import-tasks"), (self) => {
		self.contribute(HarnessPlugins, [defineExtension({ name: projectsPlugin.id("import-tasks"), tasks: [Anchor] })]);
	});
	host.serve(
		ImportThread,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const opened = async (ctx: Context) => {
				const open = (await until(harness, (now) => now !== undefined, ctx))!;
				await open.ready(ctx);
				return open;
			};
			return {
				add: async ({ name, from, person, by, turns }, ctx) => {
					const open = await opened(ctx);
					const agent = open.objects?.agent;
					const [spawn, archive] =
						agent === undefined ? [] : [withTicks(agent, "spawn"), withTicks(agent, "archive")];
					if (spawn === undefined || archive === undefined)
						throw new Error("projects: this session's agents can't have threads");
					const root = await open.durable.root(ctx);
					const id = await root.commit(async (tx) => {
						const taskId = await tx.createTask(Anchor, null, {
							ownership: { kind: "conversation" },
							conversationId: root.id,
							background: true,
						});
						const { id } = await tx.createConversation({ ownership: { kind: "task", taskId } });
						for (const { role, text, at } of turns) {
							if (role === "user") {
								const { content, entry } = inputDraft({ kind: "person", person, name: by }, text, []);
								const model = [{ role, content: [...content], timestamp: at }];
								// Cast: the entry the harness itself would write, with an older time.
								await tx.appendEntry(id, { ...entry, model } as never);
							} else
								await tx.appendEntry(AssistantEntry, id, {
									model: [
										{
											role,
											content: [{ type: "text", text }],
											api: "import",
											provider: "import",
											model: from,
											usage: USAGE,
											stopReason: "stop",
											timestamp: at,
										},
									],
								});
						}
						return id;
					}, ctx);
					const conversation = conversationKey(id);
					await spawn.addAgent({ conversation, name }, ctx);
					await archive.archiveAgent({ conversation, archived: true }, ctx);
					return { conversation };
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("projects: imports are the server's")),
		},
	);
}
