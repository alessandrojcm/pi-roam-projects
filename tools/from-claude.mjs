#!/usr/bin/env node
// Turns an unpacked export of claude.ai into the file the plugin imports (docs/reference.md, "Import").
//   node tools/from-claude.mjs <export folder> <chats.json> > ~/.config/pi/projects-import.json
// The export doesn't say which project a chat was in, so `chats.json` does: { "<project uuid>": ["<chat uuid>", …] }.
// Projects it leaves out are not imported.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [folder, choices] = process.argv.slice(2);
const read = (...path) => JSON.parse(readFileSync(join(...path), "utf8"));
const chosen = read(choices);
const chats = new Map(read(folder, "conversations.json").map((chat) => [chat.uuid, chat]));
const files = (name) => {
	try {
		return readdirSync(join(folder, name)).filter((file) => file.endsWith(".json"));
	} catch {
		return [];
	}
};
const memories = files("memories").map((file) => read(folder, "memories", file));
const day = (at) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const KINDS = {
	js: "js",
	ts: "ts",
	tsx: "tsx",
	sql: "sql",
	css: "css",
	mermaid: "mermaid",
	mermai: "mermaid",
	go: "go",
	py: "python",
	json: "json",
	html: "html",
};
/** A code block that holds `code` whatever backticks are in it. */
const block = (code, kind = "") => {
	const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map(([ticks]) => ticks.length));
	const fence = "`".repeat(longest + 1);
	return `${fence}${kind}\n${code.replace(/\n$/, "")}\n${fence}`;
};
const ARTIFACTS = {
	"application/vnd.ant.mermaid": "mermaid",
	"text/html": "html",
	"image/svg+xml": "xml",
	"application/vnd.ant.react": "tsx",
};

/** Whether a file that doesn't say so by its name is code: a good part of its lines ends or starts as code does. */
function looksLikeCode(text) {
	const lines = text.split("\n").filter((line) => line.trim() !== "");
	const code = lines.filter((line) =>
		/[;{}]\s*$|^\s*(func|var|const|import|package|return|extends|signal|--|\/\/)(?=\W|$)/.test(line),
	);
	return code.length > lines.length / 4;
}

/** What an artifact call wrote, as an answer shows it: a document as it is, anything else as code. */
function artifact({ command, title, type, language, content, old_str, new_str }) {
	const head = `**${title ?? "Artifact"}**${command === "update" ? " (changed)" : ""}`;
	if (command === "update" && old_str !== undefined) return `${head}\n\n${block(new_str ?? "", language)}`;
	if (!content) return "";
	return `${head}\n\n${type === "text/markdown" ? content : block(content, language ?? ARTIFACTS[type] ?? "")}`;
}

function textOf(message) {
	const parts = message.content.flatMap((part) => {
		if (part.type === "text") return [part.text];
		if (part.type === "tool_use")
			return [part.name === "artifacts" ? artifact(part.input ?? {}) : `*Used ${part.name}*`];
		return [];
	});
	for (const { file_name, extracted_content } of message.attachments ?? [])
		parts.push(`**${file_name || "Pasted text"}**\n\n${block(extracted_content ?? "")}`);
	const named = new Set((message.attachments ?? []).map(({ file_name }) => file_name));
	for (const { file_name } of message.files ?? [])
		if (!named.has(file_name)) parts.push(`*Attached ${file_name || "a file"}, which the export doesn't hold*`);
	// Several tools in a row are one line.
	const text = parts.map((part) => (part ?? "").trim()).filter((part, at, all) => part !== "" && part !== all[at - 1]);
	return text.join("\n\n");
}

/** The messages up to the newest one: an edited question's earlier answers are left out, as Claude shows it. */
function path({ chat_messages: messages }) {
	const by = new Map(messages.map((message) => [message.uuid, message]));
	const taken = [];
	const newest = messages.toSorted((a, b) => (a.created_at < b.created_at ? -1 : 1)).at(-1);
	for (let at = newest; at !== undefined; at = by.get(at.parent_message_uuid)) taken.unshift(at);
	return taken;
}

function chat(uuid) {
	const one = chats.get(uuid);
	if (one === undefined) throw new Error(`No chat ${uuid} in this export`);
	const turns = [];
	for (const message of path(one)) {
		const text = textOf(message);
		const role = message.sender === "human" ? "user" : "assistant";
		if (text !== "") turns.push({ role, text, at: Date.parse(message.created_at) });
	}
	if (turns.length === 0) return [];
	const name = (one.name || turns[0].text.split("\n")[0]).trim().slice(0, 120);
	return [{ id: uuid, name, line: `Claude chat from ${day(one.created_at)}`, turns }];
}

const projects = files("projects")
	.map((file) => read(folder, "projects", file))
	.filter(({ uuid }) => chosen[uuid] !== undefined)
	.map((project) => {
		const { uuid } = project;
		const own = chosen[uuid].flatMap(chat).sort((a, b) => a.turns[0].at - b.turns[0].at);
		// Threads go by their names: of several with one, each says its day.
		const count = Map.groupBy(own, ({ name }) => name);
		const used = new Set();
		for (const one of own) {
			if (count.get(one.name).length > 1) one.name = `${one.name} (${day(one.turns[0].at)})`;
			for (let n = 2, name = one.name; used.has(one.name); n++) one.name = `${name} ${n}`;
			used.add(one.name);
		}
		const names = new Map();
		const documents = project.docs.map(({ uuid: id, filename, content }) => {
			const ending = /\.([a-z]+)$/.exec(filename.trim())?.[1];
			const kind =
				KINDS[ending] ??
				(ending === "txt" || content.startsWith("#!") || (ending !== "md" && looksLikeCode(content))
					? ""
					: undefined);
			const base = filename.trim().slice(0, 150) || "Document";
			names.set(base, (names.get(base) ?? 0) + 1);
			const name = names.get(base) > 1 ? `${base} (${names.get(base)})` : base;
			return { id, name, markdown: kind === undefined ? content : block(content, kind) };
		});
		const remembered = memories.flatMap((memory) => {
			const whole = memory.project_memories?.[uuid];
			if (whole) return [whole];
			return (memory.memory_files ?? [])
				.filter((file) => file.path.startsWith(`/projects/${uuid}/`) && !file.path.endsWith("/index.md"))
				.map(({ content }) => content);
		});
		const memory = [
			...remembered.map((text) => text.trim()),
			`- Imported from Claude on ${day(Date.now())}. ${own.length === 0 ? "" : "Its old chats are the resolved threads."}`.trim(),
		];
		const about = project.description?.trim();
		const instructions = [about ? `About this project: ${about}` : "", (project.prompt_template ?? "").trim()];
		return {
			id: uuid,
			name: project.name.trim(),
			instructions: instructions.filter((text) => text !== "").join("\n\n"),
			memory: memory.join("\n\n"),
			documents,
			chats: own,
		};
	});
process.stdout.write(JSON.stringify({ from: "Claude", projects }));
