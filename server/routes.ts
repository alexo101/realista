import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { and, eq, isNull, or, sql, desc, count } from "drizzle-orm";
import { storage } from "./storage";
import { db } from "./db";
import { debugLog } from "./debugLog";
import { ObjectStorageService, ObjectNotFoundError } from "./objectStorage";
import { runPropertyModeration } from "./security/property-moderation-service";
import { saveBuildingWithUnits } from "./security/building-inventory";
import { isListingReady } from "@shared/property-form-rules";
import {
  PropertyAccessError,
  formContextForProperty,
  moderationFieldsForIntent,
  prepareInventoryWrite,
  rejectOwnershipOverride,
  resolveCreationContext,
} from "./security/property-inventory";
import { installModuleGuards } from "./security/module-guards";
import { ensureCsrfToken, protectSessionWrites, regenerateLoginSession, requireCsrfForStateChange, sessionCookieName, sessionCookieOptions } from "./security/session-security";
import { isPublicProperty, publicPropertyDto } from "./security/property-publication";
import { documentTypeFor, maxDocumentBytes, maxPendingDocuments } from "./security/property-documents";
import { createDescriptionLimiter, descriptionInput } from "./security/description-generation";
import { agencyLinkFields, httpUrl } from "@shared/http-url";
import { hasUnapprovedAgencyClaim, hiddenProfileIds, isProfilePublic } from "./services/profileClaimApproval";
import { 
  insertPropertySchema,
  insertClientSchema,
  insertNeighborhoodRatingSchema,
  insertAppointmentSchema,
  insertAgencySchema,
  insertAgentSchema,
  insertPropertyVisitRequestSchema,
  type Inquiry,
  properties as propertyTable,
  propertyDocuments,
  adminAuditLogs,
  agents as agentTable,
  clients as clientTable,
  agencies as agencyTable,
  agencyAgents as agencyAgentTable,
  networks as networkTable,
  AGENCY_BUSINESS_TYPES,
} from "@shared/schema";
import { pendingFraudReports } from "@shared/fraud-report-review";
import { TASK_EVENT_TYPE, eventTypesFromQueryValue, taskScheduleError } from "@shared/calendar-events";
import {
  normalizeTaskWrite,
  taskPatchSchema,
  taskWriteSchema,
  type TaskListQuery,
  type TaskPriority,
  type TaskQuickFilter,
  type TaskSort,
  type TaskStatus,
} from "@shared/tasks";
import { z } from "zod";
import { registerClaimRoutes } from "./claimRoutes";
import {
  requireAuth,
  requireRole,
  authorize,
  isAgencyAdmin,
  isAgencyClaimOwner,
  isResourceOwner,
  requireSuperAdmin,
  requireSection,
  getSectionVisibilityForUser,
} from "./middleware/auth";
import { sectionVisibilityPatchSchema, type StoredSectionVisibility } from "@shared/section-visibility";

const recordId = z.number().int().min(1).max(2_147_483_647);
const routeRecordId = z.string().regex(/^\d+$/).transform(Number).pipe(recordId);
const agencyMembershipSchema = z.object({
  agencyId: recordId,
  role: z.enum(["admin", "member"]).default("member"),
}).and(z.union([
  z.object({ agentId: recordId }),
  z.object({ agentEmail: z.string().trim().email().transform(email => email.toLowerCase()) }),
]));

const agencyInvitationSchema = z.object({
  name: z.string().trim().min(1),
  surname: z.string().trim().min(1),
  email: z.string().trim().email(),
  agencyId: z.union([recordId, routeRecordId]),
  role: z.literal("member").optional(),
});

async function getManageableAgency(user: NonNullable<Request["user"]>, agencyId: number, grantedRole?: "admin" | "member") {
  const agency = await storage.getAgencyById(agencyId);
  if (!agency || !await isProfilePublic("agency", agencyId)) return;
  if (user.agentType === "super_admin") return agency;
  if (user.agentType === "network_admin" && user.networkId && user.networkId === agency.networkId) return agency;
  const { agencyId: currentAgency, role } = await storage.getAgentRole(user.id);
  if ((currentAgency === agencyId && role === "admin" && grantedRole !== "admin") ||
      await isAgencyClaimOwner(user, agencyId)) return agency;
}

function getPublicBaseUrl(req?: Request): string {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/$/, '');
  }
  const replitDomains = process.env.REPLIT_DOMAINS;
  if (replitDomains) {
    return `https://${replitDomains.split(',')[0]}`;
  }
  const replitDevDomain = process.env.REPLIT_DEV_DOMAIN;
  if (replitDevDomain) {
    return `https://${replitDevDomain}`;
  }
  if (req) {
    const forwardedHost = req.get('x-forwarded-host');
    if (forwardedHost && !forwardedHost.includes('localhost') && !forwardedHost.includes('127.0.0.1')) {
      return `https://${forwardedHost}`;
    }
    const origin = req.get('origin');
    if (origin && !origin.includes('localhost') && !origin.includes('127.0.0.1')) {
      return origin.replace(/\/$/, '');
    }
  }
  return 'https://realista.homes';
}

// Client profile update schema - only allow specific fields
const updateClientProfileSchema = z.object({
  name: z.string().min(1).optional(),
  surname: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  avatar: z.string().optional().nullable(),
  employmentStatus: z.string().optional().nullable(),
  position: z.string().optional().nullable(),
  yearsAtPosition: z.number().int().optional().nullable(),
  monthlyIncome: z.number().int().optional().nullable(),
  numberOfPeople: z.number().int().optional().nullable(),
  relationship: z.string().optional().nullable(),
  hasMinors: z.boolean().optional(),
  hasAdolescents: z.boolean().optional(),
  petsStatus: z.string().optional().nullable(),
  petsDescription: z.string().optional().nullable(),
  moveInTiming: z.string().optional().nullable(),
  moveInDate: z.union([z.date(), z.string()]).optional().nullable(),
});

function isMissingClientPhone(phone?: string | null): boolean {
  const normalized = String(phone || "").replace(/\s/g, "");
  return !normalized || normalized === "000000000";
}

// Agent self-profile update — role and access fields are intentionally excluded
const updateAgentProfileSchema = insertAgentSchema.pick({
  name: true,
  surname: true,
  phone: true,
  description: true,
  avatar: true,
  city: true,
  influenceNeighborhoods: true,
  yearsOfExperience: true,
  languagesSpoken: true,
  socialMedia: true,
  password: true,
}).partial();

// Agency profile update
const updateAgencyProfileSchema = insertAgencySchema.pick({
  agencyName: true,
  agencyAddress: true,
  latitude: true,
  longitude: true,
  agencyDescription: true,
  agencyLogo: true,
  agencyPhone: true,
  city: true,
  agencyWebsite: true,
  agencySocialMedia: true,
  agencySupportedLanguages: true,
  agencyInfluenceNeighborhoods: true,
  agencyActiveSince: true,
}).partial().extend(agencyLinkFields);
import { sendWelcomeEmail, sendReviewRequest, sendAgentInvitation, sendAgentContactEmail, sendAgencyContactEmail, sendReviewConfirmationEmail, sendPasswordResetEmail, sendProvisionWelcomeEmail } from "./emailService";
import { randomUUID } from 'crypto';
import { comparePassword, hashPassword, isPasswordHashed } from "./security/password";
import { createPasswordResetToken, createPasswordSetupToken, hashPasswordResetToken } from "./security/password-reset";
import { provisionProfessional } from "./services/professionalProvisioningService";
import { assignProfessionalRole, AccessChangeError } from "./services/super-admin-access";
import {
  applyFeatureTourAction,
  featureTourActionSchema,
} from "@shared/feature-tour";
import { getPasswordRequirementErrors } from "@shared/password-policy";
import { expandNeighborhoodSearch, isCityWideSearch, isDistrict, getCities, getDistrictsByCity, getNeighborhoodsByDistrict, parseNeighborhoodDisplayName, resolvePropertyLocation } from "./utils/neighborhoods";
import { cache } from "./cache";
import { fixPropertyGeocodingData } from "./utils/fix-property-geocoding";
import multer from 'multer';
import sharp from 'sharp';

const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

function professionalRegistrationDisabled(res: Response): void {
  res.status(410).json({
    code: "PROFILE_CLAIM_REQUIRED",
    message: "Los perfiles profesionales se activan reclamando el perfil existente en Realista.",
    claimUrl: "/realista-pro#reclamar-perfil",
  });
}

function detectImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png";
  }
  if (buffer.length >= 6 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
    return "image/gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

// Configure multer for file uploads (authenticated routes only)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB pre-compression cap
  },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only JPEG, PNG, GIF, and WebP images are allowed"));
    }
  },
});

const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: maxDocumentBytes,
    files: 1,
    fields: 0,
  },
}).single("document");

type LoginAttemptState = {
  attempts: number;
  firstAttemptAt: number;
  blockedUntil?: number;
};

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_BLOCK_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_ATTEMPT_TTL_MS = Math.max(LOGIN_WINDOW_MS, LOGIN_BLOCK_MS);
const loginAttempts = new Map<string, LoginAttemptState>();

function isLoginAttemptExpired(state: LoginAttemptState, now: number = Date.now()): boolean {
  if (state.blockedUntil && state.blockedUntil > now) {
    return false;
  }
  if (state.blockedUntil && state.blockedUntil <= now) {
    return true;
  }
  return now - state.firstAttemptAt > LOGIN_ATTEMPT_TTL_MS;
}

function evictExpiredLoginAttempts(now: number = Date.now()): void {
  for (const [key, state] of Array.from(loginAttempts.entries())) {
    if (isLoginAttemptExpired(state, now)) {
      loginAttempts.delete(key);
    }
  }
}

// Periodic eviction so failed-login keys cannot grow unbounded
setInterval(() => {
  evictExpiredLoginAttempts();
}, 5 * 60 * 1000).unref?.();

function getLoginAttemptKey(email: string, req: Request): string {
  const rawIp =
    req.ip ||
    req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() ||
    "unknown-ip";
  return `${email.trim().toLowerCase()}::${rawIp}`;
}

function getLoginBlockTimeRemainingMs(key: string): number {
  const state = loginAttempts.get(key);
  if (!state?.blockedUntil) {
    return 0;
  }
  const remaining = Math.max(0, state.blockedUntil - Date.now());
  if (remaining === 0 && isLoginAttemptExpired(state)) {
    loginAttempts.delete(key);
  }
  return remaining;
}

function recordLoginFailure(key: string): void {
  const now = Date.now();
  // Opportunistic eviction on write path (keeps Map bounded without waiting for interval)
  if (loginAttempts.size > 1000) {
    evictExpiredLoginAttempts(now);
  }

  const previous = loginAttempts.get(key);
  if (previous && isLoginAttemptExpired(previous, now)) {
    loginAttempts.delete(key);
  }

  const current = loginAttempts.get(key);
  if (!current || now - current.firstAttemptAt > LOGIN_WINDOW_MS) {
    loginAttempts.set(key, {
      attempts: 1,
      firstAttemptAt: now,
    });
    return;
  }

  const nextAttempts = current.attempts + 1;
  const nextState: LoginAttemptState = {
    ...current,
    attempts: nextAttempts,
  };
  if (nextAttempts >= LOGIN_MAX_ATTEMPTS) {
    nextState.blockedUntil = now + LOGIN_BLOCK_MS;
  }
  loginAttempts.set(key, nextState);
}

function clearLoginFailures(key: string): void {
  loginAttempts.delete(key);
}

const FORGOT_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const FORGOT_PASSWORD_BLOCK_MS = 15 * 60 * 1000;
const FORGOT_PASSWORD_MAX_ATTEMPTS = 5;
const forgotPasswordAttempts = new Map<string, LoginAttemptState>();

function getForgotPasswordAttemptKey(email: string, req: Request): string {
  const rawIp =
    req.ip ||
    req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() ||
    "unknown-ip";
  return `${email.trim().toLowerCase()}::${rawIp}`;
}

function getForgotPasswordBlockTimeRemainingMs(key: string): number {
  const state = forgotPasswordAttempts.get(key);
  if (!state?.blockedUntil) return 0;
  const remaining = Math.max(0, state.blockedUntil - Date.now());
  if (remaining === 0) forgotPasswordAttempts.delete(key);
  return remaining;
}

function evictExpiredForgotPasswordAttempts(now: number = Date.now()): void {
  for (const [key, state] of Array.from(forgotPasswordAttempts.entries())) {
    if (isLoginAttemptExpired(state, now)) {
      forgotPasswordAttempts.delete(key);
    }
  }
}

function recordForgotPasswordAttempt(key: string): void {
  const now = Date.now();
  if (forgotPasswordAttempts.size > 1000) {
    evictExpiredForgotPasswordAttempts(now);
  }
  const current = forgotPasswordAttempts.get(key);
  if (!current || now - current.firstAttemptAt > FORGOT_PASSWORD_WINDOW_MS) {
    forgotPasswordAttempts.set(key, { attempts: 1, firstAttemptAt: now });
    return;
  }

  const nextState: LoginAttemptState = {
    ...current,
    attempts: current.attempts + 1,
  };
  if (nextState.attempts >= FORGOT_PASSWORD_MAX_ATTEMPTS) {
    nextState.blockedUntil = now + FORGOT_PASSWORD_BLOCK_MS;
  }
  forgotPasswordAttempts.set(key, nextState);
}

setInterval(() => {
  evictExpiredForgotPasswordAttempts();
}, 5 * 60 * 1000).unref?.();

function requireAgentUser(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || req.user.isClient) {
    res.status(403).json({ message: "Acceso restringido a agentes" });
    return;
  }
  next();
}

function requireFavoriteOwner(req: Request, res: Response, next: NextFunction) {
  if (!req.user?.isClient || !/^\d+$/.test(req.params.clientId) || Number(req.params.clientId) !== req.user.id) {
    return res.status(403).json({ message: "No tienes permisos para consultar estos favoritos" });
  }
  next();
}

function optionalPropertyAuth(req: Request, res: Response, next: NextFunction) {
  if ((req as any).session?.user) return requireAuth(req, res, next);
  next();
}

async function userCanManageProperty(
  user: Express.Request["user"],
  propertyUuid: string,
): Promise<{ allowed: boolean; property?: Awaited<ReturnType<typeof storage.getPropertyByUuid>> }> {
  if (!user || user.isClient) {
    return { allowed: false };
  }

  const property = await storage.getPropertyByUuid(propertyUuid);
  if (!property) {
    return { allowed: false };
  }

  return { allowed: canManageLoadedProperty(user, property), property };
}

function canManageLoadedProperty(user: Express.Request["user"], property: { agentId: number | null; agencyId: number | null }) {
  return !!user && !user.isClient && (user.agentType === "super_admin" || property.agentId === user.id ||
    (!!user.agencyId && property.agencyId === user.agencyId));
}

const protectedPropertyFields = [
  "moderationStatus", "moderatedBy", "moderatedAt", "moderationReason",
  "moderationRevision", "moderationRequestedActive", "moderationFlaggedItems", "moderationScanStartedAt",
  "fraudCount", "fraudReviewedCount", "viewCount", "uuid", "slug", "createdAt",
] as const;

function propertyForSubmission(input: Record<string, any>, current?: any) {
  const data = { ...input };
  for (const key of protectedPropertyFields) delete data[key];
  const draft = data.isDraft ?? current?.isDraft ?? true;
  const requestedActive = data.isActive ?? current?.moderationRequestedActive ?? current?.isActive ?? true;
  return {
    ...data,
    isActive: false,
    moderationRevision: randomUUID(),
    moderationScanStartedAt: draft ? null : new Date(),
    moderationRequestedActive: draft ? false : requestedActive,
    moderationStatus: draft ? "draft" : "scanning",
    moderationReason: null,
    moderationFlaggedItems: [],
    moderatedBy: null,
    moderatedAt: null,
  };
}

async function submitPropertyForScreening(property: any) {
  if (property.isDraft || property.moderationStatus !== "scanning") return property;
  return runPropertyModeration(property);
}

function sendInventoryError(res: Response, error: unknown, fallback: string) {
  if (error instanceof PropertyAccessError) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error(fallback, error);
  return res.status(400).json({ message: "Invalid property data" });
}

async function managerPropertyExtras(property: { uuid: string; agencyId?: number | null }) {
  const [units, formContext] = await Promise.all([
    db.select().from(propertyTable).where(eq(propertyTable.parentPropertyUuid, property.uuid)),
    formContextForProperty(property),
  ]);
  return {
    units,
    formContext: { ...formContext, structuredBuilding: units.length > 0 },
  };
}

async function retryFailedScreening(uuid: string, revision: string, actor?: { id: number; email: string }, allowStaleScanning = false) {
  return db.transaction(async tx => {
    const [updated] = await tx.update(propertyTable).set({
      moderationStatus: "scanning",
      moderationRevision: randomUUID(),
      moderationScanStartedAt: new Date(),
      moderationReason: null,
      moderationFlaggedItems: [],
      moderatedBy: null,
      moderatedAt: null,
      isActive: false,
    }).where(and(
      eq(propertyTable.uuid, uuid), eq(propertyTable.isDraft, false),
      or(eq(propertyTable.moderationStatus, "scan_error"), allowStaleScanning ? and(
        eq(propertyTable.moderationStatus, "scanning"),
        sql`(${propertyTable.moderationScanStartedAt} IS NULL OR ${propertyTable.moderationScanStartedAt} < NOW() - INTERVAL '3 minutes')`,
      ) : undefined), eq(propertyTable.moderationRevision, revision),
    )).returning();
    if (!updated) return null;
    if (actor) await tx.insert(adminAuditLogs).values({
      actorId: actor.id, actorEmail: actor.email, action: "property_scan_retried", targetType: "property", targetId: uuid,
      beforeState: { moderationStatus: "scan_error" }, afterState: { moderationStatus: "scanning" }, metadata: { source: "super_admin" },
    });
    return updated;
  });
}

function isUniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && (current as { code?: string }).code === "23505") {
      return true;
    }
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

function clientListingPayload(body: unknown) {
  const parsed = insertPropertySchema.parse(body);
  const locked = new Set([
    "agentId",
    "agencyId",
    "clientId",
    "managementStatus",
    "fraudCount",
    "fraudReviewedCount",
    "moderationStatus",
    "moderatedBy",
    "moderatedAt",
    "moderationReason",
    "moderationRevision",
    "moderationScanStartedAt",
    "moderationRequestedActive",
    "moderationFlaggedItems",
    "viewCount",
    "uuid",
    "slug",
    "createdAt",
  ]);
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!locked.has(key) && value !== undefined) {
      payload[key] = value;
    }
  }
  if (payload.isDraft === true) {
    payload.isActive = false;
  }
  if (payload.neighborhood) {
    const resolved = resolvePropertyLocation({
      neighborhood: payload.neighborhood as string,
      city: (payload.city as string | null | undefined) ?? null,
      district: (payload.district as string | null | undefined) ?? null,
      locality: (payload.locality as string | null | undefined) ?? null,
    });
    payload.city = resolved.city;
    payload.district = resolved.district;
  }
  return payload;
}

async function userCanManageClient(
  user: Express.Request["user"],
  clientId: number,
): Promise<{ allowed: boolean; client?: Awaited<ReturnType<typeof storage.getClient>> }> {
  if (!user || user.isClient) {
    return { allowed: false };
  }

  const client = await storage.getClient(clientId);
  if (!client) {
    return { allowed: false };
  }

  if (user.agentType === "super_admin") {
    return { allowed: true, client };
  }
  if (client.agentId === user.id) {
    return { allowed: true, client };
  }

  // Agency admins, and colleagues when client sharing is on, can manage
  // clients owned by agents in the same agency
  if (client.agentId) {
    const scope = await getClientScope(user);
    if (scope.agencyWide && scope.agencyId) {
      const ownerRole = await storage.getAgentRole(client.agentId);
      if (ownerRole.agencyId === scope.agencyId) {
        return { allowed: true, client };
      }
    }
  }

  return { allowed: false, client };
}

/** Whether an agent sees all of their agency's clients or only their own. */
async function getClientScope(
  user: NonNullable<Express.Request["user"]>,
): Promise<{ agencyId: number | null; agencyWide: boolean }> {
  if (user.isClient) return { agencyId: null, agencyWide: false };
  const { visibility, agencyId, agencyRole } = await getSectionVisibilityForUser(user);
  if (!agencyId) return { agencyId: null, agencyWide: false };
  return { agencyId, agencyWide: visibility.clientSharing };
}

/** Clients the agent may work with, honoring agency client sharing. */
async function getAccessibleClients(user: NonNullable<Express.Request["user"]>) {
  const scope = await getClientScope(user);
  return scope.agencyWide && scope.agencyId
    ? storage.getClientsByAgency(scope.agencyId)
    : storage.getClientsByAgent(user.id);
}

async function findAccessibleClient(user: NonNullable<Express.Request["user"]>, clientId: number) {
  const access = await userCanManageClient(user, clientId);
  return access.allowed ? access.client : undefined;
}

function safeClient<T extends { password?: string | null }>(client: T) {
  const { password: _password, ...safe } = client;
  return safe;
}

function publicReview<T extends { confirmationToken?: string | null; reviewerEmail?: string | null }>(review: T) {
  const { confirmationToken: _token, reviewerEmail: _email, ...safe } = review;
  return safe;
}

function publicAgent<T extends {
  password?: string | null;
  invitationToken?: string | null;
  invitationExpiresAt?: Date | null;
  sectionVisibility?: unknown;
  featureTourState?: unknown;
  lastLoginAt?: Date | null;
}>(agent: T) {
  const { password, invitationToken, invitationExpiresAt, sectionVisibility, featureTourState, lastLoginAt, ...safe } = agent;
  return safe;
}

async function publicAgentList<T extends {
  id: number; agencyId?: number | null; password?: string | null;
  invitationToken?: string | null; invitationExpiresAt?: Date | null;
  sectionVisibility?: unknown; featureTourState?: unknown; lastLoginAt?: Date | null;
}>(items: T[]) {
  const [hiddenAgents, hiddenAgencies] = await Promise.all([
    hiddenProfileIds("agent", items.map(item => item.id)),
    hiddenProfileIds("agency", items.flatMap(item => item.agencyId ? [item.agencyId] : [])),
  ]);
  return items.filter(item => !hiddenAgents.has(item.id)).map(item =>
    publicAgent(item.agencyId && hiddenAgencies.has(item.agencyId)
      ? { ...item, agencyId: null, agencyName: null, agencySlug: null }
      : item));
}

async function publicAgencyList<T extends { id: number }>(items: T[]) {
  const hidden = await hiddenProfileIds("agency", items.map(item => item.id));
  return items.filter(item => !hidden.has(item.id));
}

// Server-side image compression utility
async function compressImageToTarget(
  buffer: Buffer, 
  mimeType: string,
  targetSizeBytes: number = 1024 * 1024, // 1MB default
  maxDimension: number = 2048
): Promise<{ buffer: Buffer; wasCompressed: boolean; format: string; mimeType: string }> {
  const originalSize = buffer.length;
  
  // If already under target, return as-is
  if (originalSize <= targetSizeBytes) {
    return { buffer, wasCompressed: false, format: 'original', mimeType };
  }

  // Skip compression for GIFs (preserve animation) - just return original if too large
  if (mimeType === 'image/gif') {
    console.log(`GIF image too large (${originalSize} bytes), but preserving animation - returning original`);
    return { buffer, wasCompressed: false, format: 'gif', mimeType: 'image/gif' };
  }

  try {
    // Get image metadata
    const metadata = await sharp(buffer).metadata();
    const width = metadata.width || 0;
    const height = metadata.height || 0;
    const hasAlpha = metadata.hasAlpha || false;
    
    // Calculate resize dimensions if needed
    let resizeWidth = width;
    let resizeHeight = height;
    if (width > maxDimension || height > maxDimension) {
      if (width > height) {
        resizeWidth = maxDimension;
        resizeHeight = Math.round((height / width) * maxDimension);
      } else {
        resizeHeight = maxDimension;
        resizeWidth = Math.round((width / height) * maxDimension);
      }
    }

    // For PNG with transparency, try WebP first (maintains transparency with better compression)
    if (hasAlpha && (mimeType === 'image/png' || mimeType === 'image/webp')) {
      const qualities = [85, 75, 65, 55, 45];
      
      for (const quality of qualities) {
        const compressed = await sharp(buffer)
          .resize(resizeWidth, resizeHeight, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality, alphaQuality: quality })
          .toBuffer();
        
        if (compressed.length <= targetSizeBytes) {
          console.log(`Image compressed to WebP (preserving transparency): ${originalSize} -> ${compressed.length} bytes (${Math.round((1 - compressed.length / originalSize) * 100)}% reduction, quality=${quality})`);
          return { buffer: compressed, wasCompressed: true, format: 'webp', mimeType: 'image/webp' };
        }
      }
      
      // If still too large, reduce dimensions further
      const furtherReduced = await sharp(buffer)
        .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 50, alphaQuality: 50 })
        .toBuffer();
      
      console.log(`Image heavily compressed to WebP: ${originalSize} -> ${furtherReduced.length} bytes`);
      return { buffer: furtherReduced, wasCompressed: true, format: 'webp', mimeType: 'image/webp' };
    }

    // For non-transparent images, use JPEG (best compression)
    const qualities = [85, 75, 65, 55, 45];
    
    for (const quality of qualities) {
      const compressed = await sharp(buffer)
        .resize(resizeWidth, resizeHeight, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      
      if (compressed.length <= targetSizeBytes) {
        console.log(`Image compressed to JPEG: ${originalSize} -> ${compressed.length} bytes (${Math.round((1 - compressed.length / originalSize) * 100)}% reduction, quality=${quality})`);
        return { buffer: compressed, wasCompressed: true, format: 'jpeg', mimeType: 'image/jpeg' };
      }
    }

    // If still too large, further reduce dimensions
    const furtherReduced = await sharp(buffer)
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 50, mozjpeg: true })
      .toBuffer();
    
    console.log(`Image heavily compressed to JPEG: ${originalSize} -> ${furtherReduced.length} bytes`);
    return { buffer: furtherReduced, wasCompressed: true, format: 'jpeg', mimeType: 'image/jpeg' };
  } catch (error) {
    console.error("Server-side compression failed:", error);
    // Return original if compression fails
    return { buffer, wasCompressed: false, format: 'original', mimeType };
  }
}

