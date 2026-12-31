// Projects brought from another app: what a file of them holds (`docs/reference.md`, "Import"), and the worker's half,
// which puts one old chat into a project's session as a thread. Data only.

import {
	arr,
	int,
	method,
	obj,
	oneOf,
	opt,
	PersonId,
	Session,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { projectsPlugin } from "../../plugin.ts";

/** What was said once, by the person or by the app's model, and when (ms since 1970). */
export const Turn = obj({ role: oneOf("user", "assistant"), text: str({ min: 1 }), at: int({ min: 0 }) });
export type Turn = Static<typeof Turn>;

/** An old chat. `id` is the app's, `line` what the panel shows below its name. */
export const ImportedChat = obj({
	id: str({ min: 1, max: 100 }),
	name: str({ min: 1, max: 200 }),
	line: opt(str({ max: 160 })),
	turns: arr(Turn, { min: 1 }),
});

export const ImportedProject = obj({
	id: str({ min: 1, max: 100 }),
	name: str({ min: 1, max: 200 }),
	/** The session of a project that is here already, which it is added to; a new one without. */
	into: opt(SessionId),
	instructions: str({ max: 4_000 }),
	memory: str({ max: 12_000 }),
	/** Made Markdown documents of the session, and pinned. */
	documents: arr(obj({ id: str({ min: 1, max: 100 }), name: str({ min: 1, max: 200 }), markdown: str() })),
	chats: arr(ImportedChat),
});
export type ImportedProject = Static<typeof ImportedProject>;

/** The file: where its projects come from ("Claude"), and them. */
export const ImportFile = obj({ from: str({ min: 1, max: 60 }), projects: arr(ImportedProject) });
export type ImportFile = Static<typeof ImportFile>;

/** On a session's worker, for the server alone: one more resolved thread, holding what was said. */
export const ImportThread = projectsPlugin.remote("import-thread", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		add: method(
			obj({
				name: str({ min: 1, max: 200 }),
				from: str(),
				person: PersonId,
				by: str(),
				turns: arr(Turn, { min: 1 }),
			}),
			obj({ conversation: ConversationKey }),
		),
	},
});
