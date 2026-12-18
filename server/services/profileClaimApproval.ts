import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "../db";
import { adminAuditLogs, agencies, agents, clients, profileClaims } from "@shared/schema";
import { agencyLinkFields, normalizeLegacyAgencyLinks } from "@shared/http-url";

const optionalText = (length: number) => z.string().trim().max(length).nullable().optional();
export const agentDraftSchema = z.object({
  name: optionalText(120), surname: optionalText(120), phone: optionalText(50),
  description: optionalText(5000), avatar: optionalText(2048), city: optionalText(120),
  influenceNeighborhoods: z.array(z.string().max(120)).max(100).nullable().optional(),
  yearsOfExperience: z.number().int().min(0).max(100).nullable().optional(),
  languagesSpoken: z.array(z.string().max(80)).max(50).nullable().optional(),
  socialMedia: z.record(z.string(), z.string().max(2048)).nullable().optional(),
}).strict();
export const agencyDraftSchema = z.object({
  agencyName: z.string().trim().min(1).max(200).optional(),
  agencyAddress: optionalText(500), agencyDescription: optionalText(5000),
  agencyLogo: optionalText(2048), agencyPhone: optionalText(50), city: optionalText(120),
  ...agencyLinkFields, agencyActiveSince: optionalText(20),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  agencyInfluenceNeighborhoods: z.array(z.string().max(120)).max(100).nullable().optional(),
  agencySupportedLanguages: z.array(z.string().max(80)).max(50).nullable().optional(),
}).strict();
const agencyDraftWithoutLinks = agencyDraftSchema.omit({ agencyWebsite: true, agencySocialMedia: true });

export function publicAgentCondition() {
  return sql`NOT EXISTS (SELECT 1 FROM profile_claims pc WHERE pc.status = 'verified' AND pc.profile_type = 'agent' AND pc.agent_id = ${agents.id} AND pc.approval_status <> 'approved')`;
}
export function publicAgencyCondition() {
  return sql`NOT EXISTS (SELECT 1 FROM profile_claims pc WHERE pc.status = 'verified' AND pc.profile_type = 'agency' AND pc.agency_id = ${agencies.id} AND pc.approval_status <> 'approved')`;
}

export async function isProfilePublic(type: "agent" | "agency", id: number) {
  const [row] = await db.select({ id: profileClaims.id }).from(profileClaims).where(and(
    eq(profileClaims.profileType, type), eq(profileClaims.status, "verified"),
    type === "agent" ? eq(profileClaims.agentId, id) : eq(profileClaims.agencyId, id),
    sql`${profileClaims.approvalStatus} <> 'approved'`,
  )).limit(1);
  return !row;
}

export async function hiddenProfileIds(type: "agent" | "agency", ids: number[]) {
  if (!ids.length) return new Set<number>();
  const column = type === "agent" ? profileClaims.agentId : profileClaims.agencyId;
  const rows = await db.select({ id: column }).from(profileClaims).where(and(
    eq(profileClaims.profileType, type), eq(profileClaims.status, "verified"),
    inArray(column, ids), sql`${profileClaims.approvalStatus} <> 'approved'`,
  ));
  return new Set(rows.flatMap(row => row.id === null ? [] : [row.id]));
}

export async function hasUnapprovedAgencyClaim(ownerId: number, agencyId?: number | null) {
  const [row] = await db.select({ id: profileClaims.id }).from(profileClaims).where(and(
    eq(profileClaims.status, "verified"), eq(profileClaims.profileType, "agency"),
    eq(profileClaims.ownerUserType, "agent"), eq(profileClaims.ownerUserId, ownerId),
    agencyId ? eq(profileClaims.agencyId, agencyId) : undefined,
    sql`${profileClaims.approvalStatus} <> 'approved'`,
  )).limit(1);
  return !!row;
}

export async function getOwnerClaim(id: number, type: "agent" | "client", ownerId: number) {
  const [claim] = await db.select().from(profileClaims).where(and(
    eq(profileClaims.id, id), eq(profileClaims.status, "verified"),
    eq(profileClaims.ownerUserType, type), eq(profileClaims.ownerUserId, ownerId),
  )).limit(1);
  return claim;
}

