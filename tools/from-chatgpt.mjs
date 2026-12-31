#!/usr/bin/env node
// Turns an unpacked export of ChatGPT into the file the plugin imports (docs/reference.md, "Import").
//   node tools/from-chatgpt.mjs <export folder> <projects.json> [<folder for files>] > ~/.config/pi/projects-import.json
// A chat says the id of its project (`g-p-…`) and nothing else about it, so `projects.json` does:
// { "<project id>": { "name": "…", "into"?: "<session>", "instructions"?: "…", "memory"?: "…" } }. Others are left out.
// Pictures and files of the chats that the export holds are copied to the folder, and the chats name their paths.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const [folder, choices, kept] = process.argv.slice(2);
const read = (...path) => JSON.parse(readFileSync(join(...path), "utf8"));
const chosen = read(choices);
const chats = readdirSync(folder)
	.filter((file) => /^conversations(-\d+)?\.json$/.test(file))
	.flatMap((file) => read(folder, file));
const day = (at) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const names = existsSync(join(folder, "conversation_asset_file_names.json"))
	? read(folder, "conversation_asset_file_names.json")
	: {};

/** A line for a file of a chat: where its copy is, or that there is none. */
function fileLine(id, called, what) {
	const name = (called ?? names[`${id}.dat`] ?? "").replaceAll(/[\n`]/g, " ").trim();
	const from = join(folder, `${id}.dat`);
	if (kept === undefined || !existsSync(from))
		return `*Attached ${name === "" ? what : name}, which the export doesn't hold*`;
	mkdirSync(kept, { recursive: true });
	const to = join(resolve(kept), `${id}${extname(names[`${id}.dat`] ?? name)}`);
	copyFileSync(from, to);
	return `*Attached ${name === "" ? what : name}:* \`${to}\``;
}

const parsed = (text) => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

/** ChatGPT's own marks in a text, as words: names stay, pointers to sources go (the sources are listed below). */
function mark(kind, rest) {
	const data = parsed(rest);
	if (kind === "url") {
		const [label, url] = rest.split("\ue202");
		return url === undefined ? label : `[${label}](${url})`;
	}
	if (kind === "entity" || kind === "product_entity") return data?.[1] ?? "";
	if (kind === "products") return (data?.selections ?? []).map(([, name]) => `- ${name}`).join("\n");
	if (kind === "product")
		return [data?.product_name, data?.price, data?.merchant_name].filter((one) => one).join(", ");
	if (kind === "image_group") return `*Showed pictures of: ${(data?.query ?? []).join(", ")}*`;
	return "";
}

function clean(text) {
	return (
		text
			.replaceAll(/\ue200(\w+)(?:\ue202([^\ue201]*))?\ue201/g, (_all, kind, rest) => mark(kind, rest ?? ""))
			.replaceAll(/【[^】]*†[^】]*】/g, "")
			.replaceAll(/[\ue200-\ue2ff]/g, "")
			// A draft it wrote, in a box of its own: the subject stays.
			.replaceAll(/^:::writing(?:\{([^\n]*)\})?[ \t]*$/gm, (_all, about) => {
				const subject = /subject="([^"]*)"/.exec(about ?? "")?.[1];
				return subject ? `**Subject:** ${subject}\n` : "";
			})
			.replaceAll(/^:::[ \t]*$/gm, "")
			.replaceAll(/<in-app-browser-context[^>]*>[\s\S]*?<\/in-app-browser-context>/g, "")
			.replaceAll(/[ \t]+$/gm, "")
			.replaceAll(/\n{3,}/g, "\n\n")
			.trim()
	);
}

function textOf({ content, metadata }) {
	if (content.content_type !== "text" && content.content_type !== "multimodal_text") return "";
	const parts = [];
	const files = new Map((metadata?.attachments ?? []).map(({ id, name }) => [id, name]));
	for (const part of content.parts ?? []) {
		if (typeof part === "string") parts.push(clean(part));
		else if (part.content_type === "audio_transcription") parts.push(clean(part.text ?? ""));
		else if (part.content_type === "image_asset_pointer") {
			const id = part.asset_pointer.split("://").at(-1);
			parts.push(fileLine(id, files.get(id), "a picture"));
			files.delete(id);
		}
	}
	for (const [id, name] of files) parts.push(fileLine(id, name, "a file"));
	const references = metadata?.content_references ?? [];
	const used = new Set(references.flatMap(({ type, name }) => (type === "file" && name ? [name] : [])));
	if (used.size > 0) parts.push(`*From the project's files: ${[...used].join(", ")}*`);
	const sources = new Map(
		references
			.flatMap(({ sources, items }) => [...(sources ?? []), ...(items ?? [])])
			.flatMap(({ title, url }) =>
				url && !url.startsWith("https://chatgpt.com/")
					? [[url.replace(/[?&]utm_source=chatgpt\.com/, ""), title]]
					: [],
			),
	);
	if (sources.size > 0)
		parts.push(
			`Sources:\n${[...sources]
				.map(([url, title]) => `- [${(title || url).replaceAll(/[[\]\n]/g, " ").trim()}](${url})`)
				.join("\n")}`,
		);
	return parts.filter((part) => part !== "").join("\n\n");
}

/** The messages up to the one the chat stands at: an edited question's earlier answers are left out. */
function path({ mapping, current_node: newest }) {
	const taken = [];
	for (let at = mapping[newest]; at !== undefined; at = mapping[at.parent]) if (at.message) taken.unshift(at.message);
	return taken;
}

function chat(one) {
	const turns = [];
	let last = Math.round(one.create_time * 1000);
	for (const message of path(one)) {
		const { role } = message.author;
		if (role !== "user" && role !== "assistant") continue;
		if (message.metadata?.is_visually_hidden_from_conversation) continue;
		const text = textOf(message);
		// A few answers say a time before their question's.
		if (message.create_time) last = Math.max(last, Math.round(message.create_time * 1000));
		if (text !== "") turns.push({ role, text, at: last });
	}
	if (turns.length === 0) return [];
	const name = (one.title || turns[0].text.split("\n")[0]).trim().slice(0, 120);
	return [
		{ id: one.conversation_id ?? one.id, name, line: `ChatGPT chat from ${day(one.create_time * 1000)}`, turns },
	];
}

const projects = Object.entries(chosen).map(([id, { name, into, instructions = "", memory = "" }]) => {
	const own = chats
		.filter((one) => one.conversation_template_id === id)
		.flatMap(chat)
		.sort((a, b) => a.turns[0].at - b.turns[0].at);
	if (own.length === 0) throw new Error(`No chats of ${id} in this export`);
	// Threads go by their names: of several with one, each says its day.
	const count = Map.groupBy(own, ({ name }) => name);
	const used = new Set();
	for (const one of own) {
		if (count.get(one.name).length > 1) one.name = `${one.name} (${day(one.turns[0].at)})`;
		for (let n = 2, name = one.name; used.has(one.name); n++) one.name = `${name} ${n}`;
		used.add(one.name);
	}
	return { id, name, ...(into === undefined ? {} : { into }), instructions, memory, documents: [], chats: own };
});
process.stdout.write(JSON.stringify({ from: "ChatGPT", projects }));