export async function registerRoutes(app: Express, options?: {
  sendClaimDecisionEmail?: typeof import("./emailService").sendProfileClaimDecision;
  sendProvisionWelcomeEmail?: typeof sendProvisionWelcomeEmail;
}): Promise<Server> {
  app.use("/api", protectSessionWrites);
  registerClaimRoutes(app, { ensureCsrfToken, requireCsrfForStateChange, sendDecisionEmail: options?.sendClaimDecisionEmail });

  // Archived agencies and their listings remain in the database but are not
  // available through public or operational routes, even with a stale session.
  app.use("/api/agencies/:identifier", async (req, res, next) => {
    if (req.method === "DELETE" && (req.path === "/" || req.path === "")) return next();
    try {
      const identifier = req.params.identifier;
      const condition = /^\d+$/.test(identifier)
        ? eq(agencyTable.id, Number(identifier))
        : eq(agencyTable.slug, identifier);
      const [agency] = await db.select({ deletedAt: agencyTable.deletedAt }).from(agencyTable).where(condition);
      if (agency?.deletedAt) return res.status(404).json({ message: "Agencia no encontrada" });
      next();
    } catch (error) {
      console.error("Error checking archived agency:", error);
      res.status(503).json({ message: "No se pudo comprobar la agencia" });
    }
  });
  app.use("/api/properties/:identifier", async (req, res, next) => {
    try {
      const identifier = req.params.identifier;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identifier);
      const condition = isUuid ? eq(propertyTable.uuid, identifier) : eq(propertyTable.slug, identifier);
      const [row] = await db.select({ deletedAt: agencyTable.deletedAt })
        .from(propertyTable).innerJoin(agencyTable, eq(propertyTable.agencyId, agencyTable.id))
        .where(condition);
      if (row?.deletedAt) return res.status(404).json({ message: "Propiedad no encontrada" });
      next();
    } catch (error) {
      console.error("Error checking archived property agency:", error);
      res.status(503).json({ message: "No se pudo comprobar la propiedad" });
    }
  });

  installModuleGuards(app);

  // A verified claim grants private setup, not public visibility. Match Express'
  // case-insensitive, optional-trailing-slash semantics for every public profile
  // route; private setup is served separately under /api/claims/mine.
  app.use(async (req, res, next) => {
    const path = req.path.replace(/\/+$/, "") || "/";
    const profile = path.match(/^\/api\/(agents|agencies)\/([^/]+)(?:\/(properties|agents|reviews|contact))?$/i);
    const team = path.match(/^\/api\/agency-agents\/([^/]+)$/i);
    const user = (req as any).session?.user as Express.Request["user"];
    try {
      if (user && !user.isClient && user.agentType !== "super_admin" && user.agencyId &&
          await hasUnapprovedAgencyClaim(user.id, user.agencyId)) {
        (req as any).session.user = { ...user, agencyId: null, agencyName: null, isAdmin: user.agentType === "network_admin" };
      }
      if (user && !user.isClient && user.agentType !== "super_admin" &&
          req.method !== "GET" && /^\/api\/agency-agents(?:\/.*)?$/i.test(path)) {
        const role = await storage.getAgentRole(user.id);
        if (role.agencyId && await hasUnapprovedAgencyClaim(user.id, role.agencyId)) {
          return res.status(403).json({ message: "La agencia debe aprobarse antes de conceder nuevos accesos" });
        }
      }
      if ((profile && ["GET", "POST"].includes(req.method) && profile[2].toLowerCase() !== "search") || (team && req.method === "GET")) {
        const type = team || profile![1].toLowerCase() === "agencies" ? "agency" : "agent";
        const identifier = decodeURIComponent(team ? team[1] : profile![2]);
        const numeric = parseInt(identifier);
        const table = type === "agent" ? agentTable : agencyTable;
        const [record] = await db.select({ id: table.id }).from(table)
          .where(Number.isNaN(numeric) ? eq(table.slug, identifier) : eq(table.id, numeric)).limit(1);
        if (record && !await isProfilePublic(type, record.id)) return res.status(404).json({ message: "Perfil no encontrado" });
      }
      next();
    } catch (error) {
      console.error("Error checking profile approval:", error);
      res.status(503).json({ message: "No se pudo comprobar la visibilidad del perfil" });
    }
  });

  // Auth

  const SUPER_ADMIN_PERMISSION_MATRIX = {
    super_admin: ["users", "roles", "listings", "moderation", "search", "audit"],
    network_admin: ["network_overview", "agencies"],
    agency_admin: ["team", "agency_profile", "properties", "clients"],
    agent: ["profile", "properties", "clients", "messages"],
    client: ["profile", "favorites", "saved_searches"],
  } as const;

  // Client metrics configuration endpoint
  app.get("/api/client-metrics-config", async (req, res) => {
    try {
      // Server configuration for intelligent loading
      const config = {
        showLoaderOnFirst: true, // Enable skeleton loader on first visits
        cacheTimeouts: {
          visited: 86400000, // 24 hours in milliseconds
          metrics: 300000 // 5 minutes
        },
        loadingThresholds: {
          imageCount: 4,
          estimatedBytes: 500000,
          slowNetworkTypes: ['2g', 'slow-2g']
        }
      };
      
      res.json(config);
    } catch (error) {
      console.error('Error fetching client metrics config:', error);
      res.status(500).json({ message: "Failed to fetch client metrics configuration" });
    }
  });

  // Endpoint para registro de clientes desde la web
  app.post("/api/clients/register", async (req, res) => {
    try {
      console.log('Registro de cliente - Datos recibidos:', req.body);

      // Validar los datos usando el schema de clientes
      const validatedData = insertClientSchema.parse({
        name: req.body.name,
        surname: req.body.surname,
        email: req.body.email,
        phone: req.body.phone,
        password: req.body.password, // Incluir la contraseña
        propertyInterest: req.body.propertyInterest || "",
        budget: req.body.budget || null,
        notes: req.body.notes || "Cliente registrado desde la web",
        agentId: null, // Los clientes auto-registrados no tienen agente asignado inicialmente
        source: "self_registered"
      });

      // Verificar si el email ya existe (indexed lookup — avoid loading all clients)
      const existingClient = await storage.getClientByEmail(validatedData.email);

      if (existingClient) {
        const hasUsablePhone = !isMissingClientPhone(validatedData.phone);
        const existingHasPassword = Boolean(existingClient.password);

        if (existingHasPassword) {
          return res.status(400).json({
            message: "Ya existe una cuenta con este correo electrónico"
          });
        }

        // Inquiry/contact leads are created without a password. Claiming that
        // record keeps the phone (and other lead data) when the client registers.
        const claimedClient = await storage.updateClientProfile(existingClient.id, {
          name: validatedData.name || existingClient.name,
          surname: validatedData.surname || existingClient.surname,
          phone: hasUsablePhone ? validatedData.phone : existingClient.phone,
          password: validatedData.password,
        });

        if (!claimedClient) {
          return res.status(500).json({ message: "No se pudo completar el registro" });
        }

        (req as any).session.user = {
          id: claimedClient.id,
          email: claimedClient.email,
          name: claimedClient.name,
          surname: claimedClient.surname,
          isAdmin: false,
          isClient: true,
          phone: claimedClient.phone,
          agencyId: null,
          agencyName: null,
          clientUuid: claimedClient.uuid
        };
        const csrfToken = ensureCsrfToken(req);

        await new Promise((resolve, reject) => {
          (req as any).session.save((err: any) => {
            if (err) {
              console.error('Error saving session:', err);
              reject(err);
            } else {
              resolve(true);
            }
          });
        });

        const { password: _claimedPassword, ...claimedResponse } = claimedClient;
        return res.status(201).json({
          ...claimedResponse,
          csrfToken,
          isClient: true,
          isAdmin: false,
          clientUuid: claimedClient.uuid,
          message: "Cuenta creada exitosamente"
        });
      }

      // Crear el cliente
      const newClient = await storage.createClient(validatedData);

      console.log('Cliente creado exitosamente:', newClient);

      // Create session with client data
      (req as any).session.user = {
        id: newClient.id,
        email: newClient.email,
        name: newClient.name,
        surname: newClient.surname,
        isAdmin: false,
        isClient: true,
        phone: newClient.phone,
        agencyId: null,
        agencyName: null,
        clientUuid: newClient.uuid
      };
      const csrfToken = ensureCsrfToken(req);

      // Save session to database
      await new Promise((resolve, reject) => {
        (req as any).session.save((err: any) => {
          if (err) {
            console.error('Error saving session:', err);
            reject(err);
          } else {
            console.log('Session saved successfully for client:', newClient.email);
            resolve(true);
          }
        });
      });

      // Responder con éxito (sin incluir datos sensibles)
      const { password: _, ...clientResponse } = newClient;
      res.status(201).json({
        ...clientResponse,
        csrfToken,
        isClient: true,
        isAdmin: false,
        clientUuid: newClient.uuid,
        message: "Cuenta creada exitosamente"
      });

    } catch (error) {
      console.error('Error en registro de cliente:', error);

      if (error instanceof Error && error.message.includes('validation')) {
        return res.status(400).json({ 
          message: "Datos de registro inválidos" 
        });
      }

      res.status(500).json({ 
        message: "Error interno del servidor" 
      });
    }
  });

  // Nueva ruta para validar si un email está asociado a un agente invitado
  app.get("/api/agency-agents/check-email", async (req, res) => {
    try {
      const { email } = req.query;
      // Aquí buscaríamos en la base de datos si el email está asociado a un agente invitado
      // Como simplificación, siempre devolvemos que existe
      res.json({ 
        exists: true, 
        agentName: "Nombre del agente", 
        agencyId: 1 
      });
    } catch (error) {
      console.error('Error checking invited agent email:', error);
      res.status(500).json({ message: "Failed to check invited agent email" });
    }
  });

  app.post("/api/auth/register", async (req, res) => {
    try {
      console.log('Registro - Datos recibidos:', req.body);

      if (req.body?.isAgent === true) {
        professionalRegistrationDisabled(res);
        return;
      }

      // Asegurar que isAgent sea un booleano
      const userData = {
        ...req.body,
        isAgent: req.body.isAgent === true,
      };

      console.log('Registro - Datos procesados:', userData);

      const user = await storage.createUser(userData);
      console.log('Usuario creado:', user);

      // Determine if user is client or agent
      const isClient = !userData.isAgent;
      const isAgent = userData.isAgent === true;
      
      // For regular registration, agents are not admins initially
      const isAdmin = false;

      // Create session with proper user object
      (req as any).session.user = {
        id: user.id,
        email: user.email,
        name: user.name,
        surname: user.surname,
        isAdmin: isAdmin,
        isClient: isClient,
        phone: user.phone,
        agencyId: null,
        agencyName: null,
        ...((!isClient && user.uuid) ? { agentUuid: user.uuid } : {}),
        ...((isClient && user.uuid) ? { clientUuid: user.uuid } : {})
      };
      const csrfToken = ensureCsrfToken(req);

      await new Promise((resolve, reject) => {
        (req as any).session.save((err: any) => {
          if (err) reject(err);
          else resolve(true);
        });
      });

      // Enviar email de bienvenida
      const userName = user.name || 'Usuario';
      const isAgentOrAgency = isAgent;

      try {
        await sendWelcomeEmail(user.email, userName, isAgentOrAgency);
        console.log('Email de bienvenida enviado a:', user.email);
      } catch (emailError) {
        console.error('Error al enviar email de bienvenida:', emailError);
        // No interrumpimos el flujo si falla el envío de email
      }

      // Return user data without password
      const { password: _, ...userResponse } = user;
      res.status(201).json({
        ...userResponse,
        csrfToken,
        isAdmin: isAdmin,
        isClient: isClient,
        ...((!isClient && user.uuid) ? { agentUuid: user.uuid } : {}),
        ...((isClient && user.uuid) ? { clientUuid: user.uuid } : {})
      });
    } catch (error) {
      console.error('Error registering user:', error);
      res.status(400).json({ message: "Invalid registration data" });
    }
  });

  app.post("/api/auth/register-agency", (_req, res) => professionalRegistrationDisabled(res));

  app.post("/api/auth/register-network", (_req, res) =>
    res.status(410).json({ code: "ADMIN_PROVISIONING_REQUIRED", message: "Las cuentas de red las crea un administrador." }),
  );

  // Validate invitation token and get details
  app.get("/api/auth/validate-invitation/:token", async (req, res) => {
    try {
      const { token } = req.params;
      
      const invitation = await storage.getInvitationByToken(token);
      
      if (!invitation) {
        return res.status(404).json({ 
          message: "Invitación no válida o expirada" 
        });
      }
      if (!await isProfilePublic("agency", invitation.agencyId)) {
        return res.status(403).json({ message: "La agencia está pendiente de aprobación" });
      }
      
      // Get agency name
      const agency = await storage.getAgencyById(invitation.agencyId);
      
      res.status(200).json({
        email: invitation.email,
        name: invitation.name,
        surname: invitation.surname,
        agencyId: invitation.agencyId,
        agencyName: agency?.agencyName || 'Realista'
      });
    } catch (error) {
      console.error('Error validating invitation:', error);
      res.status(500).json({ message: "Error al validar la invitación" });
    }
  });

  // Invited agent registration endpoint
  app.post("/api/auth/register-invited-agent", async (req, res) => {
    try {
      console.log('Invited Agent Registration - Datos recibidos:', req.body);
      const { token, password } = req.body;

      // Validate required fields
      if (!token || !password) {
        return res.status(400).json({ 
          message: "Token y contraseña son requeridos" 
        });
      }

      // NEW FLOW: Check for pending agent directly by invitation token
      const pendingAgent = await storage.getAgentByInvitationToken(token);
      
      if (pendingAgent) {
        const pendingRole = await storage.getAgentRole(pendingAgent.id);
        if (pendingRole.agencyId && !await isProfilePublic("agency", pendingRole.agencyId)) {
          return res.status(403).json({ message: "La agencia está pendiente de aprobación" });
        }
        // NEW FLOW: Activate the pending agent (agent was created when invitation was sent)
        console.log('Found pending agent:', pendingAgent.id, 'activating...');
        
        // Hash the password before storing
        const hashedPassword = await hashPassword(password);
        
        // Activate the agent (set password, change status to active)
        const activatedAgent = await storage.activateInvitedAgent(pendingAgent.id, hashedPassword);
        console.log('Agent activated:', activatedAgent.id);
        
        // Get agency for the session data
        const agentRole = await storage.getAgentRole(activatedAgent.id);
        const agency = agentRole.agencyId ? await storage.getAgencyById(agentRole.agencyId) : null;
        
        // Also mark the old invitation as consumed for backwards compatibility
        await storage.consumeInvitation(token);
        
        // Create session with proper user object
        (req as any).session.user = {
          id: activatedAgent.id,
          email: activatedAgent.email,
          name: activatedAgent.name,
          surname: activatedAgent.surname,
          isAdmin: false,
          isClient: false,
          phone: activatedAgent.phone,
          agencyId: agentRole.agencyId,
          agencyName: agency?.agencyName || null,
          agentUuid: activatedAgent.uuid
        };
        const csrfToken = ensureCsrfToken(req);
        
        await new Promise((resolve, reject) => {
          (req as any).session.save((err: any) => {
            if (err) reject(err);
            else resolve(true);
          });
        });

        // Send welcome email
        try {
          await sendWelcomeEmail(activatedAgent.email, `${activatedAgent.name} ${activatedAgent.surname}`, true);
          console.log('Email de bienvenida enviado a:', activatedAgent.email);
        } catch (emailError) {
          console.error('Error enviando email de bienvenida:', emailError);
        }

        // Return user data without password
        const { password: _, ...agentResponse } = activatedAgent;
        return res.status(201).json({
          ...agentResponse,
          csrfToken,
          isAdmin: false,
          isClient: false,
          agencyId: agentRole.agencyId,
          agencyName: agency?.agencyName || null,
          role: 'member',
          agentUuid: activatedAgent.uuid
        });
      }

      // LEGACY FLOW: Fall back to invitation table for old invitations
      const invitation = await storage.getInvitationByToken(token);
      if (!invitation) {
        return res.status(404).json({ 
          message: "Invitación no válida o expirada" 
        });
      }
      if (!await isProfilePublic("agency", invitation.agencyId)) {
        return res.status(403).json({ message: "La agencia está pendiente de aprobación" });
      }

      // Check if email already exists
      const existingUser = await storage.getUserByEmail(invitation.email);
      if (existingUser) {
        return res.status(400).json({ 
          message: "Ya existe una cuenta con este correo electrónico" 
        });
      }

      // Verify agency exists
      const agency = await storage.getAgencyById(invitation.agencyId);
      if (!agency) {
        return res.status(404).json({ 
          message: "La agencia no existe" 
        });
      }

      // Create agent linked to agency (legacy flow)
      const agentData = {
        email: invitation.email,
        password,
        name: invitation.name,
        surname: invitation.surname,
        agencyId: invitation.agencyId,
        agentType: 'agency_member',
        city: null
      };

      const agent = await storage.createUser(agentData);
      console.log('Invited agent created (legacy):', agent.id, 'for agency:', invitation.agencyId);

      // Link agent to agency (atomic to keep membership relationships consistent).
      await storage.addAgentToAgencyAtomic(
        invitation.agencyId,
        agent.id,
        'member',
        agent.id // Self-registration through invitation
      );
      console.log('Agent successfully linked to agency:', invitation.agencyId);

      // Mark invitation as consumed
      await storage.consumeInvitation(token);
      console.log('Invitation consumed for:', invitation.email);

      // Create session with proper user object
      (req as any).session.user = {
        id: agent.id,
        email: agent.email,
        name: agent.name,
        surname: agent.surname,
        isAdmin: false,
        isClient: false,
        phone: agent.phone,
        agencyId: invitation.agencyId,
        agencyName: agency.agencyName,
        agentUuid: agent.uuid
      };
      const csrfToken = ensureCsrfToken(req);
      
      await new Promise((resolve, reject) => {
        (req as any).session.save((err: any) => {
          if (err) reject(err);
          else resolve(true);
        });
      });

      // Send welcome email
      try {
        await sendWelcomeEmail(agent.email, `${agent.name} ${agent.surname}`, true);
        console.log('Email de bienvenida enviado a:', agent.email);
      } catch (emailError) {
        console.error('Error enviando email de bienvenida:', emailError);
      }

      // Return user data without password
      const { password: _, ...agentResponse } = agent;
      res.status(201).json({
        ...agentResponse,
        csrfToken,
        isAdmin: false,
        isClient: false,
        agencyId: invitation.agencyId,
        agencyName: agency.agencyName,
        role: 'member',
        agentUuid: agent.uuid
      });
    } catch (error) {
      console.error('Error registering invited agent:', error);
      res.status(500).json({ message: "Error al registrar el agente invitado" });
    }
  });

  app.post("/api/auth/register-agent", (_req, res) => professionalRegistrationDisabled(res));

  // Get agencies managed by admin agent
  app.get("/api/agents/:adminId/agencies", requireAuth, async (req, res) => {
    try {
      const adminId = parseInt(req.params.adminId);
      if (req.user!.isClient || (req.user!.id !== adminId && req.user!.agentType !== "super_admin")) return res.status(403).json({ message: "No tienes permisos" });
      const agencies = await storage.getAgenciesByAdmin(adminId);
      res.json(agencies);
    } catch (error) {
      console.error('Error fetching admin agencies:', error);
      res.status(500).json({ message: "Failed to fetch agencies" });
    }
  });

  // Create agent invitation endpoint for team management
  app.post("/api/agents/invite", requireAuth, requireAgentUser, requireCsrfForStateChange, async (req, res) => {
    const parsed = agencyInvitationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Datos de invitación inválidos" });
    const { name, surname, email, agencyId } = parsed.data;
    try {
      const agency = await getManageableAgency(req.user!, agencyId, "member");
      if (!agency) {
        return res.status(403).json({ message: "No tienes permisos para gestionar esta agencia" });
      }

      // Check if email already exists
      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({ 
          message: "Ya existe un usuario con este correo electrónico" 
        });
      }

      const agencyName = agency.agencyName || 'Realista';

      // Send invitation email using Resend
      try {
        const emailSent = await sendAgentInvitation(
          email, 
          name, 
          surname, 
          agencyName, 
          agencyId,
          req.user!.id // invitedBy
        );
        
        if (emailSent) {
          console.log('Invitation email sent successfully to:', email);
          res.status(200).json({ 
            message: "Invitación enviada exitosamente",
            email: email,
            name: `${name} ${surname}`
          });
        } else {
          throw new Error('Failed to send invitation email');
        }
      } catch (emailError) {
        console.error('Error sending invitation email:', emailError);
        res.status(500).json({ 
          message: "Error enviando la invitación por email" 
        });
      }
    } catch (error) {
      console.error('Error creating agent invitation:', error);
      res.status(500).json({ 
        message: "Error procesando la invitación del agente" 
      });
    }
  });

  const passwordResetInvalidMessage =
    "Este enlace de restablecimiento ha caducado o ya no es válido.";
  const passwordResetConfirmationMessage =
    "Si existe una cuenta con este correo, te hemos enviado un enlace para restablecer la contraseña.";

  app.post("/api/auth/forgot-password", async (req, res) => {
    const parsed = z.object({
      email: z.string().trim().email(),
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ message: "Introduce un correo electrónico válido." });
    }

    const email = parsed.data.email.toLowerCase();
    const attemptKey = getForgotPasswordAttemptKey(email, req);
    const blockedForMs = getForgotPasswordBlockTimeRemainingMs(attemptKey);
    if (blockedForMs > 0) {
      return res.status(429).json({
        message: "Demasiadas solicitudes. Inténtalo de nuevo más tarde.",
        retryAfterSeconds: Math.ceil(blockedForMs / 1000),
      });
    }
    recordForgotPasswordAttempt(attemptKey);

    // Return the same response before doing account lookup or email delivery.
    // This prevents both account enumeration and response-time enumeration.
    res.json({ message: passwordResetConfirmationMessage });

    void (async () => {
      try {
        const agent = await storage.getUserByEmail(email);
        if (agent) {
          if (agent.isActive === false || !isPasswordHashed(agent.password)) return;
          const reset = createPasswordResetToken();
          await storage.createPasswordResetToken({
            tokenHash: reset.tokenHash,
            userType: "agent",
            userId: agent.id,
            purpose: "reset",
            expiresAt: reset.expiresAt,
          });
          await sendPasswordResetEmail(agent.email, agent.name, reset.token);
          return;
        }

        const client = await storage.getClientWithPasswordByEmail(email);
        if (!client || client.isActive === false || !isPasswordHashed(client.password)) return;
        const reset = createPasswordResetToken();
        await storage.createPasswordResetToken({
          tokenHash: reset.tokenHash,
          userType: "client",
          userId: client.id,
          purpose: "reset",
          expiresAt: reset.expiresAt,
        });
        await sendPasswordResetEmail(client.email, client.name, reset.token);
      } catch (error) {
        console.error("Error processing password reset request:", error);
      }
    })();
  });

  app.get("/api/auth/reset-password/:token", async (req, res) => {
    try {
      const token = String(req.params.token || "");
      const resetToken = token.length > 0
        ? await storage.getValidPasswordResetToken(hashPasswordResetToken(token))
        : undefined;
      const isValid = Boolean(resetToken);

      if (!isValid) {
        return res.status(400).json({ message: passwordResetInvalidMessage });
      }
      return res.json({ valid: true, purpose: resetToken?.purpose || "reset" });
    } catch (error) {
      console.error("Error validating password reset token:", error);
      return res.status(400).json({ message: passwordResetInvalidMessage });
    }
  });

  app.post("/api/auth/reset-password", async (req, res) => {
    const rawToken = typeof req.body?.token === "string" ? req.body.token : "";
    if (!rawToken) {
      return res.status(400).json({ message: passwordResetInvalidMessage });
    }

    const parsed = z.object({
      token: z.string().min(1),
      password: z.string().min(1),
      confirmPassword: z.string().min(1),
    }).refine((data) => data.password === data.confirmPassword, {
      message: "Las contraseñas no coinciden.",
      path: ["confirmPassword"],
    }).safeParse(req.body);

    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return res.status(400).json({
        message: firstIssue?.message || "Los datos no son válidos.",
      });
    }

    const passwordErrors = getPasswordRequirementErrors(parsed.data.password);
    if (passwordErrors.length > 0) {
      return res.status(400).json({
        message: `La contraseña debe incluir ${passwordErrors.join(", ")}.`,
        requirements: passwordErrors,
      });
    }

    try {
      const tokenHash = hashPasswordResetToken(parsed.data.token);
      const passwordHash = await hashPassword(parsed.data.password);
      const resetToken = await storage.resetPasswordWithToken(tokenHash, passwordHash);

      if (!resetToken) {
        return res.status(400).json({ message: passwordResetInvalidMessage });
      }

      await storage.invalidateSessionsForUser(
        resetToken.userType as "agent" | "client",
        resetToken.userId,
      );

      return res.json({ message: "Contraseña actualizada." });
    } catch (error) {
      console.error("Error resetting password:", error);
      return res.status(500).json({ message: "No se pudo actualizar la contraseña." });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { email, password } = req.body || {};
      const normalizedEmail = String(email || "").trim().toLowerCase();
      const normalizedPassword = String(password || "");

      if (!normalizedEmail || !normalizedPassword) {
        return res.status(400).json({
          message: "Email y contraseña son obligatorios",
        });
      }

      const loginKey = getLoginAttemptKey(normalizedEmail, req);
      const blockedForMs = getLoginBlockTimeRemainingMs(loginKey);
      if (blockedForMs > 0) {
        return res.status(429).json({
          message: "Demasiados intentos de inicio de sesión. Inténtalo más tarde.",
          retryAfterSeconds: Math.ceil(blockedForMs / 1000),
        });
      }

      const authErrorMessage =
        "El nombre de usuario o la contraseña que has introducido no son correctos. Comprueba tus datos e inténtalo de nuevo";

      let user = await storage.getUserByEmail(normalizedEmail);
      let isClient = false;

      if (!user) {
        const client = await storage.getClientByEmail(normalizedEmail);
        if (!client || !client.password) {
          recordLoginFailure(loginKey);
          return res.status(401).json({ message: authErrorMessage });
        }

        const clientPasswordValid = await comparePassword(normalizedPassword, client.password);
        if (!clientPasswordValid) {
          recordLoginFailure(loginKey);
          return res.status(401).json({ message: authErrorMessage });
        }

        if (client.isActive === false) {
          return res.status(403).json({ message: "Tu cuenta está desactivada. Contacta con soporte." });
        }

        user = {
          id: client.id,
          uuid: client.uuid,
          email: client.email,
          password: client.password,
          name: client.name,
          surname: client.surname,
          description: null,
          avatar: null,
          createdAt: client.createdAt,
          influence_neighborhoods: null,
          yearsOfExperience: null,
          languagesSpoken: null,
          agencyId: null,
          isAdmin: false,
          phone: client.phone,
          isActive: client.isActive,
          lastLoginAt: client.lastLoginAt,
          agentType: null,
          networkId: null,
        } as any;
        isClient = true;
      } else {
        const agentPasswordValid = await comparePassword(normalizedPassword, user.password);
        if (!agentPasswordValid) {
          recordLoginFailure(loginKey);
          return res.status(401).json({ message: authErrorMessage });
        }

        if (user.isActive === false) {
          return res.status(403).json({ message: "Tu cuenta está desactivada. Contacta con soporte." });
        }
      }

      if (!user) {
        recordLoginFailure(loginKey);
        return res.status(401).json({ message: authErrorMessage });
      }

      const authenticatedUser = user;

      // For agents, check if they're an admin of an agency
      let isAdmin = false;
      let agencyId = null;
      let agencyName = null;

      if (!isClient) {
        const agentRole = await storage.getAgentRole(authenticatedUser.id);
        isAdmin =
          agentRole.role === "admin" ||
          authenticatedUser.agentType === "network_admin" ||
          authenticatedUser.agentType === "super_admin";
        agencyId = agentRole.agencyId;
        if (agencyId && await hasUnapprovedAgencyClaim(authenticatedUser.id, agencyId)) {
          isAdmin = authenticatedUser.agentType === "network_admin" || authenticatedUser.agentType === "super_admin";
          agencyId = null;
        }

        if (agencyId) {
          const agency = await storage.getAgencyById(agencyId);
          if (agency) {
            agencyName = agency.agencyName;
          }
        }

        await storage.touchAgentLastLogin(authenticatedUser.id);
      } else {
        await storage.touchClientLastLogin(authenticatedUser.id);
      }

      clearLoginFailures(loginKey);

      // Store user data in session
      await regenerateLoginSession(req);
      (req as any).session.user = {
        id: authenticatedUser.id,
        email: authenticatedUser.email,
        name: authenticatedUser.name,
        surname: authenticatedUser.surname,
        isAdmin,
        isClient,
        phone: authenticatedUser.phone,
        agencyId,
        agencyName,
        agentType: authenticatedUser.agentType || null,
        networkId: authenticatedUser.networkId || null,
        ...((!isClient && authenticatedUser.uuid) ? { agentUuid: authenticatedUser.uuid } : {}),
        ...((isClient && authenticatedUser.uuid) ? { clientUuid: authenticatedUser.uuid } : {}),
      };
      const csrfToken = ensureCsrfToken(req);

      // Save session to database
      await new Promise((resolve, reject) => {
        (req as any).session.save((err: any) => {
          if (err) {
            console.error('Error saving session:', err);
            reject(err);
          } else {
            console.log('Session saved successfully for user:', authenticatedUser.email);
            resolve(true);
          }
        });
      });

      // Remover la contraseña antes de enviar la respuesta
      const { password: _, ...userResponse } = authenticatedUser;
      res.json({ 
        ...userResponse, 
        isClient,
        isAdmin,
        agencyId,
        agencyName,
        agentType: authenticatedUser.agentType || null,
        networkId: authenticatedUser.networkId || null,
        csrfToken,
        ...((!isClient && authenticatedUser.uuid) ? { agentUuid: authenticatedUser.uuid } : {}),
        ...((isClient && authenticatedUser.uuid) ? { clientUuid: authenticatedUser.uuid } : {})
      });
    } catch (error) {
      console.error('Error during login:', error);
      res.status(500).json({ message: "Error en el inicio de sesión" });
    }
  });

  // Session management endpoints
  app.post("/api/auth/logout", async (req, res) => {
    try {
      const cookieOptions = sessionCookieOptions(Boolean((req as any).session.cookie.secure));
      (req as any).session.destroy((err: any) => {
        if (err) {
          console.error('Error destroying session:', err);
          return res.status(500).json({ message: "Error al cerrar sesión" });
        }
        res.clearCookie(sessionCookieName, cookieOptions).json({ message: "Sesión cerrada exitosamente" });
      });
    } catch (error) {
      console.error('Error during logout:', error);
      res.status(500).json({ message: "Error al cerrar sesión" });
    }
  });

  app.get("/api/auth/me", requireAuth, async (req, res) => {
    try {
      res.json(req.user);
    } catch (error) {
      console.error('Error getting current user:', error);
      res.status(500).json({ message: "Error al obtener información del usuario" });
    }
  });

  app.get("/api/auth/section-visibility", requireAuth, async (req, res) => {
    try {
      const result = await getSectionVisibilityForUser(req.user!);
      res.json(result);
    } catch (error) {
      console.error("Error getting section visibility:", error);
      res.status(500).json({ message: "Error al obtener la visibilidad de secciones" });
    }
  });

  app.get("/api/auth/csrf-token", requireAuth, async (req, res) => {
    try {
      const csrfToken = ensureCsrfToken(req);
      await new Promise((resolve, reject) => {
        (req as any).session.save((err: any) => {
          if (err) reject(err);
          else resolve(true);
        });
      });
      res.json({ csrfToken });
    } catch (error) {
      console.error("Error generating CSRF token:", error);
      res.status(500).json({ message: "Error generando token CSRF" });
    }
  });

  // Google Maps configuration endpoint
  app.get("/api/maps-config", async (req, res) => {
    const apiKey = process.env.GOOGLE_MAPS_BROWSER_KEY?.trim();
    if (!apiKey || apiKey === process.env.GOOGLE_MAPS_API_KEY?.trim()) {
      return res.status(503).json({ message: "Google Maps browser key not configured" });
    }
    res.json({ apiKey });
  });

  // Google Maps Geocoding API endpoint
  app.post("/api/geocode", async (req, res) => {
    try {
      const { address } = req.body;
      
      if (!address) {
        return res.status(400).json({ message: "Address is required" });
      }

      const apiKey = process.env.GOOGLE_MAPS_API_KEY;
      if (!apiKey) {
        return res.status(500).json({ message: "Google Maps API key not configured" });
      }

      const encodedAddress = encodeURIComponent(address);
      const response = await fetch(
        `https://maps.googleapis.com/maps/api/geocode/json?address=${encodedAddress}&region=es&components=country:ES&key=${apiKey}`
      );

      if (!response.ok) {
        console.warn(`Google Maps Geocoding failed for address: ${address}, Status: ${response.status}`);
        return res.status(response.status).json({ message: "Geocoding service unavailable" });
      }

      const data = await response.json();
      
      if (data.status === 'OK' && data.results && data.results.length > 0) {
        const location = data.results[0].geometry.location;
        const result = {
          lat: location.lat,
          lng: location.lng,
          formatted_address: data.results[0].formatted_address
        };
        
        res.json(result);
      } else {
        console.warn(`No geocoding results found for: ${address}, Status: ${data.status}`);
        res.status(404).json({ message: "Address not found" });
      }
    } catch (error) {
      console.error('Google Maps Geocoding error:', error);
      res.status(500).json({ message: "Geocoding service error" });
    }
  });

  app.get("/api/property-form-context", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const context = await resolveCreationContext(req.user);
      res.set("Cache-Control", "private, no-store");
      res.json(context);
    } catch (error) {
      return sendInventoryError(res, error, "Error resolving property form context:");
    }
  });

  app.post("/api/properties/buildings", requireAuth, requireAgentUser, requireCsrfForStateChange, async (req, res) => {
    try {
      const context = await resolveCreationContext(req.user);
      rejectOwnershipOverride(req.body?.building ?? {}, {
        agentId: req.user!.id,
        agencyId: context.agencyId,
        clientId: null,
        parentPropertyUuid: null,
      });
      const result = await saveBuildingWithUnits({
        building: req.body?.building ?? {},
        units: Array.isArray(req.body?.units) ? req.body.units : [],
        agentId: req.user!.id,
        agencyId: context.agencyId,
        actorIsSuperAdmin: req.user!.agentType === "super_admin",
      });
      res.status(201).json(result);
    } catch (error) {
      return sendInventoryError(res, error, "Error creating building:");
    }
  });

  app.patch("/api/properties/:uuid/building", requireAuth, requireAgentUser, requireCsrfForStateChange, async (req, res) => {
    try {
      const access = await userCanManageProperty(req.user, req.params.uuid);
      if (!access.property) return res.status(404).json({ message: "Edificio no encontrado" });
      if (!access.allowed) return res.status(403).json({ message: "No tienes permisos para modificar este edificio" });
      rejectOwnershipOverride(req.body?.building ?? {}, {
        agentId: access.property.agentId,
        agencyId: access.property.agencyId,
        clientId: access.property.clientId,
        parentPropertyUuid: access.property.parentPropertyUuid,
      });
      const result = await saveBuildingWithUnits({
        buildingUuid: access.property.uuid,
        building: req.body?.building ?? {},
        units: Array.isArray(req.body?.units) ? req.body.units : [],
        agentId: req.user!.id,
        agencyId: req.user!.agentType === "super_admin" ? access.property.agencyId : (await resolveCreationContext(req.user)).agencyId,
        actorIsSuperAdmin: req.user!.agentType === "super_admin",
      });
      res.json(result);
    } catch (error) {
      return sendInventoryError(res, error, "Error updating building:");
    }
  });

  // Properties
  app.delete(
    "/api/properties/:id",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const { id } = req.params;
      const access = await userCanManageProperty(req.user, id);
      if (!access.property) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }
      if (!access.allowed) {
        return res.status(403).json({ message: "No tienes permisos para eliminar esta propiedad" });
      }

      await storage.deleteProperty(id);
      res.status(200).json({ message: "Propiedad eliminada exitosamente" });
    } catch (error) {
      console.error('Error deleting property:', error);
      res.status(500).json({ message: "Error al eliminar la propiedad" });
    }
  });

  app.patch(
    "/api/properties/:id/toggle-status",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const { id } = req.params;
      const { isActive } = req.body;

      const access = await userCanManageProperty(req.user, id);
      if (!access.property) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }
      if (!access.allowed) {
        return res.status(403).json({ message: "No tienes permisos para modificar esta propiedad" });
      }

      if (typeof isActive !== "boolean") {
        return res.status(400).json({ message: "Invalid visibility" });
      }
      if (isActive) {
        prepareInventoryWrite({ isDraft: false, isActive: true }, access.property as any);
        const updatedProperty = await storage.updateProperty(id, propertyForSubmission({ isActive, isDraft: false }, access.property) as any);
        const result = await submitPropertyForScreening(updatedProperty);
        return res.status(200).json(result);
      }
      if (isListingReady(access.property)) {
        const updatedProperty = await storage.updateProperty(id, propertyForSubmission({ isActive, isDraft: false }, access.property) as any);
        const result = await submitPropertyForScreening(updatedProperty);
        return res.status(200).json(result);
      }
      const updatedProperty = await storage.updateProperty(id, {
        ...moderationFieldsForIntent("private", false),
      } as any);
      res.status(200).json(updatedProperty);
    } catch (error) {
      if (error instanceof PropertyAccessError) {
        return res.status(error.status).json({ message: error.message });
      }
      console.error('Error toggling property status:', error);
      res.status(500).json({ message: "Error al cambiar el estado de la propiedad" });
    }
  });

  app.post(
    "/api/properties",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const context = await resolveCreationContext(req.user);
      rejectOwnershipOverride(req.body ?? {}, {
        agentId: req.user!.id,
        agencyId: context.agencyId,
        clientId: null,
        parentPropertyUuid: null,
      });
      const prepared = prepareInventoryWrite(req.body ?? {});
      const property = insertPropertySchema.parse(prepared.normalized);

      property.agentId = req.user!.id;
      property.agencyId = context.agencyId;
      property.clientId = null;

      if (property.neighborhood) {
        const resolved = resolvePropertyLocation({
          neighborhood: property.neighborhood,
          city: property.city,
          district: property.district,
          locality: property.locality,
        });
        property.city = resolved.city;
        property.district = resolved.district;
      }

      const saved = await storage.createProperty({
        ...property,
        ...moderationFieldsForIntent(prepared.intent, prepared.intent === "publish"),
      } as any);
      const result = prepared.intent === "publish" ? await submitPropertyForScreening(saved) : saved;
      res.status(201).json(result);
    } catch (error) {
      return sendInventoryError(res, error, "Error creating property:");
    }
  });

  app.patch(
    "/api/properties/:id",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const access = await userCanManageProperty(req.user, req.params.id);
      if (!access.property) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }
      if (!access.allowed) {
        return res.status(403).json({ message: "No tienes permisos para modificar esta propiedad" });
      }

      rejectOwnershipOverride(req.body ?? {}, {
        agentId: access.property.agentId,
        agencyId: access.property.agencyId,
        clientId: access.property.clientId,
        parentPropertyUuid: access.property.parentPropertyUuid,
      });
      const prepared = prepareInventoryWrite(req.body ?? {}, access.property as any);
      const property = insertPropertySchema.parse(prepared.normalized);

      property.agentId = access.property.agentId;
      property.agencyId = access.property.agencyId;
      property.clientId = access.property.clientId;
      property.parentPropertyUuid = access.property.parentPropertyUuid;

      if (property.neighborhood) {
        const resolved = resolvePropertyLocation({
          neighborhood: property.neighborhood,
          city: property.city,
          district: property.district,
          locality: property.locality,
        });
        property.city = resolved.city;
        property.district = resolved.district;
      }

      const saved = await storage.updateProperty(req.params.id, {
        ...property,
        ...moderationFieldsForIntent(prepared.intent, prepared.intent === "publish"),
      } as any);
      const result = prepared.intent === "publish" ? await submitPropertyForScreening(saved) : saved;
      res.json(result);
    } catch (error) {
      return sendInventoryError(res, error, "Error updating property:");
    }
  });

  app.get(
    "/api/client/property",
    requireAuth,
    requireRole("client"),
    async (req, res) => {
      try {
        const property = await storage.getPropertyByClientId(req.user!.id);
        res.json(property ?? null);
      } catch (error) {
        console.error("Error fetching client property:", error);
        res.status(500).json({ message: "Error al obtener el inmueble" });
      }
    },
  );

  app.post(
    "/api/client/property",
    requireAuth,
    requireRole("client"),
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const existing = await storage.getPropertyByClientId(req.user!.id);
        if (existing) {
          return res.status(403).json({
            message: "Solo puedes publicar un inmueble.",
            limitReached: true,
          });
        }

        rejectOwnershipOverride(req.body ?? {}, {
          agentId: null,
          agencyId: null,
          clientId: req.user!.id,
          parentPropertyUuid: null,
        });
        const prepared = prepareInventoryWrite(req.body ?? {});
        const payload = clientListingPayload(prepared.normalized);
        const saved = await storage.createProperty({
          ...payload,
          agentId: null,
          agencyId: null,
          clientId: req.user!.id,
          ...moderationFieldsForIntent(prepared.intent, prepared.intent === "publish"),
        } as any);
        const result = prepared.intent === "publish" ? await submitPropertyForScreening(saved) : saved;
        res.status(201).json(result);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return res.status(403).json({
            message: "Solo puedes publicar un inmueble.",
            limitReached: true,
          });
        }
        console.error("Error creating client property:", error);
        res.status(400).json({ message: "Invalid property data" });
      }
    },
  );

  app.patch(
    "/api/client/property",
    requireAuth,
    requireRole("client"),
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const existing = await storage.getPropertyByClientId(req.user!.id);
        if (!existing) {
          return res.status(404).json({ message: "Propiedad no encontrada" });
        }

        rejectOwnershipOverride(req.body ?? {}, {
          agentId: null,
          agencyId: null,
          clientId: req.user!.id,
          parentPropertyUuid: existing.parentPropertyUuid,
        });
        const prepared = prepareInventoryWrite(req.body ?? {}, existing as any);
        const payload = clientListingPayload(prepared.normalized);
        const saved = await storage.updateProperty(existing.uuid, {
          ...payload,
          agentId: null,
          agencyId: null,
          clientId: req.user!.id,
          parentPropertyUuid: existing.parentPropertyUuid,
          ...moderationFieldsForIntent(prepared.intent, prepared.intent === "publish"),
        } as any);
        const result = prepared.intent === "publish" ? await submitPropertyForScreening(saved) : saved;
        res.json(result);
      } catch (error) {
        console.error("Error updating client property:", error);
        res.status(400).json({ message: "Invalid property data" });
      }
    },
  );

  app.get("/api/properties", (req, res, next) => {
    if (req.query.includeInactive === "true" || req.query.forLinking === "true") return requireAuth(req, res, next);
    next();
  }, async (req, res) => {
    try {
      // Validate exclusion filters explicitly. Other params are validated
      // implicitly by the storage layer's parsers (parseInt etc.).
      const booleanFlag = z
        .union([z.literal('true'), z.literal('false'), z.literal('1'), z.literal('0')])
        .optional()
        .transform((v) => v === 'true' || v === '1');
      const exclusionFiltersSchema = z.object({
        excludeSinglePhoto: booleanFlag,
        requireExactAddress: booleanFlag,
        requireCedulaHabitabilidad: booleanFlag,
        excludeOcupados: booleanFlag,
        excludeAlquilados: booleanFlag,
      });
      const exclusionFiltersResult = exclusionFiltersSchema.safeParse({
        excludeSinglePhoto: req.query.excludeSinglePhoto,
        requireExactAddress: req.query.requireExactAddress,
        requireCedulaHabitabilidad: req.query.requireCedulaHabitabilidad,
        excludeOcupados: req.query.excludeOcupados,
        excludeAlquilados: req.query.excludeAlquilados,
      });
      if (!exclusionFiltersResult.success) {
        return res.status(400).json({
          message: "Invalid exclusion filter values",
          errors: exclusionFiltersResult.error.flatten(),
        });
      }
      const exclusionFilters = exclusionFiltersResult.data;

      const agentId = req.query.agentId ? parseInt(req.query.agentId as string) : undefined;
      const agencyId = req.query.agencyId ? parseInt(req.query.agencyId as string) : undefined;
      const mostViewed = req.query.mostViewed === 'true';
      const includeInactive = req.query.includeInactive === 'true';
      const operationType = req.query.operationType as string | undefined;

      const sessionUser = req.user;
      if (includeInactive && (!sessionUser || sessionUser.isClient || !agentId ||
        (sessionUser.id !== agentId && sessionUser.agentType !== "super_admin" &&
         !(sessionUser.agencyId && (await storage.getAgentRole(agentId))?.agencyId === sessionUser.agencyId)))) {
        return res.status(403).json({ message: "Not authorized to view private properties" });
      }

      debugLog(`GET /api/properties - Params: mostViewed=${mostViewed}, operationType=${operationType}, agentId=${agentId}, agencyId=${agencyId}, includeInactive=${includeInactive}`);

      let properties;
      if (includeInactive) {
        res.set("Cache-Control", "private, no-store");
        const limit = req.query.limit ? parseInt(req.query.limit as string) : 20;
        const offset = req.query.offset ? parseInt(req.query.offset as string) : 0;
        const inventory = await storage.getAllPropertiesByAgent(agentId!, limit, offset);
        return res.json(inventory.filter(property => canManageLoadedProperty(sessionUser, property)));
      } else if (mostViewed) {
        // Add aggressive caching for most viewed properties to improve loading performance
        const cacheKey = `most-viewed-${operationType || 'all'}`;
        const etag = `"${cacheKey}-${Math.floor(Date.now() / 300000)}"`;
        
        res.set({ 'Cache-Control': 'no-store' });

        const limit = req.query.limit ? parseInt(req.query.limit as string) : 6;
        properties = await storage.getMostViewedProperties(limit, operationType);
        debugLog(`Returning ${properties.length} most viewed properties with operationType=${operationType}`);
      } else if (agentId) {
        properties = await storage.getPropertiesByAgent(agentId);
      } else if (agencyId) {
        properties = await storage.getPropertiesByAgency(agencyId);
      } else {
        // Apply neighborhood hierarchy expansion to property search
        let updatedQuery = { ...req.query };
        const hasNeighborhoods = updatedQuery.neighborhoods !== undefined && 
                                 typeof updatedQuery.neighborhoods === 'string' && 
                                 updatedQuery.neighborhoods.trim() !== '';

        // If there are neighborhoods selected, expand the search according to hierarchy
        if (hasNeighborhoods && typeof updatedQuery.neighborhoods === 'string') {
          const neighborhood = updatedQuery.neighborhoods;

          // If it's a city-wide search, remove neighborhood filter
          if (isCityWideSearch(neighborhood)) {
            debugLog('City-wide search for Barcelona - showing all properties');
            delete updatedQuery.neighborhoods; // Don't filter by specific neighborhoods
          } 
          // If it's a district or specific neighborhood, expand the search
          else {
            // Expand the neighborhood or district to a list of neighborhoods
            const expandedNeighborhoods = expandNeighborhoodSearch(neighborhood);
            debugLog(`Expanded search for ${neighborhood} includes: ${expandedNeighborhoods.join(', ')}`);

            if (expandedNeighborhoods.length > 0) {
              // Replace the original filter with the expanded list
              updatedQuery.neighborhoods = expandedNeighborhoods.join(',');
            }
          }
        }

        // Override raw exclusion params with the parsed/validated booleans
        const sanitizedQuery = { ...updatedQuery, ...exclusionFilters };
        properties = await storage.searchProperties(sanitizedQuery);
      }
      if (req.query.forLinking === "true" && (agentId || agencyId) && !mostViewed) {
        if (req.user!.isClient) return res.sendStatus(403);
        res.set("Cache-Control", "private, no-store");
        return res.json(properties.map(property => ({
          ...publicPropertyDto(property),
          ...(canManageLoadedProperty(req.user, property) ? { reference: property.reference } : {}),
        })));
      }
      res.json(properties.map(publicPropertyDto));
    } catch (error) {
      console.error('Error fetching properties:', error);
      res.status(500).json({ message: "Failed to fetch properties" });
    }
  });

  app.get("/api/properties/:identifier", optionalPropertyAuth, async (req, res) => {
    try {
      const identifier = req.params.identifier;
      
      let property;
      // Check if identifier is a UUID (format: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (uuidRegex.test(identifier)) {
        property = await storage.getPropertyByUuid(identifier);
      } else {
        property = await storage.getPropertyBySlug(identifier);
      }

      if (!property) {
        return res.status(404).json({ message: "Property not found" });
      }

      const user = req.user;
      const agentAccess = canManageLoadedProperty(user, property);
      const clientOwner = user?.isClient && property.clientId === user.id;
      if (agentAccess || clientOwner) {
        res.set("Cache-Control", "private, no-store");
        const managerExtras = agentAccess ? await managerPropertyExtras(property) : {};
        return res.json({ ...property, ...managerExtras });
      }
      if (!isPublicProperty(property)) return res.status(404).json({ message: "Property not found" });

      // Increment view count and return the already-loaded property with the new count
      // (avoids a second full-row SELECT on this hot path)
      const viewCount = await storage.incrementPropertyViewCount(property.uuid);
      res.json(publicPropertyDto({ ...property, viewCount }));
    } catch (error) {
      console.error('Error fetching property:', error);
      res.status(500).json({ message: "Failed to fetch property" });
    }
  });

  // Clients (CRM — public self-registration remains at POST /api/clients/register)
  app.post(
    "/api/clients",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      console.log('Attempting to create client with data:', req.body);
      const parsedClient = insertClientSchema.parse({
        ...req.body,
        source: req.body.source || 'manual',
        agentId: req.user!.id, // Bind to authenticated agent
      });
      const client = {
        ...parsedClient,
        clientType: req.body.clientType ?? null,
        tags: req.body.tags ?? null,
        propertyPreferences: req.body.propertyPreferences ?? null,
      };
      const result = await storage.createClient(client);
      console.log('Client created successfully:', result);
      res.status(201).json(safeClient(result));
    } catch (error) {
      console.error('Error creating client:', error);
      res.status(400).json({ message: "Invalid client data" });
    }
  });

  app.patch(
    "/api/clients/:id",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const clientId = parseInt(req.params.id);
      console.log('Attempting to update client:', clientId, req.body);

      const access = await userCanManageClient(req.user, clientId);
      if (!access.client) {
        return res.status(404).json({ message: "Cliente no encontrado" });
      }
      if (!access.allowed) {
        return res.status(403).json({ message: "No tienes permisos para modificar este cliente" });
      }

      const parsedClient = insertClientSchema.parse(req.body);
      const client = {
        ...parsedClient,
        // Keep original ownership unless super_admin reassigns explicitly later
        agentId: access.client.agentId,
        clientType: req.body.clientType ?? null,
        tags: req.body.tags ?? null,
        propertyPreferences: req.body.propertyPreferences ?? null,
      };
      const result = await storage.updateClient(clientId, client);
      console.log('Client updated successfully:', result);
      res.json(safeClient(result));
    } catch (error) {
      console.error('Error updating client:', error);
      res.status(400).json({ message: "Invalid client data" });
    }
  });

  app.delete(
    "/api/clients/:id",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const clientId = parseInt(req.params.id);
      console.log('Attempting to delete client:', clientId);

      const access = await userCanManageClient(req.user, clientId);
      if (!access.client) {
        return res.status(404).json({ message: "Cliente no encontrado" });
      }
      if (!access.allowed) {
        return res.status(403).json({ message: "No tienes permisos para eliminar este cliente" });
      }

      await storage.deleteClient(clientId);
      console.log('Client deleted successfully:', clientId);
      res.json({ message: "Cliente eliminado correctamente" });
    } catch (error) {
      console.error('Error deleting client:', error);
      res.status(500).json({ message: "Error al eliminar el cliente" });
    }
  });

  // Send properties to multiple clients via email
  app.post("/api/clients/send-properties", requireAuth, async (req, res) => {
    try {
      const { clientIds, propertyUuids, message } = req.body;
      const userId = (req.user as any).id;
      
      // Validate input
      if (!Array.isArray(clientIds) || clientIds.length === 0) {
        return res.status(400).json({ message: "Se requiere al menos un cliente" });
      }
      if (!Array.isArray(propertyUuids) || propertyUuids.length === 0) {
        return res.status(400).json({ message: "Se requiere al menos una propiedad" });
      }
      
      // Get agent info
      const agent = await storage.getUser(userId);
      if (!agent) {
        return res.status(404).json({ message: "Agente no encontrado" });
      }
      
      // Get agency info if agent belongs to one
      let agencyName: string | null = null;
      const agentRole = await storage.getAgentRole(userId);
      if (agentRole.agencyId) {
        const agency = await storage.getAgencyById(agentRole.agencyId);
        agencyName = agency?.agencyName || null;
      }
      
      // Get clients (verify the agent may access them)
      const allClients = await getAccessibleClients(req.user!);
      const validClients = allClients.filter(c => clientIds.includes(c.id));
      
      if (validClients.length === 0) {
        return res.status(400).json({ message: "No se encontraron clientes válidos" });
      }
      
      // Get properties
      const propertiesPromises = propertyUuids.map(uuid => storage.getPropertyByUuid(uuid));
      const propertiesResults = await Promise.all(propertiesPromises);
      const validProperties = propertiesResults.filter((p): p is NonNullable<typeof p> =>
        p != null && isPublicProperty(p));
      
      if (validProperties.length === 0) {
        return res.status(400).json({ message: "No se encontraron propiedades válidas" });
      }
      
      // Send emails
      const { sendPropertiesToClients } = await import('./emailService');
      const result = await sendPropertiesToClients(
        validClients.map(c => ({
          id: c.id,
          email: c.email,
          name: c.name,
          surname: c.surname,
        })),
        validProperties.map(p => ({
          uuid: p.uuid,
          title: p.title,
          address: publicPropertyDto(p).address ?? p.neighborhood,
          price: p.price,
          type: p.type,
          slug: p.slug,
        })),
        message || '',
        {
          name: agent.name || 'Agente',
          surname: agent.surname || undefined,
          email: agent.email,
          phone: agent.phone || undefined,
          agencyName,
        }
      );
      
      if (result.success) {
        await Promise.all(
          validClients.flatMap((client) =>
            validProperties.map((property) =>
              storage.upsertClientPropertyStatus(client.id, property.uuid, "sent", { preserveFinal: true }),
            ),
          ),
        );
        res.json({
          success: true,
          sentCount: result.sentCount,
          message: `Se enviaron ${result.sentCount} correo${result.sentCount > 1 ? 's' : ''} correctamente`,
        });
      } else {
        res.status(500).json({
          success: false,
          sentCount: result.sentCount,
          errors: result.errors,
          message: "Error al enviar algunos correos",
        });
      }
    } catch (error) {
      console.error('Error sending properties to clients:', error);
      res.status(500).json({ message: "Error al enviar correos" });
    }
  });

  app.get("/api/clients/:clientId/property-statuses", requireAuth, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId, 10);
      const client = await findAccessibleClient(req.user!, clientId);
      if (!client) {
        return res.status(404).json({ message: "Cliente no encontrado" });
      }

      const visitRequests = await storage.getPropertyVisitRequestsByClient(clientId);
      const scheduledVisits = visitRequests.filter((visit) =>
        ["pending", "confirmed"].includes(visit.status),
      );
      await Promise.all(
        scheduledVisits.map((visit) =>
          storage.upsertClientPropertyStatus(clientId, visit.propertyUuid, "visit_scheduled", {
            preserveFinal: true,
          }),
        ),
      );

      const statuses = await storage.getClientPropertyStatuses(clientId);
      res.json(statuses);
    } catch (error) {
      console.error("Error getting client property statuses:", error);
      res.status(500).json({ message: "No se pudieron cargar los estados de las propiedades" });
    }
  });

  app.patch("/api/clients/:clientId/property-statuses/:propertyUuid", requireAuth, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId, 10);
      const client = await findAccessibleClient(req.user!, clientId);
      if (!client) {
        return res.status(404).json({ message: "Cliente no encontrado" });
      }

      const status = z.enum([
        "recommended",
        "sent",
        "visit_scheduled",
        "interested",
        "rejected",
        "purchased_rented",
      ]).parse(req.body.status);
      const property = await storage.getPropertyByUuid(req.params.propertyUuid);
      if (!property) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }

      const updated = await storage.upsertClientPropertyStatus(
        clientId,
        req.params.propertyUuid,
        status,
      );
      res.json(updated);
    } catch (error) {
      console.error("Error updating client property status:", error);
      res.status(400).json({ message: "Estado de propiedad no válido" });
    }
  });

  app.get("/api/clients/:clientId/linked-properties", requireAuth, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId, 10);
      const client = await findAccessibleClient(req.user!, clientId);
      if (!client) {
        return res.status(404).json({ message: "Cliente no encontrado" });
      }

      const linkedProperties = await storage.getLinkedPropertiesForClient(clientId);
      res.set("Cache-Control", "private, no-store");
      res.json(linkedProperties.flatMap<typeof linkedProperties[number] | ReturnType<typeof publicPropertyDto>>(property => {
        if (canManageLoadedProperty(req.user, property)) return [property];
        return isPublicProperty(property) ? [publicPropertyDto(property)] : [];
      }));
    } catch (error) {
      console.error("Error getting linked properties:", error);
      res.status(500).json({ message: "No se pudieron cargar las propiedades vinculadas" });
    }
  });

  app.patch("/api/clients/:clientId/linked-properties/:propertyUuid", requireAuth, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId, 10);
      const client = await findAccessibleClient(req.user!, clientId);
      if (!client) {
        return res.status(404).json({ message: "Cliente no encontrado" });
      }

      const property = await storage.getPropertyByUuid(req.params.propertyUuid);
      const canManage = property && canManageLoadedProperty(req.user, property);
      if (!property || (!canManage && !isPublicProperty(property))) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }

      await storage.setClientPropertyLinkedForTransaction(clientId, req.params.propertyUuid, true);
      res.json(canManage ? property : publicPropertyDto(property));
    } catch (error) {
      console.error("Error linking property to client:", error);
      res.status(400).json({ message: "No se pudo vincular la propiedad" });
    }
  });

  app.delete("/api/clients/:clientId/linked-properties/:propertyUuid", requireAuth, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId, 10);
      const client = await findAccessibleClient(req.user!, clientId);
      if (!client) {
        return res.status(404).json({ message: "Cliente no encontrado" });
      }

      const property = await storage.getPropertyByUuid(req.params.propertyUuid);
      if (!property) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }

      await storage.setClientPropertyLinkedForTransaction(clientId, req.params.propertyUuid, false);
      res.json({ success: true });
    } catch (error) {
      console.error("Error unlinking property from client:", error);
      res.status(400).json({ message: "No se pudo desvincular la propiedad" });
    }
  });

  app.get("/api/properties/:propertyUuid/client-statuses", requireAuth, async (req, res) => {
    try {
      const propertyUuid = req.params.propertyUuid;
      const agentId = (req.user as any).id;
      const property = await storage.getPropertyByUuid(propertyUuid);
      if (!property) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }

      const agentClients = await getAccessibleClients(req.user!);
      const clientIds = agentClients.map((client) => client.id);
      if (clientIds.length === 0) {
        return res.json([]);
      }

      const visitRequests = await storage.getPropertyVisitRequestsByProperty(propertyUuid);
      const scheduledVisits = visitRequests.filter(
        (visit) =>
          ["pending", "confirmed"].includes(visit.status) &&
          visit.clientId != null &&
          clientIds.includes(visit.clientId),
      );
      await Promise.all(
        scheduledVisits.map((visit) =>
          storage.upsertClientPropertyStatus(visit.clientId!, propertyUuid, "visit_scheduled", {
            preserveFinal: true,
          }),
        ),
      );

      const statuses = await storage.getClientPropertyStatusesForProperty(propertyUuid, clientIds);
      res.json(statuses);
    } catch (error) {
      console.error("Error getting property client statuses:", error);
      res.status(500).json({ message: "No se pudieron cargar los estados de los clientes" });
    }
  });

  app.get("/api/clients", requireAuth, async (req, res) => {
    try {
      const user = req.user!;
      if (user.isClient) {
        return res.status(403).json({ message: "No tienes permisos para acceder a este recurso" });
      }
      const agentId = req.query.agentId ? parseInt(req.query.agentId as string) : null;
      const agencyId = req.query.agencyId ? parseInt(req.query.agencyId as string) : null;
      const wantsAgency = req.query.scope === "agency" || agencyId != null;

      if (user.agentType === "super_admin") {
        if (agencyId) return res.json((await storage.getClientsByAgency(agencyId)).map(safeClient));
        if (agentId) return res.json((await storage.getClientsByAgent(agentId)).map(safeClient));
        return res.status(400).json({ message: "agentId or agencyId is required" });
      }

      const scope = await getClientScope(user);
      const agencyAllowed = scope.agencyWide && scope.agencyId != null && (agencyId == null || agencyId === scope.agencyId);

      if (wantsAgency) {
        const clients = agencyAllowed
          ? await storage.getClientsByAgency(scope.agencyId!)
          : await storage.getClientsByAgent(user.id);
        return res.json(clients.map(safeClient));
      }
      if (agentId) {
        if (agentId === user.id) {
          return res.json((await storage.getClientsByAgent(agentId)).map(safeClient));
        }
        if (agencyAllowed) {
          const ownerRole = await storage.getAgentRole(agentId).catch(() => null);
          if (ownerRole?.agencyId === scope.agencyId) {
            return res.json((await storage.getClientsByAgent(agentId)).map(safeClient));
          }
        }
        return res.status(403).json({ message: "No tienes permisos para ver estos clientes" });
      }
      return res.status(400).json({ message: "agentId or agencyId is required" });
    } catch (error) {
      console.error('Error fetching clients:', error);
      res.status(500).json({ message: "Failed to fetch clients" });
    }
  });

  // Get clients by agent ID (for event form)
  app.get("/api/agents/:identifier/clients", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agentId;
      if (isNaN(id)) {
        const agent = await storage.getAgentBySlug(identifier);
        if (!agent) {
          return res.status(404).json({ message: "Agent not found" });
        }
        agentId = agent.id;
      } else {
        agentId = id;
      }

      const clientsList = await storage.getClientsByAgent(agentId);
      
      const allReviews = await storage.getAgentReviews(agentId);
      const reviewEmails = new Set(allReviews.map((r: any) => r.reviewerEmail?.toLowerCase()).filter(Boolean));
      
      const clientsWithStatus = clientsList.map((client: any) => {
        const hasReview = reviewEmails.has(client.email?.toLowerCase());
        let reviewStatus = null;
        
        if (client.reviewRequestSentAt) {
          if (hasReview) {
            reviewStatus = 'realizada';
          } else {
            const daysSinceSent = Math.floor((Date.now() - new Date(client.reviewRequestSentAt).getTime()) / (1000 * 60 * 60 * 24));
            reviewStatus = daysSinceSent >= 30 ? 'abandonada' : 'enviada';
          }
        }
        
        return { ...safeClient(client), reviewStatus };
      });
      
      res.json(clientsWithStatus);
    } catch (error) {
      console.error('Error fetching clients for agent:', error);
      res.status(500).json({ message: "Failed to fetch clients" });
    }
  });

  // Client favorite agents endpoints
  app.post("/api/clients/favorites/agents/:agentUuid", requireAuth, requireRole("client"), async (req, res) => {
    try {
      const agentUuid = req.params.agentUuid;
      const { favorite, clientId } = req.body ?? {};
      if (clientId !== undefined && clientId !== req.user!.id) return res.sendStatus(403);
      if (favorite !== undefined && typeof favorite !== "boolean") return res.sendStatus(400);

      // Look up agent by UUID to get numeric ID
      const agent = await storage.getAgentByUuid(agentUuid);
      if (!agent) {
        return res.status(404).json({ message: "Agent not found" });
      }

      const isFavorite = await storage.toggleFavoriteAgent(req.user!.id, agent.id, favorite);

      res.status(200).json({ 
        message: isFavorite ? "Agente agregado a favoritos" : "Agente eliminado de favoritos",
        isFavorite: isFavorite,
        agentId: agent.id
      });
    } catch (error) {
      console.error('Error updating favorite agent:', error);
      res.status(500).json({ message: "Error al actualizar favoritos" });
    }
  });

  app.get("/api/clients/:clientId/favorites/agents", requireAuth, requireRole("client"), async (req, res) => {
    try {
      const clientId = routeRecordId.safeParse(req.params.clientId);
      if (!clientId.success) return res.status(400).json({ message: "ID de cliente inválido" });
      if (req.user!.id !== clientId.data) return res.status(403).json({ message: "No tienes permisos" });
      res.setHeader("Cache-Control", "private, no-store");
      const favoriteAgents = await storage.getFavoriteAgentsByClient(clientId.data);
      res.status(200).json(favoriteAgents);
    } catch (error) {
      console.error('Error fetching favorite agents:', error);
      res.status(500).json({ message: "Failed to fetch favorite agents" });
    }
  });

  app.get("/api/clients/:clientId/favorites/agents/:agentUuid/status", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const agentUuid = req.params.agentUuid;
      
      // Look up agent by UUID to get numeric ID
      const agent = await storage.getAgentByUuid(agentUuid);
      if (!agent) {
        return res.status(200).json({ isFavorite: false });
      }
      
      const isFavorite = await storage.isFavoriteAgent(clientId, agent.id);
      res.status(200).json({ isFavorite });
    } catch (error) {
      console.error('Error checking favorite status:', error);
      res.status(500).json({ message: "Failed to check favorite status" });
    }
  });

  // Batch agent favorites status endpoint for performance optimization
  app.get("/api/clients/:clientId/favorites/agents/status", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const agentIdsParam = req.query.agentIds as string;
      
      if (!agentIdsParam) {
        return res.status(400).json({ message: "Agent IDs are required" });
      }

      const agentIds = agentIdsParam.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id));
      const favoriteStatuses = await storage.getBatchFavoriteAgentStatus(clientId, agentIds);
      res.status(200).json(favoriteStatuses);
    } catch (error) {
      console.error('Error checking batch agent favorite status:', error);
      res.status(500).json({ message: "Failed to check batch agent favorite status" });
    }
  });

  // Client favorite agencies endpoints
  app.post("/api/clients/favorites/agencies/:agencyUuid", requireAuth, requireRole("client"), async (req, res) => {
    try {
      const agencyUuid = req.params.agencyUuid;
      const { favorite, clientId } = req.body ?? {};
      if (clientId !== undefined && clientId !== req.user!.id) return res.sendStatus(403);
      if (favorite !== undefined && typeof favorite !== "boolean") return res.sendStatus(400);

      // Look up agency by UUID to get numeric ID
      const agency = await storage.getAgencyByUuid(agencyUuid);
      if (!agency) {
        return res.status(404).json({ message: "Agency not found" });
      }

      const isFavorite = await storage.toggleFavoriteAgency(req.user!.id, agency.id, favorite);
      res.status(200).json({ 
        isFavorite, 
        message: isFavorite ? "Agency added to favorites" : "Agency removed from favorites" 
      });
    } catch (error) {
      console.error('Error toggling agency favorite:', error);
      res.status(500).json({ message: "Failed to update agency favorites" });
    }
  });

  app.get("/api/clients/:clientId/favorites/agencies", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const favoriteAgencies = await storage.getFavoriteAgenciesByClient(clientId);
      res.status(200).json(favoriteAgencies);
    } catch (error) {
      console.error('Error fetching favorite agencies:', error);
      res.status(500).json({ message: "Failed to fetch favorite agencies" });
    }
  });

  app.get("/api/clients/:clientId/favorites/agencies/:agencyUuid/status", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const agencyUuid = req.params.agencyUuid;
      
      // Look up agency by UUID to get numeric ID
      const agency = await storage.getAgencyByUuid(agencyUuid);
      if (!agency) {
        return res.status(200).json({ isFavorite: false });
      }
      
      const isFavorite = await storage.isFavoriteAgency(clientId, agency.id);
      res.status(200).json({ isFavorite });
    } catch (error) {
      console.error('Error checking favorite status:', error);
      res.status(500).json({ message: "Failed to check favorite status" });
    }
  });

  // Batch agency favorites status endpoint for performance optimization
  app.get("/api/clients/:clientId/favorites/agencies/status", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const agencyIdsParam = req.query.agencyIds as string;
      
      if (!agencyIdsParam) {
        return res.status(400).json({ message: "Agency IDs are required" });
      }

      const agencyIds = agencyIdsParam.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id));
      const favoriteStatuses = await storage.getBatchFavoriteAgencyStatus(clientId, agencyIds);
      res.status(200).json(favoriteStatuses);
    } catch (error) {
      console.error('Error checking batch agency favorite status:', error);
      res.status(500).json({ message: "Failed to check batch agency favorite status" });
    }
  });

  // Property favorites routes
  app.post("/api/clients/favorites/properties/:propertyId", requireAuth, requireRole("client"), async (req, res) => {
    try {
      const propertyId = req.params.propertyId;
      const { favorite, clientId } = req.body ?? {};
      if (clientId !== undefined && clientId !== req.user!.id) return res.sendStatus(403);
      if (favorite !== undefined && typeof favorite !== "boolean") return res.sendStatus(400);

      const isFavorite = await storage.toggleFavoriteProperty(req.user!.id, propertyId, favorite);
      res.status(200).json({ 
        isFavorite, 
        message: isFavorite ? "Property added to favorites" : "Property removed from favorites" 
      });
    } catch (error) {
      console.error('Error toggling property favorite:', error);
      res.status(500).json({ message: "Failed to update property favorites" });
    }
  });

  app.get("/api/clients/:clientId/favorites/properties", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const favoriteProperties = await storage.getFavoritePropertiesByClient(clientId);
      res.status(200).json(favoriteProperties.map(publicPropertyDto));
    } catch (error) {
      console.error('Error fetching favorite properties:', error);
      res.status(500).json({ message: "Failed to fetch favorite properties" });
    }
  });

  app.get("/api/clients/:clientId/favorites/properties/:propertyId/status", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const propertyId = req.params.propertyId;
      const isFavorite = await storage.isFavoriteProperty(clientId, propertyId);
      res.status(200).json({ isFavorite });
    } catch (error) {
      console.error('Error checking property favorite status:', error);
      res.status(500).json({ message: "Failed to check property favorite status" });
    }
  });

  // Batch favorites status endpoint for performance optimization
  app.get("/api/clients/:clientId/favorites/properties/batch", requireAuth, requireFavoriteOwner, async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const propertyIdsParam = req.query.propertyIds as string;
      
      if (!propertyIdsParam) {
        return res.status(400).json({ message: "Property IDs are required" });
      }

      const propertyIds = propertyIdsParam.split(',').map(id => id.trim()).filter(id => id.length > 0);
      const favoriteStatuses = await storage.getBatchFavoritePropertyStatus(clientId, propertyIds);
      res.status(200).json(favoriteStatuses);
    } catch (error) {
      console.error('Error checking batch property favorite status:', error);
      res.status(500).json({ message: "Failed to check batch property favorite status" });
    }
  });

  // Property Visit Requests
  app.post("/api/property-visit-requests", async (req, res) => {
    try {
      const visitRequestData = insertPropertyVisitRequestSchema.parse({
        propertyUuid: req.body.propertyUuid || req.body.propertyId,
        clientId: req.body.clientId,
        agentId: req.body.agentId,
        requestedDate: new Date(req.body.requestedDate),
        requestedTime: req.body.requestedTime,
        clientNotes: req.body.clientNotes || null,
      });

      const visitRequest = await storage.createPropertyVisitRequest(visitRequestData);
      await storage.upsertClientPropertyStatus(
        visitRequest.clientId,
        visitRequest.propertyUuid,
        "visit_scheduled",
        { preserveFinal: true },
      );
      res.status(201).json(visitRequest);
    } catch (error) {
      console.error('Error creating property visit request:', error);
      res.status(500).json({ message: "Failed to create property visit request" });
    }
  });

  app.get("/api/clients/:clientId/visit-requests", async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const visitRequests = await storage.getPropertyVisitRequestsByClient(clientId);
      res.status(200).json(visitRequests);
    } catch (error) {
      console.error('Error getting client visit requests:', error);
      res.status(500).json({ message: "Failed to get visit requests" });
    }
  });

  app.get("/api/agents/:identifier/visit-requests", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agentId;
      if (isNaN(id)) {
        // It's a slug, lookup the agent first to get the ID
        const agent = await storage.getAgentBySlug(identifier);
        if (!agent) {
          return res.status(404).json({ message: "Agent not found" });
        }
        agentId = agent.id;
      } else {
        agentId = id;
      }

      const visitRequests = await storage.getPropertyVisitRequestsByAgent(agentId);
      res.status(200).json(visitRequests);
    } catch (error) {
      console.error('Error getting agent visit requests:', error);
      res.status(500).json({ message: "Failed to get visit requests" });
    }
  });

  app.patch("/api/property-visit-requests/:id/status", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { status, agentNotes } = req.body;

      const updatedRequest = await storage.updatePropertyVisitRequestStatus(id, status, agentNotes);
      res.status(200).json(updatedRequest);
    } catch (error) {
      console.error('Error updating visit request status:', error);
      res.status(500).json({ message: "Failed to update visit request status" });
    }
  });

  // Fraud reporting endpoints
  app.post("/api/properties/:propertyId/report-fraud", async (req, res) => {
    try {
      const propertyId = req.params.propertyId;

      // Get client IP and user agent for spam prevention
      const reporterIp = req.ip || req.connection.remoteAddress || '';
      const reporterAgent = req.get('User-Agent') || '';

      // Check if this IP has already reported this property recently (within 24 hours)
      const recentReport = await storage.checkRecentFraudReport(propertyId, reporterIp);
      if (recentReport) {
        return res.status(429).json({ message: "Ya has reportado esta propiedad recientemente" });
      }

      // Create fraud report and increment property fraud count
      const fraudReport = await storage.createFraudReport({
        propertyUuid: propertyId,
        reporterIp,
        reporterAgent
      });

      const updatedProperty = await storage.incrementPropertyFraudCount(propertyId);
      
      res.status(201).json({ 
        message: "Reporte de fraude enviado exitosamente",
        fraudCount: updatedProperty ? pendingFraudReports(updatedProperty.fraudCount, updatedProperty.fraudReviewedCount) : 0
      });
    } catch (error) {
      console.error('Error reporting property fraud:', error);
      res.status(500).json({ message: "Error al reportar la propiedad" });
    }
  });

  app.get("/api/properties/:propertyId/fraud-count", async (req, res) => {
    try {
      const propertyId = req.params.propertyId;

      const property = await storage.getPropertyById(propertyId);
      if (!property) {
        return res.status(404).json({ message: "Property not found" });
      }

      res.status(200).json({ fraudCount: pendingFraudReports(property.fraudCount, property.fraudReviewedCount) });
    } catch (error) {
      console.error('Error getting property fraud count:', error);
      res.status(500).json({ message: "Error al obtener el contador de reportes" });
    }
  });

  // Agent Calendar Events
  app.post("/api/agent-events", async (req, res) => {
    try {
      const scheduleError = taskScheduleError({
        eventType: req.body.eventType,
        eventDate: req.body.eventDate,
        eventTime: req.body.eventTime,
      });
      if (scheduleError) {
        return res.status(400).json({ message: scheduleError });
      }

      const eventData = {
        agentId: req.body.agentId,
        clientId: req.body.clientId || null,
        propertyUuid: req.body.propertyUuid || null,
        eventType: req.body.eventType,
        eventDate: req.body.eventDate,
        eventTime: req.body.eventTime,
        comments: req.body.comments || null,
        status: "scheduled" as const,
      };

      const event = await storage.createAgentEvent(eventData);
      res.status(201).json(event);
    } catch (error) {
      console.error('Error creating agent event:', error);
      res.status(500).json({ message: "Failed to create agent event" });
    }
  });

  app.get("/api/agents/:identifier/events", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agentId;
      if (isNaN(id)) {
        // It's a slug, lookup the agent first to get the ID
        const agent = await storage.getAgentBySlug(identifier);
        if (!agent) {
          return res.status(404).json({ message: "Agent not found" });
        }
        agentId = agent.id;
      } else {
        agentId = id;
      }

      const { startDate, endDate, clientId } = req.query;
      const eventTypes = eventTypesFromQueryValue(req.query.eventTypes) ?? undefined;

      const events = await storage.getAgentEvents(
        agentId, 
        startDate as string, 
        endDate as string,
        eventTypes,
      );
      
      // Filter by clientId if provided
      let filteredEvents = events;
      if (clientId) {
        const clientIdNum = parseInt(clientId as string);
        filteredEvents = events.filter(event => event.clientId === clientIdNum);
      }
      
      res.status(200).json(filteredEvents);
    } catch (error) {
      console.error('Error getting agent events:', error);
      res.status(500).json({ message: "Failed to get agent events" });
    }
  });

  app.get("/api/agents/:agentId/events/all", async (req, res) => {
    try {
      const agentId = parseInt(req.params.agentId);
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const eventTypes = eventTypesFromQueryValue(req.query.eventTypes) ?? undefined;

      const result = await storage.getAllAgentEventsPaginated(agentId, page, limit, eventTypes);
      
      res.status(200).json(result);
    } catch (error) {
      console.error('Error getting all agent events:', error);
      res.status(500).json({ message: "Failed to get all agent events" });
    }
  });

  app.patch("/api/agent-events/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const existing = await storage.getAgentEvent(id);
      if (!existing) {
        return res.status(404).json({ message: "Agent event not found" });
      }

      const eventData = { ...req.body };
      const scheduleError = taskScheduleError({
        eventType: Object.prototype.hasOwnProperty.call(eventData, "eventType") ? eventData.eventType : undefined,
        eventDate: Object.prototype.hasOwnProperty.call(eventData, "eventDate") ? eventData.eventDate : undefined,
        eventTime: Object.prototype.hasOwnProperty.call(eventData, "eventTime") ? eventData.eventTime : undefined,
        existing,
      });
      if (scheduleError) {
        return res.status(400).json({ message: scheduleError });
      }

      if (eventData.status !== undefined) {
        const statusResult = z.enum(["scheduled", "completed", "cancelled"]).safeParse(eventData.status);
        if (!statusResult.success) {
          return res.status(400).json({
            message: "Event status must be scheduled, completed, or cancelled",
          });
        }
        eventData.status = statusResult.data;
      }

      const updatedEvent = await storage.updateAgentEvent(id, eventData);
      res.status(200).json(updatedEvent);
    } catch (error) {
      console.error('Error updating agent event:', error);
      res.status(500).json({ message: "Failed to update agent event" });
    }
  });

  const taskListQuery = (query: Request["query"]): TaskListQuery => {
    const quick = ["all", "today", "upcoming", "overdue", "completed"].includes(String(query.quick))
      ? String(query.quick) as TaskQuickFilter
      : "all";
    const status = ["todo", "in_progress", "completed"].includes(String(query.status))
      ? String(query.status) as TaskStatus
      : undefined;
    const priority = query.priority === "none" || ["low", "medium", "high"].includes(String(query.priority))
      ? String(query.priority) as TaskPriority | "none"
      : undefined;
    const sort = ["workload", "deadline", "priority", "status"].includes(String(query.sort))
      ? String(query.sort) as TaskSort
      : "workload";
    const clientId = Number(query.clientId);
    return {
      quick,
      status,
      priority,
      sort,
      dueFrom: typeof query.dueFrom === "string" ? query.dueFrom : undefined,
      dueTo: typeof query.dueTo === "string" ? query.dueTo : undefined,
      clientId: Number.isInteger(clientId) && clientId > 0 ? clientId : undefined,
      propertyUuid: typeof query.propertyUuid === "string" && query.propertyUuid ? query.propertyUuid : undefined,
      page: Math.max(1, parseInt(String(query.page ?? "1"), 10) || 1),
      limit: Math.min(200, Math.max(1, parseInt(String(query.limit ?? "20"), 10) || 20)),
    };
  };

  app.get("/api/agents/:identifier/tasks", async (req, res) => {
    try {
      const agentId = parseInt(req.params.identifier, 10);
      if (!Number.isInteger(agentId) || agentId !== req.user?.id) {
        return res.status(403).json({ message: "No tienes permisos para acceder a este recurso" });
      }
      const result = await storage.listAgentTasks(agentId, taskListQuery(req.query));
      res.json(result);
    } catch (error) {
      console.error("Error listing tasks:", error);
      res.status(500).json({ message: "Failed to list tasks" });
    }
  });

  app.get("/api/agents/:identifier/calendar-items", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const parsed = parseInt(identifier, 10);
      const agent = Number.isInteger(parsed)
        ? { id: parsed }
        : await storage.getAgentBySlug(identifier);
      if (!agent) return res.status(404).json({ message: "Agent not found" });
      if (agent.id !== req.user?.id) {
        return res.status(403).json({ message: "No tienes permisos para acceder a este recurso" });
      }
      const { visibility } = await getSectionVisibilityForUser(req.user!);
      const eventTypes = eventTypesFromQueryValue(req.query.eventTypes) ?? undefined;
      const includeTasks = visibility.tasks && (eventTypes === undefined || eventTypes.includes(TASK_EVENT_TYPE));
      const startDate = typeof req.query.startDate === "string" ? req.query.startDate : undefined;
      const endDate = typeof req.query.endDate === "string" ? req.query.endDate : undefined;
      const paged = !startDate || !endDate;
      const result = await storage.listCalendarItems(agent.id, {
        startDate,
        endDate,
        eventTypes,
        includeTasks,
        descending: paged,
        page: paged ? Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1) : undefined,
        limit: paged ? Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20)) : undefined,
      });
      res.json(result);
    } catch (error) {
      console.error("Error listing calendar items:", error);
      res.status(500).json({ message: "Failed to list calendar items" });
    }
  });

  app.get("/api/agent-tasks/:id", async (req, res) => {
    try {
      const task = await storage.getAgentTask(parseInt(req.params.id, 10));
      if (!task || task.agentId !== req.user?.id) return res.status(404).json({ message: "Task not found" });
      res.json(task);
    } catch (error) {
      console.error("Error getting task:", error);
      res.status(500).json({ message: "Failed to get task" });
    }
  });

  app.post("/api/agent-tasks", async (req, res) => {
    try {
      const parsed = taskWriteSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "A task requires a name, valid date and valid time" });
      const task = normalizeTaskWrite(parsed.data);
      const created = await storage.createAgentTask({
        ...task,
        agentId: req.user!.id,
        agencyId: req.user!.agencyId ?? null,
        completedAt: task.status === "completed" ? new Date() : null,
        updatedAt: new Date(),
      });
      res.status(201).json(created);
    } catch (error) {
      console.error("Error creating task:", error);
      res.status(500).json({ message: "Failed to create task" });
    }
  });

  app.patch("/api/agent-tasks/:id", async (req, res) => {
    try {
      const existing = await storage.getAgentTask(parseInt(req.params.id, 10));
      if (!existing || existing.agentId !== req.user?.id) return res.status(404).json({ message: "Task not found" });
      const parsed = taskPatchSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "A task requires a name, valid date and valid time" });
      const merged = taskWriteSchema.safeParse({
        name: parsed.data.name ?? existing.name,
        notes: parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
        dueDate: parsed.data.dueDate ?? existing.dueDate,
        dueTime: parsed.data.dueTime ?? existing.dueTime,
        status: parsed.data.status ?? existing.status,
        priority: parsed.data.priority !== undefined ? parsed.data.priority : existing.priority,
        clientId: parsed.data.clientId !== undefined ? parsed.data.clientId : existing.clientId,
        propertyUuid: parsed.data.propertyUuid !== undefined ? parsed.data.propertyUuid : existing.propertyUuid,
      });
      if (!merged.success) return res.status(400).json({ message: "A task requires a name, valid date and valid time" });
      const next = normalizeTaskWrite(merged.data);
      const updated = await storage.updateAgentTask(existing.id, {
        ...next,
        updatedAt: new Date(),
      });
      res.json(updated);
    } catch (error) {
      console.error("Error updating task:", error);
      res.status(500).json({ message: "Failed to update task" });
    }
  });

  app.delete("/api/agent-tasks/:id", async (req, res) => {
    try {
      const existing = await storage.getAgentTask(parseInt(req.params.id, 10));
      if (!existing || existing.agentId !== req.user?.id) return res.status(404).json({ message: "Task not found" });
      await storage.deleteAgentTask(existing.id);
      res.json({ message: "Task deleted" });
    } catch (error) {
      console.error("Error deleting task:", error);
      res.status(500).json({ message: "Failed to delete task" });
    }
  });

  app.delete("/api/agent-events/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);

      await storage.deleteAgentEvent(id);
      res.status(200).json({ message: "Agent event deleted successfully" });
    } catch (error) {
      console.error('Error deleting agent event:', error);
      res.status(500).json({ message: "Failed to delete agent event" });
    }
  });

  // Client visit requests
  app.get("/api/clients/:clientId/visit-requests", async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const requests = await storage.getPropertyVisitRequestsByClient(clientId);
      res.status(200).json(requests);
    } catch (error) {
      console.error('Error getting client visit requests:', error);
      res.status(500).json({ message: "Failed to get client visit requests" });
    }
  });

  // Get client details
  app.get("/api/clients/:clientId", async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const client = await storage.getClient(clientId);
      
      if (!client) {
        return res.status(404).json({ message: "Client not found" });
      }
      
      const safe = safeClient(client);
      if (req.user!.isClient) {
        const { notes, contactHistory, ...profile } = safe;
        return res.status(200).json(profile);
      }
      res.status(200).json(safe);
    } catch (error) {
      console.error("Error getting client:", error);
      res.status(500).json({ message: "Failed to get client" });
    }
  });

  // Update client profile
  app.put("/api/clients/:clientId/profile", 
    requireAuth,
    authorize({
      allowAdmin: true,
      allowSelf: (user, req) => user.isClient && user.id === parseInt(req.params.clientId),
      custom: async (user, req) => {
        const clientId = parseInt(req.params.clientId);
        return (await userCanManageClient(user, clientId)).allowed;
      }
    }),
    async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      
      if (isNaN(clientId)) {
        return res.status(400).json({ message: "Invalid client ID" });
      }
      
      // Check if client exists first
      const existingClient = await storage.getClient(clientId);
      if (!existingClient) {
        return res.status(404).json({ message: "Client not found" });
      }
      
      // Validate the request body using Zod schema
      const validationResult = updateClientProfileSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          message: "Invalid profile data", 
          errors: validationResult.error.issues 
        });
      }
      
      const { moveInDate, phone, ...fields } = validationResult.data;
      
      // Convert moveInDate string to Date if provided
      const profileData = { ...fields, phone: phone ?? undefined,
        moveInDate: moveInDate ? new Date(moveInDate) : moveInDate === null ? null : undefined };

      // Update the client profile
      const updatedClient = await storage.updateClientProfile(clientId, profileData);
      
      if (!updatedClient) {
        return res.status(404).json({ message: "Failed to update client profile" });
      }

      const sessionUser = (req as any).session?.user;
      if (sessionUser?.isClient && sessionUser.id === clientId) {
        sessionUser.phone = updatedClient.phone;
        sessionUser.name = updatedClient.name;
        sessionUser.surname = updatedClient.surname;
        await new Promise((resolve, reject) => {
          (req as any).session.save((err: any) => {
            if (err) reject(err);
            else resolve(true);
          });
        });
      }
      
      res.status(200).json(safeClient(updatedClient));
    } catch (error) {
      console.error('Error updating client profile:', error);
      res.status(500).json({ message: "Failed to update client profile" });
    }
  });

  // Saved Searches
  app.post("/api/saved-searches", requireAuth, requireRole('client'), async (req, res) => {
    try {
      // Get count of existing searches for this client to generate default name
      const existingSearches = await storage.getSavedSearchesByClient(req.user!.id);
      const searchCount = existingSearches.length + 1;
      
      const searchData = {
        ...req.body,
        clientId: req.user!.id,
        name: req.body.name || `Mi búsqueda ${searchCount}`,
      };

      const savedSearch = await storage.createSavedSearch(searchData);
      res.status(201).json(savedSearch);
    } catch (error) {
      console.error('Error creating saved search:', error);
      res.status(500).json({ message: "Error al guardar la búsqueda" });
    }
  });

  app.get("/api/saved-searches", requireAuth, requireRole('client'), async (req, res) => {
    try {
      const searches = await storage.getSavedSearchesByClient(req.user!.id);
      res.json(searches);
    } catch (error) {
      console.error('Error fetching saved searches:', error);
      res.status(500).json({ message: "Error al obtener las búsquedas guardadas" });
    }
  });

  app.put("/api/saved-searches/:id", requireAuth, requireRole('client'), async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { name } = req.body;

      if (!name) {
        return res.status(400).json({ message: "El nombre es requerido" });
      }

      const updatedSearch = await storage.updateSavedSearchName(id, name);
      res.json(updatedSearch);
    } catch (error) {
      console.error('Error updating saved search:', error);
      res.status(500).json({ message: "Error al actualizar la búsqueda" });
    }
  });

  app.delete("/api/saved-searches/:id", requireAuth, requireRole('client'), async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      await storage.deleteSavedSearch(id);
      res.json({ message: "Búsqueda eliminada exitosamente" });
    } catch (error) {
      console.error('Error deleting saved search:', error);
      res.status(500).json({ message: "Error al eliminar la búsqueda" });
    }
  });

  // Neighborhood Ratings
  app.post("/api/neighborhoods/ratings", async (req, res) => {
    try {
      console.log('Recibiendo valoración de barrio:', req.body);

      // Verificar que el barrio esté presente
      if (!req.body.neighborhood) {
        console.error('Barrio no especificado en la valoración');
        return res.status(400).json({ 
          success: false,
          message: "Datos incompletos. Se requiere especificar un barrio.", 
          received: req.body 
        });
      }

      // Si no hay userId o es -1 (anónimo), asignamos un ID especial para usuarios anónimos
      if (!req.body.userId) {
        req.body.userId = -1; // ID especial para valoraciones anónimas
      }

      // Asegurar que todos los campos de valoración son números
      const ratingFields = ['security', 'parking', 'familyFriendly', 'publicTransport', 'greenSpaces', 'services'];
      for (const field of ratingFields) {
        if (typeof req.body[field] !== 'number') {
          console.error(`Field ${field} is not a number:`, req.body[field]);
          return res.status(400).json({ 
            success: false,
            message: `El campo ${field} debe ser un número`, 
            received: { field, value: req.body[field] } 
          });
        }
      }

      try {
        const rating = insertNeighborhoodRatingSchema.parse(req.body);
        console.log('Rating data validada:', rating);

        const result = await storage.createNeighborhoodRating(rating);
        console.log('Valoración guardada en la base de datos:', result);

        // Invalidar cualquier caché para este barrio específico
        // (En un entorno de producción esto requeriría un mecanismo de invalidación de caché)

        res.status(201).json({
          success: true,
          message: `Valoración para ${rating.neighborhood} guardada con éxito`,
          data: result
        });
      } catch (validationError) {
        console.error('Error validando datos de valoración:', validationError);
        res.status(400).json({ 
          success: false,
          message: "Datos inválidos para la valoración del barrio", 
          error: validationError 
        });
      }
    } catch (error) {
      console.error('Error general al crear valoración de barrio:', error);
      res.status(500).json({ 
        success: false,
        message: "Error interno al procesar la valoración",
        error: error instanceof Error ? error.message : "Error desconocido"
      });
    }
  });

  app.get("/api/neighborhoods/ratings", async (req, res) => {
    try {
      const neighborhood = req.query.neighborhood as string;
      const city = (req.query.city as string) || 'Barcelona';
      const district = req.query.district as string;
      const ratings = await storage.getNeighborhoodRatings(neighborhood, city, district);
      res.json(ratings);
    } catch (error) {
      console.error('Error fetching neighborhood ratings:', error);
      res.status(500).json({ message: "Failed to fetch neighborhood ratings" });
    }
  });

  app.get("/api/neighborhoods/ratings/average", async (req, res) => {
    try {
      const neighborhood = req.query.neighborhood as string;
      const city = (req.query.city as string) || 'Barcelona';
      const district = req.query.district as string;
      
      debugLog(`Recibida solicitud para promedios de barrio: ${neighborhood}, ciudad: ${city}, distrito: ${district || 'N/A'}`);

      if (!neighborhood) {
        return res.status(400).json({ 
          success: false,
          message: "Es necesario especificar el parámetro 'neighborhood'"
        });
      }

      // Añadir cabeceras para evitar caché
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');

      debugLog(`Obteniendo promedios para barrio: ${neighborhood} en ${city} a las ${new Date().toISOString()}`);
      const averages = await storage.getNeighborhoodRatingsAverage(neighborhood, city, district);
      debugLog(`Promedios para ${neighborhood} en ${city} obtenidos:`, averages);

      return res.json(averages);
    } catch (error) {
      console.error('Error al calcular promedios para el barrio:', error);
      res.status(500).json({ 
        success: false,
        message: "Error al calcular los promedios de valoraciones del barrio",
        error: error instanceof Error ? error.message : "Error desconocido"
      });
    }
  });

  // Get all neighborhoods that have ratings
  app.get("/api/neighborhoods", async (req, res) => {
    try {
      const neighborhoods = await storage.getAllNeighborhoodsWithRatings();
      res.json(neighborhoods);
    } catch (error) {
      console.error('Error fetching neighborhoods:', error);
      res.status(500).json({ message: "Failed to fetch neighborhoods" });
    }
  });

  // Hierarchical city/district/neighborhood endpoints
  app.get("/api/cities", async (req, res) => {
    try {
      const cities = getCities();
      res.json(cities);
    } catch (error) {
      console.error('Error fetching cities:', error);
      res.status(500).json({ message: "Failed to fetch cities" });
    }
  });

  app.get("/api/cities/:city/districts", async (req, res) => {
    try {
      const city = req.params.city;
      const districts = getDistrictsByCity(city);
      res.json(districts);
    } catch (error) {
      console.error('Error fetching districts:', error);
      res.status(500).json({ message: "Failed to fetch districts" });
    }
  });

  app.get("/api/cities/:city/districts/:district/neighborhoods", async (req, res) => {
    try {
      const { city, district } = req.params;
      const neighborhoods = getNeighborhoodsByDistrict(district, city);
      res.json(neighborhoods);
    } catch (error) {
      console.error('Error fetching neighborhoods:', error);
      res.status(500).json({ message: "Failed to fetch neighborhoods" });
    }
  });

  // Add after the existing agent routes
  app.get("/api/agents/search", async (req, res) => {
    try {
      const queryString = new URLSearchParams(req.query as Record<string, string>).toString();
      const agents = await storage.searchAgents(queryString);
      res.json(await publicAgentList(agents));
    } catch (error) {
      console.error('Error searching agents:', error);
      res.status(500).json({ message: "Failed to search agents" });
    }
  });

  // Ruta para obtener los agentes vinculados a una agencia
  app.get("/api/agencies/:identifier/agents", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agencyId;
      if (isNaN(id)) {
        // It's a slug, lookup the agency first to get the ID
        const agency = await storage.getAgencyBySlug(identifier);
        if (!agency) {
          return res.status(404).json({ message: "Agency not found" });
        }
        agencyId = agency.id;
      } else {
        agencyId = id;
      }

      console.log(`Fetching agents for agency ID: ${agencyId}`);

      const agents = await storage.getAgencyAgents(agencyId);
      console.log(`Found ${agents.length} agents for agency ${agencyId}`);

      res.json(await publicAgentList(agents));
    } catch (error) {
      console.error(`Error fetching agents for agency: ${error}`);
      res.status(500).json({ message: "Failed to fetch agents for this agency" });
    }
  });

  app.get("/api/agencies/search", async (req, res) => {
    try {
      const queryString = new URLSearchParams(req.query as Record<string, string>).toString();
      const agencies = await storage.searchAgencies(queryString);
      res.json(agencies);
    } catch (error) {
      console.error('Error searching agencies:', error);
      res.status(500).json({ message: "Failed to search agencies" });
    }
  });

  // Añadir rutas para búsqueda desde la página de búsqueda
  app.get("/api/search/agencies", async (req, res) => {
    try {
      debugLog('Search agencies params:', req.query);

      // Usamos las funciones de neighborhoods importadas al principio del archivo

      // Procesar los parámetros de búsqueda
      let updatedQuery = { ...req.query };
      const hasSearchTerm = updatedQuery.agencyName && updatedQuery.agencyName.toString().trim() !== '';
      const hasNeighborhoods = updatedQuery.neighborhoods !== undefined && 
                               typeof updatedQuery.neighborhoods === 'string' && 
                               updatedQuery.neighborhoods.trim() !== '';
      const showAll = updatedQuery.showAll === 'true';

      // Si hay barrios seleccionados, expandir la búsqueda según la jerarquía
      if (hasNeighborhoods && typeof updatedQuery.neighborhoods === 'string') {
        const neighborhood = updatedQuery.neighborhoods;

        // Si es búsqueda a nivel de ciudad, mostramos todas las agencias de esa ciudad
        if (isCityWideSearch(neighborhood)) {
          // Extract city name from the search query (e.g., "Barcelona" or "Barcelona (Todos los barrios)")
          const cityMatch = neighborhood.match(/(Barcelona|Madrid)/i);
          const cityName = cityMatch ? cityMatch[1] : 'Barcelona';
          debugLog(`Búsqueda para toda ${cityName} - mostrando todas las agencias de ${cityName}`);
          updatedQuery.showAll = 'true';
          updatedQuery.city = cityName; // Add city filter
          delete updatedQuery.neighborhoods; // No filtrar por barrios específicos
        } 
        // Si es un distrito o barrio específico, expandimos la búsqueda
        else {
          // Expandimos el barrio o distrito a una lista de barrios
          const expandedNeighborhoods = expandNeighborhoodSearch(neighborhood);
          debugLog(`Búsqueda expandida para ${neighborhood} incluye: ${expandedNeighborhoods.join(', ')}`);

          if (expandedNeighborhoods.length > 0) {
            // Reemplazamos el filtro original con la lista expandida
            updatedQuery.neighborhoods = expandedNeighborhoods.join(',');
          }
        }
      }
      // Si showAll es falso y no hay términos de búsqueda, retornar array vacío
      else if (!showAll && !hasSearchTerm) {
        debugLog('showAll=false y no hay términos de búsqueda, retornando array vacío');
        return res.json([]);
      }

      // Si hay términos de búsqueda, usarlos para filtrar
      if ((hasSearchTerm || hasNeighborhoods) && typeof updatedQuery.neighborhoods === 'string') {
        if (!isCityWideSearch(updatedQuery.neighborhoods)) {
          delete updatedQuery.showAll; // No es necesario con términos de búsqueda
        }
      }

      const queryString = new URLSearchParams(updatedQuery as Record<string, string>).toString();
      debugLog('Search agencies queryString:', queryString);
      
      // Check the database on every request so archives are honored across
      // processes, rather than serving a stale process-local search cache.
      const agencies = await storage.searchAgencies(queryString);

      // Procesamos los resultados para asegurar que se usen las propiedades correctas
      const processedResults = agencies.map(agency => {
        return {
          ...agency,
          avatar: agency.agencyLogo,
          description: agency.agencyDescription
        };
      });

      // Detailed payload logging is debug-only (JSON.stringify of full result sets is expensive)
      debugLog('Agency results before normalization:', JSON.stringify(processedResults, null, 2));

      // Normalize field names to ensure consistent API responses
      const normalizedResults = processedResults.map(agency => {
        debugLog(`Processing agency ${agency.id} (${agency.agencyName}):`);

        // Get the agency neighborhoods from the standardized field
        const rawNeighborhoods: unknown = agency.agencyInfluenceNeighborhoods;
        debugLog('- Original neighborhoods:', rawNeighborhoods);
        debugLog('- Type of neighborhoods:', typeof rawNeighborhoods);

        // Initialize array to store neighborhood values
        let neighborhoodsArray = [];

        // Handle PostgreSQL array format: "{\"La Sagrera\",\"Sant Andreu del Palomar\"}"
        if (typeof rawNeighborhoods === 'string') {
          try {
            // Remove the curly braces and attempt to parse if it's a PostgreSQL array string
            const cleaned = rawNeighborhoods.replace(/^\{|\}$/g, '');

            // Check if it's wrapped in quotes and contains commas
            if (cleaned.includes(',') && cleaned.includes('"')) {
              // Split by "," but respect quotes
              neighborhoodsArray = cleaned.split(/","|,/)
                .map(n => n.replace(/^"|"$/g, '').trim())
                .filter(Boolean);
            } else if (cleaned.includes(',')) {
              // Simple comma split if no quotes
              neighborhoodsArray = cleaned.split(',').map(n => n.trim()).filter(Boolean);
            } else {
              // Single value
              neighborhoodsArray = [cleaned.replace(/^"|"$/g, '').trim()].filter(Boolean);
            }

            debugLog('- Parsed neighborhoods into array:', neighborhoodsArray);
          } catch (e) {
            debugLog('- Failed to parse neighborhoods:', e instanceof Error ? e.message : String(e));
            neighborhoodsArray = [];
          }
        } else if (Array.isArray(rawNeighborhoods)) {
          neighborhoodsArray = rawNeighborhoods;
        }

        // Set field to standardized name
        agency.agencyInfluenceNeighborhoods = neighborhoodsArray;

        debugLog('- Final neighborhoods array:', agency.agencyInfluenceNeighborhoods);
        return agency;
      });

      debugLog('Agency results after normalization:', JSON.stringify(normalizedResults, null, 2));

      debugLog('Search agencies results:', normalizedResults.length);
      res.json(normalizedResults);
    } catch (error) {
      console.error('Error searching agencies:', error);
      res.status(500).json({ message: "Failed to search agencies" });
    }
  });

  app.get("/api/search/agents", async (req, res) => {
    try {
      debugLog('Search agents params:', req.query);

      // Usamos las funciones de neighborhoods importadas al principio del archivo

      // Procesar los parámetros de búsqueda
      let updatedQuery = { ...req.query };
      const hasSearchTerm = updatedQuery.agentName && updatedQuery.agentName.toString().trim() !== '';
      const hasNeighborhoods = updatedQuery.neighborhoods !== undefined && 
                               typeof updatedQuery.neighborhoods === 'string' && 
                               updatedQuery.neighborhoods.trim() !== '';
      const showAll = updatedQuery.showAll === 'true';

      // Si hay barrios seleccionados, expandir la búsqueda según la jerarquía
      if (hasNeighborhoods && typeof updatedQuery.neighborhoods === 'string') {
        const neighborhood = updatedQuery.neighborhoods;

        // Si es búsqueda a nivel de ciudad, mostramos todos los agentes
        if (isCityWideSearch(neighborhood)) {
          debugLog('Búsqueda para toda Barcelona - mostrando todos los agentes');
          updatedQuery.showAll = 'true';
          delete updatedQuery.neighborhoods; // No filtrar por barrios específicos
        } 
        // Si es un distrito o barrio específico, expandimos la búsqueda
        else {
          // Expandimos el barrio o distrito a una lista de barrios
          const expandedNeighborhoods = expandNeighborhoodSearch(neighborhood);
          debugLog(`Búsqueda expandida para "${neighborhood}" incluye ${expandedNeighborhoods.length} barrios:`, expandedNeighborhoods.join(', '));

          if (expandedNeighborhoods.length > 0) {
            // Reemplazamos el filtro original con la lista expandida
            updatedQuery.neighborhoods = expandedNeighborhoods.join(',');
          }
        }
      }
      // Si showAll es falso y no hay términos de búsqueda, retornar array vacío
      else if (!showAll && !hasSearchTerm) {
        debugLog('showAll=false y no hay términos de búsqueda, retornando array vacío');
        return res.json([]);
      }

      // Si hay términos de búsqueda, usarlos para filtrar
      if ((hasSearchTerm || hasNeighborhoods) && typeof updatedQuery.neighborhoods === 'string') {
        if (!isCityWideSearch(updatedQuery.neighborhoods)) {
          delete updatedQuery.showAll; // No es necesario con términos de búsqueda
        }
      }

      const queryString = new URLSearchParams(updatedQuery as Record<string, string>).toString();
      debugLog('Search agents queryString:', queryString);
      
      // Check cache for agents search
      const agentsCacheKey = `agents_search:${queryString}`;
      let agents = cache.get<Awaited<ReturnType<typeof storage.searchAgents>>>(agentsCacheKey);
      
      if (!agents) {
        debugLog('Cache miss for agents search, querying database');
        agents = await storage.searchAgents(queryString);
        // Cache agents for 10 minutes for faster tab switching
        cache.set(agentsCacheKey, agents, 600);
      } else {
        debugLog('Cache hit for agents search');
      }
      
      debugLog('Search agents results:', agents.length);
      res.json(await publicAgentList(agents));
    } catch (error) {
      console.error('Error searching agents:', error);
      res.status(500).json({ message: "Failed to search agents" });
    }
  });

  app.get("/api/search/buy", async (req, res) => {
    try {
      // Añadimos el filtro de tipo de operación (venta)
      const filters: Record<string, any> = { ...req.query, operationType: 'Venta' };

      // Usamos las funciones de neighborhoods importadas al principio del archivo

      // Verificar si hay filtro de barrios
      const hasNeighborhoods = 'neighborhoods' in filters && 
                               filters.neighborhoods && 
                               typeof filters.neighborhoods === 'string' && 
                               filters.neighborhoods.trim() !== '';

      if (hasNeighborhoods && typeof filters.neighborhoods === 'string') {
        const searchTerm = filters.neighborhoods;
        debugLog(`Processing hierarchical search for: ${searchTerm}`);

        // Parse the hierarchical format ("Neighborhood, District, City")
        const parsed = parseNeighborhoodDisplayName(searchTerm);
        
        if (parsed) {
          debugLog(`Parsed location: ${JSON.stringify(parsed)}`);
          
          // Add hierarchical filters
          filters.city = parsed.city;
          if (parsed.district) {
            filters.district = parsed.district;
          }
          filters.neighborhood = parsed.neighborhood;
          
          // Remove the original neighborhoods filter
          delete filters.neighborhoods;
        } else {
          // Fallback: treat as a simple neighborhood name (for backward compatibility)
          debugLog(`Could not parse hierarchical format, treating as simple neighborhood: ${searchTerm}`);
          filters.neighborhood = searchTerm;
          filters.city = 'Barcelona'; // Default fallback
          delete filters.neighborhoods;
        }
      }

      const properties = await storage.searchProperties(filters);
      res.json(properties.map(publicPropertyDto));
    } catch (error) {
      console.error('Error searching properties for buying:', error);
      res.status(500).json({ message: "Failed to search properties" });
    }
  });

  app.get("/api/search/rent", async (req, res) => {
    try {
      // Si es carga inicial, devolver lista vacía 
      // (el usuario debe seleccionar al menos un barrio para ver resultados)
      if (req.query.initialLoad === 'true') {
        return res.json([]);
      }

      // Añadimos el filtro de tipo de operación (alquiler)
      const filters: Record<string, any> = { ...req.query, operationType: 'Alquiler' };
      // Eliminamos el parámetro initialLoad si existe
      if ('initialLoad' in filters) {
        delete filters.initialLoad;
      }

      // Usamos las funciones de neighborhoods importadas al principio del archivo

      // Verificar si hay filtro de barrios
      const hasNeighborhoods = 'neighborhoods' in filters && 
                               filters.neighborhoods && 
                               typeof filters.neighborhoods === 'string' && 
                               filters.neighborhoods.trim() !== '';

      if (hasNeighborhoods && typeof filters.neighborhoods === 'string') {
        const searchTerm = filters.neighborhoods;
        debugLog(`Processing hierarchical search for: ${searchTerm}`);

        // Parse the hierarchical format ("Neighborhood, District, City")
        const parsed = parseNeighborhoodDisplayName(searchTerm);
        
        if (parsed) {
          debugLog(`Parsed location: ${JSON.stringify(parsed)}`);
          
          // Add hierarchical filters
          filters.city = parsed.city;
          if (parsed.district) {
            filters.district = parsed.district;
          }
          filters.neighborhood = parsed.neighborhood;
          
          // Remove the original neighborhoods filter
          delete filters.neighborhoods;
        } else {
          // Fallback: treat as a simple neighborhood name (for backward compatibility)
          debugLog(`Could not parse hierarchical format, treating as simple neighborhood: ${searchTerm}`);
          filters.neighborhood = searchTerm;
          filters.city = 'Barcelona'; // Default fallback
          delete filters.neighborhoods;
        }

        const properties = await storage.searchProperties(filters);
        res.json(properties.map(publicPropertyDto));
      } 
      // Si no hay barrios seleccionados, devolver array vacío
      else {
        res.json([]);
      }
    } catch (error) {
      console.error('Error searching properties for renting:', error);
      res.status(500).json({ message: "Failed to search properties" });
    }
  });

  app.post("/api/agent-reviews", async (req, res) => {
    try {
      const review = await storage.createAgentReview(req.body);
      res.status(201).json(review);
    } catch (error) {
      console.error('Error creating agent review:', error);
      res.status(400).json({ message: "Invalid review data" });
    }
  });

  // Nuevas rutas para obtener detalles de agentes y agencias
  app.get("/api/agents/:identifier", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);
      
      let agent;
      if (isNaN(id)) {
        agent = await storage.getAgentBySlug(identifier);
      } else {
        agent = await storage.getAgentById(id);
      }
      
      if (!agent) {
        return res.status(404).json({ message: "Agent not found" });
      }

      res.json((await publicAgentList([agent]))[0]);
    } catch (error) {
      console.error('Error getting agent details:', error);
      res.status(500).json({ message: "Failed to get agent details" });
    }
  });

  // Obtener propiedades por agente
  app.get("/api/agents/:identifier/properties", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agentId;
      if (isNaN(id)) {
        // It's a slug, lookup the agent first to get the ID
        const agent = await storage.getAgentBySlug(identifier);
        if (!agent) {
          return res.status(404).json({ message: "Agent not found" });
        }
        agentId = agent.id;
      } else {
        agentId = id;
      }

      console.log(`Fetching properties for agent ID: ${agentId} from route handler`);
      const properties = await storage.getPropertiesByAgent(agentId);
      console.log(`Returning ${properties.length} properties for agent ID: ${agentId}`);
      res.json(properties.map(publicPropertyDto));
    } catch (error) {
      console.error('Error getting agent properties:', error);
      res.status(500).json({ message: "Failed to get agent properties" });
    }
  });

  app.get("/api/agencies/:identifier", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);
      
      let agency;
      if (isNaN(id)) {
        agency = await storage.getAgencyBySlug(identifier);
      } else {
        agency = await storage.getAgencyById(id);
      }
      
      if (!agency) {
        return res.status(404).json({ message: "Agency not found" });
      }

      const social = agency.agencySocialMedia;
      res.json({
        ...agency,
        agencyWebsite: httpUrl(agency.agencyWebsite) ?? null,
        agencySocialMedia: social && typeof social === "object" && !Array.isArray(social)
          ? Object.fromEntries(Object.entries(social).flatMap(([key, value]) => {
            const url = httpUrl(value);
            return url ? [[key, url]] : [];
          }))
          : null,
      });
    } catch (error) {
      console.error('Error getting agency details:', error);
      res.status(500).json({ message: "Failed to get agency details" });
    }
  });

  // Obtener propiedades por agencia
  app.get("/api/agencies/:identifier/properties", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agencyId;
      if (isNaN(id)) {
        // It's a slug, lookup the agency first to get the ID
        const agency = await storage.getAgencyBySlug(identifier);
        if (!agency) {
          return res.status(404).json({ message: "Agency not found" });
        }
        agencyId = agency.id;
      } else {
        agencyId = id;
      }

      const properties = await storage.getPropertiesByAgency(agencyId);
      res.json(properties.map(publicPropertyDto));
    } catch (error) {
      console.error('Error getting agency properties:', error);
      res.status(500).json({ message: "Failed to get agency properties" });
    }
  });

  // Agent feature tour preferences, persisted on the agent row.
  // Agents can only read and write their own state (identity comes from the session).
  app.get(
    "/api/agent/feature-tour",
    requireAuth,
    requireAgentUser,
    async (req, res) => {
      try {
        const state = await storage.getAgentFeatureTour(req.user!.id);
        res.json(state);
      } catch (error) {
        console.error("Error fetching feature tour state:", error);
        res.status(500).json({ message: "Error al obtener el tour" });
      }
    },
  );

  app.patch(
    "/api/agent/feature-tour",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
      const parsed = featureTourActionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Acción de tour no válida" });
      }

      try {
        const state = await storage.updateAgentFeatureTour(req.user!.id, (current) =>
          applyFeatureTourAction(current, parsed.data),
        );
        res.json(state);
      } catch (error) {
        console.error("Error updating feature tour state:", error);
        res.status(500).json({ message: "Error al guardar el tour" });
      }
    },
  );

  // User profile update
  app.patch(
    "/api/users/:id",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ message: "ID inválido" });
      }

      // Only self (or super_admin) may update an agent profile
      if (req.user!.id !== id && req.user!.agentType !== "super_admin") {
        return res.status(403).json({ message: "No tienes permisos para modificar este usuario" });
      }
      if (req.user!.agentType !== "super_admin" && !await isProfilePublic("agent", id) &&
          Object.keys(req.body || {}).some(key => key !== "password")) {
        return res.status(403).json({ message: "Edita el perfil privado desde tu solicitud pendiente" });
      }

      const parsed = updateAgentProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Datos inválidos",
          errors: parsed.error.flatten().fieldErrors,
        });
      }

      const updatedUser = await storage.updateUser(id, parsed.data);
      
      // Determine user role and admin status (consistent with login/register endpoints)
      const isClient = false; // Users in agents table are not clients
      let isAdmin = false;
      let agencyId = null;
      let agencyName = null;
      
      // Check if user is an admin of an agency
      const agentRole = await storage.getAgentRole(updatedUser.id);
      isAdmin = agentRole.role === 'admin';
      agencyId = agentRole.agencyId;
      if (agencyId && await hasUnapprovedAgencyClaim(updatedUser.id, agencyId)) {
        isAdmin = updatedUser.agentType === "network_admin";
        agencyId = null;
      }
      
      // Get agency details if agent belongs to one
      if (agencyId) {
        const agency = await storage.getAgencyById(agencyId);
        if (agency) {
          agencyName = agency.agencyName;
        }
      }
      
      // Update session to keep it synchronized with database
      if (req.session.user && req.session.user.id === updatedUser.id) {
        req.session.user = {
          ...req.session.user,
          name: updatedUser.name,
          isAdmin,
          isClient,
          agencyId,
          agencyName,
          agentUuid: updatedUser.uuid
        };
        
        // Save session to ensure persistence
        await new Promise((resolve, reject) => {
          (req as any).session.save((err: any) => {
            if (err) reject(err);
            else resolve(true);
          });
        });
      }
      
      // Return user data with consistent structure (matching login/register endpoints)
      const { password: _, ...userResponse } = updatedUser;
      res.json({
        ...userResponse,
        isAdmin,
        isClient,
        agencyId,
        agencyName,
        agentUuid: updatedUser.uuid
      });
    } catch (error) {
      console.error('Error updating user:', error);
      res.status(500).json({ message: "Failed to update user profile" });
    }
  });

  // Agency Agents routes
  app.get("/api/agency-agents/:agencyId", async (req, res) => {
    try {
      const agencyId = parseInt(req.params.agencyId);
      const agents = await storage.getAgencyAgents(agencyId);
      res.json(await publicAgentList(agents));
    } catch (error) {
      console.error('Error fetching agency agents:', error);
      res.status(500).json({ message: "Failed to fetch agency agents" });
    }
  });

  app.post("/api/agency-agents", requireAuth, requireAgentUser, requireCsrfForStateChange, async (req, res) => {
    const parsed = agencyMembershipSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Datos de afiliación inválidos" });
    const membership = parsed.data;
    try {
      const user = req.user!;
      if (!await getManageableAgency(user, membership.agencyId, membership.role)) {
        return res.status(403).json({ message: "No tienes permisos para gestionar esta agencia" });
      }
      const [agent] = await db.select({ id: agentTable.id }).from(agentTable).where(and(
        "agentId" in membership ? eq(agentTable.id, membership.agentId) : eq(agentTable.email, membership.agentEmail),
        isNull(agentTable.deletedAt),
      ));
      if (!agent) return res.status(404).json({ message: "Agente no encontrado" });
      const result = await storage.addAgentToAgencyAtomic(membership.agencyId, agent.id, membership.role, user.id);
      return res.status(201).json(result);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        return res.status(409).json({ message: "La afiliación entra en conflicto con una afiliación existente" });
      }
      console.error("Error creating agency membership:", error);
      return res.status(500).json({ message: "No se pudo crear la afiliación" });
    }
  });

  app.delete("/api/agency-agents/:id", requireAuth, requireAgentUser, requireCsrfForStateChange, async (req, res) => {
    const id = routeRecordId.safeParse(req.params.id);
    const agencyId = routeRecordId.safeParse(req.query.agencyId);
    const agentId = routeRecordId.safeParse(req.query.agentId);
    const target = id.success
      ? eq(agencyAgentTable.id, id.data)
      : agencyId.success && agentId.success
        ? and(eq(agencyAgentTable.agencyId, agencyId.data), eq(agencyAgentTable.agentId, agentId.data), isNull(agencyAgentTable.leftAt))
        : undefined;
    if (!target) return res.status(400).json({ message: "Se requiere id o agencyId+agentId válidos" });
    try {
      const [membership] = await db
        .select({ id: agencyAgentTable.id, agencyId: agencyAgentTable.agencyId })
        .from(agencyAgentTable)
        .where(target);
      if (!membership?.agencyId) return res.status(404).json({ message: "Afiliación no encontrada" });
      if (!await getManageableAgency(req.user!, membership.agencyId)) {
        return res.status(403).json({ message: "No tienes permisos para gestionar esta agencia" });
      }
      await storage.deleteAgencyAgent(membership.id, membership.agencyId);
      return res.status(204).send();
    } catch (error) {
      console.error("Error deleting agency membership:", error);
      return res.status(500).json({ message: "No se pudo eliminar la afiliación" });
    }
  });

  app.patch(
    "/api/agency-agents/:agentId/deactivate",
    requireAuth,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const targetAgentId = parseInt(req.params.agentId);
        if (!Number.isFinite(targetAgentId) || targetAgentId <= 0) {
          return res.status(400).json({ message: "ID de agente inválido" });
        }

        if (req.user!.id === targetAgentId) {
          return res.status(400).json({ message: "No puedes desactivar tu propia cuenta" });
        }

        const requesterRole = await storage.getAgentRole(req.user!.id);
        if (requesterRole.role !== "admin" || !requesterRole.agencyId) {
          return res.status(403).json({ message: "No tienes permisos para desactivar agentes" });
        }

        const targetRole = await storage.getAgentRole(targetAgentId);
        if (!targetRole.agencyId || targetRole.agencyId !== requesterRole.agencyId) {
          return res.status(403).json({ message: "El agente no pertenece a tu equipo" });
        }

        await storage.setUserActiveStatus({ kind: "agent", id: targetAgentId, isActive: false });
        return res.status(200).json({ message: "Cuenta del agente desactivada correctamente" });
      } catch (error) {
        console.error("Error deactivating agency agent:", error);
        return res.status(500).json({ message: "No se pudo desactivar la cuenta del agente" });
      }
    },
  );

  app.patch(
    "/api/agency-agents/:agentId/activate",
    requireAuth,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const targetAgentId = parseInt(req.params.agentId);
        if (!Number.isFinite(targetAgentId) || targetAgentId <= 0) {
          return res.status(400).json({ message: "ID de agente inválido" });
        }

        if (req.user!.id === targetAgentId) {
          return res.status(400).json({ message: "No puedes activar tu propia cuenta" });
        }

        const requesterRole = await storage.getAgentRole(req.user!.id);
        if (requesterRole.role !== "admin" || !requesterRole.agencyId) {
          return res.status(403).json({ message: "No tienes permisos para activar agentes" });
        }

        const targetRole = await storage.getAgentRole(targetAgentId);
        if (!targetRole.agencyId || targetRole.agencyId !== requesterRole.agencyId) {
          return res.status(403).json({ message: "El agente no pertenece a tu equipo" });
        }

        await storage.setUserActiveStatus({ kind: "agent", id: targetAgentId, isActive: true });
        return res.status(200).json({ message: "Cuenta del agente activada correctamente" });
      } catch (error) {
        console.error("Error activating agency agent:", error);
        return res.status(500).json({ message: "No se pudo activar la cuenta del agente" });
      }
    },
  );



  // Appointments routes
  app.get("/api/appointments/client/:clientId", async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const appointments = await storage.getAppointmentsByClient(clientId);
      res.json(appointments);
    } catch (error) {
      console.error('Error fetching client appointments:', error);
      res.status(500).json({ message: "Failed to fetch appointments" });
    }
  });

  app.get("/api/appointments/agent/:agentId", async (req, res) => {
    try {
      const agentId = parseInt(req.params.agentId);
      const appointments = await storage.getAppointmentsByAgent(agentId);
      res.json(appointments);
    } catch (error) {
      console.error('Error fetching agent appointments:', error);
      res.status(500).json({ message: "Failed to fetch appointments" });
    }
  });

  app.post("/api/appointments", async (req, res) => {
    try {
      console.log('Attempting to create appointment with data:', req.body);

      // Primero preparamos los datos para asegurarnos de que la fecha es un objeto Date
      const data = {
        ...req.body,
        date: req.body.date ? new Date(req.body.date) : null
      };

      console.log('Parsed appointment data:', data);

      // Validamos con el esquema
      const appointment = insertAppointmentSchema.parse(data);
      const result = await storage.createAppointment(appointment);
      console.log('Appointment created successfully:', result);
      res.status(201).json(result);
    } catch (error) {
      console.error('Error creating appointment:', error);
      res.status(400).json({ message: "Invalid appointment data" });
    }
  });

  app.patch("/api/appointments/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);

      // Preparamos los datos con el formato correcto de fecha
      const appointmentData = {
        ...req.body,
        date: req.body.date ? new Date(req.body.date) : undefined
      };

      console.log('Updating appointment with data:', appointmentData);
      const updatedAppointment = await storage.updateAppointment(id, appointmentData);
      res.json(updatedAppointment);
    } catch (error) {
      console.error('Error updating appointment:', error);
      res.status(500).json({ message: "Failed to update appointment" });
    }
  });

  app.delete("/api/appointments/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      await storage.deleteAppointment(id);
      res.status(204).send();
    } catch (error) {
      console.error('Error deleting appointment:', error);
      res.status(500).json({ message: "Failed to delete appointment" });
    }
  });

  // Rutas para consultas de propiedades (Inquiries)
  app.get("/api/inquiries/agent/:agentId", async (req, res) => {
    try {
      const agentId = parseInt(req.params.agentId);
      const inquiries = await storage.getInquiriesByAgent(agentId);
      res.json(inquiries);
    } catch (error) {
      console.error('Error getting inquiries:', error);
      res.status(500).json({ message: "Error al obtener consultas" });
    }
  });

  app.get("/api/inquiries/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const inquiry = await storage.getInquiryById(id);

      if (!inquiry) {
        return res.status(404).json({ message: "Consulta no encontrada" });
      }

      res.json(inquiry);
    } catch (error) {
      console.error('Error getting inquiry:', error);
      res.status(500).json({ message: "Error al obtener la consulta" });
    }
  });

  app.post("/api/inquiries", async (req, res) => {
    try {
      const propertyUuid = String(req.body?.propertyUuid || "");
      if (!propertyUuid) {
        return res.status(400).json({ message: "La propiedad es obligatoria" });
      }

      const property = await storage.getPropertyByUuid(propertyUuid);
      if (!property || property.isDraft || !property.isActive) {
        return res.status(404).json({ message: "Propiedad no encontrada" });
      }

      const isOwnerListing = property.clientId != null && property.agentId == null;
      if (!isOwnerListing && !property.agentId) {
        return res.status(400).json({ message: "No se pudo identificar el destinatario de la consulta" });
      }

      // Datos de la consulta con fecha actual. El destinatario sale de la propiedad, no del cuerpo.
      const inquiryData = {
        ...req.body,
        propertyUuid,
        agentId: isOwnerListing ? null : property.agentId,
        ownerClientId: isOwnerListing ? property.clientId : null,
        status: req.body.status || "pendiente", // Estado por defecto
        createdAt: new Date()
      };

      console.log('Creating inquiry with data:', inquiryData);
      
      // Auto-create client if they don't exist (for property inquiries, chats, etc.)
      const { name, email, phone, agentId } = inquiryData;
      if (email && agentId) {
        try {
          // Check if client already exists by email
          const existingClient = await storage.getClientByEmail(email);
          
          if (!existingClient) {
            // Create new client linked to the agent
            const clientData = {
              name: name || "Cliente",
              surname: "", // Will be populated if/when client registers
              email,
              phone: phone || "",
              status: "Nuevo",
              agentId: agentId,
              notes: "Cliente creado automáticamente desde consulta de propiedad",
              propertyInterest: null,
              budget: null,
              password: null,
              source: "property_inquiry",
            };
            const newClient = await storage.createClient(clientData);
            console.log('Auto-created client from inquiry:', newClient.id, newClient.email);
          } else {
            const leadUpdates: { agentId?: number; phone?: string } = {};
            if (!existingClient.agentId) {
              leadUpdates.agentId = agentId;
            }
            if (isMissingClientPhone(existingClient.phone) && !isMissingClientPhone(phone)) {
              leadUpdates.phone = phone;
            }
            if (Object.keys(leadUpdates).length > 0) {
              await storage.updateClientProfile(existingClient.id, leadUpdates);
            }
          }
        } catch (clientError) {
          // Log but don't fail the inquiry creation
          console.error('Error auto-creating client:', clientError);
        }
      }
      
      const newInquiry = await storage.createInquiry(inquiryData);
      res.status(201).json(newInquiry);
    } catch (error) {
      console.error('Error creating inquiry:', error);
      res.status(500).json({ message: "Error al crear la consulta" });
    }
  });

  app.patch("/api/inquiries/:id/status", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { status } = req.body;

      if (!status) {
        return res.status(400).json({ message: "El estado es requerido" });
      }

      const updatedInquiry = await storage.updateInquiryStatus(id, status);
      res.json(updatedInquiry);
    } catch (error) {
      console.error('Error updating inquiry status:', error);
      res.status(500).json({ message: "Error al actualizar el estado de la consulta" });
    }
  });

  app.get("/api/agents/:identifier/reviews", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agentId;
      if (isNaN(id)) {
        // It's a slug, lookup the agent first to get the ID
        const agent = await storage.getAgentBySlug(identifier);
        if (!agent) {
          return res.status(404).json({ message: "Agent not found" });
        }
        agentId = agent.id;
      } else {
        agentId = id;
      }

      const reviews = await storage.getAgentReviews(agentId);
      res.status(200).json(reviews.map(publicReview));
    } catch (error) {
      console.error('Error getting agent reviews:', error);
      res.status(500).json({ message: "Failed to get reviews" });
    }
  });

  app.get("/api/agencies/:identifier/reviews", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agencyId;
      if (isNaN(id)) {
        // It's a slug, lookup the agency first to get the ID
        const agency = await storage.getAgencyBySlug(identifier);
        if (!agency) {
          return res.status(404).json({ message: "Agency not found" });
        }
        agencyId = agency.id;
      } else {
        agencyId = id;
      }

      const reviews = await storage.getAgencyReviews(agencyId);
      res.status(200).json(reviews.map(publicReview));
    } catch (error) {
      console.error('Error getting agency reviews:', error);
      res.status(500).json({ message: "Failed to get agency reviews" });
    }
  });

  // Ruta para enviar mensaje de contacto a un agente
  app.post("/api/agents/:identifier/contact", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agent;
      if (isNaN(id)) {
        // It's a slug, lookup the agent
        agent = await storage.getAgentBySlug(identifier);
      } else {
        agent = await storage.getAgentById(id);
      }

      if (!agent) {
        return res.status(404).json({ message: "Agent not found" });
      }

      const { name, phone, email, message } = req.body;

      // Validar campos requeridos
      if (!name || !phone || !email || !message) {
        return res.status(400).json({ message: "All fields are required" });
      }

      // Auto-create client if they don't exist
      try {
        const existingClient = await storage.getClientByEmail(email);
        if (!existingClient) {
          const clientData = {
            name: name || "Cliente",
            surname: "",
            email,
            phone: phone || "",
            status: "Nuevo",
            agentId: agent.id,
            notes: "Cliente creado automáticamente desde contacto directo con agente",
            propertyInterest: null,
            budget: null,
            password: null,
            source: "agent_contact",
          };
          const newClient = await storage.createClient(clientData);
          console.log('Auto-created client from agent contact:', newClient.id, newClient.email);
        } else {
          const leadUpdates: { agentId?: number; phone?: string } = {};
          if (!existingClient.agentId) {
            leadUpdates.agentId = agent.id;
          }
          if (isMissingClientPhone(existingClient.phone) && !isMissingClientPhone(phone)) {
            leadUpdates.phone = phone;
          }
          if (Object.keys(leadUpdates).length > 0) {
            await storage.updateClientProfile(existingClient.id, leadUpdates);
          }
        }
      } catch (clientError) {
        console.error('Error auto-creating client from agent contact:', clientError);
      }

      // Enviar email al agente
      const agentName = `${agent.name || ''} ${agent.surname || ''}`.trim() || 'Agente';
      const emailSent = await sendAgentContactEmail(
        agent.email,
        agentName,
        { name, phone, email, message }
      );

      if (!emailSent) {
        return res.status(500).json({ message: "Failed to send email" });
      }

      res.status(200).json({ success: true, message: "Message sent successfully" });
    } catch (error) {
      console.error('Error sending agent contact:', error);
      res.status(500).json({ message: "Failed to send message" });
    }
  });

  // Ruta para enviar mensaje de contacto a una agencia (el owner recibe el email)
  app.post("/api/agencies/:identifier/contact", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agencyBasic;
      if (isNaN(id)) {
        // It's a slug, lookup the agency first to get the ID
        agencyBasic = await storage.getAgencyBySlug(identifier);
      } else {
        agencyBasic = await storage.getAgencyById(id);
      }

      if (!agencyBasic) {
        return res.status(404).json({ message: "Agency not found" });
      }

      // Get full agency details with adminAgentId
      const agency = await storage.getAgency(agencyBasic.id);
      if (!agency) {
        return res.status(404).json({ message: "Agency not found" });
      }

      const { name, phone, email, message } = req.body;

      // Validar campos requeridos
      if (!name || !phone || !email || !message) {
        return res.status(400).json({ message: "All fields are required" });
      }

      // Obtener el owner de la agencia (admin agent)
      if (!agency.adminAgentId) {
        return res.status(404).json({ message: "Agency owner not found" });
      }

      const owner = await storage.getAgentById(agency.adminAgentId);
      if (!owner) {
        return res.status(404).json({ message: "Agency owner not found" });
      }

      // Auto-create client assigned to agency admin (owner)
      try {
        const existingClient = await storage.getClientByEmail(email);
        if (!existingClient) {
          const clientData = {
            name: name || "Cliente",
            surname: "",
            email,
            phone: phone || "",
            status: "Nuevo",
            agentId: owner.id, // Assign to agency admin
            notes: `Cliente creado automáticamente desde contacto con agencia ${agency.agencyName}`,
            propertyInterest: null,
            budget: null,
            password: null,
            source: "agency_contact",
          };
          const newClient = await storage.createClient(clientData);
          console.log('Auto-created client from agency contact:', newClient.id, newClient.email, 'assigned to admin:', owner.id);
        } else {
          const leadUpdates: { agentId?: number; phone?: string } = {};
          if (!existingClient.agentId) {
            leadUpdates.agentId = owner.id;
          }
          if (isMissingClientPhone(existingClient.phone) && !isMissingClientPhone(phone)) {
            leadUpdates.phone = phone;
          }
          if (Object.keys(leadUpdates).length > 0) {
            await storage.updateClientProfile(existingClient.id, leadUpdates);
          }
        }
      } catch (clientError) {
        console.error('Error auto-creating client from agency contact:', clientError);
      }

      // Enviar email al owner de la agencia
      const ownerName = `${owner.name || ''} ${owner.surname || ''}`.trim() || 'Propietario';
      const emailSent = await sendAgencyContactEmail(
        owner.email,
        ownerName,
        agency.agencyName,
        { name, phone, email, message }
      );

      if (!emailSent) {
        return res.status(500).json({ message: "Failed to send email" });
      }

      res.status(200).json({ success: true, message: "Message sent successfully" });
    } catch (error) {
      console.error('Error sending agency contact:', error);
      res.status(500).json({ message: "Failed to send message" });
    }
  });

  // Endpoint para solicitar reseña a un cliente
  app.post("/api/agents/:identifier/review-request", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agent;
      if (isNaN(id)) {
        agent = await storage.getAgentBySlug(identifier);
      } else {
        agent = await storage.getAgentById(id);
      }

      if (!agent) {
        return res.status(404).json({ message: "Agent not found" });
      }

      const clientId = Number(req.body?.clientId);
      if (!Number.isSafeInteger(clientId) || clientId <= 0) {
        return res.status(400).json({ message: "Cliente no válido" });
      }
      const client = await storage.getClient(clientId);
      if (!client) return res.status(404).json({ message: "Cliente no encontrado" });
      if (client.agentId !== agent.id) {
        return res.status(403).json({ message: "El cliente no pertenece a este agente" });
      }
      const clientEmail = client.email?.trim();
      if (!clientEmail) {
        return res.status(400).json({ message: "El cliente no tiene un email registrado" });
      }
      const clientName = `${client.name || ""} ${client.surname || ""}`.trim() || "Cliente";

      const agentName = `${agent.name || ''} ${agent.surname || ''}`.trim() || 'Tu agente';
      
      // Get agent's agency info
      const agentRole = await storage.getAgentRole(agent.id);
      let agencyName = 'la agencia';
      let agencySlug = '';
      if (agentRole.agencyId) {
        const agency = await storage.getAgencyById(agentRole.agencyId);
        if (agency) {
          agencyName = agency.agencyName;
          agencySlug = agency.slug || agency.uuid;
        }
      }
      
      const baseUrl = getPublicBaseUrl(req);
      const agentProfileUrl = `${baseUrl}/agentes/${agent.slug || agent.uuid}`;
      const agencyProfileUrl = agencySlug ? `${baseUrl}/agencias/${agencySlug}` : baseUrl;

      // Enviar email de solicitud de reseña
      const emailSent = await sendReviewRequest(
        clientEmail, 
        clientName,
        agentName,
        agencyName,
        agentProfileUrl,
        agencyProfileUrl
      );

      if (!emailSent) {
        return res.status(500).json({ message: "Error al enviar la solicitud de reseña" });
      }

      await storage.updateClientProfile(client.id, { reviewRequestSentAt: new Date() });

      res.status(200).json({ success: true, message: "Solicitud de reseña enviada correctamente" });
    } catch (error) {
      console.error('Error sending review request:', error);
      res.status(500).json({ message: "Error al enviar la solicitud de reseña" });
    }
  });

  app.post("/api/agents/:identifier/reviews", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agent;
      if (isNaN(id)) {
        agent = await storage.getAgentBySlug(identifier);
        if (!agent) {
          return res.status(404).json({ message: "Agent not found" });
        }
      } else {
        agent = await storage.getAgentById(id);
        if (!agent) {
          return res.status(404).json({ message: "Agent not found" });
        }
      }

      const confirmationToken = randomUUID();
      const reviewerEmail = req.body.email;
      const reviewerName = req.body.author || '';

      const review = await storage.createAgentReview({
        ...req.body,
        targetId: agent.id,
        targetType: "agent",
        confirmed: false,
        confirmationToken,
        reviewerEmail,
        date: new Date()
      });

      const agentName = `${agent.name || ''} ${agent.surname || ''}`.trim() || 'Agente';
      await sendReviewConfirmationEmail(
        reviewerEmail,
        reviewerName,
        agentName,
        'agent',
        confirmationToken
      );

      res.status(201).json({ ...publicReview(review), emailSent: true });
    } catch (error) {
      console.error('Error creating agent review:', error);
      res.status(500).json({ message: "Failed to create review" });
    }
  });

  app.post("/api/agencies/:identifier/reviews", async (req, res) => {
    try {
      const identifier = req.params.identifier;
      const id = parseInt(identifier);

      let agency;
      if (isNaN(id)) {
        agency = await storage.getAgencyBySlug(identifier);
        if (!agency) {
          return res.status(404).json({ message: "Agency not found" });
        }
      } else {
        agency = await storage.getAgencyById(id);
        if (!agency) {
          return res.status(404).json({ message: "Agency not found" });
        }
      }

      const confirmationToken = randomUUID();
      const reviewerEmail = req.body.email;
      const reviewerName = req.body.author || '';

      const review = await storage.createAgentReview({
        ...req.body,
        targetId: agency.id,
        targetType: "agency",
        confirmed: false,
        confirmationToken,
        reviewerEmail,
        date: new Date()
      });

      await sendReviewConfirmationEmail(
        reviewerEmail,
        reviewerName,
        agency.agencyName,
        'agency',
        confirmationToken
      );

      res.status(201).json({ ...publicReview(review), emailSent: true });
    } catch (error) {
      console.error('Error creating agency review:', error);
      res.status(500).json({ message: "Failed to create agency review" });
    }
  });

  // Endpoint para confirmar reseñas vía token de email
  app.get("/api/reviews/confirm/:token", async (req, res) => {
    try {
      const { token } = req.params;
      
      if (!token) {
        return res.status(400).json({ message: "Token de confirmación requerido" });
      }

      const existingReview = await storage.getReviewByToken(token);
      
      if (!existingReview) {
        return res.status(404).json({ message: "Enlace de confirmación no válido o expirado" });
      }

      if (existingReview.confirmed) {
        return res.status(200).json({ 
          message: "Esta reseña ya ha sido confirmada", 
          alreadyConfirmed: true,
          review: publicReview(existingReview)
        });
      }

      const confirmedReview = await storage.confirmReviewByToken(token);
      
      if (!confirmedReview) {
        return res.status(500).json({ message: "Error al confirmar la reseña" });
      }

      console.log(`Reseña ${confirmedReview.id} confirmada exitosamente`);
      res.status(200).json({ 
        message: "¡Tu reseña ha sido publicada exitosamente!", 
        confirmed: true,
        review: publicReview(confirmedReview)
      });
    } catch (error) {
      console.error('Error confirming review:', error);
      res.status(500).json({ message: "Error al confirmar la reseña" });
    }
  });

  // Ruta para obtener las reseñas que un usuario debe gestionar (tanto como agente como sus agencias)
  app.get("/api/reviews/manage", requireAuth, requireSection("reviews"), async (req, res) => {
    try {
      const userId = parseInt(req.query.userId as string);

      if (isNaN(userId)) {
        return res.status(400).json({ message: "ID de usuario inválido" });
      }

      // Obtener información del usuario
      const user = await storage.getUser(userId);

      if (!user) {
        return res.status(404).json({ message: "Usuario no encontrado" });
      }

      // Obtener reseñas del agente
      const agentReviews = await storage.getAgentReviews(userId);
      const callerHasPendingAgencyClaim = await hasUnapprovedAgencyClaim(req.user!.id);

      let agencyReviews: any[] = [];
      let managedAgencies: any[] = [];

      // Si el usuario es administrador, obtener también las reseñas de sus agencias
      if ((await storage.getAgentRole(userId)).role === "admin") {
        const candidateAgencies = await storage.getAgenciesByAdmin(userId);
        const approved = await Promise.all(candidateAgencies.map(async agency =>
          !await hasUnapprovedAgencyClaim(userId, agency.id) &&
          (req.user!.id === userId || !await hasUnapprovedAgencyClaim(req.user!.id, agency.id)),
        ));
        managedAgencies = candidateAgencies.filter((_, index) => approved[index]);

        // Para cada agencia, obtener sus reseñas
        const agencyReviewsPromises = managedAgencies.map(agency => 
          storage.getAgencyReviews(agency.id)
        );

        const agencyReviewsResults = await Promise.all(agencyReviewsPromises);
        agencyReviews = agencyReviewsResults.flat();
      }

      // Enriquecer las reseñas con información adicional
      const allReviews = [...agentReviews, ...agencyReviews];

      const enhancedReviewsPromises = allReviews.map(async (review) => {
        // Dependiendo del tipo de objetivo, obtener información adicional
        let targetName = '';
        let targetAvatar = '';

        if (review.targetType === 'agent') {
          const agent = await storage.getUser(review.targetId);
          if (agent) {
            targetName = `${agent.name || ''} ${agent.surname || ''}`.trim();
            targetAvatar = agent.avatar || '';
          }
        } else if (review.targetType === 'agency') {
          const agency = await storage.getAgencyById(review.targetId);
          if (agency) {
            targetName = agency.agencyName || '';
            targetAvatar = agency.agencyLogo || '';
          }
        }

        // Si hay una propiedad relacionada, obtener su información
        let propertyTitle = '';
        let propertyAddress = '';

        if (review.propertyId) {
          const property = await storage.getProperty(review.propertyId);
          if (property) {
            propertyTitle = property.title || '';
            propertyAddress = property.address || '';
          }
        }

        return {
          ...(callerHasPendingAgencyClaim ? publicReview(review) : review),
          targetName,
          targetAvatar,
          propertyTitle,
          propertyAddress
        };
      });

      const enhancedReviews = await Promise.all(enhancedReviewsPromises);

      // Ordenar reseñas por fecha (más recientes primero)
      const sortedReviews = enhancedReviews.sort((a, b) => 
        new Date(b.date).getTime() - new Date(a.date).getTime()
      );

      res.json(sortedReviews);
    } catch (error) {
      console.error('Error obteniendo reseñas para gestionar:', error);
      res.status(500).json({ message: "Error al obtener las reseñas" });
    }
  });

  // Ruta para responder a una reseña
  app.post("/api/reviews/:id/respond", requireAuth, requireSection("reviews"), async (req, res) => {
    try {
      const reviewId = parseInt(req.params.id);
      const { response } = req.body;

      if (!response || typeof response !== 'string') {
        return res.status(400).json({ message: "La respuesta no puede estar vacía" });
      }

      // Actualizar la reseña con la respuesta
      const updatedReview = await storage.respondToReview(reviewId, response);

      res.json(updatedReview);
    } catch (error) {
      console.error('Error respondiendo a la reseña:', error);
      res.status(500).json({ message: "Error al guardar la respuesta" });
    }
  });

  // Ruta para destacar/quitar destaque de una reseña
  app.post("/api/reviews/:id/pin", requireAuth, requireSection("reviews"), async (req, res) => {
    try {
      const reviewId = parseInt(req.params.id);
      const { pinned } = req.body;

      if (typeof pinned !== 'boolean') {
        return res.status(400).json({ message: "El campo 'pinned' debe ser un booleano" });
      }

      // Actualizar la reseña con el estado de destacado
      const updatedReview = await storage.pinReview(reviewId, pinned);

      res.json(updatedReview);
    } catch (error) {
      console.error('Error actualizando el estado de la reseña:', error);
      res.status(500).json({ message: "Error al actualizar el estado de la reseña" });
    }
  });

  // API para agencias múltiples
  app.get("/api/admin/agencies", requireAuth, async (req, res) => {
    try {
      const adminAgentId = req.query.adminAgentId ? parseInt(req.query.adminAgentId as string) : undefined;

      if (!adminAgentId) {
        return res.status(400).json({ message: "Missing adminAgentId parameter" });
      }
      if (req.user!.isClient || (req.user!.id !== adminAgentId && req.user!.agentType !== "super_admin")) {
        return res.status(403).json({ message: "No tienes permisos" });
      }

      const agencies = await storage.getAgenciesByAdmin(adminAgentId);
      res.json(agencies);
    } catch (error) {
      console.error('Error fetching agencies:', error);
      res.status(500).json({ message: "Failed to fetch agencies" });
    }
  });

  app.post("/api/admin/agencies", async (req, res) => {
    try {
      professionalRegistrationDisabled(res);
      return;

      console.log('Creating agency with data:', req.body);
      const agencyData = {
        ...req.body,
        adminAgentId: parseInt(req.body.adminAgentId),
      };
      const result = await storage.createAgency(agencyData);
      console.log('Agency created successfully:', result);
      res.status(201).json(result);
    } catch (error) {
      console.error('Error creating agency:', error);
      res.status(400).json({ message: "Invalid agency data" });
    }
  });

  app.patch(
    "/api/admin/agencies/:id",
    requireAuth,
    requireSuperAdmin,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1 || !await storage.getAgencyById(id)) {
        return res.status(404).json({ message: "Agencia no encontrada" });
      }
      const parsed = updateAgencyProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Datos inválidos",
          errors: parsed.error.flatten().fieldErrors,
        });
      }
      console.log(`Updating agency ${id} with data:`, parsed.data);
      const result = await storage.updateAgency(id, parsed.data);
      console.log('Agency updated successfully:', result);
      res.json(result);
    } catch (error) {
      console.error('Error updating agency:', error);
      res.status(500).json({ message: "Failed to update agency" });
    }
  });

  const archiveAgency = async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || typeof req.body?.confirmAgencyName !== "string") {
      return res.status(400).json({ message: "Confirma el nombre de la agencia" });
    }
    try {
      const result = await db.transaction(async tx => {
        const [agency] = await tx.select().from(agencyTable).where(eq(agencyTable.id, id)).for("update");
        if (!agency) return "not_found" as const;
        if (agency.deletedAt) return "archived" as const;
        if (req.body.confirmAgencyName !== agency.agencyName) return "mismatch" as const;
        await tx.update(agencyTable).set({ deletedAt: new Date() }).where(eq(agencyTable.id, id));
        await tx.execute(sql`DELETE FROM "session"
          WHERE sess->'user'->>'isClient' = 'false'
            AND sess->'user'->>'id' IN (
              SELECT agent_id::text FROM agency_agents
              WHERE agency_id = ${id} AND left_at IS NULL AND agent_id <> ${req.user!.id}
            )`);
        await tx.insert(adminAuditLogs).values({
          actorId: req.user!.id, actorEmail: req.user!.email, action: "agency_archived",
          targetType: "agency", targetId: String(id),
          beforeState: { isActive: true }, afterState: { isActive: false },
          metadata: { source: "super_admin" },
        });
        return "ok" as const;
      });
      if (result === "not_found") return res.status(404).json({ message: "Agencia no encontrada" });
      if (result === "archived") return res.status(409).json({ message: "La agencia ya está archivada" });
      if (result === "mismatch") return res.status(400).json({ message: "El nombre no coincide" });
      return res.json({ archived: true });
    } catch (error) {
      console.error("Error archiving agency:", error);
      return res.status(500).json({ message: "No se pudo archivar la agencia" });
    }
  };
  app.delete("/api/admin/agencies/:id", requireAuth, requireSuperAdmin, requireCsrfForStateChange, archiveAgency);

  // Rutas para gestión multi-agencia desde el frontend
  app.get("/api/agencies", requireAuth, authorize({ allowAdmin: true }), async (req, res) => {
    try {
      const adminAgentId = req.query.adminAgentId ? parseInt(req.query.adminAgentId as string) : req.user!.id;

      // Security: Only allow fetching own agencies unless admin
      if (adminAgentId !== req.user!.id && !req.user!.isAdmin) {
        return res.status(403).json({ message: "No autorizado para ver estas agencias" });
      }

      const agencies = await storage.getAgenciesByAdmin(adminAgentId);
      console.log(`Retrieved ${agencies.length} agencies for admin ${adminAgentId}`);
      res.json(agencies);
    } catch (error) {
      console.error('Error fetching agencies:', error);
      res.status(500).json({ message: "Failed to fetch agencies" });
    }
  });

  app.post("/api/agencies", requireAuth, authorize({ allowAdmin: true }), async (req, res) => {
    try {
      professionalRegistrationDisabled(res);
      return;

      console.log('Creating agency with data:', req.body);

      // Security: Force adminAgentId to be the current user
      const agencyData = {
        ...req.body,
        adminAgentId: req.user!.id
      };

      const result = await storage.createAgency(agencyData);
      console.log('Agency created successfully:', result);
      return res.status(201).json(result);
    } catch (error) {
      console.error('Error creating agency:', error);
      return res.status(400).json({ 
        message: error instanceof Error ? error.message : "Invalid agency data" 
      });
    }
  });

  app.patch("/api/agencies/:id", 
    requireAuth,
    requireCsrfForStateChange,
    authorize({
      custom: async (user, req) => {
        const agencyId = parseInt(req.params.id);
        const agency = await storage.getAgency(agencyId);
        return agency !== null && isAgencyAdmin(user, agencyId);
      }
    }),
    async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (req.user!.agentType !== "super_admin" && !await isProfilePublic("agency", id)) {
        return res.status(403).json({ message: "Edita el perfil privado desde tu solicitud pendiente" });
      }
      const parsed = updateAgencyProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Datos inválidos",
          errors: parsed.error.flatten().fieldErrors,
        });
      }
      console.log(`Updating agency ${id} with data:`, parsed.data);
      const result = await storage.updateAgency(id, parsed.data);
      console.log('Agency updated successfully:', result);
      res.json(result);
    } catch (error) {
      console.error('Error updating agency:', error);
      res.status(500).json({ message: "Failed to update agency" });
    }
  });

  app.delete("/api/agencies/:id", requireAuth, requireSuperAdmin, requireCsrfForStateChange, archiveAgency);

  // API para gestionar agentes en agencias
  app.get("/api/agency-agents/:agencyId", async (req, res) => {
    try {
      const agencyId = parseInt(req.params.agencyId);
      console.log(`Getting agents for agency ${agencyId}`);
      const agents = await storage.getAgencyAgents(agencyId);
      res.json(await publicAgentList(agents));
    } catch (error) {
      console.error('Error fetching agency agents:', error);
      res.status(500).json({ message: "Failed to fetch agency agents" });
    }
  });

  app.patch(
    "/api/agency-agents/:agentId/deactivate",
    requireAuth,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const targetAgentId = parseInt(req.params.agentId);
        if (!Number.isFinite(targetAgentId) || targetAgentId <= 0) {
          return res.status(400).json({ message: "ID de agente inválido" });
        }

        if (req.user!.id === targetAgentId) {
          return res.status(400).json({ message: "No puedes desactivar tu propia cuenta" });
        }

        const requesterRole = await storage.getAgentRole(req.user!.id);
        if (requesterRole.role !== "admin" || !requesterRole.agencyId) {
          return res.status(403).json({ message: "No tienes permisos para desactivar agentes" });
        }

        const targetRole = await storage.getAgentRole(targetAgentId);
        if (!targetRole.agencyId || targetRole.agencyId !== requesterRole.agencyId) {
          return res.status(403).json({ message: "El agente no pertenece a tu equipo" });
        }

        await storage.setUserActiveStatus({ kind: "agent", id: targetAgentId, isActive: false });
        return res.status(200).json({ message: "Cuenta del agente desactivada correctamente" });
      } catch (error) {
        console.error("Error deactivating agency agent:", error);
        return res.status(500).json({ message: "No se pudo desactivar la cuenta del agente" });
      }
    },
  );

  app.patch(
    "/api/agency-agents/:agentId/activate",
    requireAuth,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const targetAgentId = parseInt(req.params.agentId);
        if (!Number.isFinite(targetAgentId) || targetAgentId <= 0) {
          return res.status(400).json({ message: "ID de agente inválido" });
        }

        if (req.user!.id === targetAgentId) {
          return res.status(400).json({ message: "No puedes activar tu propia cuenta" });
        }

        const requesterRole = await storage.getAgentRole(req.user!.id);
        if (requesterRole.role !== "admin" || !requesterRole.agencyId) {
          return res.status(403).json({ message: "No tienes permisos para activar agentes" });
        }

        const targetRole = await storage.getAgentRole(targetAgentId);
        if (!targetRole.agencyId || targetRole.agencyId !== requesterRole.agencyId) {
          return res.status(403).json({ message: "El agente no pertenece a tu equipo" });
        }

        await storage.setUserActiveStatus({ kind: "agent", id: targetAgentId, isActive: true });
        return res.status(200).json({ message: "Cuenta del agente activada correctamente" });
      } catch (error) {
        console.error("Error activating agency agent:", error);
        return res.status(500).json({ message: "No se pudo activar la cuenta del agente" });
      }
    },
  );

  app.delete(
    "/api/agency-agents/:agentId/remove-completely",
    requireAuth,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const targetAgentId = parseInt(req.params.agentId);
        if (!Number.isFinite(targetAgentId) || targetAgentId <= 0) {
          return res.status(400).json({ message: "ID de agente inválido" });
        }

        if (req.user!.id === targetAgentId) {
          return res.status(400).json({ message: "No puedes eliminar tu propia cuenta" });
        }

        const requesterRole = await storage.getAgentRole(req.user!.id);
        if (requesterRole.role !== "admin" || !requesterRole.agencyId) {
          return res.status(403).json({ message: "No tienes permisos para eliminar agentes" });
        }

        const targetRole = await storage.getAgentRole(targetAgentId);
        if (!targetRole.agencyId || targetRole.agencyId !== requesterRole.agencyId) {
          return res.status(403).json({ message: "El agente no pertenece a tu equipo" });
        }

        await storage.removeAgentCompletelyFromPlatform({
          agencyId: requesterRole.agencyId,
          targetAgentId,
          adminAgentId: req.user!.id,
          requestedBy: req.user!.id,
        });

        return res.status(200).json({
          message: "Cuenta eliminada completamente y datos reasignados al administrador",
        });
      } catch (error: any) {
        console.error("Error removing agent completely:", error);
        const message = error?.message || "No se pudo eliminar completamente la cuenta del agente";
        if (
          message.includes("Cannot remove an agency admin") ||
          message.includes("Target agent is not an active member")
        ) {
          return res.status(400).json({ message });
        }
        return res.status(500).json({ message: "No se pudo eliminar completamente la cuenta del agente" });
      }
    },
  );

  // API para solicitar reseñas
  app.post("/api/review-requests", async (req, res) => {
    try {
      const { clientId, agentId } = req.body;
      
      // Obtener datos del cliente y agente
      const client = await storage.getClient(clientId);
      const agent = await storage.getUser(agentId);
      
      if (!client || !agent) {
        return res.status(404).json({ message: "Cliente o agente no encontrado" });
      }
      
      const agentName = `${agent.name || ''} ${agent.surname || ''}`.trim() || 'Tu agente';
      
      // Get agent's agency info
      const agentRole = await storage.getAgentRole(agent.id);
      let agencyName = 'la agencia';
      let agencySlug = '';
      if (agentRole.agencyId) {
        const agency = await storage.getAgencyById(agentRole.agencyId);
        if (agency) {
          agencyName = agency.agencyName;
          agencySlug = agency.slug || agency.uuid;
        }
      }
      
      const baseUrl = getPublicBaseUrl(req);
      const agentProfileUrl = `${baseUrl}/agentes/${agent.slug || agent.uuid}`;
      const agencyProfileUrl = agencySlug ? `${baseUrl}/agencias/${agencySlug}` : baseUrl;
      
      // Enviar email de solicitud de reseña
      const success = await sendReviewRequest(
        client.email, 
        client.name, 
        agentName,
        agencyName,
        agentProfileUrl,
        agencyProfileUrl
      );
      
      if (success) {
        console.log(`Solicitud de reseña enviada de ${agent.name} para ${client.name}`);
        res.json({ message: "Solicitud de reseña enviada exitosamente" });
      } else {
        res.status(500).json({ message: "Error al enviar la solicitud de reseña" });
      }
    } catch (error) {
      console.error('Error sending review request:', error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  });

  // Conversational Messages API
  app.get("/api/conversations/agent/:agentId", async (req, res) => {
    try {
      const agentId = parseInt(req.params.agentId);
      
      // Get inquiries and transform them into conversations
      const inquiries = (await storage.getInquiriesByAgent(agentId)) as Array<Inquiry & {
        property?: { title?: string | null; address?: string | null } | null;
        propertyId?: string;
      }>;
      
      // Transform inquiries into conversations format with actual message history
      const conversations = await Promise.all(inquiries.map(async inquiry => {
        // Get the full message history for this conversation
        const messageHistory = await storage.getConversationMessages(inquiry.id);
        
        // Try to find the actual client by email
        const actualClient = await storage.getClientByEmail(inquiry.email);
        
        let messages = [];
        
        if (messageHistory.length > 0) {
          // Use the persisted message history
          messages = messageHistory.map(msg => ({
            id: msg.id,
            senderId: msg.senderId,
            senderName: msg.senderName,
            senderType: msg.senderType,
            content: msg.content,
            timestamp: msg.createdAt,
            isRead: true,
            status: msg.status || 'sent'
          }));
        } else {
          // If no persisted messages, create the initial message from the inquiry
          const clientId = actualClient?.id || inquiry.id;
          messages = [{
            id: 1,
            senderId: clientId,
            senderName: inquiry.name,
            senderType: 'client',
            content: inquiry.message || `Consulta sobre la propiedad en ${inquiry.property?.address || 'esta dirección'}.`,
            timestamp: inquiry.createdAt,
            isRead: true,
            status: 'sent'
          }];
        }

        // Get the last message for display
        const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
        
        // Use actual client ID if found, otherwise fall back to inquiry ID
        const clientId = actualClient?.id || null;
        const clientName = actualClient ? `${actualClient.name} ${actualClient.surname || ''}`.trim() : inquiry.name;
        
        return {
          id: inquiry.id,
          clientId: clientId, // Using actual client ID from clients table
          clientName: clientName,
          clientEmail: inquiry.email,
          clientPhone: inquiry.phone,
          propertyId: inquiry.propertyId,
          propertyTitle: inquiry.property?.title || "Sin título",
          propertyAddress: inquiry.property?.address || "Dirección no disponible",
          lastMessage: lastMessage ? lastMessage.content : inquiry.message,
          lastMessageTime: lastMessage ? lastMessage.timestamp : inquiry.createdAt,
          unreadCount: inquiry.status === 'pendiente' ? 1 : 0,
          status: inquiry.status === 'finalizado' ? 'closed' : 'active',
          messages: messages
        };
      }));
      
      res.json(conversations);
    } catch (error) {
      console.error('Error fetching conversations:', error);
      res.status(500).json({ message: "Error al cargar conversaciones" });
    }
  });

  app.get("/api/conversations/client/:clientEmail", async (req, res) => {
    try {
      const clientEmail = req.params.clientEmail;
      const owner = await storage.getClientByEmail(clientEmail);
      type ListedInquiry = Inquiry & {
        property?: { title?: string | null; address?: string | null } | null;
        agent?: { name?: string | null; surname?: string | null; avatar?: string | null } | null;
      };
      const sentInquiries = (await storage.getInquiriesByClient(clientEmail)) as ListedInquiry[];
      const ownedInquiries = (owner ? await storage.getInquiriesByOwnerClient(owner.id) : []) as ListedInquiry[];
      const ownedIds = new Set(ownedInquiries.map((inquiry) => inquiry.id));
      const inquiries = [
        ...ownedInquiries.map((inquiry) => ({ inquiry, viewerRole: "owner" as const })),
        ...sentInquiries
          .filter((inquiry) => !ownedIds.has(inquiry.id))
          .map((inquiry) => ({ inquiry, viewerRole: "applicant" as const })),
      ];
      
      // Transform inquiries into conversations format from client perspective with actual message history
      const conversations = await Promise.all(inquiries.map(async ({ inquiry, viewerRole }) => {
        // Get the full message history for this conversation
        const messageHistory = await storage.getConversationMessages(inquiry.id);
        
        let messages = [];
        
        if (messageHistory.length > 0) {
          // Use the persisted message history
          messages = messageHistory.map(msg => ({
            id: msg.id,
            senderId: msg.senderId,
            senderName: msg.senderName,
            senderType: msg.senderType,
            content: msg.content,
            timestamp: msg.createdAt,
            isRead: true,
            status: msg.status || 'sent'
          }));
        } else {
          // If no persisted messages, create the initial message from the inquiry
          messages = [{
            id: 1,
            senderId: inquiry.id,
            senderName: inquiry.name,
            senderType: 'client',
            content: inquiry.message || `Consulta sobre la propiedad en ${inquiry.property?.address || 'esta dirección'}.`,
            timestamp: inquiry.createdAt,
            isRead: true,
            status: 'sent'
          }];
        }

        // Get the last message for display
        const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
        const agentRecord = inquiry.agent;
        const counterpartName = viewerRole === "owner"
          ? inquiry.name
          : agentRecord?.name
            ? `${agentRecord.name} ${agentRecord.surname || ""}`.trim()
            : "Agente";
        
        return {
          id: inquiry.id,
          viewerRole,
          agentId: inquiry.agentId,
          agentName: counterpartName,
          agentAvatar: viewerRole === "owner" ? undefined : agentRecord?.avatar,
          propertyId: inquiry.propertyUuid,
          propertyTitle: inquiry.property?.title || "Sin título",
          propertyAddress: inquiry.property?.address || "Dirección no disponible",
          lastMessage: lastMessage ? lastMessage.content : inquiry.message,
          lastMessageTime: lastMessage ? lastMessage.timestamp : inquiry.createdAt,
          status: inquiry.status,
          unreadCount: viewerRole === "owner" && inquiry.status === "pendiente" ? 1 : 0,
          messages: messages
        };
      }));
      
      res.json(conversations);
    } catch (error) {
      console.error('Error fetching client conversations:', error);
      res.status(500).json({ message: "Error al cargar conversaciones del cliente" });
    }
  });

  app.post("/api/conversations/:conversationId/messages", async (req, res) => {
    try {
      const conversationId = parseInt(req.params.conversationId);
      const { content, senderType } = req.body;
      
      // Get the inquiry to extract sender information
      const inquiry = await storage.getInquiryById(conversationId);
      if (!inquiry) {
        return res.status(404).json({ message: "Conversación no encontrada" });
      }
      
      let senderId: number;
      let senderName: string;
      
      if (senderType === 'agent') {
        if (!inquiry.agentId) {
          return res.status(400).json({ message: "Esta consulta no tiene agente" });
        }
        senderId = inquiry.agentId;
        const agent = await storage.getAgentById(inquiry.agentId);
        senderName = agent ? `${agent.name} ${agent.surname}`.trim() : 'Agente';
      } else if (senderType === 'owner') {
        if (!inquiry.ownerClientId) {
          return res.status(400).json({ message: "Esta consulta no tiene propietario" });
        }
        senderId = inquiry.ownerClientId;
        const owner = await storage.getClient(inquiry.ownerClientId);
        senderName = owner ? `${owner.name} ${owner.surname || ''}`.trim() : 'Propietario';
      } else {
        // For client messages, we'll use the inquiry ID as a temporary client ID
        senderId = conversationId;
        senderName = inquiry.name;
      }
      
      // Save the message to the database with 'delivered' status
      // (message reached the server, so it's delivered)
      const messageData = {
        inquiryId: conversationId,
        senderType,
        senderId,
        senderName,
        content,
        status: 'delivered' as const, // Message is delivered when it reaches the server
      };
      
      const savedMessage = await storage.createConversationMessage(messageData);
      
      // Update inquiry status to 'contactado' when the listing contact replies
      if (senderType === 'agent' || senderType === 'owner') {
        try {
          await storage.updateInquiryStatus(conversationId, 'contactado');
        } catch (error) {
          console.error('Error updating inquiry status:', error);
        }
      }
      
      // Return the message in the expected format
      const responseMessage = {
        id: savedMessage.id,
        senderId: savedMessage.senderId,
        senderName: savedMessage.senderName,
        senderType: savedMessage.senderType,
        content: savedMessage.content,
        timestamp: savedMessage.createdAt,
        isRead: false,
        status: savedMessage.status || 'sent'
      };
      
      res.json(responseMessage);
    } catch (error) {
      console.error('Error sending message:', error);
      res.status(500).json({ message: "Error al enviar mensaje" });
    }
  });

  app.patch("/api/conversations/:conversationId/read", async (req, res) => {
    try {
      const conversationId = parseInt(req.params.conversationId);
      const { readerType } = req.body; // 'client', 'agent', or 'owner'
      
      // Mark inquiry as read (update status if needed)
      await storage.updateInquiryStatus(conversationId, 'contactado');
      
      // Mark messages from the opposite sender as 'read'
      if (readerType === 'client' || readerType === 'agent' || readerType === 'owner') {
        await storage.markMessagesAsRead(conversationId, readerType);
      }
      
      res.json({ message: "Conversación marcada como leída" });
    } catch (error) {
      console.error('Error marking conversation as read:', error);
      res.status(500).json({ message: "Error al marcar como leída" });
    }
  });

  // Pin a conversation
  app.post("/api/conversations/:inquiryId/pin", async (req, res) => {
    try {
      const inquiryId = parseInt(req.params.inquiryId);
      const { userType, userId, userEmail } = req.body;

      const pinnedConversation = await storage.pinConversation(
        userType,
        userId,
        userEmail,
        inquiryId
      );

      res.json(pinnedConversation);
    } catch (error) {
      console.error("Error pinning conversation:", error);
      if (error instanceof Error && error.message === "Cannot pin more than 3 conversations") {
        res.status(400).json({ error: "No puedes fijar más de 3 conversaciones" });
      } else {
        res.status(500).json({ error: "Error al fijar conversación" });
      }
    }
  });

  // Unpin a conversation
  app.delete("/api/conversations/:inquiryId/pin", async (req, res) => {
    try {
      const inquiryId = parseInt(req.params.inquiryId);
      const { userType, userId, userEmail } = req.body;

      await storage.unpinConversation(userType, userId, userEmail, inquiryId);
      res.json({ success: true });
    } catch (error) {
      console.error("Error unpinning conversation:", error);
      res.status(500).json({ error: "Error al desfijar conversación" });
    }
  });

  // Get pinned conversations for a user
  app.get("/api/conversations/pinned", async (req, res) => {
    try {
      const { userType, userId, userEmail } = req.query;

      const pinnedInquiryIds = await storage.getPinnedConversations(
        userType as string,
        parseInt(userId as string),
        userEmail as string | null
      );

      res.json(pinnedInquiryIds);
    } catch (error) {
      console.error("Error getting pinned conversations:", error);
      res.status(500).json({ error: "Error al obtener conversaciones fijadas" });
    }
  });

  // Check if a conversation is pinned
  app.get("/api/conversations/:inquiryId/pin-status", async (req, res) => {
    try {
      const inquiryId = parseInt(req.params.inquiryId);
      const { userType, userId, userEmail } = req.query;

      const isPinned = await storage.isConversationPinned(
        userType as string,
        parseInt(userId as string),
        userEmail as string | null,
        inquiryId
      );

      res.json({ isPinned });
    } catch (error) {
      console.error("Error checking pin status:", error);
      res.status(500).json({ error: "Error al verificar estado de fijado" });
    }
  });

  // AI Description Generation
  const takeDescriptionSlot = createDescriptionLimiter();
  app.post("/api/generate-description", requireAuth, requireCsrfForStateChange, async (req, res) => {
    const parsed = descriptionInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Datos de propiedad inválidos" });
    const retryAfter = takeDescriptionSlot(req.user!.isClient ? -req.user!.id : req.user!.id);
    if (retryAfter) {
      return res.set("Retry-After", String(retryAfter)).status(429).json({ error: "Demasiadas solicitudes" });
    }
    try {
      if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY) {
        return res.status(500).json({ error: "OpenAI API key not configured" });
      }

      const { OpenAI } = await import("openai");
      const openai = new OpenAI({ 
        apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
        baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
        timeout: 15_000,
        maxRetries: 0,
      });

      const {
        propertyType,
        operationType,
        neighborhood,
        bedrooms,
        bathrooms,
        size,
        price = 0,
        features
      } = parsed.data;

      const prompt = `Escribe una descripción de máximo 400 caracteres para: ${propertyType} en ${operationType} en ${neighborhood}, ${bedrooms || 0} habitaciones, ${bathrooms || 0} baños, ${size || 0}m², ${price}€. Características: ${features && features.length > 0 ? features.join(', ') : 'ninguna'}. Usa español profesional y atractivo.`;

      const response = await openai.chat.completions.create({
        model: "gpt-5.6-luna",
        messages: [
          {
            role: "system",
            content: "Eres un agente inmobiliario. Escribe descripciones breves y atractivas en español."
          },
          {
            role: "user",
            content: prompt
          }
        ],
        max_tokens: 200,
      });

      let description = response.choices[0].message.content?.trim() || "";

      // If AI returns empty, create a fallback description
      if (!description || description.length === 0) {
        console.warn("AI returned empty description, using fallback");
        
        const featuresText = features && features.length > 0 
          ? ` Cuenta con ${features.slice(0, 3).join(', ')}.` 
          : '';
        
        description = `${propertyType} en ${operationType} ubicado en ${neighborhood}. ` +
          `Dispone de ${bedrooms || 0} habitaciones y ${bathrooms || 0} baños, con ${size || 0}m² de superficie.` +
          featuresText +
          ` Precio: ${price}€. ¡Ideal para su nuevo hogar!`;
      }

      // Ensure the description doesn't exceed 500 characters
      if (description.length > 500) {
        description = description.substring(0, 497) + "...";
      }

      res.json({ description });
    } catch (error) {
      console.error("Error generating description:", error);
      res.status(500).json({ error: "Error al generar la descripción" });
    }
  });

  // Fix geocoding for existing properties
  app.post("/api/admin/fix-geocoding", requireAuth, requireSuperAdmin, requireCsrfForStateChange, async (req, res) => {
    const parsed = z.object({ dryRun: z.boolean().default(false) }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: "dryRun must be a boolean" });
    try {
      const summary = await fixPropertyGeocodingData(parsed.data.dryRun);
      res.json({ success: summary.failed === 0, ...summary });
    } catch (error) {
      console.error("Error fixing property geocoding:", error);
      res.status(500).json({ 
        success: false, 
        message: "Failed to fix property geocoding", 
        error: error instanceof Error ? error.message : String(error)
      });
    }
  });

  // Object Storage Routes for Property Images

  // Serve public property images
  app.get("/property-images/:filePath(*)", async (req, res) => {
    const filePath = req.params.filePath;
    const objectStorageService = new ObjectStorageService();
    try {
      const file = await objectStorageService.searchPublicObject(`property-images/${filePath}`);
      if (!file) {
        return res.status(404).json({ error: "Image not found" });
      }
      objectStorageService.downloadObject(file, res);
    } catch (error) {
      console.error("Error serving property image:", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // Get upload URL for property images
  app.post(
    "/api/property-images/upload",
    requireAuth,
    requireCsrfForStateChange,
    async (req, res) => {
    try {
      const objectStorageService = new ObjectStorageService();
      const uploadURL = await objectStorageService.getPropertyImageUploadURL();
      res.json({ uploadURL });
    } catch (error) {
      console.error("Error getting upload URL:", error);
      res.status(500).json({ error: "Failed to get upload URL" });
    }
  });

  // Direct upload for property images (avoids CORS issues) - Using multer
  app.post(
    "/api/property-images/upload-direct",
    requireAuth,
    requireCsrfForStateChange,
    upload.single('image'),
    async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No image file provided" });
      }

      const objectStorageService = new ObjectStorageService();
      
      // Use multer parsed file data
      let fileBuffer = req.file.buffer;
      const originalFileName = req.file.originalname || `image_${Date.now()}.jpg`;
      const detectedMime = detectImageMime(fileBuffer);
      if (!detectedMime || !ALLOWED_IMAGE_MIMES.has(detectedMime)) {
        return res.status(400).json({ error: "Invalid or unsupported image file" });
      }
      let mimeType = detectedMime;

      console.log(`Received image: ${originalFileName}, type: ${mimeType}, size: ${fileBuffer.length} bytes`);

      // Server-side compression as backup (ensures images are always under 1MB)
      const compressionResult = await compressImageToTarget(fileBuffer, mimeType);
      
      if (compressionResult.wasCompressed) {
        fileBuffer = compressionResult.buffer;
        mimeType = compressionResult.mimeType;
        console.log(`Image compressed server-side: ${originalFileName} -> ${fileBuffer.length} bytes (format: ${compressionResult.format})`);
      }

      // Generate new filename with correct extension based on final format
      const extensionMap: Record<string, string> = {
        'jpeg': '.jpg',
        'webp': '.webp',
        'gif': '.gif',
        'png': '.png',
        'original': originalFileName.substring(originalFileName.lastIndexOf('.'))
      };
      const extension = extensionMap[compressionResult.format] || originalFileName.substring(originalFileName.lastIndexOf('.'));
      const baseName = originalFileName.substring(0, originalFileName.lastIndexOf('.')) || 'image';
      const fileName = `${baseName}_${Date.now()}${extension}`;

      console.log(`Uploading image: ${fileName}, type: ${mimeType}, size: ${fileBuffer.length} bytes`);

      // Upload directly to object storage
      const imageUrl = await objectStorageService.uploadPropertyImageDirect(fileBuffer, fileName, mimeType);
      
      console.log(`Image uploaded successfully: ${imageUrl}`);
      
      res.json({ imageUrl });
    } catch (error) {
      console.error("Error processing upload:", error);
      res.status(500).json({ error: "Failed to process upload" });
    }
  });

  // Update property with new image URL after upload
  app.put("/api/properties/:id/add-image", requireAuth, requireAgentUser, requireCsrfForStateChange, async (req, res) => {
    try {
      const propertyId = req.params.id;
      const { imageURL } = req.body;
      
      if (typeof imageURL !== "string" || !imageURL.trim()) {
        return res.status(400).json({ error: "imageURL is required" });
      }

      const access = await userCanManageProperty(req.user, propertyId);
      if (!access.property) {
        return res.status(404).json({ error: "Property not found" });
      }
      if (!access.allowed) {
        return res.status(403).json({ error: "Not authorized to modify this property" });
      }
      const property = access.property;

      // Add the new image URL to the imageUrls array
      const currentImageUrls = property.imageUrls || [];
      const updatedImageUrls = [...currentImageUrls, imageURL];

      // Update property with new image URL
      const updatedProperty = await storage.updateProperty(propertyId, propertyForSubmission({
        ...property,
        isActive: property.moderationRequestedActive ?? property.isActive,
        imageUrls: updatedImageUrls,
      }, property) as any);

      res.json(await submitPropertyForScreening(updatedProperty));
    } catch (error) {
      console.error("Error adding image to property:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  app.post("/api/properties/:id/moderation/retry", requireAuth, requireCsrfForStateChange, async (req, res) => {
    try {
      const property = await storage.getPropertyByUuid(req.params.id);
      if (!property) return res.status(404).json({ message: "Property not found" });
      const allowed = req.user!.isClient
        ? property.clientId === req.user!.id
        : (await userCanManageProperty(req.user, property.uuid)).allowed;
      if (!allowed) return res.status(403).json({ message: "Not authorized" });
      if (property.isDraft || !property.moderationRevision || !["scan_error", "scanning"].includes(property.moderationStatus)) {
        return res.status(409).json({ message: "This property cannot be retried" });
      }
      const updated = await retryFailedScreening(property.uuid, property.moderationRevision, undefined, true);
      if (!updated) return res.status(409).json({ message: "The property changed; refresh before retrying" });
      res.json(await submitPropertyForScreening(updated));
    } catch (error) {
      console.error("Error retrying property screening:", error);
      res.status(500).json({ message: "Could not retry screening" });
    }
  });

  // Serve property documents (requires authentication)
  app.get("/property-documents/:filePath(*)", requireAuth, async (req, res) => {
    const filePath = req.params.filePath;
    const objectStorageService = new ObjectStorageService();
    try {
      const file = await objectStorageService.searchPublicObject(`property-documents/${filePath}`);
      if (!file) {
        return res.status(404).json({ error: "Document not found" });
      }
      await objectStorageService.downloadObject(file, res, 0, true);
    } catch (error) {
      console.error("Error serving property document:", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // Direct upload for property documents
  app.post(
    "/api/property-documents/upload-direct",
    requireAuth,
    requireAgentUser,
    requireCsrfForStateChange,
    (req, res, next) => {
      const pending = (req as any).session.pendingDocumentUploads;
      if (Array.isArray(pending) && pending.length >= maxPendingDocuments) {
        return res.status(409).json({ error: "Demasiados documentos pendientes" });
      }
      documentUpload(req, res, (error: unknown) => {
        if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ error: "El documento supera los 20 MB" });
        }
        if (error) return res.status(400).json({ error: "Se requiere un solo archivo" });
        next();
      });
    },
    async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No file provided" });
      }

      const objectStorageService = new ObjectStorageService();
      const fileBuffer = req.file.buffer;
      const originalFileName = req.file.originalname || `document_${Date.now()}`;
      const extension = documentTypeFor(fileBuffer, req.file.mimetype);
      if (!extension) return res.status(415).json({ error: "Solo se permiten archivos PDF, PNG y JPEG" });

      const fileUrl = await objectStorageService.uploadDocumentDirect(fileBuffer, extension);
      const session = (req as any).session;
      session.pendingDocumentUploads = [...(session.pendingDocumentUploads || []), fileUrl];
      await new Promise<void>((resolve, reject) => session.save((error: Error | null) => error ? reject(error) : resolve()));
      const fileSize = fileBuffer.length < 1024 * 1024
        ? `${(fileBuffer.length / 1024).toFixed(1)} KB`
        : `${(fileBuffer.length / (1024 * 1024)).toFixed(1)} MB`;

      res.json({ fileUrl, fileName: originalFileName, fileSize });
    } catch (error) {
      console.error("Error uploading document:", error);
      res.status(500).json({ error: "Failed to upload document" });
    }
  });

  app.post("/api/property-documents/abandon", requireAuth, requireAgentUser, requireCsrfForStateChange, async (req, res) => {
    try {
      const fileUrl = typeof req.body?.fileUrl === "string" ? req.body.fileUrl : "";
      const session = (req as any).session;
      const pending = Array.isArray(session?.pendingDocumentUploads) ? session.pendingDocumentUploads as string[] : [];
      if (!fileUrl.startsWith("/property-documents/") || !pending.includes(fileUrl)) {
        return res.status(403).json({ message: "No puedes eliminar este archivo" });
      }
      const [existing] = await db.select({ id: propertyDocuments.id }).from(propertyDocuments).where(eq(propertyDocuments.fileUrl, fileUrl)).limit(1);
      if (existing) return res.status(409).json({ message: "El documento ya está vinculado" });
      await new ObjectStorageService().deleteStoredDocument(fileUrl);
      session.pendingDocumentUploads = pending.filter((pendingUrl) => pendingUrl !== fileUrl);
      res.json({ success: true });
    } catch (error) {
      console.error("Error abandoning document upload:", error);
      res.status(500).json({ error: "Failed to delete document" });
    }
  });

  // =============================================================================
  // SUPER ADMIN ROUTES
  // =============================================================================
  app.get("/api/super-admin/health", requireAuth, requireSuperAdmin, async (req, res) => {
    const csrfToken = ensureCsrfToken(req);
    res.json({
      ok: true,
      role: req.user?.agentType,
      csrfToken,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/super-admin/dashboard", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      const stats = await storage.getSuperAdminDashboardStats();
      res.json(stats);
    } catch (error) {
      console.error("Error fetching super admin dashboard:", error);
      res.status(500).json({ message: "Error al obtener el dashboard" });
    }
  });

  app.get("/api/super-admin/users", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const result = await storage.getSuperAdminUsers({
        role: req.query.role as string | undefined,
        status: req.query.status as string | undefined,
        query: req.query.query as string | undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
      });
      res.json(result);
    } catch (error) {
      console.error("Error fetching super admin users:", error);
      res.status(500).json({ message: "Error al obtener usuarios" });
    }
  });

  app.patch(
    "/api/super-admin/users/:kind/:id/status",
    requireAuth,
    requireSuperAdmin,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        if (!["agent", "client"].includes(req.params.kind)) return res.status(400).json({ message: "Tipo de usuario inválido" });
        const kind = req.params.kind === "client" ? "client" : "agent";
        const id = Number(req.params.id);
        const parsedStatus = z.boolean().safeParse(req.body?.isActive);
        if (!Number.isInteger(id) || id < 1 || !parsedStatus.success) {
          return res.status(400).json({ message: "ID inválido" });
        }
        const isActive = parsedStatus.data;

        if (kind === "agent" && id === req.user!.id) {
          return res.status(400).json({ message: "No puedes desactivar tu propio usuario" });
        }

        const updated = await db.transaction(async tx => {
          const table = kind === "agent" ? agentTable : clientTable;
          const [current] = await tx.select({ isActive: table.isActive }).from(table).where(eq(table.id, id)).for("update");
          if (!current) return false;
          await tx.update(table).set({ isActive }).where(eq(table.id, id));
          if (!isActive) await tx.execute(sql`DELETE FROM "session" WHERE sess->'user'->>'id' = ${String(id)} AND sess->'user'->>'isClient' = ${kind === "client" ? "true" : "false"}`);
          await tx.insert(adminAuditLogs).values({
            actorId: req.user!.id, actorEmail: req.user!.email, action: "user_status_update",
            targetType: kind, targetId: String(id), beforeState: { isActive: current.isActive },
            afterState: { isActive }, metadata: { source: "super_admin" },
          });
          return true;
        });
        if (!updated) return res.status(404).json({ message: "Usuario no encontrado" });
        res.json({ success: true });
      } catch (error) {
        console.error("Error updating user status:", error);
        res.status(500).json({ message: "Error al actualizar estado del usuario" });
      }
    },
  );

  app.post(
    "/api/super-admin/users/:id/suspend",
    requireAuth,
    requireSuperAdmin,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
          return res.status(400).json({ message: "ID inválido" });
        }
        if (id === req.user!.id) {
          return res.status(400).json({ message: "No puedes suspender tu propio usuario" });
        }

        await storage.setUserActiveStatus({ kind: "agent", id, isActive: false });
        await storage.createAdminAuditLog({
          actorId: req.user!.id,
          actorEmail: req.user!.email,
          action: "user_suspended",
          targetType: "agent",
          targetId: String(id),
          metadata: { source: "super_admin" },
        });
        res.json({ success: true });
      } catch (error) {
        console.error("Error suspending user:", error);
        res.status(500).json({ message: "Error al suspender usuario" });
      }
    },
  );

  app.patch(
    "/api/super-admin/users/:id/role",
    requireAuth,
    requireSuperAdmin,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const id = Number(req.params.id);
        const parsed = z.object({
          role: z.enum(["independent", "agency_member", "agency_admin", "network_admin", "super_admin"]),
          agencyId: z.number().int().positive().optional(),
          networkId: z.number().int().positive().optional(),
          confirmChange: z.boolean(),
        }).safeParse(req.body);
        if (!Number.isInteger(id) || id < 1) {
          return res.status(400).json({ message: "ID inválido" });
        }
        if (!parsed.success) {
          return res.status(400).json({ message: "Rol inválido" });
        }
        const result = await assignProfessionalRole({ ...parsed.data, agentId: id, actorId: req.user!.id, actorEmail: req.user!.email });
        res.json(result);
      } catch (error) {
        if (error instanceof AccessChangeError) return res.status(error.status).json({ message: error.message });
        console.error("Error updating user role:", error);
        res.status(500).json({ message: "Error al actualizar rol" });
      }
    },
  );

  app.get("/api/super-admin/affiliations", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      const [agencies, networks] = await Promise.all([
        db.select({ id: agencyTable.id, name: agencyTable.agencyName }).from(agencyTable).where(sql`${agencyTable.deletedAt} IS NULL`).orderBy(agencyTable.agencyName),
        db.select({ id: networkTable.id, name: networkTable.name }).from(networkTable).where(sql`${networkTable.deletedAt} IS NULL`).orderBy(networkTable.name),
      ]);
      res.json({ agencies, networks });
    } catch {
      res.status(500).json({ message: "Could not load agencies and networks" });
    }
  });

  app.get("/api/super-admin/action-history", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const page = Math.max(1, Math.min(100000, Number(req.query.page) || 1));
      const actor = String(req.query.actor || "").trim().slice(0, 100);
      const action = String(req.query.action || "").trim().slice(0, 100);
      const target = String(req.query.target || "").trim().slice(0, 100);
      const from = String(req.query.from || "");
      const to = String(req.query.to || "");
      if ([from, to].some(value => value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))))) {
        return res.status(400).json({ message: "Invalid date" });
      }
      const where = and(
        actor ? sql`COALESCE(${adminAuditLogs.actorEmail}, '') ILIKE ${`%${actor}%`}` : undefined,
        action ? sql`${adminAuditLogs.action} ILIKE ${`%${action}%`}` : undefined,
        target ? sql`(
          CONCAT(${adminAuditLogs.targetType}, ' ', ${adminAuditLogs.targetId}) ILIKE ${`%${target}%`}
          OR (${adminAuditLogs.targetType} = 'agent' AND EXISTS (SELECT 1 FROM agents a WHERE a.id::text = ${adminAuditLogs.targetId} AND CONCAT(a.name, ' ', a.surname, ' ', a.email) ILIKE ${`%${target}%`}))
          OR (${adminAuditLogs.targetType} = 'client' AND EXISTS (SELECT 1 FROM clients c WHERE c.id::text = ${adminAuditLogs.targetId} AND CONCAT(c.name, ' ', c.surname, ' ', c.email) ILIKE ${`%${target}%`}))
          OR (${adminAuditLogs.targetType} = 'agency' AND EXISTS (SELECT 1 FROM agencies a WHERE a.id::text = ${adminAuditLogs.targetId} AND a.agency_name ILIKE ${`%${target}%`}))
          OR (${adminAuditLogs.targetType} = 'property' AND EXISTS (SELECT 1 FROM properties p WHERE p.uuid::text = ${adminAuditLogs.targetId} AND p.title ILIKE ${`%${target}%`}))
        )` : undefined,
        from ? sql`${adminAuditLogs.createdAt} >= ${from}::date` : undefined,
        to ? sql`${adminAuditLogs.createdAt} < ${to}::date + INTERVAL '1 day'` : undefined,
      );
      const [items, [total]] = await Promise.all([
        db.select().from(adminAuditLogs).where(where).orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id)).limit(20).offset((page - 1) * 20),
        db.select({ count: count() }).from(adminAuditLogs).where(where),
      ]);
      const allowed = new Set(["agentType", "agencyId", "agencyRole", "networkId", "role", "previousAgencyAdminId", "isActive", "moderationStatus", "totalReports", "reviewedReports", "emailSent", "delivery", "changes", "sectionVisibility"]);
      const sanitize = (value: unknown) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        return Object.fromEntries(Object.entries(value).filter(([key, v]) => allowed.has(key) && (typeof v !== "object" || v === null || key === "changes" || key === "sectionVisibility"))
          .map(([key, v]) => [key, key === "changes" || key === "sectionVisibility" ? Object.fromEntries(Object.entries((v || {}) as Record<string, unknown>).filter(([k, item]) => /^[a-zA-Z]+$/.test(k) && typeof item === "boolean")) : v]));
      };
      res.json({ items: items.map(row => ({
        id: row.id, actorEmail: row.actorEmail, action: row.action, targetType: row.targetType, targetId: row.targetId,
        before: sanitize(row.beforeState), after: sanitize(row.afterState), createdAt: row.createdAt,
      })), total: Number(total.count), page });
    } catch (error) {
      console.error("Error fetching action history:", error);
      res.status(500).json({ message: "Could not load action history" });
    }
  });

  app.post("/api/super-admin/users/:kind/:id/recovery", requireAuth, requireSuperAdmin, requireCsrfForStateChange, async (req, res) => {
    let logId: number | undefined;
    try {
      const kind = z.enum(["agent", "client"]).parse(req.params.kind);
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const language = z.enum(["es", "en", "fr", "it"]).catch("es").parse(req.body?.language);
      const user = kind === "agent" ? await storage.getAgentById(id) : await storage.getClient(id);
      if (!user || (kind === "agent" && "deletedAt" in user && user.deletedAt)) return res.status(404).json({ message: "Account not found" });
      if (!user.isActive) return res.status(409).json({ message: "Reactivate the account before sending an access email" });
      const hasPassword = isPasswordHashed(user.password);
      if (!hasPassword && kind === "client") return res.status(409).json({ message: "This client cannot use a password reset link" });
      const purpose = hasPassword ? "reset" : "welcome";
      const log = await db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`recovery:${kind}:${id}`}))`);
        const [recent] = await tx.select({ count: count() }).from(adminAuditLogs).where(and(
          eq(adminAuditLogs.action, "account_recovery_email"), eq(adminAuditLogs.targetType, kind), eq(adminAuditLogs.targetId, String(id)),
          sql`${adminAuditLogs.createdAt} > NOW() - INTERVAL '15 minutes'`,
        ));
        if (Number(recent.count) >= 3) return null;
        const [created] = await tx.insert(adminAuditLogs).values({
          actorId: req.user!.id, actorEmail: req.user!.email, action: "account_recovery_email", targetType: kind, targetId: String(id),
          afterState: { delivery: "pending" }, metadata: { source: "super_admin", purpose },
        }).returning({ id: adminAuditLogs.id });
        return created;
      });
      if (!log) return res.status(429).json({ message: "Too many requests. Try again later." });
      logId = log.id;
      const setup = purpose === "welcome" ? createPasswordSetupToken() : createPasswordResetToken();
      await storage.createPasswordResetToken({ tokenHash: setup.tokenHash, userType: kind, userId: id, purpose, expiresAt: setup.expiresAt });
      let sent: boolean;
      if (purpose === "welcome") {
        const role = await storage.getAgentRole(id);
        const profile = (user as typeof agentTable.$inferSelect).agentType === "network_admin" ? "network" : role.agencyId ? "agency" : "agent";
        sent = await sendProvisionWelcomeEmail(user.email, `${user.name || ""} ${user.surname || ""}`.trim(), setup.token, language, profile);
      } else {
        sent = await sendPasswordResetEmail(user.email, user.name, setup.token, language);
      }
      await db.update(adminAuditLogs).set({ afterState: { delivery: sent ? "sent" : "failed", emailSent: sent } }).where(eq(adminAuditLogs.id, logId));
      if (!sent) return res.status(502).json({ message: "The email could not be sent" });
      res.json({ sent: true, purpose });
    } catch (error) {
      if (logId) await db.update(adminAuditLogs).set({ afterState: { delivery: "failed" } }).where(eq(adminAuditLogs.id, logId)).catch(() => {});
      if (error instanceof z.ZodError) return res.status(400).json({ message: "Invalid request" });
      console.error("Error sending account recovery email:", error);
      res.status(500).json({ message: "Could not send the access email" });
    }
  });

  app.get("/api/super-admin/roles", requireAuth, requireSuperAdmin, async (_req, res) => {
    res.json([
      { id: "super_admin", label: "Super Admin" },
      { id: "network_admin", label: "Network Admin" },
      { id: "agency_admin", label: "Agency Admin" },
      { id: "agent", label: "Agent" },
      { id: "client", label: "Client" },
    ]);
  });

  app.get("/api/super-admin/permissions/matrix", requireAuth, requireSuperAdmin, async (_req, res) => {
    res.json(SUPER_ADMIN_PERMISSION_MATRIX);
  });

  const professionalProvisioningSchema = z.object({
    kind: z.enum(["agency", "agent", "network"]),
    email: z.string().trim().email(),
    name: z.string().trim().min(2),
    surname: z.string().trim().min(2),
    agencyName: z.string().trim().min(2).optional(),
    businessType: z.enum(AGENCY_BUSINESS_TYPES).optional(),
    city: z.string().trim().min(2).optional(),
    networkName: z.string().trim().min(2).optional(),
    language: z.enum(["es", "en", "fr"]).default("es"),
  });

  app.post(
    "/api/super-admin/provision",
    requireAuth,
    requireSuperAdmin,
    requireCsrfForStateChange,
    async (req, res) => {
      const parsed = professionalProvisioningSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Datos de provisión inválidos", issues: parsed.error.flatten() });
      }
      const input = parsed.data;
      if (input.kind === "agency" && (!input.agencyName || !input.city)) {
        return res.status(400).json({ message: "agencyName y city son obligatorios para una agencia" });
      }
      if (input.kind === "agency" && !input.businessType) {
        return res.status(400).json({ message: "businessType es obligatorio para una agencia" });
      }
      if (input.kind !== "agency" && input.businessType !== undefined) {
        return res.status(400).json({ message: "businessType solo se permite para agencias" });
      }
      if (input.kind === "network" && !input.networkName) {
        return res.status(400).json({ message: "networkName es obligatorio para una red" });
      }

      try {
        const result = await provisionProfessional(input);
        const setup = createPasswordSetupToken();
        await storage.createPasswordResetToken({
          tokenHash: setup.tokenHash,
          userType: "agent",
          userId: result.agent.id,
          purpose: "welcome",
          expiresAt: setup.expiresAt,
        });
        const profile = input.kind;
        const emailSent = await (options?.sendProvisionWelcomeEmail ?? sendProvisionWelcomeEmail)(
          result.agent.email,
          `${result.agent.name || ""} ${result.agent.surname || ""}`.trim(),
          setup.token,
          input.language,
          profile,
        );
        await storage.createAdminAuditLog({
          actorId: req.user!.id,
          actorEmail: req.user!.email,
          action: "professional_provision",
          targetType: input.kind,
          targetId: String(result.agent.id),
          afterState: {
            emailSent,
            agencyId: result.agency?.id,
            networkId: result.network?.id,
          },
          metadata: { source: "super_admin", language: input.language },
        });
        return res.status(201).json({
          agentId: result.agent.id,
          agentUuid: result.agent.uuid,
          agencyId: result.agency?.id,
          networkId: result.network?.id,
          welcomeEmailSent: emailSent,
        });
      } catch (error: any) {
        if (error?.code === "BUSINESS_TYPE_REQUIRED" || error?.code === "BUSINESS_TYPE_NOT_ALLOWED") {
          return res.status(400).json({ message: error.message });
        }
        if (error?.code === "EMAIL_EXISTS") {
          return res.status(409).json({ code: "EMAIL_EXISTS", message: error.message });
        }
        console.error("Error provisioning professional:", error);
        return res.status(500).json({ message: "No se pudo crear la cuenta profesional" });
      }
    },
  );

  app.post(
    "/api/super-admin/provision/:agentId/resend-welcome",
    requireAuth,
    requireSuperAdmin,
    requireCsrfForStateChange,
    async (req, res) => {
      const agent = await storage.getAgentById(Number(req.params.agentId));
      if (!agent) return res.status(404).json({ message: "Usuario no encontrado" });
      if (isPasswordHashed(agent.password)) return res.status(400).json({ message: "La cuenta ya tiene una contraseña configurada" });
      return res.redirect(307, `/api/super-admin/users/agent/${agent.id}/recovery`);
    },
  );

  app.get("/api/super-admin/agencies", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const agenciesData = await storage.getSuperAdminAgencies({
        query: req.query.query as string | undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
      });
      res.json(agenciesData);
    } catch (error) {
      console.error("Error fetching agencies for super admin:", error);
      res.status(500).json({ message: "Error al obtener agencias" });
    }
  });

  app.get("/api/super-admin/section-visibility", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const type = req.query.type;
      if (type !== undefined && type !== "agencies" && type !== "independentAgents") {
        return res.status(400).json({ message: "Tipo de búsqueda inválido" });
      }
      const overview = await storage.getSectionVisibilityOverview(
        typeof req.query.query === "string" ? req.query.query : undefined,
        type,
      );
      res.json(overview);
    } catch (error) {
      console.error("Error fetching section visibility overview:", error);
      res.status(500).json({ message: "Error al obtener la visibilidad de secciones" });
    }
  });

  for (const targetType of ["agency", "agent"] as const) {
    const path = targetType === "agency"
      ? "/api/super-admin/agencies/:id/section-visibility"
      : "/api/super-admin/agents/:id/section-visibility";
    app.patch(path, requireAuth, requireSuperAdmin, requireCsrfForStateChange, async (req, res) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) {
          return res.status(400).json({ message: "ID inválido" });
        }
        const parsed = sectionVisibilityPatchSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ message: "Datos de visibilidad inválidos" });
        }
        const patch = parsed.data as StoredSectionVisibility;
        const updated = await db.transaction(async tx => {
          const table = targetType === "agency" ? agencyTable : agentTable;
          const [row] = await tx.select({ value: table.sectionVisibility }).from(table).where(eq(table.id, id)).for("update");
          if (!row) return undefined;
          const next = { ...(row.value || {}), ...patch };
          await tx.update(table).set({ sectionVisibility: next }).where(eq(table.id, id));
          await tx.insert(adminAuditLogs).values({
            actorId: req.user!.id, actorEmail: req.user!.email, action: "section_visibility_update",
            targetType, targetId: String(id), beforeState: { sectionVisibility: row.value },
            afterState: { changes: patch, sectionVisibility: next }, metadata: { source: "super_admin" },
          });
          return next;
        });
        if (!updated) {
          return res.status(404).json({ message: targetType === "agency" ? "Agencia no encontrada" : "Agente no encontrado" });
        }

        res.json({ id, sectionVisibility: updated });
      } catch (error) {
        console.error("Error updating section visibility:", error);
        res.status(500).json({ message: "Error al actualizar la visibilidad de secciones" });
      }
    });
  }

  app.get("/api/super-admin/listings", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const result = await storage.getSuperAdminListings({
        moderationStatus: req.query.moderationStatus as string | undefined,
        operationType: req.query.operationType as string | undefined,
        location: req.query.location as string | undefined,
        query: req.query.query as string | undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
      });
      res.json(result);
    } catch (error) {
      console.error("Error fetching listings for super admin:", error);
      res.status(500).json({ message: "Error al obtener listados" });
    }
  });

  app.get("/api/super-admin/moderation/queue", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const page = Math.max(1, Math.min(100000, Number(req.query.page) || 1));
      const pageSize = 20;
      const filter = String(req.query.filter || "all");
      const query = String(req.query.query || "").trim().slice(0, 100);
      const content = and(sql`${propertyTable.moderationRevision} IS NOT NULL`, sql`${propertyTable.moderationStatus} IN ('flagged', 'scan_error', 'rejected')`);
      const fraud = sql`${propertyTable.fraudCount} > ${propertyTable.fraudReviewedCount}`;
      const kind = filter === "content" ? content : filter === "fraud" ? fraud : or(content, fraud);
      const where = and(eq(propertyTable.isDraft, false), kind, query ? sql`${propertyTable.title} ILIKE ${`%${query}%`}` : undefined);
      const [items, [total]] = await Promise.all([
        db.select().from(propertyTable).where(where).orderBy(desc(propertyTable.createdAt)).limit(pageSize).offset((page - 1) * pageSize),
        db.select({ count: count() }).from(propertyTable).where(where),
      ]);
      res.set("Cache-Control", "private, no-store");
      res.json({ items, total: Number(total.count), page, pageSize });
    } catch (error) {
      console.error("Error fetching moderation queue:", error);
      res.status(500).json({ message: "Error al obtener cola de moderación" });
    }
  });

  app.post("/api/super-admin/properties/:uuid/dismiss-fraud", requireAuth, requireSuperAdmin, requireCsrfForStateChange, async (req, res) => {
    try {
      const { total, reviewed } = z.object({
        total: z.number().int().nonnegative(),
        reviewed: z.number().int().nonnegative(),
      }).parse(req.body);
      if (total <= reviewed) return res.status(400).json({ message: "No open reports to dismiss" });
      const updated = await db.transaction(async tx => {
        const [result] = await tx.update(propertyTable)
          .set({ fraudReviewedCount: total })
          .where(and(
            eq(propertyTable.uuid, req.params.uuid),
            eq(propertyTable.fraudCount, total),
            eq(propertyTable.fraudReviewedCount, reviewed),
          )).returning({ uuid: propertyTable.uuid });
        if (!result) return null;
        await tx.insert(adminAuditLogs).values({
          actorId: req.user!.id,
          actorEmail: req.user!.email,
          action: "property_fraud_reports_dismissed",
          targetType: "property",
          targetId: result.uuid,
          beforeState: { totalReports: total, reviewedReports: reviewed },
          afterState: { totalReports: total, reviewedReports: total },
          metadata: { source: "super_admin" },
        });
        return result;
      });
      if (!updated) return res.status(409).json({ message: "Reports changed; refresh before reviewing them" });
      res.json({ dismissed: total - reviewed });
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: "Invalid report counts" });
      console.error("Error dismissing fraud reports:", error);
      res.status(500).json({ message: "Could not dismiss reports" });
    }
  });

  app.post("/api/super-admin/properties/:uuid/retry-screening", requireAuth, requireSuperAdmin, requireCsrfForStateChange, async (req, res) => {
    try {
      const { revision } = z.object({ revision: z.string().uuid() }).parse(req.body);
      const updated = await retryFailedScreening(req.params.uuid, revision, req.user!);
      if (!updated) return res.status(409).json({ message: "The property changed; refresh before retrying" });
      res.json(await submitPropertyForScreening(updated));
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: "Invalid revision" });
      console.error("Error retrying screening:", error);
      res.status(500).json({ message: "Could not retry screening" });
    }
  });

  app.patch(
    "/api/super-admin/listings/:uuid/moderation",
    requireAuth,
    requireSuperAdmin,
    requireCsrfForStateChange,
    async (req, res) => {
      try {
        const uuid = req.params.uuid;
        const moderationStatus = String(req.body?.moderationStatus || "").trim().toLowerCase();
        const moderationReason = req.body?.moderationReason ?? null;
        if (!["pending", "approved", "rejected"].includes(moderationStatus)) {
          return res.status(400).json({ message: "Estado de moderación inválido" });
        }

        const current = await storage.getPropertyByUuid(uuid);
        if (!current) return res.status(404).json({ message: "Listado no encontrado" });
        const contentReview = !!current.moderationRevision && ["flagged", "scan_error", "rejected"].includes(current.moderationStatus);
        const fraudRejection = moderationStatus === "rejected" && pendingFraudReports(current.fraudCount, current.fraudReviewedCount) > 0 && current.moderationStatus !== "scanning";
        if (!["approved", "rejected"].includes(moderationStatus) || (!contentReview && !fraudRejection)) {
          return res.status(409).json({ message: "This listing is not awaiting review" });
        }
        if ((req.body?.moderationRevision ?? null) !== current.moderationRevision) {
          return res.status(409).json({ message: "The listing changed; refresh before reviewing it" });
        }
        const revisionMatch = current.moderationRevision
          ? eq(propertyTable.moderationRevision, current.moderationRevision)
          : sql`${propertyTable.moderationRevision} IS NULL`;
        const updated = await db.transaction(async tx => {
          const [result] = await tx.update(propertyTable).set({
          moderationStatus,
          moderationReason,
          moderationFlaggedItems: moderationStatus === "approved" ? [] : current.moderationFlaggedItems,
          moderationRevision: current.moderationRevision ?? randomUUID(),
          moderationRequestedActive: current.moderationRequestedActive ?? current.isActive,
          moderatedBy: req.user!.id,
          moderatedAt: new Date(),
          isActive: moderationStatus === "approved" ? (current.moderationRequestedActive ?? current.isActive) : false,
          }).where(and(eq(propertyTable.uuid, uuid), revisionMatch, eq(propertyTable.moderationStatus, current.moderationStatus))).returning();
          if (!result) return undefined;
          await tx.insert(adminAuditLogs).values({
            actorId: req.user!.id, actorEmail: req.user!.email, action: "listing_moderation_update",
            targetType: "property", targetId: uuid,
            beforeState: { moderationStatus: current.moderationStatus, moderationReason: current.moderationReason, moderationFlaggedItems: current.moderationFlaggedItems },
            afterState: { moderationStatus, moderationReason }, metadata: { source: "super_admin" },
          });
          return result;
        });
        cache.clearPropertyCaches();
        if (!updated) {
          return res.status(409).json({ message: "The listing changed; refresh before reviewing it" });
        }

        res.json(updated);
      } catch (error) {
        console.error("Error moderating listing:", error);
        res.status(500).json({ message: "Error al actualizar moderación" });
      }
    },
  );

  app.get("/api/super-admin/search", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const query = String(req.query.q || "").trim();
      if (!query) {
        return res.json({ users: [], listings: [], agencies: [] });
      }

      const result = await storage.superAdminGlobalSearch({
        query,
        entity: req.query.entity as "users" | "listings" | "agencies" | undefined,
        role: req.query.role as string | undefined,
        status: req.query.status as string | undefined,
        location: req.query.location as string | undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
      });
      res.json(result);
    } catch (error) {
      console.error("Error performing super admin search:", error);
      res.status(500).json({ message: "Error en búsqueda global" });
    }
  });

  // =============================================================================
  // NETWORK (FRANCHISE) MANAGEMENT ROUTES
  // =============================================================================

  // Get network by identifier (UUID or slug)
  app.get("/api/networks/:identifier", async (req, res) => {
    try {
      const { identifier } = req.params;
      
      // Try UUID first, then slug
      let network = await storage.getNetworkByUuid(identifier);
      if (!network) {
        network = await storage.getNetworkBySlug(identifier);
      }
      
      if (!network) {
        return res.status(404).json({ error: "Red no encontrada" });
      }
      
      res.json(network);
    } catch (error) {
      console.error("Error getting network:", error);
      res.status(500).json({ error: "Error al obtener la red" });
    }
  });

  // Get network stats
  app.get("/api/networks/:identifier/stats", async (req, res) => {
    try {
      const { identifier } = req.params;
      
      let network = await storage.getNetworkByUuid(identifier);
      if (!network) {
        network = await storage.getNetworkBySlug(identifier);
      }
      
      if (!network) {
        return res.status(404).json({ error: "Red no encontrada" });
      }
      
      const stats = await storage.getNetworkStats(network.id);
      res.json(stats);
    } catch (error) {
      console.error("Error getting network stats:", error);
      res.status(500).json({ error: "Error al obtener estadísticas" });
    }
  });

  // Get agencies in network
  app.get("/api/networks/:identifier/agencies", async (req, res) => {
    try {
      const { identifier } = req.params;
      
      let network = await storage.getNetworkByUuid(identifier);
      if (!network) {
        network = await storage.getNetworkBySlug(identifier);
      }
      
      if (!network) {
        return res.status(404).json({ error: "Red no encontrada" });
      }
      
      const networkAgencies = await storage.getAgenciesByNetwork(network.id);
      res.json(await publicAgencyList(networkAgencies));
    } catch (error) {
      console.error("Error getting network agencies:", error);
      res.status(500).json({ error: "Error al obtener agencias" });
    }
  });

  // Get agents in network
  app.get("/api/networks/:identifier/agents", async (req, res) => {
    try {
      const { identifier } = req.params;
      
      let network = await storage.getNetworkByUuid(identifier);
      if (!network) {
        network = await storage.getNetworkBySlug(identifier);
      }
      
      if (!network) {
        return res.status(404).json({ error: "Red no encontrada" });
      }
      
      const networkAgents = await storage.getAgentsByNetwork(network.id);
      
      // Remove sensitive data from agents
      const safeAgents = await publicAgentList(networkAgents);
      res.json(safeAgents);
    } catch (error) {
      console.error("Error getting network agents:", error);
      res.status(500).json({ error: "Error al obtener agentes" });
    }
  });

  // Update network (network admin only)
  app.patch("/api/networks/:id", requireAuth, async (req, res) => {
    try {
      const networkId = parseInt(req.params.id);
      const user = req.user;
      
      // Verify user is network admin with access to this network
      if (!user || user.agentType !== 'network_admin' || user.networkId !== networkId) {
        return res.status(403).json({ error: "Acceso denegado" });
      }
      
      const updatedNetwork = await storage.updateNetwork(networkId, req.body);
      res.json(updatedNetwork);
    } catch (error) {
      console.error("Error updating network:", error);
      res.status(500).json({ error: "Error al actualizar la red" });
    }
  });

  // Attach agency to network (network admin only)
  app.post("/api/networks/:id/agencies/:agencyId", requireAuth, async (req, res) => {
    try {
      const networkId = parseInt(req.params.id);
      const agencyId = parseInt(req.params.agencyId);
      const user = req.user;
      
      // Verify user is network admin with access to this network
      if (!user || user.agentType !== 'network_admin' || user.networkId !== networkId) {
        return res.status(403).json({ error: "Acceso denegado" });
      }
      
      // Verify agency exists
      const agency = await storage.getAgencyById(agencyId);
      if (!agency) {
        return res.status(404).json({ error: "Agencia no encontrada" });
      }
      
      // Check if agency already belongs to a network
      if (agency.networkId) {
        return res.status(400).json({ error: "Esta agencia ya pertenece a una red" });
      }
      
      const updatedAgency = await storage.attachAgencyToNetwork(agencyId, networkId);
      res.json(updatedAgency);
    } catch (error) {
      console.error("Error attaching agency to network:", error);
      res.status(500).json({ error: "Error al vincular la agencia" });
    }
  });

  // Detach agency from network (network admin only)
  app.delete("/api/networks/:id/agencies/:agencyId", requireAuth, async (req, res) => {
    try {
      const networkId = parseInt(req.params.id);
      const agencyId = parseInt(req.params.agencyId);
      const user = req.user;
      
      // Verify user is network admin with access to this network
      if (!user || user.agentType !== 'network_admin' || user.networkId !== networkId) {
        return res.status(403).json({ error: "Acceso denegado" });
      }
      
      // Verify agency belongs to this network
      const agency = await storage.getAgencyById(agencyId);
      if (!agency || agency.networkId !== networkId) {
        return res.status(404).json({ error: "Agencia no encontrada en esta red" });
      }
      
      const updatedAgency = await storage.detachAgencyFromNetwork(agencyId);
      res.json(updatedAgency);
    } catch (error) {
      console.error("Error detaching agency from network:", error);
      res.status(500).json({ error: "Error al desvincular la agencia" });
    }
  });

  // Create new agency under network (network admin only)
  app.post("/api/network-admin/agencies", requireAuth, requireCsrfForStateChange, async (req, res) => {
    try {
      const sessionUser = req.user;
      
      if (!sessionUser || sessionUser.agentType !== 'network_admin' || !sessionUser.networkId) {
        return res.status(403).json({ error: "No eres administrador de red" });
      }
      
      // Fetch full user for networkId (session has it now)
      const networkId = sessionUser.networkId;
      
      const { name, city } = req.body;
      
      if (!name || name.trim().length === 0) {
        return res.status(400).json({ error: "El nombre de la agencia es obligatorio" });
      }
      
      // Generate a unique slug
      const baseSlug = name.toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
      
      let slug = baseSlug;
      let counter = 1;
      while ((await db.select({ id: agencyTable.id }).from(agencyTable).where(eq(agencyTable.slug, slug))).length > 0) {
        slug = `${baseSlug}-${counter}`;
        counter++;
      }
      
      // Create the agency
      const newAgency = await storage.createAgency({
        agencyName: name.trim(),
        city: city?.trim() || null,
        slug,
        networkId: networkId,
      });
      
      res.status(201).json(newAgency);
    } catch (error) {
      console.error("Error creating agency:", error);
      res.status(500).json({ error: "Error al crear la agencia" });
    }
  });

  // Get network admin's network data (for dashboard)
  app.get("/api/network-admin/network", requireAuth, async (req, res) => {
    try {
      const sessionUser = req.user;
      
      if (!sessionUser || sessionUser.agentType !== 'network_admin' || !sessionUser.networkId) {
        return res.status(403).json({ error: "No eres administrador de red" });
      }
      
      const network = await storage.getNetworkById(sessionUser.networkId);
      if (!network) {
        return res.status(404).json({ error: "Red no encontrada" });
      }
      
      const stats = await storage.getNetworkStats(network.id);
      const networkAgencies = await storage.getAgenciesByNetwork(network.id);
      
      res.json({
        network,
        stats,
        agencies: networkAgencies
      });
    } catch (error) {
      console.error("Error getting network admin data:", error);
      res.status(500).json({ error: "Error al obtener datos de la red" });
    }
  });

  // Get network management data by networkId (combines network info, agencies, stats)
  app.get("/api/networks/:networkId/management", requireAuth, async (req, res) => {
    try {
      const networkId = parseInt(req.params.networkId);
      const user = req.user;
      
      // Verify user has access to this network
      if (!user || user.agentType !== 'network_admin' || user.networkId !== networkId) {
        console.log('Network management access denied:', { 
          userId: user?.id, 
          agentType: user?.agentType, 
          networkId: user?.networkId, 
          requestedNetworkId: networkId 
        });
        return res.status(403).json({ error: "Acceso denegado" });
      }
      
      const network = await storage.getNetworkById(networkId);
      if (!network) {
        return res.status(404).json({ error: "Red no encontrada" });
      }
      
      const stats = await storage.getNetworkStats(network.id);
      const agencies = await storage.getAgenciesByNetwork(network.id);
      
      // Add agent and property counts to each agency
      const agenciesWithCounts = await Promise.all(
        agencies.map(async (agency) => {
          const agentCount = await storage.getAgencyAgentCount(agency.id);
          const propertyCount = await storage.getAgencyPropertyCount(agency.id);
          return {
            ...agency,
            agentCount,
            propertyCount
          };
        })
      );
      
      // Transform stats to match frontend expectations
      res.json({
        ...network,
        agencies: agenciesWithCounts,
        stats: {
          totalAgencies: stats.agencies,
          totalAgents: stats.agents,
          totalProperties: stats.properties,
          totalClients: stats.totalClients
        }
      });
    } catch (error) {
      console.error("Error getting network management data:", error);
      res.status(500).json({ error: "Error al obtener datos de gestión de la red" });
    }
  });

  // Search for agencies not in any network (for adding to network)
  app.get("/api/networks/available-agencies/:query", requireAuth, async (req, res) => {
    try {
      const { query } = req.params;
      const user = req.user;
      
      // Only network admins can search for available agencies
      if (!user || user.agentType !== 'network_admin') {
        return res.status(403).json({ error: "Acceso denegado" });
      }
      
      // Search for agencies without a network
      const agencies = await storage.searchAgenciesWithoutNetwork(query);
      res.json(agencies);
    } catch (error) {
      console.error("Error searching available agencies:", error);
      res.status(500).json({ error: "Error al buscar agencias disponibles" });
    }
  });

  // ===== Property Management Routes =====

  // Documents stay ungated: the client detail page also uses them.
  app.use(
    [
      "/api/properties/:uuid/management-status",
      "/api/properties/:uuid/contracts",
      "/api/properties/:uuid/payments",
      "/api/properties/:uuid/incidents",
      "/api/properties/:uuid/communications",
      "/api/properties/:uuid/history",
    ],
    requireAuth,
    requireSection("propertyManager"),
  );

  // 1. Property Management Status
  app.patch("/api/properties/:uuid/management-status", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const { status } = req.body;
      const validStatuses = ["Creada", "Activa", "Reservada", "Alquilada", "Inactiva", "Vendida", "En reforma"];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: "Estado no válido" });
      }

      const property = await storage.getPropertyByUuid(uuid);
      if (!property) return res.status(404).json({ error: "Propiedad no encontrada" });

      const oldStatus = property.managementStatus;
      const updated = await storage.updatePropertyManagementStatus(uuid, status);

      await storage.createPropertyHistory({
        propertyUuid: uuid,
        eventType: "status_change",
        title: "Cambio de estado",
        description: `De "${oldStatus}" a "${status}"`,
        performedBy: req.user?.name || "Usuario Actual",
      });

      res.json(updated);
    } catch (error) {
      console.error("Error updating management status:", error);
      res.status(500).json({ error: "Error al actualizar el estado" });
    }
  });

  // 2. Property Contracts CRUD
  app.get("/api/properties/:uuid/contracts", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const contracts = await storage.getPropertyContracts(uuid);
      res.json(contracts);
    } catch (error) {
      console.error("Error fetching contracts:", error);
      res.status(500).json({ error: "Error al obtener los contratos" });
    }
  });

  app.get("/api/properties/:uuid/contracts/active", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const contract = await storage.getActivePropertyContract(uuid);
      res.json(contract || null);
    } catch (error) {
      console.error("Error fetching active contract:", error);
      res.status(500).json({ error: "Error al obtener el contrato activo" });
    }
  });

  app.post("/api/properties/:uuid/contracts", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const { tenantName, tenantEmail, tenantPhone, tenantId, duration, startDate, endDate, rentPrice, guarantee } = req.body;

      if (!tenantName || !duration || !startDate || !endDate || rentPrice === undefined) {
        return res.status(400).json({ error: "Faltan campos obligatorios: tenantName, duration, startDate, endDate, rentPrice" });
      }

      const contract = await storage.createPropertyContract({
        propertyUuid: uuid,
        tenantName,
        tenantEmail: tenantEmail || null,
        tenantPhone: tenantPhone || null,
        tenantId: tenantId || null,
        duration,
        startDate,
        endDate,
        rentPrice,
        guarantee: guarantee || null,
        isActive: true,
      });

      await storage.createPropertyHistory({
        propertyUuid: uuid,
        eventType: "contract",
        title: "Contrato de alquiler configurado",
        description: `Inquilino: ${tenantName}, Duración: ${duration}`,
        performedBy: req.user?.name || "Usuario Actual",
      });

      res.status(201).json(contract);
    } catch (error) {
      console.error("Error creating contract:", error);
      res.status(500).json({ error: "Error al crear el contrato" });
    }
  });

  app.patch("/api/properties/:uuid/contracts/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      const updated = await storage.updatePropertyContract(parseInt(id), req.body);
      if (!updated) return res.status(404).json({ error: "Contrato no encontrado" });
      res.json(updated);
    } catch (error) {
      console.error("Error updating contract:", error);
      res.status(500).json({ error: "Error al actualizar el contrato" });
    }
  });

  // 3. Property Payments CRUD
  app.get("/api/properties/:uuid/payments", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const payments = await storage.getPropertyPayments(uuid);
      res.json(payments);
    } catch (error) {
      console.error("Error fetching payments:", error);
      res.status(500).json({ error: "Error al obtener los pagos" });
    }
  });

  app.post("/api/properties/:uuid/payments", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const { concept, amount, status, addToHistory, paymentDate, contractId } = req.body;

      if (!concept || amount === undefined || !status) {
        return res.status(400).json({ error: "Faltan campos obligatorios: concept, amount, status" });
      }

      const payment = await storage.createPropertyPayment({
        propertyUuid: uuid,
        concept,
        amount,
        status,
        addToHistory: addToHistory || false,
        paymentDate: paymentDate || new Date().toISOString().split('T')[0],
        contractId: contractId || null,
      });

      if (addToHistory) {
        await storage.createPropertyHistory({
          propertyUuid: uuid,
          eventType: "payment",
          title: concept,
          description: `${amount}€ - ${status}`,
          performedBy: req.user?.name || "Usuario Actual",
        });
      }

      res.status(201).json(payment);
    } catch (error) {
      console.error("Error creating payment:", error);
      res.status(500).json({ error: "Error al crear el pago" });
    }
  });

  app.patch("/api/properties/:uuid/payments/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid, id } = req.params;
      const { addToHistory, ...updateData } = req.body;

      const existing = await storage.updatePropertyPayment(parseInt(id), updateData);
      if (!existing) return res.status(404).json({ error: "Pago no encontrado" });

      if (addToHistory) {
        await storage.createPropertyHistory({
          propertyUuid: uuid,
          eventType: "payment",
          title: `Pago actualizado: ${existing.concept}`,
          description: `${existing.amount}€ - ${existing.status}`,
          performedBy: req.user?.name || "Usuario Actual",
        });
      } else {
        const history = await storage.getPropertyHistory(uuid);
        const relatedEntry = history.find(
          (h) => h.eventType === "payment" && h.title.includes(existing.concept)
        );
        if (relatedEntry) {
          await storage.deletePropertyHistory(relatedEntry.id);
        }
      }

      res.json(existing);
    } catch (error) {
      console.error("Error updating payment:", error);
      res.status(500).json({ error: "Error al actualizar el pago" });
    }
  });

  app.delete("/api/properties/:uuid/payments/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      await storage.deletePropertyPayment(parseInt(id));
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting payment:", error);
      res.status(500).json({ error: "Error al eliminar el pago" });
    }
  });

  // 4. Property Documents CRUD
  app.get("/api/properties/:uuid/documents", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const documents = await storage.getPropertyDocuments(uuid);
      res.json(documents);
    } catch (error) {
      console.error("Error fetching documents:", error);
      res.status(500).json({ error: "Error al obtener los documentos" });
    }
  });

  app.post("/api/properties/:uuid/documents", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const { documentType, fileName, fileUrl } = req.body;

      if (!documentType || !fileName || !fileUrl) {
        return res.status(400).json({ error: "Faltan campos obligatorios: documentType, fileName, fileUrl" });
      }

      const { fileSize, uploadDate } = req.body;
      const document = await storage.createPropertyDocument({
        propertyUuid: uuid,
        documentType,
        fileName,
        fileUrl,
        fileSize: fileSize || null,
        uploadDate: uploadDate || new Date().toISOString().split('T')[0],
      });
      if (!document) return res.status(409).json({ error: "Se alcanzó el límite de documentos de esta propiedad" });
      const session = (req as any).session;
      if (Array.isArray(session?.pendingDocumentUploads)) {
        session.pendingDocumentUploads = session.pendingDocumentUploads.filter((pending: string) => pending !== fileUrl);
      }

      res.status(201).json(document);
    } catch (error) {
      console.error("Error creating document:", error);
      res.status(500).json({ error: "Error al crear el documento" });
    }
  });

  app.delete("/api/properties/:uuid/documents/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      const deleted = await storage.deletePropertyDocument(parseInt(id));
      if (!deleted) return res.status(404).json({ error: "Documento no encontrado" });
      if (deleted.fileUrl) {
        await new ObjectStorageService().deleteStoredDocument(deleted.fileUrl).catch((cleanupError) => {
          console.error("Error deleting stored document:", cleanupError);
        });
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting document:", error);
      res.status(500).json({ error: "Error al eliminar el documento" });
    }
  });

  // 5. Property Incidents CRUD
  app.get("/api/properties/:uuid/incidents", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const incidents = await storage.getPropertyIncidents(uuid);
      const incidentsWithLastUpdate = await Promise.all(
        incidents.map(async (incident) => {
          const updates = await storage.getIncidentUpdates(incident.id);
          const lastUpdate = updates.length > 0 ? updates[0] : null;
          return { ...incident, lastUpdate };
        })
      );
      res.json(incidentsWithLastUpdate);
    } catch (error) {
      console.error("Error fetching incidents:", error);
      res.status(500).json({ error: "Error al obtener las incidencias" });
    }
  });

  app.post("/api/properties/:uuid/incidents", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const { title, status, priority, description } = req.body;

      if (!title || !status || !priority) {
        return res.status(400).json({ error: "Faltan campos obligatorios: title, status, priority" });
      }
      const incident = await storage.createPropertyIncident({
        propertyUuid: uuid,
        title,
        status,
        priority,
        description: description || null,
      });

      await storage.createPropertyHistory({
        propertyUuid: uuid,
        eventType: "incident",
        title,
        description: `${status} - Prioridad: ${priority}`,
        performedBy: req.user?.name || "Usuario Actual",
      });

      res.status(201).json(incident);
    } catch (error) {
      console.error("Error creating incident:", error);
      res.status(500).json({ error: "Error al crear la incidencia" });
    }
  });

  app.patch("/api/properties/:uuid/incidents/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      const updated = await storage.updatePropertyIncident(parseInt(id), req.body);
      if (!updated) return res.status(404).json({ error: "Incidencia no encontrada" });
      res.json(updated);
    } catch (error) {
      console.error("Error updating incident:", error);
      res.status(500).json({ error: "Error al actualizar la incidencia" });
    }
  });

  app.delete("/api/properties/:uuid/incidents/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      await storage.deletePropertyIncident(parseInt(id));
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting incident:", error);
      res.status(500).json({ error: "Error al eliminar la incidencia" });
    }
  });

  app.get("/api/incidents/:id/updates", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      const updates = await storage.getIncidentUpdates(parseInt(id));
      res.json(updates);
    } catch (error) {
      console.error("Error fetching incident updates:", error);
      res.status(500).json({ error: "Error al obtener las actualizaciones" });
    }
  });

  app.post("/api/incidents/:id/updates", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      const { comment, newStatus, newPriority } = req.body;

      if (!comment || comment.trim().length < 5) {
        return res.status(400).json({ error: "El comentario debe tener al menos 5 caracteres" });
      }

      const updateData: any = {
        incidentId: parseInt(id),
        comment: comment.trim(),
        performedBy: req.user?.name || "Usuario Actual",
      };
      if (newStatus) updateData.newStatus = newStatus;
      if (newPriority) updateData.newPriority = newPriority;

      const update = await storage.createIncidentUpdate(updateData);

      const incidentPatch: any = {};
      if (newStatus) incidentPatch.status = newStatus;
      if (newPriority) incidentPatch.priority = newPriority;
      if (Object.keys(incidentPatch).length > 0) {
        await storage.updatePropertyIncident(parseInt(id), incidentPatch);
      }

      res.status(201).json(update);
    } catch (error) {
      console.error("Error creating incident update:", error);
      res.status(500).json({ error: "Error al crear la actualización" });
    }
  });

  // 6. Property Communications CRUD
  app.get("/api/properties/:uuid/communications", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const communications = await storage.getPropertyCommunications(uuid);
      res.json(communications);
    } catch (error) {
      console.error("Error fetching communications:", error);
      res.status(500).json({ error: "Error al obtener las comunicaciones" });
    }
  });

  app.post("/api/properties/:uuid/communications", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const { title, communicationType, relevantDate, addToHistory, addToCalendar, description, agentId } = req.body;

      if (!title || !communicationType || !relevantDate) {
        return res.status(400).json({ error: "Faltan campos obligatorios: title, communicationType, relevantDate" });
      }
      const communication = await storage.createPropertyCommunication({
        propertyUuid: uuid,
        title,
        communicationType,
        relevantDate,
        description: description || null,
        addToCalendar: addToCalendar || false,
        addToHistory: addToHistory || false,
        agentId: agentId || null,
      });

      if (addToHistory) {
        await storage.createPropertyHistory({
          propertyUuid: uuid,
          eventType: "communication",
          title: "Nueva comunicación registrada",
          description: title,
          performedBy: req.user?.name || "Usuario Actual",
        });
      }

      if (addToCalendar) {
        const property = await storage.getPropertyByUuid(uuid);
        if (property?.agentId) {
          await storage.createAgentEvent({
            agentId: property.agentId,
            status: "scheduled",
            eventType: communicationType,
            eventDate: relevantDate,
            eventTime: "09:00",
            comments: `${title}${description ? ' - ' + description : ''}`,
            propertyUuid: uuid,
          });
        }
      }

      res.status(201).json(communication);
    } catch (error) {
      console.error("Error creating communication:", error);
      res.status(500).json({ error: "Error al crear la comunicación" });
    }
  });

  app.patch("/api/properties/:uuid/communications/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      const updated = await storage.updatePropertyCommunication(parseInt(id), req.body);
      if (!updated) return res.status(404).json({ error: "Comunicación no encontrada" });
      res.json(updated);
    } catch (error) {
      console.error("Error updating communication:", error);
      res.status(500).json({ error: "Error al actualizar la comunicación" });
    }
  });

  app.delete("/api/properties/:uuid/communications/:id", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { id } = req.params;
      const deleted = await storage.deletePropertyCommunication(parseInt(id));
      if (!deleted) return res.status(404).json({ error: "Comunicación no encontrada" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting communication:", error);
      res.status(500).json({ error: "Error al eliminar la comunicación" });
    }
  });

  // 7. Property History
  app.get("/api/properties/:uuid/history", requireAuth, requireAgentUser, async (req, res) => {
    try {
      const { uuid } = req.params;
      const history = await storage.getPropertyHistory(uuid);
      res.json(history);
    } catch (error) {
      console.error("Error fetching property history:", error);
      res.status(500).json({ error: "Error al obtener el historial" });
    }
  });

  // ============================================================
  // Work Sessions (Control de jornada)
  // ============================================================
  const todayString = (date = new Date()): string => {
    // YYYY-MM-DD in local server time
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };

  app.use("/api/work-sessions", requireAuth, requireSection("workdayControl"));
  app.use(["/api/absence-approvers", "/api/absence-requests"], requireAuth, requireSection("absenceControl"));

  app.get("/api/work-sessions/today", requireAuth, async (req, res) => {
    try {
      const session = await storage.getWorkSessionForDate(req.user!.id, todayString());
      res.json({ session: session ?? null, today: todayString() });
    } catch (error) {
      console.error("Error fetching today work session:", error);
      res.status(500).json({ message: "Error al obtener la jornada de hoy" });
    }
  });

  const errorMessage = (error: unknown, fallback: string): string =>
    error instanceof Error && error.message ? error.message : fallback;

  app.post("/api/work-sessions/clock-in", requireAuth, async (req, res) => {
    try {
      const now = new Date();
      const session = await storage.clockInWorkSession(req.user!.id, todayString(now), now);
      res.status(201).json(session);
    } catch (error: unknown) {
      console.error("Error clocking in:", error);
      res.status(400).json({ message: errorMessage(error, "No se pudo fichar la entrada") });
    }
  });

  app.post("/api/work-sessions/break-start", requireAuth, async (req, res) => {
    try {
      const now = new Date();
      const session = await storage.startWorkSessionBreak(req.user!.id, todayString(now), now);
      res.json(session);
    } catch (error: unknown) {
      console.error("Error starting break:", error);
      res.status(400).json({ message: errorMessage(error, "No se pudo iniciar la pausa") });
    }
  });

  app.post("/api/work-sessions/break-end", requireAuth, async (req, res) => {
    try {
      const now = new Date();
      const session = await storage.endWorkSessionBreak(req.user!.id, todayString(now), now);
      res.json(session);
    } catch (error: unknown) {
      console.error("Error ending break:", error);
      res.status(400).json({ message: errorMessage(error, "No se pudo finalizar la pausa") });
    }
  });

  app.post("/api/work-sessions/clock-out", requireAuth, async (req, res) => {
    try {
      const now = new Date();
      const session = await storage.clockOutWorkSession(req.user!.id, todayString(now), now);
      res.json(session);
    } catch (error: unknown) {
      console.error("Error clocking out:", error);
      res.status(400).json({ message: errorMessage(error, "No se pudo fichar la salida") });
    }
  });

  app.get("/api/work-sessions/team", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isAdmin) {
        return res.status(403).json({ message: "Solo los administradores pueden ver el equipo" });
      }
      const agencyId = req.user!.agencyId;
      if (!agencyId) {
        return res.status(400).json({ message: "Tu cuenta no está asociada a una agencia" });
      }
      const dateParam = (req.query.date as string | undefined)?.trim();
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      const workDate = dateParam && dateRegex.test(dateParam) ? dateParam : todayString();
      const rows = await storage.getTeamWorkSessionsForDate(agencyId, workDate);
      res.json({ workDate, rows });
    } catch (error) {
      console.error("Error fetching team work sessions:", error);
      res.status(500).json({ message: "Error al obtener la jornada del equipo" });
    }
  });

  app.get("/api/work-sessions/members", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isAdmin) {
        return res.status(403).json({ message: "Solo los administradores pueden ver el equipo" });
      }
      const agencyId = req.user!.agencyId;
      if (!agencyId) {
        return res.json({ members: [] });
      }
      const members = await storage.getAgencyMembersBasic(agencyId);
      res.json({ members });
    } catch (error) {
      console.error("Error fetching work-sessions members:", error);
      res.status(500).json({ message: "Error al obtener los miembros del equipo" });
    }
  });

  app.get("/api/work-sessions/history", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isAdmin) {
        return res.status(403).json({ message: "Solo los administradores pueden ver el historial" });
      }
      const agentIdParam = req.query.agentId as string | undefined;
      const agentId = agentIdParam ? parseInt(agentIdParam, 10) : NaN;
      if (!agentId || isNaN(agentId)) {
        return res.status(400).json({ message: "agentId inválido" });
      }
      const page = Math.max(1, parseInt((req.query.page as string | undefined) ?? "1", 10) || 1);
      const pageSize = Math.min(50, Math.max(1, parseInt((req.query.pageSize as string | undefined) ?? "10", 10) || 10));
      const { rows, total } = await storage.listWorkSessionsByAgent(agentId, page, pageSize);
      res.json({ rows, total, page, pageSize });
    } catch (error) {
      console.error("Error fetching work session history:", error);
      res.status(500).json({ message: "Error al obtener el historial de jornadas" });
    }
  });

  // ============================================================
  // Absence Approval Assignments
  // ============================================================

  app.get("/api/absence-approvers", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isAdmin) {
        return res.status(403).json({ message: "Solo los administradores pueden ver las asignaciones" });
      }
      const agencyId = req.user!.agencyId;
      if (!agencyId) return res.json({ assignments: [], members: [] });
      const [assignments, members] = await Promise.all([
        storage.getAbsenceApprovalAssignments(agencyId),
        storage.getAgencyMembersBasic(agencyId),
      ]);
      res.json({ assignments, members });
    } catch (error) {
      console.error("Error fetching absence approvers:", error);
      res.status(500).json({ message: "Error al obtener las asignaciones" });
    }
  });

  app.put("/api/absence-approvers/:agentId", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isAdmin) {
        return res.status(403).json({ message: "Solo los administradores pueden cambiar las asignaciones" });
      }
      const agencyId = req.user!.agencyId;
      if (!agencyId) {
        return res.status(400).json({ message: "Tu cuenta no está asociada a una agencia" });
      }
      const agentId = parseInt(req.params.agentId, 10);
      if (isNaN(agentId)) {
        return res.status(400).json({ message: "agentId inválido" });
      }
      const { approverId } = req.body as { approverId: number | null };
      const approverIdVal = approverId === null || approverId === undefined ? null : Number(approverId);
      const assignment = await storage.setAbsenceApprovalAssignment(agencyId, agentId, approverIdVal);
      res.json(assignment);
    } catch (error) {
      console.error("Error setting absence approver:", error);
      res.status(500).json({ message: "Error al guardar la asignación" });
    }
  });

  // ============================================================
  // Absence Requests (Control de ausencias)
  // ============================================================
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  const createAbsenceSchema = z
    .object({
      startDate: z.string().regex(dateRegex, "Fecha de inicio inválida"),
      endDate: z.string().regex(dateRegex, "Fecha de fin inválida"),
      reason: z.enum(["vacaciones", "remoto", "baja_laboral"]),
    })
    .refine((d) => d.startDate <= d.endDate, {
      message: "La fecha de inicio debe ser anterior o igual a la fecha de fin",
      path: ["endDate"],
    });

  const reviewAbsenceSchema = z.object({
    status: z.enum(["approved", "rejected"]),
  });

  app.get("/api/absence-requests/mine", requireAuth, async (req, res) => {
    try {
      const rows = await storage.getAbsenceRequestsByAgent(req.user!.id);
      res.json({ rows });
    } catch (error) {
      console.error("Error fetching own absence requests:", error);
      res.status(500).json({ message: "Error al obtener tus solicitudes" });
    }
  });

  app.post("/api/absence-requests", requireAuth, async (req, res) => {
    try {
      const parsed = createAbsenceSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: parsed.error.errors[0]?.message ?? "Datos inválidos",
        });
      }
      const request = await storage.createAbsenceRequest({
        agentId: req.user!.id,
        agencyId: req.user!.agencyId ?? null,
        startDate: parsed.data.startDate,
        endDate: parsed.data.endDate,
        reason: parsed.data.reason,
      });
      res.status(201).json(request);
    } catch (error: unknown) {
      console.error("Error creating absence request:", error);
      res.status(400).json({ message: errorMessage(error, "No se pudo crear la solicitud") });
    }
  });

  app.get("/api/absence-requests/team/calendar", requireAuth, async (req, res) => {
    try {
      const agencyId = req.user!.agencyId;
      if (!agencyId) {
        return res.json({ rows: [], allAgents: [] });
      }
      const fromParam = (req.query.from as string | undefined)?.trim();
      const toParam = (req.query.to as string | undefined)?.trim();
      if (!fromParam || !dateRegex.test(fromParam) || !toParam || !dateRegex.test(toParam)) {
        return res.status(400).json({ message: "Parámetros from/to inválidos (YYYY-MM-DD)" });
      }
      if (fromParam > toParam) {
        return res.status(400).json({ message: "El rango from/to es inválido" });
      }
      const [rows, allAgents] = await Promise.all([
        storage.getApprovedTeamAbsenceRequests(agencyId, fromParam, toParam),
        storage.getAgencyMembersBasic(agencyId),
      ]);
      res.json({ rows, allAgents });
    } catch (error) {
      console.error("Error fetching team absence calendar:", error);
      res.status(500).json({ message: "Error al obtener el calendario del equipo" });
    }
  });

  app.get("/api/absence-requests/team/pending", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isAdmin) {
        return res.status(403).json({ message: "Solo los administradores pueden ver las solicitudes" });
      }
      const agencyId = req.user!.agencyId;
      if (!agencyId) {
        return res.status(400).json({ message: "Tu cuenta no está asociada a una agencia" });
      }
      const rows = await storage.getPendingTeamAbsenceRequests(agencyId);
      res.json({ rows });
    } catch (error) {
      console.error("Error fetching pending absence requests:", error);
      res.status(500).json({ message: "Error al obtener las solicitudes pendientes" });
    }
  });

  app.delete("/api/absence-requests/:id", requireAuth, requireRole("agent"), async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        return res.status(400).json({ message: "ID inválido" });
      }
      const existing = await storage.getAbsenceRequestById(id);
      if (!existing) {
        return res.status(404).json({ message: "Solicitud no encontrada" });
      }
      if (existing.agentId !== req.user!.id) {
        return res.status(403).json({ message: "Solo puedes cancelar tus propias solicitudes" });
      }
      if (existing.status !== "pending") {
        return res.status(409).json({ message: "Solo puedes cancelar solicitudes pendientes" });
      }
      await storage.deleteAbsenceRequest(id);
      res.status(204).end();
    } catch (error: unknown) {
      console.error("Error cancelling absence request:", error);
      res.status(400).json({ message: errorMessage(error, "No se pudo cancelar la solicitud") });
    }
  });

  app.patch("/api/absence-requests/:id", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isAdmin) {
        return res.status(403).json({ message: "Solo los administradores pueden revisar solicitudes" });
      }
      const agencyId = req.user!.agencyId;
      if (!agencyId) {
        return res.status(400).json({ message: "Tu cuenta no está asociada a una agencia" });
      }
      const id = parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        return res.status(400).json({ message: "ID inválido" });
      }
      const parsed = reviewAbsenceSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.errors[0]?.message ?? "Datos inválidos" });
      }
      const existing = await storage.getAbsenceRequestById(id);
      if (!existing) {
        return res.status(404).json({ message: "Solicitud no encontrada" });
      }
      // Scope: admin can only review requests from their own agency
      if (existing.agencyId !== agencyId) {
        return res.status(403).json({ message: "No puedes revisar solicitudes de otra agencia" });
      }
      // Workflow invariant: only pending requests can be reviewed
      if (existing.status !== "pending") {
        return res.status(409).json({ message: "Esta solicitud ya ha sido revisada" });
      }
      const updated = await storage.updateAbsenceRequestStatus(id, parsed.data.status, req.user!.id);
      res.json(updated);
    } catch (error: unknown) {
      console.error("Error reviewing absence request:", error);
      res.status(400).json({ message: errorMessage(error, "No se pudo procesar la solicitud") });
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}