export async function getClaimSetup(claim: typeof profileClaims.$inferSelect) {
  const isAgent = claim.profileType === "agent";
  const [profile] = isAgent
    ? await db.select().from(agents).where(eq(agents.id, claim.agentId!))
    : await db.select().from(agencies).where(eq(agencies.id, claim.agencyId!));
  if (!profile) return null;
  const schema = isAgent ? agentDraftSchema : agencyDraftSchema;
  const allowedKeys = Object.keys(schema.shape);
  const base = Object.fromEntries(allowedKeys.filter(k => k in profile).map(k => [k, (profile as Record<string, unknown>)[k]]));
  return {
    id: claim.id, profileType: claim.profileType, approvalStatus: claim.approvalStatus,
    submittedAt: claim.approvalSubmittedAt, reviewedAt: claim.approvalReviewedAt,
    reason: claim.approvalReason, profile: { ...base, ...claim.approvalDraft },
  };
}

export async function saveClaimDraft(id: number, ownerType: "agent" | "client", ownerId: number, input: unknown) {
  return db.transaction(async tx => {
    const [claim] = await tx.select().from(profileClaims).where(and(
      eq(profileClaims.id, id), eq(profileClaims.status, "verified"),
      eq(profileClaims.ownerUserType, ownerType), eq(profileClaims.ownerUserId, ownerId),
    )).for("update");
    if (!claim) return null;
    const parsed = (claim.profileType === "agent" ? agentDraftSchema : agencyDraftSchema).safeParse(input);
    if (!parsed.success) throw new Error("invalid_draft");
    if (claim.approvalStatus === "approved" && Object.keys(parsed.data).length) {
      if (claim.profileType === "agent") await tx.update(agents).set(parsed.data).where(eq(agents.id, claim.agentId!));
      else await tx.update(agencies).set(parsed.data).where(eq(agencies.id, claim.agencyId!));
    }
    const [updated] = await tx.update(profileClaims).set({
      approvalDraft: claim.approvalStatus === "approved" ? {} : { ...claim.approvalDraft, ...parsed.data },
    }).where(eq(profileClaims.id, id)).returning();
    return updated;
  });
}

export async function resubmitClaim(id: number, ownerType: "agent" | "client", ownerId: number) {
  const [claim] = await db.update(profileClaims).set({
    approvalStatus: "pending", approvalSubmittedAt: new Date(),
    approvalReviewedAt: null, approvalReviewedBy: null, approvalReason: null,
  }).where(and(eq(profileClaims.id, id), eq(profileClaims.status, "verified"),
    eq(profileClaims.ownerUserType, ownerType), eq(profileClaims.ownerUserId, ownerId),
    eq(profileClaims.approvalStatus, "rejected"))).returning();
  return claim;
}

export async function reviewClaim(id: number, decision: "approved" | "rejected", reason: string | null, actor: { id: number; email: string }) {
  return db.transaction(async tx => {
    const [claim] = await tx.select().from(profileClaims).where(and(
      eq(profileClaims.id, id), eq(profileClaims.status, "verified"),
    )).for("update");
    if (!claim || claim.approvalStatus !== "pending") return null;
    if (decision === "approved") {
      const { agencyWebsite, agencySocialMedia, ...otherFields } = claim.approvalDraft;
      const draft = claim.profileType === "agency"
        ? { ...agencyDraftWithoutLinks.parse(otherFields), ...normalizeLegacyAgencyLinks({ agencyWebsite, agencySocialMedia }) }
        : agentDraftSchema.parse(claim.approvalDraft);
      if (Object.keys(draft).length) {
        if (claim.profileType === "agent") await tx.update(agents).set(draft).where(eq(agents.id, claim.agentId!));
        else await tx.update(agencies).set(draft).where(eq(agencies.id, claim.agencyId!));
      }
    }
    const [updated] = await tx.update(profileClaims).set({
      approvalStatus: decision, approvalReviewedBy: actor.id, approvalReviewedAt: new Date(),
      approvalReason: decision === "rejected" ? reason : null,
      approvalDraft: decision === "approved" ? {} : claim.approvalDraft,
    }).where(eq(profileClaims.id, id)).returning();
    await tx.insert(adminAuditLogs).values({
      actorId: actor.id, actorEmail: actor.email, action: `profile_claim_${decision}`,
      targetType: claim.profileType, targetId: String(claim.profileType === "agent" ? claim.agentId : claim.agencyId),
      beforeState: { approvalStatus: "pending" }, afterState: { approvalStatus: decision, reason },
      metadata: { claimId: claim.id },
    });
    return updated;
  });
}

