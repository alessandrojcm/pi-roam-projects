// `ProjectContexts` on the server (see `contexts.ts`): every value goes through the project thing, so its schemas check
// what another Pi wrote.

import {
	type Ctx,
	type FacetHost,
	idOf,
	MyMarks,
	type PiRoamPrincipal,
	type SessionId,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { type ProjectContext, ProjectContexts } from "../../contexts.ts";
import { Listed, ProjectKind, type Shared } from "../../contract.ts";
import { projectIn } from "../shared/one-project.ts";

export function serveContexts(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ProjectContexts, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		return {
			read: async ({ session }, context) =>
				runtime.value.host.root(async (ctx) => {
					const thing = await projectIn(session as string as WorkspaceId, ctx);
					if (thing === undefined) return null;
					const project = await held(session, thing, ctx);
					return (await withTicks(project, "write")!.shared({}, ctx)) as ProjectContext;
				}, context),
			write: async ({ session, context: next }, context) => {
				const workspace = session as string as WorkspaceId;
				const owner = await runtime.value.host.root(async (ctx) => {
					const things = await ctx.get(Things, {});
					const person = await things.owner({}, ctx);
					const found = await projectIn(workspace, ctx);
					const by = { kind: "person", person } as const;
					const name = (await ctx.get(Workspace, { workspace })).info.value.name;
					const thing =
						found ?? (await makeThing(things, ProjectKind, { workspace, name, input: {}, by }, ctx)).thing;
					// Cast: the thing's own schema checks it.
					await withTicks(await held(session, thing, ctx), "write")!.setShared({ shared: next as Shared }, ctx);
					return found === undefined ? person : undefined;
				}, context);
				if (owner !== undefined)
					await runtime.value.host.root(
						async (ctx) =>
							(await ctx.get(MyMarks, {})).set(
								{ workspace, row: workspace, mark: Listed.name, value: true },
								ctx,
							),
						context,
						{ principal: { kind: "person", person: owner, name: "" } },
					);
				return null;
			},
		};
	});
}

async function held(session: SessionId, thing: string, ctx: Ctx<PiRoamPrincipal>) {
	const id = idOf(ProjectKind, { thing, kind: ProjectKind.name } as never)!;
	return ctx.get(ProjectKind.contract, { workspace: session as string as WorkspaceId, thing: id });
}
