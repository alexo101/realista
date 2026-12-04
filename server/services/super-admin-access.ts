import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import { agents, agencies, agencyAgents, networks, adminAuditLogs } from "@shared/schema";

export type AssignedRole = "independent" | "agency_member" | "agency_admin" | "network_admin" | "super_admin";

export class AccessChangeError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

/** Locks both the account and agency so transfers and membership changes are atomic. */
export async function assignProfessionalRole(input: {
  agentId: number;
  actorId: number;
  actorEmail: string;
  role: AssignedRole;
  agencyId?: number;
  networkId?: number;
  confirmChange: boolean;
}) {
  return db.transaction(async tx => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, input.agentId)).for("update");
    if (!agent || agent.deletedAt) throw new AccessChangeError("Account not found", 404);
    if (!agent.isActive) throw new AccessChangeError("Reactivate the account before changing its role");
    if (agent.id === input.actorId) throw new AccessChangeError("You cannot change your own Super Admin access", 400);
    if (agent.agentType === "super_admin" && input.role !== "super_admin") {
      // Serialize concurrent demotions and never remove the last active super admin.
      const all = await tx.select({ id: agents.id }).from(agents)
        .where(and(eq(agents.agentType, "super_admin"), eq(agents.isActive, true), isNull(agents.deletedAt))).for("update");
      if (all.length < 2) throw new AccessChangeError("The last Super Admin cannot be removed");
    }
    const memberships = await tx.select().from(agencyAgents)
      .where(and(eq(agencyAgents.agentId, agent.id), isNull(agencyAgents.leftAt))).for("update");
    if (memberships.length > 1) throw new AccessChangeError("This account has conflicting agency memberships; resolve them before changing access");
    const member = memberships[0];
    const agencyRole = input.role === "agency_admin" || input.role === "agency_member";
    if (agencyRole && !input.agencyId) throw new AccessChangeError("Select an agency", 400);
    if (input.role === "network_admin" && !input.networkId) throw new AccessChangeError("Select a network", 400);
    if (member && agencyRole && member.agencyId !== input.agencyId) {
      throw new AccessChangeError("Moving an existing member between agencies is not supported here");
    }
    if (member?.role === "admin" && !(input.role === "agency_admin" && member.agencyId === input.agencyId)) {
      throw new AccessChangeError("Transfer agency administration to another member before removing this administrator");
    }
    if (member && !agencyRole && !input.confirmChange) throw new AccessChangeError("Confirm removal from the agency");

    let previousAdminId: number | null = null;
    if (agencyRole) {
      const [agency] = await tx.select().from(agencies)
        .where(and(eq(agencies.id, input.agencyId!), isNull(agencies.deletedAt))).for("update");
      if (!agency) throw new AccessChangeError("Agency not found", 404);
      const admins = await tx.select().from(agencyAgents)
        .where(and(eq(agencyAgents.agencyId, agency.id), eq(agencyAgents.role, "admin"), isNull(agencyAgents.leftAt))).for("update");
      if (admins.length > 1) throw new AccessChangeError("This agency has conflicting administrators; resolve them before changing access");
      const currentAdmin = admins[0];
      if (input.role === "agency_admin" && currentAdmin && currentAdmin.agentId !== agent.id) {
        if (!input.confirmChange) throw new AccessChangeError("Confirm the transfer of agency administration");
        const [previousAdmin] = currentAdmin.agentId
          ? await tx.select({ agentType: agents.agentType }).from(agents).where(eq(agents.id, currentAdmin.agentId))
          : [];
        if (previousAdmin && ["super_admin", "network_admin"].includes(previousAdmin.agentType)) {
          throw new AccessChangeError("The current agency administrator also has network or Super Admin access. Resolve that access before transferring administration.");
        }
        previousAdminId = currentAdmin.agentId;
        await tx.update(agencyAgents).set({ role: "member" }).where(eq(agencyAgents.id, currentAdmin.id));
      }
      if (member) {
        await tx.update(agencyAgents).set({ role: input.role === "agency_admin" ? "admin" : "member" }).where(eq(agencyAgents.id, member.id));
      } else {
        await tx.insert(agencyAgents).values({
          agencyId: agency.id, agencyUuid: agency.uuid, agentId: agent.id, agentUuid: agent.uuid,
          role: input.role === "agency_admin" ? "admin" : "member",
        });
      }
    } else if (member) {
      await tx.update(agencyAgents).set({ leftAt: new Date() }).where(eq(agencyAgents.id, member.id));
    }
    if (input.role === "network_admin") {
      const [network] = await tx.select({ id: networks.id }).from(networks).where(and(eq(networks.id, input.networkId!), isNull(networks.deletedAt)));
      if (!network) throw new AccessChangeError("Network not found", 404);
    }
    const newType = agencyRole ? "agency_member" : input.role;
    await tx.update(agents).set({ agentType: newType, networkId: input.role === "network_admin" ? input.networkId : null }).where(eq(agents.id, agent.id));
    await tx.execute(sql`DELETE FROM "session" WHERE sess->'user'->>'isClient' = 'false' AND sess->'user'->>'id' IN (${String(agent.id)}, ${String(previousAdminId ?? -1)})`);
    await tx.insert(adminAuditLogs).values({
      actorId: input.actorId, actorEmail: input.actorEmail, action: "user_role_update", targetType: "agent", targetId: String(agent.id),
      beforeState: { agentType: agent.agentType, agencyId: member?.agencyId ?? null, agencyRole: member?.role ?? null, networkId: agent.networkId },
      afterState: { role: input.role, agencyId: agencyRole ? input.agencyId : null, networkId: input.role === "network_admin" ? input.networkId : null, previousAgencyAdminId: previousAdminId },
      metadata: { source: "super_admin" },
    });
    return { success: true };
  });
}
