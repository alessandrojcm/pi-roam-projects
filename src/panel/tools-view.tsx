// The MCP servers whose tools the project's agents get: its own, which nothing else in Pi reaches, and those from above,
// each of which can be left out here. A server's form, its sign-in and its settings are Pi's own.

import { Text } from "@earendil-works/elanor-react";
import { type KindName, type SessionId, type ThingId, Workspace } from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import {
	AddThing,
	ErrorLine,
	useAction,
	useHeld,
	useLinks,
	useManagedThings,
	useMessages,
	useSheet,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import { messages } from "../../messages.ts";
import { useProject } from "../shared/project-hold.ts";
import styles from "../shared/projects.module.css";
import { NotProject } from "./not-project.tsx";
import { Tick } from "./tick.tsx";

const NO_READ = [] as const;
const SERVER = ["status", "tools"] as const;
const SHEET = "add-server";
const MCP = { kind: McpServerKind } as const;

export function ToolsView({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const project = useProject(session, NO_READ);
	const servers = useManagedThings(session, MCP);
	const place = useHeld(Workspace, { workspace: session }, NO_READ);
	const held = place.kind === "ready" ? place.held : undefined;
	const action = useAction(held);
	const links = useLinks();
	const sheet = useSheet();
	if (project.kind === "none")
		return (
			<div className={styles.context}>
				<NotProject session={session} />
			</div>
		);
	if (project.kind === "failed") return <ErrorLine text={project.error} />;
	if (project.kind !== "ready") return null;
	const { hide } = held?.can ?? {};
	const rows = servers.kind === "ready" ? servers.rows : [];
	const own = rows.filter(({ from }) => from === null);
	const above = rows.filter(({ from }) => from !== null);
	const settings = (thing: ThingId) => links.open({ kind: "thing", workspace: session, thing }, { kind: "settings" });
	return (
		<div className={styles.context} data-projects-tools="">
			<section aria-label={t("ownServers")} className={styles.field}>
				<div className={styles.filesHead}>
					<h3 className={styles.fieldTitle}>{t("ownServers")}</h3>
					{project.held.can.edit === undefined ? null : (
						<button
							className={styles.quietLink}
							data-projects-add-server=""
							onClick={() => sheet.open(SHEET)}
							type="button"
						>
							{t("addServer")}
						</button>
					)}
				</div>
				<Text className={styles.hint}>{t("ownServersHint")}</Text>
				{servers.kind === "failed" ? <ErrorLine text={servers.error} /> : null}
				<ul className={styles.items}>
					{own.map(({ thing, name }) => (
						<li className={styles.place} data-projects-server={name} key={thing}>
							<div className={styles.machineLine}>
								<button className={styles.serverName} onClick={() => settings(thing)} type="button">
									{name}
								</button>
								<Status session={session} thing={thing} />
							</div>
						</li>
					))}
				</ul>
			</section>
			{above.length === 0 ? null : (
				<section aria-label={t("aboveServers")} className={styles.field}>
					<h3 className={styles.fieldTitle}>{t("aboveServers")}</h3>
					<Text className={styles.hint}>{t("aboveServersHint")}</Text>
					<ul className={styles.items}>
						{above.map(({ thing, name, hidden }) => (
							<li className={styles.place} data-projects-server={name} key={thing}>
								<div className={styles.machineLine}>
									<Tick
										checked={!hidden}
										disabled={hide === undefined}
										label={name}
										onChange={(shown) => {
											if (hide !== undefined)
												void action.overlap((ctx) => hide.hideThing({ thing, shown }, ctx));
										}}
									/>
									{hidden ? null : <Status session={session} thing={thing} />}
								</div>
							</li>
						))}
					</ul>
				</section>
			)}
			<button
				className={styles.quietLink}
				onClick={() => links.open({ kind: "workspace", workspace: session }, { kind: "settings" })}
				type="button"
			>
				{t("allSettings")}
			</button>
			<ErrorLine text={action.error} />
			{sheet.isOpen(SHEET) ? (
				<AddThing
					onAdded={(added) => {
						// Its settings, where a server that wants one has its sign-in.
						if (added.kind === "thing") settings(added.thing);
					}}
					onClose={sheet.close}
					start={{ kind: McpServerKind.name as KindName }}
					workspace={session}
				/>
			) : null}
		</div>
	);
}

/** How a server stands, and how many tools it gives. */
function Status({ session, thing }: { readonly session: SessionId; readonly thing: ThingId }) {
	const { t } = useMessages(messages);
	const server = useThing(McpServerKind, session, thing as never, SERVER);
	if (server.kind !== "ready") return null;
	const { status, tools } = server.held.data;
	const words =
		status.kind === "connected"
			? t("serverTools", tools.length)
			: status.kind === "signIn"
				? t("serverSignIn")
				: status.kind === "failed"
					? t("serverFailed")
					: t("serverConnecting");
	return (
		<Text className={styles.hint} data-projects-server-status={status.kind}>
			{words}
		</Text>
	);
}