export async function listClaimReviews(query: string, status: string, page = 1) {
  const claimantAgent = alias(agents, "claimant_agent");
  const claimantClient = alias(clients, "claimant_client");
  const where = [eq(profileClaims.status, "verified")];
  if (["pending", "approved", "rejected"].includes(status)) where.push(eq(profileClaims.approvalStatus, status));
  if (query) {
    const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    where.push(or(ilike(agents.name, pattern), ilike(agents.surname, pattern), ilike(agencies.agencyName, pattern),
      sql`${profileClaims.approvalDraft}->>'name' ILIKE ${pattern}`,
      sql`${profileClaims.approvalDraft}->>'surname' ILIKE ${pattern}`,
      sql`${profileClaims.approvalDraft}->>'agencyName' ILIKE ${pattern}`,
      sql`EXISTS (SELECT 1 FROM agents owner WHERE ${profileClaims.ownerUserType} = 'agent' AND owner.id = ${profileClaims.ownerUserId} AND (owner.email ILIKE ${pattern} OR concat_ws(' ', owner.name, owner.surname) ILIKE ${pattern}))`,
      sql`EXISTS (SELECT 1 FROM clients owner WHERE ${profileClaims.ownerUserType} = 'client' AND owner.id = ${profileClaims.ownerUserId} AND (owner.email ILIKE ${pattern} OR concat_ws(' ', owner.name, owner.surname) ILIKE ${pattern}))`)!);
  }
  return db.select({
    id: profileClaims.id, profileType: profileClaims.profileType, status: profileClaims.approvalStatus,
    submittedAt: profileClaims.approvalSubmittedAt, verifiedAt: profileClaims.verifiedAt,
    reviewedAt: profileClaims.approvalReviewedAt, reviewedBy: profileClaims.approvalReviewedBy,
    reason: profileClaims.approvalReason, ownerType: profileClaims.ownerUserType, ownerId: profileClaims.ownerUserId,
    claimantName: sql<string | null>`COALESCE(${claimantAgent.name}, ${claimantClient.name})`,
    claimantSurname: sql<string | null>`COALESCE(${claimantAgent.surname}, ${claimantClient.surname})`,
    claimantEmail: sql<string | null>`COALESCE(${claimantAgent.email}, ${claimantClient.email})`,
    agentName: sql<string | null>`COALESCE(${profileClaims.approvalDraft}->>'name', ${agents.name})`,
    agentSurname: sql<string | null>`COALESCE(${profileClaims.approvalDraft}->>'surname', ${agents.surname})`,
    agencyName: sql<string | null>`COALESCE(${profileClaims.approvalDraft}->>'agencyName', ${agencies.agencyName})`,
  }).from(profileClaims).leftJoin(agents, eq(profileClaims.agentId, agents.id))
    .leftJoin(agencies, eq(profileClaims.agencyId, agencies.id))
    .leftJoin(claimantAgent, and(eq(profileClaims.ownerUserType, "agent"), eq(profileClaims.ownerUserId, claimantAgent.id)))
    .leftJoin(claimantClient, and(eq(profileClaims.ownerUserType, "client"), eq(profileClaims.ownerUserId, claimantClient.id)))
    .where(and(...where)).orderBy(desc(profileClaims.approvalSubmittedAt), desc(profileClaims.id)).limit(50).offset((page - 1) * 50);
}
