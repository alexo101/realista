import { db, pool } from "./db";
import { cache } from "./cache";
import { debugLog } from "./debugLog";
import { publicAgentCondition, publicAgencyCondition } from "./services/profileClaimApproval";
import {
  asc,
  eq,
  sql,
  and,
  or,
  gte,
  lt,
  lte,
  gt,
  arrayOverlaps,
  not,
  ne,
  isNull,
  isNotNull,
  desc,
  inArray,
  count,
} from "drizzle-orm";
import { generateAgentSlug, generateAgencySlug, generatePropertySlug } from "@shared/slug-utils";
import { computeEffectiveStatus, getMadridNowKey } from "@shared/event-status";
import { type TaskListQuery } from "@shared/tasks";
import { preservesFinalClientPropertyStatus } from "@shared/client-property-status";
export { computeEffectiveStatus } from "@shared/event-status";
import {
  agents,
  agencies,
  networks,
  properties,
  clients,
  neighborhoodRatings,
  agencyAgents,
  appointments,
  inquiries,
  reviews,
  conversationMessages,
  pinnedConversations,
  passwordResetTokens,
  type User,
  type UserWithReviews,
  type Agent,
  type Agency,
  type Network,
  type Property,
  type Client,
  type NeighborhoodRating,
  type AgencyAgent,
  type Appointment,
  type Inquiry,
  type Review,
  type ConversationMessage,
  type PinnedConversation,
  type InsertAgent,
  type InsertAgency,
  type InsertNetwork,
  type InsertProperty,
  type InsertClient,
  type InsertNeighborhoodRating,
  type InsertAgencyAgent,
  type InsertAppointment,
  type InsertInquiry,
  type InsertReview,
  type InsertConversationMessage,
  type InsertPinnedConversation,
  type PasswordResetToken,
  type InsertPasswordResetToken,
  clientFavoriteAgents,
  clientFavoriteAgencies,
  clientFavoriteProperties,
  clientPropertyStatuses,
  agentFavoriteProperties,
  propertyVisitRequests,
  type ClientFavoriteAgent,
  type InsertClientFavoriteAgent,
  type ClientFavoriteAgency,
  type InsertClientFavoriteAgency,
  type ClientFavoriteProperty,
  type InsertClientFavoriteProperty,
  type ClientPropertyStatusRecord,
  type ClientPropertyStatus,
  type ContactHistoryEntry,
  type PropertyVisitRequest,
  type InsertPropertyVisitRequest,
  agentEvents,
  type AgentEvent,
  type InsertAgentEvent,
  agentTasks,
  type AgentTask,
  fraudReports,
  type FraudReport,
  type InsertFraudReport,
  savedSearches,
  type SavedSearch,
  type InsertSavedSearch,
  agentInvitations,
  type AgentInvitation,
  type InsertAgentInvitation,
  propertyContracts,
  type PropertyContract,
  type InsertPropertyContract,
  propertyPayments,
  type PropertyPayment,
  type InsertPropertyPayment,
  propertyDocuments,
  type PropertyDocument,
  type InsertPropertyDocument,
  propertyIncidents,
  type PropertyIncident,
  type InsertPropertyIncident,
  incidentUpdates,
  type IncidentUpdate,
  type InsertIncidentUpdate,
  propertyCommunications,
  type PropertyCommunication,
  type InsertPropertyCommunication,
  propertyHistory,
  type PropertyHistoryEntry,
  type InsertPropertyHistory,
  adminAuditLogs,
  type AdminAuditLog,
  type InsertAdminAuditLog,
  workSessions,
  type WorkSession,
  type InsertWorkSession,
  type WorkBreak,
  absenceRequests,
  absenceApprovalAssignments,
  type AbsenceRequest,
  type AbsenceApprovalAssignment,
  type AbsenceReason,
  type AbsenceStatus,
} from "@shared/schema";
import {
  normalizeFeatureTourState,
  type FeatureTourState,
} from "@shared/feature-tour";
import {
  normalizeStoredSectionVisibility,
  resolveSectionVisibility,
  type SectionVisibility,
  type StoredSectionVisibility,
} from "@shared/section-visibility";

export type EffectiveSectionVisibility = {
  visibility: SectionVisibility;
  agencyId: number | null;
  agencyRole: string | null;
};

/** Public and operational listing queries must not surface an archived agency. */
const activePropertyAgency = sql`(${properties.agencyId} IS NULL OR EXISTS (
  SELECT 1 FROM agencies AS visible_agency
  WHERE visible_agency.id = ${properties.agencyId} AND visible_agency.deleted_at IS NULL
))`;

export type SectionVisibilityAgentRow = {
  id: number;
  name: string | null;
  surname: string | null;
  email: string;
  role: string | null;
  sectionVisibility: StoredSectionVisibility;
};

export type SectionVisibilityOverview = {
  agencies: Array<{
    id: number;
    agencyName: string;
    city: string | null;
    sectionVisibility: StoredSectionVisibility;
    agents: SectionVisibilityAgentRow[];
  }>;
  independentAgents: SectionVisibilityAgentRow[];
};
import { hashPassword, isPasswordHashed } from "./security/password";

type AgencyAdminView = Pick<Agency,
  "id" | "uuid" | "slug" | "agencyName" | "businessType" | "agencyAddress" |
  "latitude" | "longitude" | "agencyDescription" | "agencyLogo" | "agencyPhone" |
  "agencyActiveSince" | "city" | "agencyInfluenceNeighborhoods" |
  "agencySupportedLanguages" | "agencyWebsite" | "agencySocialMedia" | "deletedAt" | "createdAt"
>;

export interface IStorage {
  // Users/Agents
  getUser(id: number): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  createUser(user: InsertAgent): Promise<User>;
  provisionProfessional(input: {
    kind: "agency" | "agent" | "network";
    email: string;
    name: string;
    surname: string;
    agencyName?: string;
    businessType?: import("../shared/schema").AgencyBusinessType;
    city?: string;
    networkName?: string;
  }): Promise<{ agent: User; agency?: Agency; network?: Network }>;
  updateUser(
    id: number,
    userData: Partial<InsertAgent>,
    options?: { allowPrivileged?: boolean },
  ): Promise<User>;

  // Agents/Agencies Search & Profiles
  searchAgents(query: string): Promise<UserWithReviews[]>;
  searchAgencies(query: string): Promise<Agency[]>;
  getAgentById(id: number): Promise<User | undefined>;
  getAgentByUuid(uuid: string): Promise<User | undefined>;
  getAgentBySlug(slug: string): Promise<User | undefined>;
  getAgencyById(id: number): Promise<Agency | undefined>;
  getAgency(agencyId: number): Promise<(AgencyAdminView & { adminAgentId: number }) | null>;
  getAgencyByUuid(uuid: string): Promise<Agency | undefined>;
  getAgencyBySlug(slug: string): Promise<Agency | undefined>;
  createAgentReview(review: InsertReview): Promise<Review>;
  getAgentReviews(agentId: number): Promise<Review[]>; // Obtener las reseñas de un agente
  getAgencyReviews(agencyId: number): Promise<Review[]>; // Obtener las reseñas de una agencia
  confirmReviewByToken(token: string): Promise<Review | null>; // Confirmar una reseña por token
  getReviewByToken(token: string): Promise<Review | null>; // Obtener una reseña por token
  respondToReview(reviewId: number, response: string): Promise<Review>; // Responder a una reseña
  pinReview(reviewId: number, pinned: boolean): Promise<Review>; // Destacar/quitar destaque de una reseña

  // Multi-agency management
  getAgenciesByAdmin(adminAgentId: number): Promise<AgencyAdminView[]>; // Obtener todas las agencias de un administrador
  createAgency(agency: Partial<InsertAgency>): Promise<Agency>; // Crear una nueva agencia
  updateAgency(id: number, agency: Partial<InsertAgency>): Promise<Agency>; // Actualizar una agencia existente

  // Agency Agents
  getAgencyAgents(agencyId: number): Promise<User[]>;
  createAgencyAgent(agentData: InsertAgencyAgent): Promise<AgencyAgent>;
  deleteAgencyAgent(id: number): Promise<void>;
  deleteAgencyAgentByAgencyAndAgent(agencyId: number, agentId: number): Promise<void>;
  removeAgentCompletelyFromPlatform(params: {
    agencyId: number;
    targetAgentId: number;
    adminAgentId: number;
    requestedBy: number;
  }): Promise<void>;

  // Properties
  getProperties(): Promise<Property[]>;
  getProperty(uuid: string): Promise<Property | undefined>;
  getPropertyByUuid(uuid: string): Promise<Property | undefined>;
  getPropertyBySlug(slug: string): Promise<Property | undefined>;
  getMostViewedProperties(limit?: number, operationType?: string): Promise<Property[]>;
  getPropertiesByAgent(agentId: number): Promise<Property[]>;
  getPropertyByClientId(clientId: number): Promise<Property | undefined>;
  getAllPropertiesByAgent(agentId: number, limit?: number, offset?: number): Promise<Property[]>;
  getPropertiesByAgency(agencyId: number): Promise<Property[]>;
  getActivePropertiesCount(agencyId: number): Promise<number>;
  searchProperties(filters: any): Promise<Property[]>;
  createProperty(property: InsertProperty): Promise<Property>;
  updateProperty(uuid: string, property: InsertProperty): Promise<Property>;
  updatePropertyAddress(uuid: string, address: string, lat?: number, lng?: number): Promise<Property>;
  deleteProperty(uuid: string): Promise<void>;
  togglePropertyStatus(uuid: string, isActive: boolean): Promise<Property>;
  incrementPropertyViewCount(uuid: string): Promise<number>;
  touchAgentLastLogin(id: number): Promise<void>;
  touchClientLastLogin(id: number): Promise<void>;

  // Clients
  getClients(options?: { limit?: number; offset?: number }): Promise<Client[]>;
  getClient(id: number): Promise<Client | undefined>;
  getClientByEmail(email: string): Promise<Client | undefined>;
  getClientWithPasswordByEmail(email: string): Promise<Client | undefined>;
  getClientsByAgent(agentId: number): Promise<Client[]>;
  getClientsByAgency(agencyId: number): Promise<Array<Client & { agentName: string | null }>>;
  createClient(client: InsertClient): Promise<Client>;
  updateClient(id: number, client: InsertClient): Promise<Client>;
  updateClientProfile(id: number, profileData: Partial<Client>): Promise<Client | undefined>;
  createPasswordResetToken(data: InsertPasswordResetToken): Promise<PasswordResetToken>;
  getValidPasswordResetToken(tokenHash: string): Promise<PasswordResetToken | undefined>;
  resetPasswordWithToken(tokenHash: string, passwordHash: string): Promise<PasswordResetToken | undefined>;
  invalidateSessionsForUser(userType: "agent" | "client", userId: number): Promise<void>;
  deleteClient(id: number): Promise<void>;
  getClientPropertyStatuses(clientId: number): Promise<ClientPropertyStatusRecord[]>;
  getClientPropertyStatusesForProperty(
    propertyUuid: string,
    clientIds: number[],
  ): Promise<ClientPropertyStatusRecord[]>;
  upsertClientPropertyStatus(
    clientId: number,
    propertyUuid: string,
    status: ClientPropertyStatus,
    options?: { preserveFinal?: boolean },
  ): Promise<ClientPropertyStatusRecord>;
  getLinkedPropertiesForClient(clientId: number): Promise<Property[]>;
  setClientPropertyLinkedForTransaction(
    clientId: number,
    propertyUuid: string,
    linked: boolean,
  ): Promise<ClientPropertyStatusRecord>;

  // Neighborhood Ratings
  getNeighborhoodRatings(neighborhood: string, city?: string, district?: string): Promise<NeighborhoodRating[]>;
  getNeighborhoodRatingsAverage(
    neighborhood: string,
    city?: string, 
    district?: string
  ): Promise<Record<string, number>>;
  getAllNeighborhoodsWithRatings(): Promise<string[]>;
  createNeighborhoodRating(
    rating: InsertNeighborhoodRating,
  ): Promise<NeighborhoodRating>;

  // Appointments
  getAppointmentsByClient(clientId: number): Promise<Appointment[]>;
  getAppointmentsByAgent(agentId: number): Promise<Appointment[]>;
  createAppointment(appointment: InsertAppointment): Promise<Appointment>;
  updateAppointment(
    id: number,
    appointment: Partial<InsertAppointment>,
  ): Promise<Appointment>;
  deleteAppointment(id: number): Promise<void>;

  // Inquiries (Consultas de propiedad)
  getInquiriesByAgent(agentId: number): Promise<Inquiry[]>;
  getInquiriesByClient(clientEmail: string): Promise<Inquiry[]>;
  getInquiriesByOwnerClient(clientId: number): Promise<Inquiry[]>;
  getInquiryById(id: number): Promise<Inquiry | undefined>;
  createInquiry(inquiry: InsertInquiry): Promise<Inquiry>;
  updateInquiryStatus(id: number, status: string): Promise<Inquiry>;

  // Conversation Messages
  createConversationMessage(message: InsertConversationMessage): Promise<ConversationMessage>;
  getConversationMessages(inquiryId: number): Promise<ConversationMessage[]>;
  markMessagesAsRead(inquiryId: number, readerType: 'client' | 'agent' | 'owner'): Promise<void>;

  // Pinned Conversations
  pinConversation(userType: string, userId: number, userEmail: string | null, inquiryId: number): Promise<PinnedConversation>;
  unpinConversation(userType: string, userId: number, userEmail: string | null, inquiryId: number): Promise<void>;
  getPinnedConversations(userType: string, userId: number, userEmail: string | null): Promise<number[]>;
  isConversationPinned(userType: string, userId: number, userEmail: string | null, inquiryId: number): Promise<boolean>;

  // Client favorite agents
  getFavoriteAgentsByClient(clientId: number): Promise<User[]>;
  toggleFavoriteAgent(clientId: number, agentId: number): Promise<boolean>;
  isFavoriteAgent(clientId: number, agentId: number): Promise<boolean>;
  getBatchFavoriteAgentStatus(clientId: number, agentIds: number[]): Promise<{ [key: number]: boolean }>;

  // Client favorite agencies
  getFavoriteAgenciesByClient(clientId: number): Promise<User[]>;
  toggleFavoriteAgency(clientId: number, agencyId: number): Promise<boolean>;
  isFavoriteAgency(clientId: number, agencyId: number): Promise<boolean>;
  getBatchFavoriteAgencyStatus(clientId: number, agencyIds: number[]): Promise<{ [key: number]: boolean }>;

  // Client favorite properties
  getFavoritePropertiesByClient(clientId: number): Promise<Property[]>;
  toggleFavoriteProperty(clientId: number, propertyUuid: string): Promise<boolean>;
  isFavoriteProperty(clientId: number, propertyUuid: string): Promise<boolean>;
  getBatchFavoritePropertyStatus(clientId: number, propertyUuids: string[]): Promise<{ [key: string]: boolean }>;

  // Property visit requests
  createPropertyVisitRequest(visitRequest: InsertPropertyVisitRequest): Promise<PropertyVisitRequest>;
  getPropertyVisitRequestsByClient(clientId: number): Promise<PropertyVisitRequest[]>;
  getPropertyVisitRequestsByAgent(agentId: number): Promise<PropertyVisitRequest[]>;
  getPropertyVisitRequestsByProperty(propertyUuid: string): Promise<PropertyVisitRequest[]>;
  updatePropertyVisitRequestStatus(id: number, status: string, agentNotes?: string): Promise<PropertyVisitRequest>;

  // Agent Calendar Events
  createAgentEvent(eventData: InsertAgentEvent): Promise<AgentEvent>;
  getAgentEvent(id: number): Promise<AgentEvent | undefined>;
  getAgentEvents(agentId: number, startDate?: string, endDate?: string, eventTypes?: string[]): Promise<AgentEvent[]>;
  getAllAgentEventsPaginated(agentId: number, page: number, limit: number, eventTypes?: string[]): Promise<{ events: AgentEvent[], total: number }>;
  updateAgentEvent(id: number, eventData: Partial<InsertAgentEvent>): Promise<AgentEvent>;
  deleteAgentEvent(id: number): Promise<void>;
  createAgentTask(task: typeof agentTasks.$inferInsert): Promise<AgentTask>;
  getAgentTask(id: number): Promise<AgentTask | undefined>;
  listAgentTasks(agentId: number, query: TaskListQuery): Promise<{ tasks: AgentTask[]; total: number }>;
  updateAgentTask(id: number, task: Partial<typeof agentTasks.$inferInsert>): Promise<AgentTask>;
  deleteAgentTask(id: number): Promise<void>;
  listCalendarItems(agentId: number, options: {
    startDate?: string;
    endDate?: string;
    eventTypes?: string[];
    includeTasks?: boolean;
    page?: number;
    limit?: number;
    descending?: boolean;
  }): Promise<{ items: Array<{ kind: "event"; event: AgentEvent } | { kind: "task"; task: AgentTask }>; total: number }>;

  // Fraud Reporting
  createFraudReport(reportData: InsertFraudReport): Promise<FraudReport>;
  checkRecentFraudReport(propertyUuid: string, reporterIp: string): Promise<boolean>;
  incrementPropertyFraudCount(propertyUuid: string): Promise<Property | undefined>;
  getPropertyById(propertyUuid: string): Promise<Property | undefined>;

  // Agency membership and administration
  transferAgencyAdmin(agencyId: number, currentAdminId: number, newAdminId: number, triggeredBy: number): Promise<void>;
  getAgentRole(agentId: number): Promise<{ agencyId: number | null; role: string | null; agentType: string }>;
  getAgentFeatureTour(agentId: number): Promise<FeatureTourState>;
  updateAgentFeatureTour(
    agentId: number,
    update: (current: FeatureTourState) => FeatureTourState,
  ): Promise<FeatureTourState>;
  getEffectiveSectionVisibility(agentId: number): Promise<EffectiveSectionVisibility>;
  updateAgencySectionVisibility(agencyId: number, patch: StoredSectionVisibility): Promise<StoredSectionVisibility | undefined>;
  updateAgentSectionVisibility(agentId: number, patch: StoredSectionVisibility): Promise<StoredSectionVisibility | undefined>;
  getSectionVisibilityOverview(query?: string, type?: "agencies" | "independentAgents"): Promise<SectionVisibilityOverview>;
  addAgentToAgencyAtomic(agencyId: number, agentId: number, role: 'admin' | 'member', triggeredBy: number): Promise<AgencyAgent>;

  // Saved Searches
  createSavedSearch(searchData: InsertSavedSearch): Promise<SavedSearch>;
  getSavedSearchesByClient(clientId: number): Promise<SavedSearch[]>;
  updateSavedSearchName(id: number, name: string): Promise<SavedSearch>;
  deleteSavedSearch(id: number): Promise<void>;

  // Agent Invitations
  createInvitation(invitationData: InsertAgentInvitation): Promise<AgentInvitation>;
  getInvitationByToken(token: string): Promise<AgentInvitation | undefined>;
  consumeInvitation(token: string): Promise<AgentInvitation | undefined>;
  cleanupExpiredInvitations(): Promise<void>;
  
  // Pending Invited Agents (new flow: agent record created immediately when invited)
  createPendingInvitedAgent(agentData: { email: string; name: string; surname: string; invitationToken: string; invitationExpiresAt: Date; agencyId: number; invitedBy: number }): Promise<User>;
  getAgentByInvitationToken(token: string): Promise<User | undefined>;
  activateInvitedAgent(agentId: number, hashedPassword: string): Promise<User>;

  // Networks (Franchises)
  getNetworkById(id: number): Promise<Network | undefined>;
  getNetworkByUuid(uuid: string): Promise<Network | undefined>;
  getNetworkBySlug(slug: string): Promise<Network | undefined>;
  createNetwork(network: InsertNetwork): Promise<Network>;
  updateNetwork(id: number, network: Partial<InsertNetwork>): Promise<Network>;
  deleteNetwork(id: number): Promise<void>;
  getAgenciesByNetwork(networkId: number): Promise<Agency[]>;
  getAgentsByNetwork(networkId: number): Promise<User[]>;
  attachAgencyToNetwork(agencyId: number, networkId: number): Promise<Agency>;
  detachAgencyFromNetwork(agencyId: number): Promise<Agency>;
  getNetworkStats(networkId: number): Promise<{ agencies: number; agents: number; properties: number; totalClients: number }>;
  getAgencyAgentCount(agencyId: number): Promise<number>;
  getAgencyPropertyCount(agencyId: number): Promise<number>;
  searchAgenciesWithoutNetwork(query: string): Promise<Agency[]>;

  // Property Management
  getPropertyContracts(propertyUuid: string): Promise<PropertyContract[]>;
  getActivePropertyContract(propertyUuid: string): Promise<PropertyContract | undefined>;
  createPropertyContract(contract: InsertPropertyContract): Promise<PropertyContract>;
  updatePropertyContract(id: number, data: Partial<InsertPropertyContract>): Promise<PropertyContract | undefined>;
  
  getPropertyPayments(propertyUuid: string): Promise<PropertyPayment[]>;
  createPropertyPayment(payment: InsertPropertyPayment): Promise<PropertyPayment>;
  updatePropertyPayment(id: number, data: Partial<InsertPropertyPayment>): Promise<PropertyPayment | undefined>;
  deletePropertyPayment(id: number): Promise<void>;
  
  getPropertyDocuments(propertyUuid: string): Promise<PropertyDocument[]>;
  createPropertyDocument(doc: InsertPropertyDocument): Promise<PropertyDocument>;
  deletePropertyDocument(id: number): Promise<PropertyDocument | undefined>;
  
  getPropertyIncidents(propertyUuid: string): Promise<PropertyIncident[]>;
  createPropertyIncident(incident: InsertPropertyIncident): Promise<PropertyIncident>;
  updatePropertyIncident(id: number, data: Partial<InsertPropertyIncident>): Promise<PropertyIncident | undefined>;
  deletePropertyIncident(id: number): Promise<void>;
  getIncidentUpdates(incidentId: number): Promise<IncidentUpdate[]>;
  createIncidentUpdate(update: InsertIncidentUpdate): Promise<IncidentUpdate>;
  
  getPropertyCommunications(propertyUuid: string): Promise<PropertyCommunication[]>;
  createPropertyCommunication(comm: InsertPropertyCommunication): Promise<PropertyCommunication>;
  updatePropertyCommunication(id: number, data: Partial<InsertPropertyCommunication>): Promise<PropertyCommunication | undefined>;
  deletePropertyCommunication(id: number): Promise<boolean>;
  
  getPropertyHistory(propertyUuid: string): Promise<PropertyHistoryEntry[]>;
  createPropertyHistory(entry: InsertPropertyHistory): Promise<PropertyHistoryEntry>;
  deletePropertyHistory(id: number): Promise<boolean>;
  
  updatePropertyManagementStatus(uuid: string, status: string): Promise<Property | undefined>;

  // Super admin back office
  getSuperAdminDashboardStats(): Promise<{
    totalUsers: number;
    totalAgents: number;
    totalClients: number;
    totalAgencies: number;
    totalListings: number;
    pendingListings: number;
    flaggedListings: number;
  }>;
  getSuperAdminUsers(filters: {
    role?: string;
    status?: string;
    query?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    items: Array<{
      id: number;
      name: string | null;
      email: string;
      role: string;
      agency: string | null;
      agencyId: number | null;
      agencyRole: string | null;
      agencyBusinessType: string | null;
      network: string | null;
      networkId: number | null;
      hasPassword: boolean;
      status: "active" | "inactive";
      lastLoginAt: Date | null;
      kind: "agent" | "client";
    }>;
    total: number;
  }>;
  setUserActiveStatus(params: { kind: "agent" | "client"; id: number; isActive: boolean }): Promise<void>;
  updateAgentRole(agentId: number, agentType: string): Promise<User | undefined>;
  getSuperAdminListings(filters: {
    moderationStatus?: string;
    operationType?: string;
    location?: string;
    query?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    items: Array<Property & {
      agentName: string | null;
      agencyName: string | null;
    }>;
    total: number;
  }>;
  updatePropertyModeration(params: {
    propertyUuid: string;
    moderationStatus: "pending" | "approved" | "rejected";
    moderationReason?: string | null;
    moderatorId: number;
  }): Promise<Property | undefined>;
  getSuperAdminAgencies(filters: {
    query?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    items: Array<Agency & { adminEmail: string | null; agentCount: number; activeProperties: number }>;
    total: number;
  }>;
  createAdminAuditLog(logData: InsertAdminAuditLog): Promise<AdminAuditLog>;

  // Work sessions (Control de jornada)
  getWorkSessionForDate(agentId: number, workDate: string): Promise<WorkSession | undefined>;
  clockInWorkSession(agentId: number, workDate: string, now: Date): Promise<WorkSession>;
  startWorkSessionBreak(agentId: number, workDate: string, now: Date): Promise<WorkSession>;
  endWorkSessionBreak(agentId: number, workDate: string, now: Date): Promise<WorkSession>;
  clockOutWorkSession(agentId: number, workDate: string, now: Date): Promise<WorkSession>;
  getTeamWorkSessionsForDate(agencyId: number, workDate: string): Promise<Array<{
    agent: { id: number; name: string | null; surname: string | null; email: string };
    session: WorkSession | null;
  }>>;

  // Absence requests (Control de ausencias)
  createAbsenceRequest(data: {
    agentId: number;
    agencyId: number | null;
    startDate: string;
    endDate: string;
    reason: AbsenceReason;
  }): Promise<AbsenceRequest>;
  getAbsenceRequestsByAgent(agentId: number): Promise<AbsenceRequest[]>;
  getAbsenceRequestById(id: number): Promise<AbsenceRequest | undefined>;
  updateAbsenceRequestStatus(id: number, status: AbsenceStatus, reviewerId: number): Promise<AbsenceRequest>;
  deleteAbsenceRequest(id: number): Promise<void>;
  getPendingTeamAbsenceRequests(agencyId: number): Promise<Array<{
    request: AbsenceRequest;
    agent: { id: number; name: string | null; surname: string | null; email: string };
  }>>;
  getApprovedTeamAbsenceRequests(agencyId: number, fromDate: string, toDate: string): Promise<Array<{
    request: AbsenceRequest;
    agent: { id: number; name: string | null; surname: string | null; email: string };
  }>>;
  getAgencyMembersBasic(agencyId: number): Promise<Array<{
    id: number; name: string | null; surname: string | null; email: string;
  }>>;
  getAbsenceApprovalAssignments(agencyId: number): Promise<AbsenceApprovalAssignment[]>;
  setAbsenceApprovalAssignment(agencyId: number, agentId: number, approverId: number | null): Promise<AbsenceApprovalAssignment>;
  listWorkSessionsByAgent(agentId: number, page: number, pageSize: number): Promise<{
    rows: WorkSession[];
    total: number;
  }>;

  superAdminGlobalSearch(params: {
    query: string;
    entity?: "users" | "listings" | "agencies";
    role?: string;
    status?: string;
    location?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    users: Array<{ id: number; name: string | null; email: string; role: string; status: string; kind: "agent" | "client" }>;
    listings: Array<{ uuid: string; title: string; moderationStatus: string; city: string | null; agencyName: string | null; agentName: string | null }>;
    agencies: Array<{ id: number; agencyName: string; city: string | null }>;
  }>;
}

export class DatabaseStorage implements IStorage {
  // Users
  async getUser(id: number): Promise<User | undefined> {
    const [user] = await db.select().from(agents).where(eq(agents.id, id));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db
      .select()
      .from(agents)
      .where(eq(agents.email, email));
    return user;
  }

  async createUser(user: InsertAgent): Promise<User> {
    const normalizedPassword =
      user.password && !isPasswordHashed(user.password)
        ? await hashPassword(user.password)
        : user.password;

    const userWithSlug = {
      ...user,
      password: normalizedPassword,
      slug: user.name && user.surname ? generateAgentSlug(user.name, user.surname) : undefined
    };

    return await db.transaction(async (tx) => {
      const [newUser] = await tx.insert(agents).values(userWithSlug).returning();

      if (newUser.name && newUser.surname && !newUser.slug) {
        const finalSlug = generateAgentSlug(newUser.name, newUser.surname, newUser.id);
        const [updatedUser] = await tx
          .update(agents)
          .set({ slug: finalSlug })
          .where(eq(agents.id, newUser.id))
          .returning();
        return updatedUser;
      }

      return newUser;
    });
  }

  async provisionProfessional(input: {
    kind: "agency" | "agent" | "network";
    email: string;
    name: string;
    surname: string;
    agencyName?: string;
    businessType?: import("../shared/schema").AgencyBusinessType;
    city?: string;
    networkName?: string;
  }): Promise<{ agent: User; agency?: Agency; network?: Network }> {
    const { ALL_ZONES } = await import("../shared/schema.js");

    return db.transaction(async (tx) => {
      if (input.kind === "agency") {
        if (!input.agencyName || !input.city) throw new Error("Invalid agency provisioning data");
        if (!input.businessType) throw new Error("Agency business type is required");

        const [agency] = await tx.insert(agencies).values({
          agencyName: input.agencyName.trim(),
          businessType: input.businessType,
          slug: generateAgencySlug(input.agencyName.trim()),
          city: input.city,
          agencyInfluenceNeighborhoods: [ALL_ZONES],
          agencySupportedLanguages: [],
        }).returning();

        const [agent] = await tx.insert(agents).values({
          email: input.email.toLowerCase(),
          password: null,
          name: input.name.trim(),
          surname: input.surname.trim(),
          agentType: "agency_member",
          city: input.city,
          isActive: true,
        }).returning();

        const agentSlug = generateAgentSlug(input.name.trim(), input.surname.trim(), agent.id);
        const [updatedAgent] = await tx.update(agents)
          .set({ slug: agentSlug })
          .where(eq(agents.id, agent.id))
          .returning();

        await tx.insert(agencyAgents).values({
          agencyId: agency.id,
          agentId: agent.id,
          agencyUuid: agency.uuid,
          agentUuid: updatedAgent.uuid,
          role: "admin",
        });

        return { agency, agent: updatedAgent };
      }

      if (input.kind === "network") {
        if (!input.networkName) throw new Error("Invalid network provisioning data");
        const baseSlug = input.networkName.trim().toLowerCase()
          .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        const [network] = await tx.insert(networks).values({
          name: input.networkName.trim(),
          slug: `${baseSlug}-${Date.now()}`,
        }).returning();
        const [agent] = await tx.insert(agents).values({
          email: input.email.toLowerCase(),
          password: null,
          name: input.name.trim(),
          surname: input.surname.trim(),
          agentType: "network_admin",
          networkId: network.id,
          isActive: true,
        }).returning();
        const agentSlug = generateAgentSlug(input.name.trim(), input.surname.trim(), agent.id);
        const [updatedAgent] = await tx.update(agents)
          .set({ slug: agentSlug })
          .where(eq(agents.id, agent.id))
          .returning();
        return { network, agent: updatedAgent };
      }

      const [agent] = await tx.insert(agents).values({
        email: input.email.toLowerCase(),
        password: null,
        name: input.name.trim(),
        surname: input.surname.trim(),
        agentType: "independent",
        isActive: true,
      }).returning();
      const agentSlug = generateAgentSlug(input.name.trim(), input.surname.trim(), agent.id);
      const [updatedAgent] = await tx.update(agents)
        .set({ slug: agentSlug })
        .where(eq(agents.id, agent.id))
        .returning();
      return { agent: updatedAgent };
    });
  }

  async updateUser(
    id: number,
    userData: Partial<InsertAgent>,
    options?: { allowPrivileged?: boolean },
  ): Promise<User> {
    try {
      // Whitelist profile fields only; never accept role/access fields from callers.
      const profileAllowlist = [
        "name",
        "surname",
        "phone",
        "description",
        "avatar",
        "city",
        "influenceNeighborhoods",
        "yearsOfExperience",
        "languagesSpoken",
        "socialMedia",
        "password",
        "lastLoginAt",
      ] as const;

      const privilegedAllowlist = [
        "agentType",
        "isActive",
        "networkId",
        "invitationStatus",
        "invitationToken",
        "invitationExpiresAt",
        "deletedAt",
        "slug",
      ] as const;

      const allowedKeys = new Set<string>([
        ...profileAllowlist,
        ...(options?.allowPrivileged ? privilegedAllowlist : []),
      ]);

      const cleanedUserData: Record<string, any> = {};
      for (const key of Object.keys(userData)) {
        if (allowedKeys.has(key) && userData[key as keyof typeof userData] !== undefined) {
          cleanedUserData[key] = userData[key as keyof typeof userData];
        }
      }

      if (Object.keys(cleanedUserData).length === 0) {
        const [existing] = await db.select().from(agents).where(eq(agents.id, id));
        if (!existing) {
          throw new Error(`User with ID ${id} not found`);
        }
        return existing;
      }

      if (cleanedUserData.password && !isPasswordHashed(cleanedUserData.password)) {
        cleanedUserData.password = await hashPassword(cleanedUserData.password);
      }

      const [updatedUser] = await db
        .update(agents)
        .set(cleanedUserData)
        .where(eq(agents.id, id))
        .returning();

      if (!updatedUser) {
        throw new Error(`User with ID ${id} not found`);
      }

      return updatedUser;
    } catch (error) {
      console.error("Error in updateUser SQL:", error);
      throw error;
    }
  }

  // Agents
  async searchAgents(queryString: string): Promise<UserWithReviews[]> {
    try {
      // Parseamos los parámetros de la URL
      const params = new URLSearchParams(queryString);
      const showAll = params.get("showAll") === "true";
      const agentName = params.get("agentName");
      const neighborhoodsStr = params.get("neighborhoods");

      debugLog(`Buscando agentes con params: showAll=${showAll}, agentName=${agentName}, neighborhoods=${neighborhoodsStr}`);

      // Collect all WHERE conditions first (like searchAgencies)
      const conditions: any[] = [publicAgentCondition()];

      // Filtrar por nombre o apellido de agente si se proporciona
      if (agentName && agentName.trim() !== "") {
        conditions.push(
          or(
            sql`${agents.name} ILIKE ${`%${agentName}%`}`,
            sql`${agents.surname} ILIKE ${`%${agentName}%`}`
          )
        );
      }

      // Filtrar por barrios si se proporcionan
      if (neighborhoodsStr && neighborhoodsStr.trim() !== "") {
        debugLog(`Filtrando agentes por barrios: ${neighborhoodsStr}`);

        // CRITICAL: Always exclude agents with NULL or empty influenceNeighborhoods when neighborhood filter is applied
        conditions.push(
          sql`cardinality(coalesce(${agents.influenceNeighborhoods}, ARRAY[]::text[])) > 0`
        );

        // Import ALL_ZONES constant
        const { ALL_ZONES } = await import('../shared/schema.js');

        let expandedNeighborhoods: string[] = [];
        
        // CRITICAL FIX: Check if this is already a comma-separated list (from routes.ts expansion)
        // If it contains commas but NOT the hierarchical format, treat as pre-expanded list
        const isPreExpanded = neighborhoodsStr.includes(',') && 
                              !neighborhoodsStr.match(/^[^,]+,\s*[^,]+$/); // Not "District, City" format
        
        if (isPreExpanded) {
          // Already expanded by routes.ts - use directly
          expandedNeighborhoods = neighborhoodsStr.split(',').map(n => n.trim()).filter(Boolean);
          debugLog(`Using pre-expanded neighborhoods (${expandedNeighborhoods.length}): ${expandedNeighborhoods.join(', ')}`);
        } else {
          // Not pre-expanded - perform expansion here
          const { parseNeighborhoodDisplayName, expandNeighborhoodSearch } = await import('./utils/neighborhoods.js');
          const parsed = parseNeighborhoodDisplayName(neighborhoodsStr);
          
          if (parsed) {
            let { neighborhood, district, city } = parsed;
            
            // Handle district-level search: when neighborhood is empty, use district as the search term
            if (!neighborhood || neighborhood.trim() === "") {
              neighborhood = district;
              debugLog(`District-level search detected, using district: ${neighborhood}`);
            }
            
            debugLog(`Parsed: neighborhood=${neighborhood}, district=${district}, city=${city}`);
            
            // Expand the search hierarchically
            expandedNeighborhoods = expandNeighborhoodSearch(neighborhood, city);
          } else {
            // Fallback: try expanding with the raw string (handles simple inputs like "Gràcia")
            debugLog(`Could not parse neighborhood display name, trying raw expansion: ${neighborhoodsStr}`);
            expandedNeighborhoods = expandNeighborhoodSearch(neighborhoodsStr);
          }
          
          debugLog(`Expanded neighborhoods (${expandedNeighborhoods.length}): ${expandedNeighborhoods.join(', ')}`);
        }

        if (expandedNeighborhoods.length > 0) {
          // Use PostgreSQL array overlap operator with OR condition for ALL_ZONES
          // Agents with ALL_ZONES should match any neighborhood search
          conditions.push(
            or(
              sql`${sql`${ALL_ZONES}`} = ANY(${agents.influenceNeighborhoods})`,
              sql`${agents.influenceNeighborhoods}::text[] && ARRAY[${sql.join(expandedNeighborhoods.map(n => sql`${n}`), sql`, `)}]::text[]`
            )
          );
        } else {
          // Fail closed: if expansion returns empty, return no results
          debugLog(`WARNING: Neighborhood expansion returned empty array for: ${neighborhoodsStr}`);
          return [];
        }
      }

      // Build the query with all conditions combined
      let dbQuery = db.select().from(agents);
      
      if (conditions.length > 0) {
        dbQuery = dbQuery.where(and(...conditions));
      }

      // Limitamos los resultados para evitar sobrecargar la respuesta
      dbQuery = dbQuery.limit(10);

      debugLog(`Ejecutando búsqueda de agentes...`);
      const agentResults = await dbQuery;
      debugLog(`Found ${agentResults.length} agents in the database`);

      if (agentResults.length === 0) {
        return [];
      }

      // Single aggregate query for all result agents (avoids N+1 review-stats queries)
      const agentIds = agentResults.map((agent) => agent.id);
      const reviewStatsRows = await db
        .select({
          targetId: reviews.targetId,
          reviewCount: sql<number>`COUNT(*)`,
          reviewAverage: sql<number>`ROUND(AVG(rating), 2)`,
        })
        .from(reviews)
        .where(
          and(
            inArray(reviews.targetId, agentIds),
            eq(reviews.targetType, 'agent')
          )
        )
        .groupBy(reviews.targetId);

      const statsByAgentId = new Map(
        reviewStatsRows.map((row) => [
          row.targetId,
          {
            reviewCount: Number(row.reviewCount) || 0,
            reviewAverage: Number(row.reviewAverage) || 0,
          },
        ])
      );

      return agentResults.map((agent) => {
        const stats = statsByAgentId.get(agent.id);
        return {
          ...agent,
          reviewCount: stats?.reviewCount || 0,
          reviewAverage: stats?.reviewAverage || 0,
        };
      });
    } catch (error) {
      console.error("Error en searchAgents:", error);
      throw error;
    }
  }

  async searchAgencies(queryString: string): Promise<Agency[]> {
    try {
      // Parseamos los parámetros de la URL
      const params = new URLSearchParams(queryString);
      const showAll = params.get("showAll") === "true";
      const agencyName = params.get("agencyName");
      const neighborhoodsStr = params.get("neighborhoods");
      const city = params.get("city");

      debugLog(`Buscando agencias con params: showAll=${showAll}, agencyName=${agencyName}, neighborhoods=${neighborhoodsStr}, city=${city}`);

      // Collect all WHERE conditions first
      const conditions: any[] = [isNull(agencies.deletedAt), publicAgencyCondition()];

      // Filter by city if provided
      if (city && city.trim() !== "") {
        debugLog(`Filtrando agencias por ciudad: ${city}`);
        conditions.push(eq(agencies.city, city));
      }

      // Filtrar por nombre si se proporciona
      if (agencyName && agencyName.trim() !== "") {
        conditions.push(
          sql`${agencies.agencyName} ILIKE ${`%${agencyName}%`}`
        );
      }

      // Filtrar por barrios si se proporcionan
      if (neighborhoodsStr && neighborhoodsStr.trim() !== "") {
        debugLog(`Filtrando agencias por barrios: ${neighborhoodsStr}`);

        // CRITICAL: Always exclude agencies with NULL or empty influenceNeighborhoods when neighborhood filter is applied
        conditions.push(
          sql`cardinality(coalesce(${agencies.agencyInfluenceNeighborhoods}, ARRAY[]::text[])) > 0`
        );

        // Import ALL_ZONES constant
        const { ALL_ZONES } = await import('../shared/schema.js');

        // Check if any agencies have ALL_ZONES - they should match ALL neighborhood searches
        // We'll use an OR condition: either agency has ALL_ZONES, or it overlaps with the search
        let expandedNeighborhoods: string[] = [];
        
        // CRITICAL FIX: Check if this is already a comma-separated list (from routes.ts expansion)
        // If it contains commas but NOT the hierarchical format, treat as pre-expanded list
        const isPreExpanded = neighborhoodsStr.includes(',') && 
                              !neighborhoodsStr.match(/^[^,]+,\s*[^,]+$/); // Not "District, City" format
        
        if (isPreExpanded) {
          // Already expanded by routes.ts - use directly
          expandedNeighborhoods = neighborhoodsStr.split(',').map(n => n.trim()).filter(Boolean);
          debugLog(`Using pre-expanded neighborhoods (${expandedNeighborhoods.length}): ${expandedNeighborhoods.join(', ')}`);
        } else {
          // Not pre-expanded - perform expansion here
          const { parseNeighborhoodDisplayName, expandNeighborhoodSearch } = await import('./utils/neighborhoods.js');
          const parsed = parseNeighborhoodDisplayName(neighborhoodsStr);
          
          if (parsed) {
            let { neighborhood, district, city } = parsed;
            
            // Handle district-level search: when neighborhood is empty, use district as the search term
            // Format: ", Sant Andreu, Barcelona" means we're searching at district level
            if (!neighborhood || neighborhood.trim() === "") {
              neighborhood = district;
              debugLog(`District-level search detected, using district: ${neighborhood}`);
            }
            
            debugLog(`Parsed: neighborhood=${neighborhood}, district=${district}, city=${city}`);
            
            // Expand the search hierarchically
            expandedNeighborhoods = expandNeighborhoodSearch(neighborhood, city);
          } else {
            // Fallback: try expanding with the raw string (handles simple inputs like "Gràcia")
            debugLog(`Could not parse neighborhood display name, trying raw expansion: ${neighborhoodsStr}`);
            expandedNeighborhoods = expandNeighborhoodSearch(neighborhoodsStr);
          }
          
          debugLog(`Expanded neighborhoods (${expandedNeighborhoods.length}): ${expandedNeighborhoods.join(', ')}`);
        }

        if (expandedNeighborhoods.length > 0) {
          // Use PostgreSQL array overlap operator with OR condition for ALL_ZONES
          // Agencies with ALL_ZONES should match any neighborhood search
          conditions.push(
            or(
              sql`${sql`${ALL_ZONES}`} = ANY(${agencies.agencyInfluenceNeighborhoods})`,
              sql`${agencies.agencyInfluenceNeighborhoods}::text[] && ARRAY[${sql.join(expandedNeighborhoods.map(n => sql`${n}`), sql`, `)}]::text[]`
            )
          );
        } else {
          // Fail closed: if expansion returns empty, return no results
          debugLog(`WARNING: Neighborhood expansion returned empty array for: ${neighborhoodsStr}`);
          return [];
        }
      }

      // Build the query with all conditions combined
      let dbQuery = db.select().from(agencies);
      
      if (conditions.length > 0) {
        dbQuery = dbQuery.where(and(...conditions));
      }

      // Limitamos los resultados para evitar sobrecargar la respuesta
      dbQuery = dbQuery.limit(10);

      // Ejecutamos la consulta
      debugLog(`Ejecutando búsqueda de agencias...`);
      const agencyResults = await dbQuery;
      debugLog(`Found ${agencyResults.length} agencies in the database`);

      if (agencyResults.length === 0) {
        return [];
      }

      // Batch review enrichment for all result agencies (avoids 2N per-agency queries)
      const agencyIds = agencyResults.map((agency) => agency.id);

      const [agencyReviewStatsRows, linkedAgentReviewRows] = await Promise.all([
        // Direct agency reviews (confirmed + with property), grouped by agency
        db
          .select({
            targetId: reviews.targetId,
            reviewCount: sql<number>`count(*)::integer`,
            reviewAverage: sql<number>`COALESCE(ROUND(AVG(${reviews.rating}), 2), 0)::float`,
            lastReviewDate: sql<string>`MAX(${reviews.date})`,
          })
          .from(reviews)
          .where(
            and(
              inArray(reviews.targetId, agencyIds),
              eq(reviews.targetType, 'agency'),
              eq(reviews.confirmed, true),
              isNotNull(reviews.propertyUuid)
            )
          )
          .groupBy(reviews.targetId),
        // Linked agent reviews for all result agencies, grouped by agency_id
        db
          .select({
            agencyId: agencyAgents.agencyId,
            agentReviewCount: sql<number>`COUNT(*)::integer`,
            agentReviewAverage: sql<number>`COALESCE(ROUND(AVG(${reviews.rating}), 2), 0)::float`,
            agentLastReviewDate: sql<string>`MAX(${reviews.date})`,
          })
          .from(reviews)
          .innerJoin(
            agencyAgents,
            eq(reviews.targetId, agencyAgents.agentId)
          )
          .where(
            and(
              inArray(agencyAgents.agencyId, agencyIds),
              isNull(agencyAgents.leftAt),
              eq(reviews.targetType, 'agent')
            )
          )
          .groupBy(agencyAgents.agencyId),
      ]);

      const agencyStatsById = new Map(
        agencyReviewStatsRows.map((row) => [
          row.targetId,
          {
            reviewCount: Number(row.reviewCount) || 0,
            reviewAverage: Number(row.reviewAverage) || 0,
            lastReviewDate: row.lastReviewDate || null,
          },
        ])
      );

      const linkedStatsByAgencyId = new Map(
        linkedAgentReviewRows.map((row) => [
          row.agencyId,
          {
            reviewCount: Number(row.agentReviewCount) || 0,
            reviewAverage: Number(row.agentReviewAverage) || 0,
            lastReviewDate: row.agentLastReviewDate || null,
          },
        ])
      );

      return agencyResults.map((agency) => {
        const agencyStats = agencyStatsById.get(agency.id);
        const linkedStats = linkedStatsByAgencyId.get(agency.id);

        const agencyScore = agencyStats?.reviewAverage || 0;
        const agencyReviewCount = agencyStats?.reviewCount || 0;
        const agencyLastReviewDate = agencyStats?.lastReviewDate || null;

        const agentReviewCount = linkedStats?.reviewCount || 0;
        const agentReviewAverage = linkedStats?.reviewAverage || 0;
        const agentLastReviewDate = linkedStats?.lastReviewDate || null;

        // Calculate combined score (matching agency profile logic)
        const totalReviews = agencyReviewCount + agentReviewCount;
        let finalScore = 0;

        if (totalReviews > 0) {
          if (agencyScore > 0 && agentReviewAverage > 0) {
            finalScore = (agencyScore + agentReviewAverage) / 2;
          } else if (agencyScore > 0) {
            finalScore = agencyScore;
          } else {
            finalScore = agentReviewAverage;
          }
        }

        // Determine the most recent review date (from agency or agent reviews)
        let lastReviewDate: string | null = null;
        if (agencyLastReviewDate && agentLastReviewDate) {
          lastReviewDate =
            new Date(agencyLastReviewDate) > new Date(agentLastReviewDate)
              ? agencyLastReviewDate
              : agentLastReviewDate;
        } else {
          lastReviewDate = agencyLastReviewDate || agentLastReviewDate;
        }

        return {
          ...agency,
          reviewCount: totalReviews,
          rating: finalScore,
          lastReviewDate,
        };
      });
    } catch (error) {
      console.error("Error en searchAgencies:", error);
      throw error;
    }
  }

  async getAgentById(id: number): Promise<User | undefined> {
    const [agent] = await db.select().from(agents).where(eq(agents.id, id));
    if (!agent) return undefined;

    // Get review statistics for this agent using a direct query
    // Gracefully degrade if reviews table doesn't exist yet
    let reviewCount = 0;
    let reviewAverage = 0;
    try {
      const reviewResults = await db.execute(
        sql`SELECT COUNT(*)::integer as count, COALESCE(ROUND(AVG(rating), 2), 0)::float as average 
            FROM reviews 
            WHERE target_id = ${id} AND target_type = 'agent'`
      );
      const row = reviewResults.rows[0] as any;
      reviewCount = row?.count || 0;
      reviewAverage = row?.average || 0;
    } catch (error: any) {
      // Only gracefully degrade if reviews table doesn't exist (42P01)
      // Re-throw all other errors so they're visible
      if (error?.code === '42P01') {
        console.log('Reviews table not yet created - skipping review stats for agent');
      } else {
        console.error('Error fetching review stats for agent:', error);
        throw error;
      }
    }

    // Get agency information by joining with agency_agents (UUID-based)
    let agencyName = null;
    let agencyId = null;
    let agencySlug = null;
    let networkInfo: { networkId: number; networkName: string; networkSlug: string; networkLogo: string | null } | null = null;
    
    const [agencyRelationship] = await db
      .select({
        agencyId: agencies.id,
        agencyName: agencies.agencyName,
        agencySlug: agencies.slug,
        networkId: agencies.networkId
      })
      .from(agencyAgents)
      .leftJoin(agencies, and(eq(agencyAgents.agencyUuid, agencies.uuid), isNull(agencies.deletedAt)))
      .where(
        and(
          eq(agencyAgents.agentUuid, agent.uuid),
          isNull(agencyAgents.leftAt)
        )
      )
      .limit(1);

    if (agencyRelationship) {
      agencyName = agencyRelationship.agencyName;
      agencyId = agencyRelationship.agencyId;
      agencySlug = agencyRelationship.agencySlug;
      
      // Get network information if agency belongs to a network
      if (agencyRelationship.networkId) {
        const [network] = await db
          .select({
            id: networks.id,
            name: networks.name,
            slug: networks.slug,
            logo: networks.logo,
          })
          .from(networks)
          .where(eq(networks.id, agencyRelationship.networkId));
        
        if (network) {
          networkInfo = {
            networkId: network.id,
            networkName: network.name,
            networkSlug: network.slug,
            networkLogo: network.logo,
          };
        }
      }
    }

    // Get pinned review for this agent
    // Gracefully degrade if reviews table doesn't exist yet
    let pinnedReview = null;
    try {
      const [pinnedReviewData] = await db
        .select({
          id: reviews.id,
          rating: reviews.rating,
          comment: reviews.comment,
          author: reviews.author,
          date: reviews.date
        })
        .from(reviews)
        .where(
          and(
            eq(reviews.targetId, id),
            eq(reviews.targetType, 'agent'),
            eq(reviews.pinned, true)
          )
        )
        .limit(1);

      if (pinnedReviewData) {
        pinnedReview = pinnedReviewData;
      }
    } catch (error: any) {
      // Only gracefully degrade if reviews table doesn't exist (42P01)
      // Re-throw all other errors so they're visible
      if (error?.code === '42P01') {
        console.log('Reviews table not yet created - skipping pinned review for agent');
      } else {
        console.error('Error fetching pinned review for agent:', error);
        throw error;
      }
    }

    // Return agent with review statistics, agency information, network info, and pinned review
    return {
      ...agent,
      isAgent: true,
      isAgency: false,
      reviewCount: Number(reviewCount),
      reviewAverage: Number(reviewAverage),
      agencyName: agencyName,
      agencyId: agencyId,
      agencySlug: agencySlug,
      pinnedReview: pinnedReview,
      ...(networkInfo || {}),
    } as any;
  }

  // Función auxiliar para procesar campos de array en formato PostgreSQL
  private parseArrayField(
    value: string | string[] | null | undefined,
  ): string[] {
    // Si es null o undefined, devolver array vacío
    if (!value) return [];

    // Si ya es un array, simplemente devolverlo
    if (Array.isArray(value)) return value;

    // Quitar las llaves { } y dividir por comas
    try {
      // Eliminar las llaves { } externas
      const cleanedValue = value.replace(/^\{|\}$/g, "");

      // Dividir por comas, pero respetando las comillas
      const result: string[] = [];
      let currentItem = "";
      let inQuotes = false;

      for (let i = 0; i < cleanedValue.length; i++) {
        const char = cleanedValue[i];

        if (char === '"' && (i === 0 || cleanedValue[i - 1] !== "\\")) {
          inQuotes = !inQuotes;
          // No añadimos el caracter de comillas al item
        } else if (char === "," && !inQuotes) {
          result.push(currentItem.trim());
          currentItem = "";
        } else {
          currentItem += char;
        }
      }

      if (currentItem) {
        result.push(currentItem.trim());
      }

      // Eliminar comillas restantes
      return result.map((item) =>
        item.startsWith('"') && item.endsWith('"')
          ? item.substring(1, item.length - 1)
          : item,
      );
    } catch (error) {
      console.error("Error al parsear campo de array:", error);
      return typeof value === "string" ? [value] : [];
    }
  }

  // Función auxiliar para procesar campos JSON en formato string o objeto
  private parseJsonField(value: string | object | null | undefined): any {
    // Si es null o undefined, devolver objeto vacío
    if (!value) return {};

    // Si ya es un objeto, simplemente devolverlo
    if (typeof value === "object") return value;

    try {
      return JSON.parse(value);
    } catch (error) {
      console.error("Error al parsear campo JSON:", error);
      return {};
    }
  }

  async getAgencyById(id: number): Promise<Agency | undefined> {
    const [agency] = await db
      .select()
      .from(agencies)
      .where(and(eq(agencies.id, id), isNull(agencies.deletedAt)));
    
    if (!agency) return undefined;

    // Get review statistics for this agency
    // Only count reviews WITH a property for the average (reviews without property don't count toward rating)
    let reviewCount = 0;
    let reviewAverage = 0;
    try {
      const reviewResults = await db.execute(
        sql`SELECT COUNT(*)::integer as count, COALESCE(ROUND(AVG(rating), 2), 0)::float as average 
            FROM reviews 
            WHERE target_id = ${id} AND target_type = 'agency' AND confirmed = true AND property_uuid IS NOT NULL`
      );
      const row = reviewResults.rows[0] as any;
      reviewCount = row?.count || 0;
      reviewAverage = row?.average || 0;
    } catch (error: any) {
      if (error?.code === '42P01') {
        console.log('Reviews table not yet created - skipping review stats for agency');
      } else {
        console.error('Error fetching review stats for agency:', error);
      }
    }

    // Get network information if agency belongs to a network
    let networkInfo: { networkId: number; networkName: string; networkSlug: string; networkLogo: string | null } | null = null;
    if (agency.networkId) {
      const [network] = await db
        .select({
          id: networks.id,
          name: networks.name,
          slug: networks.slug,
          logo: networks.logo,
        })
        .from(networks)
        .where(eq(networks.id, agency.networkId));
      
      if (network) {
        networkInfo = {
          networkId: network.id,
          networkName: network.name,
          networkSlug: network.slug,
          networkLogo: network.logo,
        };
      }
    }

    return {
      ...agency,
      reviewCount: Number(reviewCount),
      reviewAverage: Number(reviewAverage),
      ...(networkInfo || {}),
    } as any;
  }

  async getAgentByUuid(uuid: string): Promise<User | undefined> {
    const [agent] = await db.select().from(agents).where(eq(agents.uuid, uuid));
    if (!agent) return undefined;

    return this.getAgentById(agent.id);
  }

  async getAgentBySlug(slug: string): Promise<User | undefined> {
    const [agent] = await db.select().from(agents).where(eq(agents.slug, slug));
    if (!agent) return undefined;

    return this.getAgentById(agent.id);
  }

  async getAgencyByUuid(uuid: string): Promise<Agency | undefined> {
    const [agency] = await db.select().from(agencies).where(eq(agencies.uuid, uuid));
    if (!agency) return undefined;

    return this.getAgencyById(agency.id);
  }

  async getAgencyBySlug(slug: string): Promise<Agency | undefined> {
    const [agency] = await db.select().from(agencies).where(eq(agencies.slug, slug));
    if (!agency) return undefined;

    return this.getAgencyById(agency.id);
  }

  async createAgentReview(review: InsertReview): Promise<Review> {
    const [newReview] = await db.insert(reviews).values(review).returning();
    return newReview;
  }

  async getAgentReviews(agentId: number): Promise<Review[]> {
    try {
      const result = await db
        .select()
        .from(reviews)
        .where(
          and(
            eq(reviews.targetId, agentId), 
            eq(reviews.targetType, "agent"),
            eq(reviews.confirmed, true)
          ),
        )
        .orderBy(sql`${reviews.date} DESC`);
      return result;
    } catch (error) {
      console.error("Error obteniendo reseñas del agente:", error);
      return [];
    }
  }

  async getAgencyReviews(agencyId: number): Promise<Review[]> {
    try {
      // Return all confirmed reviews. Reviews without a property (propertyUuid IS NULL)
      // are displayed but should not count toward the agency average rating calculation.
      const result = await db
        .select()
        .from(reviews)
        .where(
          and(
            eq(reviews.targetId, agencyId), 
            eq(reviews.targetType, "agency"),
            eq(reviews.confirmed, true)
          ),
        )
        .orderBy(sql`${reviews.date} DESC`);
      return result;
    } catch (error) {
      console.error("Error obteniendo reseñas de la agencia:", error);
      return [];
    }
  }

  async getReviewByToken(token: string): Promise<Review | null> {
    try {
      const [review] = await db
        .select()
        .from(reviews)
        .where(eq(reviews.confirmationToken, token));
      return review || null;
    } catch (error) {
      console.error("Error obteniendo reseña por token:", error);
      return null;
    }
  }

  async confirmReviewByToken(token: string): Promise<Review | null> {
    try {
      const [updatedReview] = await db
        .update(reviews)
        .set({ confirmed: true })
        .where(
          and(
            eq(reviews.confirmationToken, token),
            eq(reviews.confirmed, false)
          )
        )
        .returning();
      return updatedReview || null;
    } catch (error) {
      console.error("Error confirmando reseña:", error);
      return null;
    }
  }

  // Método para responder a una reseña
  async respondToReview(reviewId: number, response: string): Promise<Review> {
    try {
      console.log(`Respondiendo a reseña ${reviewId} con respuesta: ${response}`);

      const [updatedReview] = await db
        .update(reviews)
        .set({
          agentResponse: response,
          responseDate: new Date()
        })
        .where(eq(reviews.id, reviewId))
        .returning();

      if (!updatedReview) {
        throw new Error(`No se encontró la reseña con ID ${reviewId}`);
      }

      return updatedReview;
    } catch (error) {
      console.error(`Error al responder a la reseña ${reviewId}:`, error);
      throw new Error(`No se pudo guardar la respuesta: ${error instanceof Error ? error.message : 'Error desconocido'}`);
    }
  }

  // Método para destacar/quitar destaque de una reseña
  async pinReview(reviewId: number, pinned: boolean): Promise<Review> {
    try {
      console.log(`${pinned ? 'Destacando' : 'Quitando destaque de'} reseña ${reviewId}`);

      // Primero obtenemos la reseña para conocer su targetId y targetType
      const [currentReview] = await db
        .select()
        .from(reviews)
        .where(eq(reviews.id, reviewId));

      if (!currentReview) {
        throw new Error(`No se encontró la reseña con ID ${reviewId}`);
      }

      // Si estamos destacando la reseña, primero quitamos el destaque de todas las otras reseñas del mismo target
      if (pinned) {
        await db
          .update(reviews)
          .set({ pinned: false })
          .where(
            and(
              eq(reviews.targetId, currentReview.targetId),
              eq(reviews.targetType, currentReview.targetType),
              not(eq(reviews.id, reviewId))
            )
          );
      }

      // Ahora actualizamos la reseña actual
      const [updatedReview] = await db
        .update(reviews)
        .set({ pinned })
        .where(eq(reviews.id, reviewId))
        .returning();

      if (!updatedReview) {
        throw new Error(`No se pudo actualizar la reseña con ID ${reviewId}`);
      }

      return updatedReview;
    } catch (error) {
      console.error(`Error al actualizar el estado de la reseña ${reviewId}:`, error);
      throw new Error(`No se pudo actualizar la reseña: ${error instanceof Error ? error.message : 'Error desconocido'}`);
    }
  }

  // Multi-agency management methods
  async getAgenciesByAdmin(adminAgentId: number): Promise<AgencyAdminView[]> {
    try {
      console.log(`Fetching agencies for admin with ID: ${adminAgentId}`);

      const result = await db
        .select({
          id: agencies.id,
          uuid: agencies.uuid,
          slug: agencies.slug,
          agencyName: agencies.agencyName,
          businessType: agencies.businessType,
          agencyAddress: agencies.agencyAddress,
          latitude: agencies.latitude,
          longitude: agencies.longitude,
          agencyDescription: agencies.agencyDescription,
          agencyLogo: agencies.agencyLogo,
          agencyPhone: agencies.agencyPhone,
          agencyActiveSince: agencies.agencyActiveSince,
          city: agencies.city,
          agencyInfluenceNeighborhoods: agencies.agencyInfluenceNeighborhoods,
          agencySupportedLanguages: agencies.agencySupportedLanguages,
          agencyWebsite: agencies.agencyWebsite,
          agencySocialMedia: agencies.agencySocialMedia,
          deletedAt: agencies.deletedAt,
          createdAt: agencies.createdAt,
        })
        .from(agencies)
        .innerJoin(
          agencyAgents,
          and(
            eq(agencyAgents.agencyId, agencies.id),
            eq(agencyAgents.agentId, adminAgentId),
            eq(agencyAgents.role, 'admin'),
            isNull(agencyAgents.leftAt)
          )
        )
        .where(isNull(agencies.deletedAt))
        .orderBy(agencies.agencyName);

      console.log(`Found ${result.length} agencies for admin ${adminAgentId}`);
      return result;
    } catch (error) {
      console.error("Error fetching agencies by admin:", error);
      return [];
    }
  }

  async getAgency(agencyId: number): Promise<(AgencyAdminView & { adminAgentId: number }) | null> {
    try {
      const [result] = await db
        .select({
          id: agencies.id,
          uuid: agencies.uuid,
          slug: agencies.slug,
          agencyName: agencies.agencyName,
          businessType: agencies.businessType,
          agencyAddress: agencies.agencyAddress,
          latitude: agencies.latitude,
          longitude: agencies.longitude,
          agencyDescription: agencies.agencyDescription,
          agencyLogo: agencies.agencyLogo,
          agencyPhone: agencies.agencyPhone,
          agencyActiveSince: agencies.agencyActiveSince,
          city: agencies.city,
          agencyInfluenceNeighborhoods: agencies.agencyInfluenceNeighborhoods,
          agencySupportedLanguages: agencies.agencySupportedLanguages,
          agencyWebsite: agencies.agencyWebsite,
          agencySocialMedia: agencies.agencySocialMedia,
          deletedAt: agencies.deletedAt,
          createdAt: agencies.createdAt,
          adminAgentId: sql<number>`${agencyAgents.agentId}`,
        })
        .from(agencies)
        .innerJoin(
          agencyAgents,
          and(
            eq(agencyAgents.agencyId, agencies.id),
            eq(agencyAgents.role, 'admin'),
            isNull(agencyAgents.leftAt)
          )
        )
        .where(and(eq(agencies.id, agencyId), isNull(agencies.deletedAt)))
        .limit(1);

      return result || null;
    } catch (error) {
      console.error(`Error fetching agency ${agencyId}:`, error);
      return null;
    }
  }

  async createAgency(agencyData: Partial<InsertAgency>): Promise<Agency> {
    try {
      console.log("Creating agency with data:", agencyData);

      // Aseguramos que el nombre de agencia existe
      if (!agencyData.agencyName) {
        throw new Error("Missing required agencyName field");
      }

      // Import ALL_ZONES constant for default influence neighborhoods
      const { ALL_ZONES } = await import('../shared/schema.js');

      // Insertamos la agencia (admin relationship handled via agency_agents table)
      const [newAgency] = await db
        .insert(agencies)
        .values({
          agencyName: agencyData.agencyName,
          slug: generateAgencySlug(agencyData.agencyName),
          agencyAddress: agencyData.agencyAddress || null,
          latitude: agencyData.latitude ?? null,
          longitude: agencyData.longitude ?? null,
          agencyDescription: agencyData.agencyDescription || null,
          agencyLogo: agencyData.agencyLogo || null,
          agencyInfluenceNeighborhoods:
            agencyData.agencyInfluenceNeighborhoods && agencyData.agencyInfluenceNeighborhoods.length > 0
              ? agencyData.agencyInfluenceNeighborhoods
              : [ALL_ZONES],
          agencySupportedLanguages: agencyData.agencySupportedLanguages || [],
          agencyWebsite: agencyData.agencyWebsite || null,
          agencySocialMedia: agencyData.agencySocialMedia || null,
          agencyActiveSince: agencyData.agencyActiveSince || null,
          agencyPhone: agencyData.agencyPhone || null,
          city: agencyData.city || 'Barcelona',
          networkId: agencyData.networkId ?? null,
        })
        .returning();

      console.log("Agency created successfully:", newAgency);
      return newAgency;
    } catch (error) {
      console.error("Error creating agency:", error);
      throw new Error(
        `Failed to create agency: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }
  }

  async updateAgency(
    id: number,
    agencyData: Partial<InsertAgency>,
  ): Promise<Agency> {
    try {
      console.log(`Updating agency ${id} with data:`, agencyData);

      // Preparar los datos de actualización con mapeo de campos
      const updates: any = {};

      // Mapear campos individuales
      if (agencyData.agencyName !== undefined) updates.agencyName = agencyData.agencyName;
      if (agencyData.agencyAddress !== undefined) updates.agencyAddress = agencyData.agencyAddress;
      if (agencyData.latitude !== undefined) updates.latitude = agencyData.latitude;
      if (agencyData.longitude !== undefined) updates.longitude = agencyData.longitude;
      if (agencyData.agencyDescription !== undefined) updates.agencyDescription = agencyData.agencyDescription;
      if (agencyData.agencyLogo !== undefined) updates.agencyLogo = agencyData.agencyLogo;
      if (agencyData.agencyPhone !== undefined) updates.agencyPhone = agencyData.agencyPhone;
      if (agencyData.city !== undefined) updates.city = agencyData.city;
      if (agencyData.agencyWebsite !== undefined) updates.agencyWebsite = agencyData.agencyWebsite;
      if (agencyData.agencySocialMedia !== undefined) updates.agencySocialMedia = agencyData.agencySocialMedia;
      
      // Campos adicionales
      if (agencyData.agencySupportedLanguages !== undefined) updates.agencySupportedLanguages = agencyData.agencySupportedLanguages;
      if (agencyData.agencyInfluenceNeighborhoods !== undefined) updates.agencyInfluenceNeighborhoods = agencyData.agencyInfluenceNeighborhoods;
      if (agencyData.agencyActiveSince !== undefined) updates.agencyActiveSince = agencyData.agencyActiveSince;

      // Role and access-control fields are intentionally excluded from profile updates.

      console.log('Final update object:', updates);

      // Actualizamos la agencia
      const [updatedAgency] = await db
        .update(agencies)
        .set(updates)
        .where(and(eq(agencies.id, id), isNull(agencies.deletedAt)))
        .returning();

      if (!updatedAgency) {
        throw new Error(`Agency with ID ${id} not found`);
      }

      console.log("Agency updated successfully:", updatedAgency);
      return updatedAgency;
    } catch (error) {
      console.error("Error updating agency:", error);
      throw new Error(
        `Failed to update agency: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }
  }

  // Agency Agents
  async getAgencyAgents(agencyId: number): Promise<User[]> {
    try {
      if (!await this.getAgencyById(agencyId)) return [];
      console.log(`Buscando agentes con agencyId = ${agencyId}`);

      // Select agents through the agency_agents junction table
      const result = await db
        .select({
          agencyAgentId: agencyAgents.id,
          id: agents.id,
          email: agents.email,
          password: agents.password,
          name: agents.name,
          surname: agents.surname,
          description: agents.description,
          avatar: agents.avatar,
          city: agents.city,
          influenceNeighborhoods: agents.influenceNeighborhoods,
          yearsOfExperience: agents.yearsOfExperience,
          languagesSpoken: agents.languagesSpoken,
          agentType: agents.agentType,
          isActive: agents.isActive,
          deletedAt: agents.deletedAt,
          createdAt: agents.createdAt,
          invitationStatus: agents.invitationStatus, // For team table display
          featureTourState: agents.featureTourState,
        })
        .from(agents)
        .innerJoin(
          agencyAgents,
          and(
            eq(agencyAgents.agentId, agents.id),
            eq(agencyAgents.agencyId, agencyId),
            isNull(agencyAgents.leftAt)
          )
        )
        .orderBy(agents.name);

      console.log(`Encontrados ${result.length} agentes vinculados a la agencia ${agencyId}`);

      if (result.length === 0) {
        return [];
      }

      // Single aggregate query for all agency agents (avoids N getAgentReviews round-trips)
      const agentIds = result.map((agent) => agent.id);
      const reviewStatsRows = await db
        .select({
          targetId: reviews.targetId,
          reviewCount: sql<number>`COUNT(*)::integer`,
          reviewAverage: sql<number>`COALESCE(AVG(${reviews.rating}), 0)::float`,
        })
        .from(reviews)
        .where(
          and(
            inArray(reviews.targetId, agentIds),
            eq(reviews.targetType, 'agent'),
            eq(reviews.confirmed, true)
          )
        )
        .groupBy(reviews.targetId);

      const statsByAgentId = new Map(
        reviewStatsRows.map((row) => [
          row.targetId,
          {
            reviewCount: Number(row.reviewCount) || 0,
            reviewAverage: Number(row.reviewAverage) || 0,
          },
        ])
      );

      return result.map((agent) => {
        const stats = statsByAgentId.get(agent.id);
        return {
          ...agent,
          reviewCount: stats?.reviewCount || 0,
          reviewAverage: stats?.reviewAverage || 0,
        };
      });
    } catch (error) {
      console.error(`Error al obtener agentes de la agencia ${agencyId}:`, error);
      return [];
    }
  }

  async createAgencyAgent(agentData: InsertAgencyAgent): Promise<AgencyAgent> {
    // Fetch UUIDs for agent and agency before inserting
    const [agent] = await db.select({ uuid: agents.uuid }).from(agents).where(eq(agents.id, agentData.agentId));
    const [agency] = await db.select({ uuid: agencies.uuid }).from(agencies).where(and(eq(agencies.id, agentData.agencyId), isNull(agencies.deletedAt)));
    
    if (!agent) throw new Error('Agent not found');
    if (!agency) throw new Error('Agency not found');
    
    const [newAgent] = await db
      .insert(agencyAgents)
      .values({
        ...agentData,
        agentUuid: agent.uuid,
        agencyUuid: agency.uuid,
      })
      .returning();
    return newAgent;
  }

  async deleteAgencyAgent(id: number): Promise<void> {
    await db.delete(agencyAgents).where(and(eq(agencyAgents.id, id), sql`EXISTS (
      SELECT 1 FROM agencies WHERE agencies.id = ${agencyAgents.agencyId} AND agencies.deleted_at IS NULL
    )`));
  }

  async deleteAgencyAgentByAgencyAndAgent(agencyId: number, agentId: number): Promise<void> {
    await db
      .delete(agencyAgents)
      .where(
        and(
          eq(agencyAgents.agencyId, agencyId),
          eq(agencyAgents.agentId, agentId),
          isNull(agencyAgents.leftAt),
          sql`EXISTS (SELECT 1 FROM agencies WHERE agencies.id = ${agencyAgents.agencyId} AND agencies.deleted_at IS NULL)`,
        ),
      );
  }

  async removeAgentCompletelyFromPlatform(params: {
    agencyId: number;
    targetAgentId: number;
    adminAgentId: number;
    requestedBy: number;
  }): Promise<void> {
    const { agencyId, targetAgentId, adminAgentId } = params;

    await db.transaction(async (tx) => {
      const [targetMembership] = await tx
        .select({ id: agencyAgents.id, role: agencyAgents.role })
        .from(agencyAgents)
        .where(
          and(
            eq(agencyAgents.agencyId, agencyId),
            eq(agencyAgents.agentId, targetAgentId),
            isNull(agencyAgents.leftAt),
          ),
        );

      if (!targetMembership) {
        throw new Error("Target agent is not an active member of this agency");
      }

      if (targetMembership.role === "admin") {
        throw new Error("Cannot remove an agency admin without transferring admin first");
      }

      const [adminMembership] = await tx
        .select({ id: agencyAgents.id })
        .from(agencyAgents)
        .where(
          and(
            eq(agencyAgents.agencyId, agencyId),
            eq(agencyAgents.agentId, adminAgentId),
            eq(agencyAgents.role, "admin"),
            isNull(agencyAgents.leftAt),
          ),
        );

      if (!adminMembership) {
        throw new Error("Admin assignee is not an active agency admin");
      }

      // Reassign owned records to agency admin
      await tx.update(properties).set({ agentId: adminAgentId }).where(eq(properties.agentId, targetAgentId));
      await tx.update(clients).set({ agentId: adminAgentId }).where(eq(clients.agentId, targetAgentId));
      await tx.update(appointments).set({ agentId: adminAgentId }).where(eq(appointments.agentId, targetAgentId));
      await tx.update(inquiries).set({ agentId: adminAgentId }).where(eq(inquiries.agentId, targetAgentId));
      await tx
        .update(conversationMessages)
        .set({ senderId: adminAgentId })
        .where(and(eq(conversationMessages.senderType, "agent"), eq(conversationMessages.senderId, targetAgentId)));
      await tx.update(propertyVisitRequests).set({ agentId: adminAgentId }).where(eq(propertyVisitRequests.agentId, targetAgentId));
      await tx.update(agentEvents).set({ agentId: adminAgentId }).where(eq(agentEvents.agentId, targetAgentId));
      await tx.update(absenceRequests).set({ agentId: adminAgentId }).where(eq(absenceRequests.agentId, targetAgentId));
      await tx.update(absenceRequests).set({ reviewedBy: adminAgentId }).where(eq(absenceRequests.reviewedBy, targetAgentId));
      await tx
        .update(absenceApprovalAssignments)
        .set({ agentId: adminAgentId })
        .where(eq(absenceApprovalAssignments.agentId, targetAgentId));
      await tx
        .update(absenceApprovalAssignments)
        .set({ approverId: adminAgentId })
        .where(eq(absenceApprovalAssignments.approverId, targetAgentId));

      // Cleanup relationship rows where reassignment is not applicable
      await tx.delete(clientFavoriteAgents).where(eq(clientFavoriteAgents.agentId, targetAgentId));
      await tx.delete(agentFavoriteProperties).where(eq(agentFavoriteProperties.agentId, targetAgentId));
      await tx.delete(workSessions).where(eq(workSessions.agentId, targetAgentId));
      await tx.delete(agencyAgents).where(eq(agencyAgents.agentId, targetAgentId));
      await tx.delete(agentInvitations).where(eq(agentInvitations.invitedBy, targetAgentId));
      await tx.delete(reviews).where(and(eq(reviews.targetType, "agent"), eq(reviews.targetId, targetAgentId)));

      // Final hard delete
      await tx.delete(agents).where(eq(agents.id, targetAgentId));
    });
  }

  // Properties
  async getProperties(limit: number = 100): Promise<Property[]> {
    // Apply default pagination limit to prevent unbounded queries
    // Clamp limit to max 1000 to prevent abuse
    const clampedLimit = Math.min(Math.max(1, limit), 1000);
    const query = db
      .select()
      .from(properties)
      .where(activePropertyAgency)
      .orderBy(sql`${properties.createdAt} DESC`)
      .limit(clampedLimit);
    return await query;
  }

  async getProperty(uuid: string): Promise<Property | undefined> {
    const [property] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.uuid, uuid), activePropertyAgency));
    return property;
  }

  async getPropertyByUuid(uuid: string): Promise<Property | undefined> {
    const [property] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.uuid, uuid), activePropertyAgency));
    return property;
  }

  async getPropertyBySlug(slug: string): Promise<Property | undefined> {
    const [property] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.slug, slug), activePropertyAgency));
    return property;
  }

  async getMostViewedProperties(
    limit: number = 6,
    operationType?: string
  ): Promise<Property[]> {
    try {
      debugLog(`Database query for most viewed properties: ${operationType || 'all'}`);
      
      // Construir la consulta base con campos específicos para mejor rendimiento
      let query = db
        .select({
          uuid: properties.uuid,
          reference: properties.reference,
          title: properties.title,
          address: properties.address,
          neighborhood: properties.neighborhood,
          type: properties.type,
          operationType: properties.operationType,
          price: properties.price,
          previousPrice: properties.previousPrice,
          superficie: properties.superficie,
          bedrooms: properties.bedrooms,
          bathrooms: properties.bathrooms,
          imageUrls: properties.imageUrls,
          mainImageIndex: properties.mainImageIndex,
          features: properties.features,
          viewCount: properties.viewCount,
          createdAt: properties.createdAt,
          agentId: properties.agentId,
          agencyId: properties.agencyId,
          isActive: properties.isActive,
          housingType: properties.housingType,
          housingStatus: properties.housingStatus,
          floor: properties.floor,
          availability: properties.availability,
          availabilityDate: properties.availabilityDate,
        })
        .from(properties)
        .where(and(eq(properties.isActive, true), activePropertyAgency))
        .orderBy(desc(properties.viewCount));

      // Si se especifica un tipo de operación, añadir el filtro
      if (operationType) {
        debugLog(
          `Filtrando propiedades más vistas por tipo de operación: ${operationType}`,
        );
        query = query.where(
          and(
            eq(properties.isActive, true),
            activePropertyAgency,
            eq(properties.operationType, operationType)
          )
        );
      }

      // Aplicar el límite y ejecutar la consulta
      const results = await query.limit(limit);
      
      // Procesar los arrays JSON
      const processedResults = results.map((property) => ({
        ...property,
        imageUrls: this.parseArrayField(property.imageUrls),
        features: this.parseArrayField(property.features),
      }));

      return processedResults;
    } catch (error) {
      console.error('Error al obtener propiedades más vistas:', error);
      return [];
    }
  }

  async incrementPropertyViewCount(uuid: string): Promise<number> {
    const [updated] = await db
      .update(properties)
      .set({ viewCount: sql`${properties.viewCount} + 1` })
      .where(eq(properties.uuid, uuid))
      .returning({ viewCount: properties.viewCount });
    return Number(updated?.viewCount ?? 0);
  }

  async touchAgentLastLogin(id: number): Promise<void> {
    await db
      .update(agents)
      .set({ lastLoginAt: new Date() })
      .where(eq(agents.id, id));
  }

  async touchClientLastLogin(id: number): Promise<void> {
    await db
      .update(clients)
      .set({ lastLoginAt: new Date() })
      .where(eq(clients.id, id));
  }

  async getPropertyByClientId(clientId: number): Promise<Property | undefined> {
    const [property] = await db
      .select()
      .from(properties)
      .where(eq(properties.clientId, clientId))
      .limit(1);
    return property;
  }

  async getPropertiesByAgent(agentId: number): Promise<Property[]> {
    console.log(`Fetching active properties for agent ID: ${agentId}`);
    const result = await db
      .select()
      .from(properties)
      .where(and(eq(properties.agentId, agentId), eq(properties.isActive, true), activePropertyAgency))
      .orderBy(sql`${properties.createdAt} DESC`);

    console.log(`Found ${result.length} active properties for agent ID: ${agentId}`);
    return result;
  }

  async getAllPropertiesByAgent(agentId: number, limit?: number, offset?: number): Promise<Property[]> {
    console.log(`Fetching all properties (active and inactive) for agent ID: ${agentId}, limit: ${limit}, offset: ${offset}`);
    
    // Lean projection with all required fields (never undefined)
    const baseFields = {
      uuid: properties.uuid,
      slug: properties.slug, // SEO-friendly URL slug
      reference: properties.reference,
      // Address fields
      locality: properties.locality, // City/town input for address editing
      streetName: properties.streetName, // Street name input for address editing
      streetNumber: properties.streetNumber, // Street number input for address editing
      address: properties.address,
      hideAddress: properties.hideAddress, // Hide address from public display
      latitude: properties.latitude, // For map display
      longitude: properties.longitude, // For map display
      escalera: properties.escalera,
      planta: properties.planta,
      puerta: properties.puerta,
      type: properties.type,
      operationType: properties.operationType,
      housingType: properties.housingType,
      housingStatus: properties.housingStatus,
      floor: properties.floor,
      features: properties.features,
      availability: properties.availability,
      availabilityDate: properties.availabilityDate,
      previousPrice: properties.previousPrice,
      price: properties.price,
      city: properties.city, // For filtering/display
      district: properties.district, // For filtering/display
      neighborhood: properties.neighborhood,
      bedrooms: properties.bedrooms,
      bathrooms: properties.bathrooms,
      superficie: properties.superficie,
      mainImageIndex: properties.mainImageIndex,
      viewCount: properties.viewCount,
      agentId: properties.agentId,
      agencyId: properties.agencyId,
      isActive: properties.isActive,
      isDraft: properties.isDraft, // For form routing decision
      fraudCount: properties.fraudCount, // For fraud reporting
      moderationStatus: properties.moderationStatus,
      moderationRevision: properties.moderationRevision,
      moderationRequestedActive: properties.moderationRequestedActive,
      moderationFlaggedItems: properties.moderationFlaggedItems,
      moderatedBy: properties.moderatedBy,
      moderationReason: properties.moderationReason,
      createdAt: properties.createdAt,
      title: properties.title,
      imageUrls: properties.imageUrls, // Cloud storage URLs for images
      // Exclude only description field for performance
    };

    let query = db
      .select(baseFields)
      .from(properties)
      .where(and(eq(properties.agentId, agentId), activePropertyAgency))
      .orderBy(sql`${properties.createdAt} DESC`);

    // Add pagination if specified
    if (limit !== undefined) {
      query = query.limit(limit);
    }
    if (offset !== undefined) {
      query = query.offset(offset);
    }

    const result = await query;
    console.log(`Found ${result.length} total properties for agent ID: ${agentId} (lean projection with pagination)`);
    
    // Compatibility layer: ensure imageUrls is always an array
    return result.map(property => ({
      ...property,
      imageUrls: property.imageUrls ?? [],
    }));
  }

  async getPropertiesByAgency(agencyId: number): Promise<Property[]> {
    try {
      if (!await this.getAgencyById(agencyId)) return [];
      console.log(`Obteniendo propiedades para la agencia ${agencyId}`);

      // Get agency agents first to build the query
      const agencyAgents = await this.getAgencyAgents(agencyId);
      const agentIds = agencyAgents.map(agent => agent.id);
      console.log(`Encontrados ${agencyAgents.length} agentes vinculados a la agencia ${agencyId}`);

      // Fixed N+1 query: Use a single query instead of mapping over agents
      // Get all properties in one query using OR condition:
      // - Properties directly linked to agency (agencyId matches), OR
      // - Properties belonging to agency agents (agentId in agency agents list)
      let whereCondition;
      if (agentIds.length > 0) {
        whereCondition = and(
          sql`(${properties.agencyId} = ${agencyId} OR ${properties.agentId} IN (${sql.join(agentIds.map(id => sql`${id}`), sql`, `)}))`,
          eq(properties.isActive, true),
          activePropertyAgency
        );
      } else {
        whereCondition = and(
          eq(properties.agencyId, agencyId),
          eq(properties.isActive, true)
        );
      }

      // Execute single query to get all properties (avoids N+1 problem)
      const allProperties = await db
        .select()
        .from(properties)
        .where(whereCondition)
        .orderBy(sql`${properties.createdAt} DESC`);

      console.log(`Total de propiedades para la agencia ${agencyId}: ${allProperties.length} (optimized single query)`);

      return allProperties;
    } catch (error) {
      console.error(`Error al obtener propiedades para la agencia ${agencyId}:`, error);
      return [];
    }
  }

  async getActivePropertiesCount(agencyId: number): Promise<number> {
    try {
      // Get agency agents
      const agencyAgents = await this.getAgencyAgents(agencyId);
      const agentIds = agencyAgents.map(agent => agent.id);

      // Count distinct active properties that are either:
      // 1. Directly linked to the agency (agencyId matches), OR
      // 2. Belong to agency agents
      // This avoids double-counting properties that have both agencyId and agentId set
      let whereCondition;
      if (agentIds.length > 0) {
        whereCondition = and(
          sql`(${properties.agencyId} = ${agencyId} OR ${properties.agentId} IN (${sql.join(agentIds.map(id => sql`${id}`), sql`, `)}))`,
          eq(properties.isActive, true)
        );
      } else {
        whereCondition = and(
          eq(properties.agencyId, agencyId),
          eq(properties.isActive, true)
        );
      }

      const result = await db
        .select({ count: sql<number>`count(DISTINCT ${properties.uuid})::int` })
        .from(properties)
        .where(whereCondition);

      const totalCount = result[0]?.count ?? 0;
      console.log(`Active properties count for agency ${agencyId}: ${totalCount} (distinct count, no duplicates)`);
      
      return totalCount;
    } catch (error) {
      console.error(`Error counting active properties for agency ${agencyId}:`, error);
      return 0;
    }
  }

  async searchProperties(filters: any): Promise<Property[]> {
    debugLog("Database query for property search filters:", filters);

    // Collect all WHERE conditions
    const whereConditions = [];
    
    // Always filter by isActive = true for public-facing searches
    whereConditions.push(eq(properties.isActive, true));
    whereConditions.push(activePropertyAgency);

    // Aplicar filtros si están definidos
    if (filters) {
      // Filtrar por tipo de operación (Venta o Alquiler)
      if (filters.operationType) {
        debugLog(
          `Filtrando por tipo de operación: ${filters.operationType}`,
        );
        whereConditions.push(eq(properties.operationType, filters.operationType));
      }

      // Filtrar por tipo de inmueble (Vivienda, Oficinas, etc.)
      if (filters.propertyType) {
        debugLog(
          `Filtrando por tipo de inmueble: ${filters.propertyType}`,
        );
        whereConditions.push(eq(properties.type, filters.propertyType));
      }

      // Filtrar por barrio(s)
      if (filters.neighborhoods) {
        let neighborhoods;
        if (Array.isArray(filters.neighborhoods)) {
          neighborhoods = filters.neighborhoods;
        } else if (typeof filters.neighborhoods === 'string' && filters.neighborhoods.includes(',')) {
          // Split comma-separated string into array of neighborhoods
          neighborhoods = filters.neighborhoods.split(',').map((n: string) => n.trim());
        } else {
          neighborhoods = [filters.neighborhoods];
        }

        debugLog(`Filtrando por barrios: ${neighborhoods.join(", ")}`);

        // Si hay múltiples barrios, usamos OR
        if (neighborhoods.length > 1) {
          whereConditions.push(
            or(...neighborhoods.map((n: string) => eq(properties.neighborhood, n)))
          );
        } else {
          // Si es solo un barrio
          whereConditions.push(eq(properties.neighborhood, neighborhoods[0]));
        }
      }

      // Filtrar por precio mínimo si está definido
      if (filters.priceMin !== undefined && filters.priceMin !== null) {
        debugLog(`Filtrando por precio mínimo: ${filters.priceMin}`);
        whereConditions.push(gte(properties.price, Number(filters.priceMin)));
      }

      // Filtrar por precio máximo si está definido
      if (filters.priceMax !== undefined && filters.priceMax !== null) {
        debugLog(`Filtrando por precio máximo: ${filters.priceMax}`);
        whereConditions.push(lte(properties.price, Number(filters.priceMax)));
      }

      // Filtrar por número de habitaciones si está definido
      if (filters.bedrooms !== undefined && filters.bedrooms !== null) {
        debugLog(`Filtrando por habitaciones: ${filters.bedrooms}`);
        whereConditions.push(gte(properties.bedrooms, Number(filters.bedrooms)));
      }

      // Filtrar por número de baños si está definido
      if (filters.bathrooms !== undefined && filters.bathrooms !== null) {
        debugLog(`Filtrando por baños: ${filters.bathrooms}`);
        whereConditions.push(gte(properties.bathrooms, Number(filters.bathrooms)));
      }

      // Filtrar por características si están definidas
      if (filters.features) {
        const features = Array.isArray(filters.features)
          ? filters.features
          : filters.features.split(",");

        if (features.length > 0) {
          debugLog(`Filtrando por características: ${features.join(", ")}`);
          // Para cada característica, verificamos que esté en el array de la propiedad
          features.forEach((feature: string) => {
            whereConditions.push(
              sql`${properties.features} @> ARRAY[${feature}]::text[]`
            );
          });
        }
      }

      // Helper to coerce any truthy querystring value to a real boolean
      const isTrue = (v: any) => v === true || v === "true" || v === 1 || v === "1";

      // Filtros de exclusión / requisitos
      if (isTrue(filters.excludeSinglePhoto)) {
        whereConditions.push(sql`coalesce(cardinality(${properties.imageUrls}), 0) > 1`);
      }
      if (isTrue(filters.requireExactAddress)) {
        whereConditions.push(eq(properties.hideAddress, false));
      }
      if (isTrue(filters.requireCedulaHabitabilidad)) {
        whereConditions.push(eq(properties.hasCedulaHabitabilidad, true));
      }
      if (isTrue(filters.excludeOcupados)) {
        // The canonical occupied value in the housingStatus enum is
        // "Ocupada ilegalmente" (see shared/schema.ts housingStatus).
        whereConditions.push(
          sql`${properties.housingStatus} IS DISTINCT FROM 'Ocupada ilegalmente'`
        );
      }
      if (isTrue(filters.excludeAlquilados)) {
        whereConditions.push(ne(properties.managementStatus, "Alquilada"));
      }
    }

    // Build query with all conditions using defined fields
    const searchFields = {
      uuid: properties.uuid,
      reference: properties.reference,
      address: properties.address,
      hideAddress: properties.hideAddress,
      escalera: properties.escalera,
      planta: properties.planta,
      puerta: properties.puerta,
      type: properties.type,
      operationType: properties.operationType,
      housingType: properties.housingType,
      housingStatus: properties.housingStatus,
      managementStatus: properties.managementStatus,
      hasCedulaHabitabilidad: properties.hasCedulaHabitabilidad,
      propertyCondition: properties.propertyCondition,
      floor: properties.floor,
      features: properties.features,
      availability: properties.availability,
      availabilityDate: properties.availabilityDate,
      previousPrice: properties.previousPrice,
      price: properties.price,
      city: properties.city,
      district: properties.district,
      neighborhood: properties.neighborhood,
      bedrooms: properties.bedrooms,
      bathrooms: properties.bathrooms,
      superficie: properties.superficie,
      mainImageIndex: properties.mainImageIndex,
      viewCount: properties.viewCount,
      agentId: properties.agentId,
      agencyId: properties.agencyId,
      isActive: properties.isActive,
      createdAt: properties.createdAt,
      title: properties.title,
      imageUrls: properties.imageUrls, // Include URL-based images (lean performance)
      // Exclude description for performance
    };

    let query = db.select(searchFields).from(properties);
    
    if (whereConditions.length > 0) {
      debugLog(`Aplicando ${whereConditions.length} condiciones WHERE con AND`);
      query = query.where(and(...whereConditions));
    }

    // Ordenar por precio (por defecto)
    query = query.orderBy(properties.price);
    
    // Apply pagination limit to prevent unbounded queries (max 500 results)
    const maxResults = 500;
    query = query.limit(maxResults);

    debugLog("Ejecutando consulta de propiedades con filtros");
    const result = await query;
    debugLog(`Consulta completada. Encontradas ${result.length} propiedades que coinciden con los filtros.`);
    
    // Compatibility layer: ensure imageUrls is always an array
    const compatibleResult = result.map(property => ({
      ...property,
      imageUrls: property.imageUrls ?? [],
    }));
    
    return compatibleResult;
  }

  async createProperty(property: InsertProperty): Promise<Property> {
    const propertyWithSlug = {
      ...property,
      slug: property.title && property.neighborhood 
        ? generatePropertySlug(property.title, property.neighborhood, property.reference || undefined)
        : undefined
    };
    
    const [newProperty] = await db
      .insert(properties)
      .values(propertyWithSlug)
      .returning();
    
    if (newProperty.title && newProperty.neighborhood && !newProperty.slug) {
      const finalSlug = generatePropertySlug(
        newProperty.title,
        newProperty.neighborhood,
        newProperty.reference || undefined,
        newProperty.uuid,
      );
      const [updatedProperty] = await db
        .update(properties)
        .set({ slug: finalSlug })
        .where(eq(properties.uuid, newProperty.uuid))
        .returning();
      
      // Clear property caches so new property appears in searches immediately
      cache.clearPropertyCaches();
      return updatedProperty;
    }
    
    // Clear property caches so new property appears in searches immediately
    cache.clearPropertyCaches();
    return newProperty;
  }

  async updateProperty(
    uuid: string,
    property: InsertProperty,
  ): Promise<Property> {
    // Get current property to track price changes
    const currentProperty = await this.getPropertyByUuid(uuid);
    
    // Build update object, only including defined fields
    const propertyToUpdate: Record<string, any> = {};
    for (const [key, value] of Object.entries(property)) {
      if (value !== undefined) {
        propertyToUpdate[key] = value;
      }
    }
    
    // Handle price change tracking: only when price is explicitly provided
    if (currentProperty && propertyToUpdate.price !== undefined) {
      const newPrice = propertyToUpdate.price as number | null;
      const currentPrice = currentProperty.price;

      if (typeof newPrice === "number" && typeof currentPrice === "number" && newPrice < currentPrice) {
        // Price decreased - save old price as previousPrice
        propertyToUpdate.previousPrice = currentPrice;
      } else if (typeof newPrice === "number" && typeof currentPrice === "number" && newPrice > currentPrice) {
        // Price increased - clear previousPrice (no longer a price drop)
        propertyToUpdate.previousPrice = null;
      }
      // If price unchanged, don't modify previousPrice (preserve existing value)
    }
    
    const [updatedProperty] = await db
      .update(properties)
      .set(propertyToUpdate)
      .where(eq(properties.uuid, uuid))
      .returning();
    
    // Clear property caches so updated property reflects in searches immediately
    cache.clearPropertyCaches();
    return updatedProperty;
  }

  async updatePropertyAddress(uuid: string, address: string, lat?: number, lng?: number): Promise<Property> {
    const updateData: any = { address };
    if (lat !== undefined && lng !== undefined) {
      updateData.lat = lat;
      updateData.lng = lng;
    }
    
    const [updatedProperty] = await db
      .update(properties)
      .set(updateData)
      .where(eq(properties.uuid, uuid))
      .returning();
    return updatedProperty;
  }

  async deleteProperty(uuid: string): Promise<void> {
    await db.delete(properties).where(eq(properties.uuid, uuid));
    // Clear property caches so deleted property is removed from searches immediately
    cache.clearPropertyCaches();
  }

  async togglePropertyStatus(uuid: string, isActive: boolean): Promise<Property> {
    const [updatedProperty] = await db
      .update(properties)
      .set({ isActive })
      .where(eq(properties.uuid, uuid))
      .returning();
    
    // Clear property caches so status change reflects in searches immediately
    cache.clearPropertyCaches();
    return updatedProperty;
  }

  // Clients
  async getClients(options?: { limit?: number; offset?: number }): Promise<Client[]> {
    const limit = Math.max(1, Math.min(500, Number(options?.limit ?? 100)));
    const offset = Math.max(0, Number(options?.offset ?? 0));
    return await db.select().from(clients).limit(limit).offset(offset);
  }

  async getClient(id: number): Promise<Client | undefined> {
    const [client] = await db.select().from(clients).where(eq(clients.id, id));
    return client;
  }

  async getClientByEmail(email: string): Promise<Client | undefined> {
    const [client] = await db.select().from(clients).where(eq(clients.email, email));
    return client;
  }

  async getClientWithPasswordByEmail(email: string): Promise<Client | undefined> {
    const [client] = await db
      .select()
      .from(clients)
      .where(and(eq(clients.email, email), isNotNull(clients.password)))
      .orderBy(desc(clients.id))
      .limit(1);
    return client;
  }

  async getClientsByAgent(agentId: number): Promise<Client[]> {
    return await db
      .select()
      .from(clients)
      .where(eq(clients.agentId, agentId))
      .orderBy(clients.name);
  }

  async getClientsByAgency(agencyId: number): Promise<Array<Client & { agentName: string | null }>> {
    const agencyAgentsList = await db
      .select({ agentId: agents.id, name: agents.name, surname: agents.surname })
      .from(agencyAgents)
      .innerJoin(agents, eq(agencyAgents.agentUuid, agents.uuid))
      .innerJoin(agencies, eq(agencyAgents.agencyUuid, agencies.uuid))
      .where(and(eq(agencies.id, agencyId), isNull(agencies.deletedAt), isNull(agencyAgents.leftAt)));

    const agentIds = agencyAgentsList.map(a => a.agentId);
    if (agentIds.length === 0) return [];

    const agentNames = new Map(
      agencyAgentsList.map((a) => [a.agentId, `${a.name || ""} ${a.surname || ""}`.trim() || null]),
    );

    const rows = await db
      .select()
      .from(clients)
      .where(inArray(clients.agentId, agentIds))
      .orderBy(clients.name);
    return rows.map((row) => ({ ...row, agentName: row.agentId != null ? agentNames.get(row.agentId) ?? null : null }));
  }

  async createClient(client: InsertClient): Promise<Client> {
    const normalizedPassword =
      client.password && !isPasswordHashed(client.password)
        ? await hashPassword(client.password)
        : client.password;

    return await db.transaction(async (tx) => {
      const [newClient] = await tx
        .insert(clients)
        .values({
          ...client,
          password: normalizedPassword,
          propertyPreferences: client.propertyPreferences ?? null,
        })
        .returning();

      // Drizzle ORM silently omits client_type and tags from its generated SQL,
      // so patch them in the same transaction via execute.
      await tx.execute(sql`
        UPDATE clients
        SET
          client_type = ${client.clientType ?? null},
          tags = ${client.tags ?? null},
          property_preferences = ${client.propertyPreferences ?? null}
        WHERE id = ${newClient.id}
      `);

      const [patched] = await tx
        .select()
        .from(clients)
        .where(eq(clients.id, newClient.id));
      return patched ?? newClient;
    });
  }

  async updateClient(id: number, client: InsertClient): Promise<Client> {
    const existing = await this.getClient(id);
    const normalizedPassword =
      client.password && !isPasswordHashed(client.password)
        ? await hashPassword(client.password)
        : client.password;

    const existingHistory: ContactHistoryEntry[] = Array.isArray(existing?.contactHistory)
      ? (existing!.contactHistory as ContactHistoryEntry[])
      : [];
    const incomingHistory: ContactHistoryEntry[] = Array.isArray(client.contactHistory)
      ? (client.contactHistory as ContactHistoryEntry[])
      : [];

    // Merge by id so client-sent notes are kept and server-side entries are not wiped.
    const historyById = new Map<string, ContactHistoryEntry>();
    for (const entry of existingHistory) {
      if (entry?.id) historyById.set(entry.id, entry);
    }
    for (const entry of incomingHistory) {
      if (entry?.id) historyById.set(entry.id, entry);
    }
    let contactHistory = Array.from(historyById.values());

    if (existing && client.status && existing.status !== client.status) {
      contactHistory = [
        ...contactHistory,
        {
          id: crypto.randomUUID(),
          type: "status_change",
          status: client.status,
          previousStatus: existing.status,
          timestamp: new Date().toISOString(),
          note: "status_change",
        },
      ];
    }

    return await db.transaction(async (tx) => {
      const {
        clientType: _clientType,
        tags: _tags,
        ...clientFields
      } = client;
      const [updatedClient] = await tx
        .update(clients)
        .set({
          ...clientFields,
          password: normalizedPassword,
          propertyPreferences: client.propertyPreferences ?? null,
          contactHistory,
        })
        .where(eq(clients.id, id))
        .returning();

      // Drizzle does not reliably include these custom-typed columns in its
      // generated update, so patch them in the same transaction. PostgreSQL
      // needs an explicit array expression because the incoming value is a
      // JavaScript array.
      const tagsSql = Array.isArray(client.tags)
        ? sql`ARRAY[${sql.join(client.tags.map((tag) => sql`${tag}`), sql`, `)}]::text[]`
        : sql`NULL::text[]`;
      await tx.execute(sql`
        UPDATE clients
        SET
          client_type = ${client.clientType ?? null},
          tags = ${tagsSql},
          property_preferences = ${client.propertyPreferences ?? null},
          contact_history = ${JSON.stringify(contactHistory)}::jsonb
        WHERE id = ${updatedClient.id}
      `);

      const [patched] = await tx
        .select()
        .from(clients)
        .where(eq(clients.id, id));
      return patched ?? { ...updatedClient, contactHistory };
    });
  }

  async updateClientProfile(id: number, profileData: Partial<Client>): Promise<Client | undefined> {
    try {
      const normalizedProfileData = { ...profileData };
      if (
        normalizedProfileData.password &&
        !isPasswordHashed(normalizedProfileData.password)
      ) {
        normalizedProfileData.password = await hashPassword(normalizedProfileData.password);
      }

      const [updatedClient] = await db
        .update(clients)
        .set(normalizedProfileData)
        .where(eq(clients.id, id))
        .returning();
      return updatedClient;
    } catch (error) {
      console.error('Error updating client profile:', error);
      return undefined;
    }
  }

  async createPasswordResetToken(data: InsertPasswordResetToken): Promise<PasswordResetToken> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`password-reset:${data.userType}:${data.userId}`}))`);
      await tx
        .delete(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.userType, data.userType),
            eq(passwordResetTokens.userId, data.userId),
            isNull(passwordResetTokens.usedAt),
          ),
        );

      const [token] = await tx.insert(passwordResetTokens).values(data).returning();
      return token;
    });
  }

  async getValidPasswordResetToken(tokenHash: string): Promise<PasswordResetToken | undefined> {
    const [token] = await db
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.tokenHash, tokenHash),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return token;
  }

  async resetPasswordWithToken(tokenHash: string, passwordHash: string): Promise<PasswordResetToken | undefined> {
    return await db.transaction(async (tx) => {
      const [token] = await tx
        .select()
        .from(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.tokenHash, tokenHash),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, new Date()),
          ),
        )
        .limit(1);

      if (!token) return undefined;

      const [claimedToken] = await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(passwordResetTokens.id, token.id),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, new Date()),
          ),
        )
        .returning();

      if (!claimedToken) return undefined;

      if (token.userType === "agent") {
        const [updatedAgent] = await tx
          .update(agents)
          .set({ password: passwordHash })
          .where(eq(agents.id, token.userId))
          .returning({ id: agents.id });
        if (!updatedAgent) throw new Error("Password reset agent not found");
      } else {
        const [updatedClient] = await tx
          .update(clients)
          .set({ password: passwordHash })
          .where(eq(clients.id, token.userId))
          .returning({ id: clients.id });
        if (!updatedClient) throw new Error("Password reset client not found");
      }

      await tx
        .delete(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.userType, token.userType),
            eq(passwordResetTokens.userId, token.userId),
            ne(passwordResetTokens.id, token.id),
          ),
        );

      return token;
    });
  }

  async invalidateSessionsForUser(userType: "agent" | "client", userId: number): Promise<void> {
    await db.execute(sql`
      DELETE FROM "session"
      WHERE sess->'user'->>'id' = ${String(userId)}
        AND sess->'user'->>'isClient' = ${userType === "client" ? "true" : "false"}
    `);
  }

  async deleteClient(id: number): Promise<void> {
    await db.delete(clients).where(eq(clients.id, id));
  }

  async getClientPropertyStatuses(clientId: number): Promise<ClientPropertyStatusRecord[]> {
    return db
      .select()
      .from(clientPropertyStatuses)
      .where(eq(clientPropertyStatuses.clientId, clientId))
      .orderBy(desc(clientPropertyStatuses.updatedAt));
  }

  async getClientPropertyStatusesForProperty(
    propertyUuid: string,
    clientIds: number[],
  ): Promise<ClientPropertyStatusRecord[]> {
    if (clientIds.length === 0) return [];
    return db
      .select()
      .from(clientPropertyStatuses)
      .where(
        and(
          eq(clientPropertyStatuses.propertyUuid, propertyUuid),
          inArray(clientPropertyStatuses.clientId, clientIds),
        ),
      )
      .orderBy(desc(clientPropertyStatuses.updatedAt));
  }

  async upsertClientPropertyStatus(
    clientId: number,
    propertyUuid: string,
    status: ClientPropertyStatus,
    options: { preserveFinal?: boolean } = {},
  ): Promise<ClientPropertyStatusRecord> {
    const existing = await db
      .select()
      .from(clientPropertyStatuses)
      .where(
        and(
          eq(clientPropertyStatuses.clientId, clientId),
          eq(clientPropertyStatuses.propertyUuid, propertyUuid),
        ),
      )
      .limit(1);

    if (
      options.preserveFinal &&
      existing[0] &&
      preservesFinalClientPropertyStatus(existing[0].status as ClientPropertyStatus, status)
    ) {
      return existing[0];
    }

    const [result] = await db
      .insert(clientPropertyStatuses)
      .values({ clientId, propertyUuid, status })
      .onConflictDoUpdate({
        target: [clientPropertyStatuses.clientId, clientPropertyStatuses.propertyUuid],
        set: { status, updatedAt: new Date() },
      })
      .returning();
    return result;
  }

  async getLinkedPropertiesForClient(clientId: number): Promise<Property[]> {
    const rows = await db
      .select({ property: properties })
      .from(clientPropertyStatuses)
      .innerJoin(properties, eq(clientPropertyStatuses.propertyUuid, properties.uuid))
      .where(
        and(
          eq(clientPropertyStatuses.clientId, clientId),
          eq(clientPropertyStatuses.linkedForTransaction, true),
          activePropertyAgency,
        ),
      )
      .orderBy(desc(clientPropertyStatuses.updatedAt));
    return rows.map((row) => row.property);
  }

  async setClientPropertyLinkedForTransaction(
    clientId: number,
    propertyUuid: string,
    linked: boolean,
  ): Promise<ClientPropertyStatusRecord> {
    const [result] = await db
      .insert(clientPropertyStatuses)
      .values({ clientId, propertyUuid, linkedForTransaction: linked })
      .onConflictDoUpdate({
        target: [clientPropertyStatuses.clientId, clientPropertyStatuses.propertyUuid],
        set: { linkedForTransaction: linked, updatedAt: new Date() },
      })
      .returning();
    return result;
  }

  // Neighborhood Ratings
  async getNeighborhoodRatings(
    neighborhood: string,
    city: string = 'Barcelona',
    district?: string
  ): Promise<NeighborhoodRating[]> {
    const conditions = [
      eq(neighborhoodRatings.neighborhood, neighborhood),
      eq(neighborhoodRatings.city, city)
    ];
    
    if (district) {
      conditions.push(eq(neighborhoodRatings.district, district));
    }
    
    return await db
      .select()
      .from(neighborhoodRatings)
      .where(and(...conditions));
  }

  async getNeighborhoodRatingsAverage(
    neighborhood: string,
    city: string = 'Barcelona',
    district?: string
  ): Promise<Record<string, number>> {
    try {
      // Check cache first to dramatically improve tab switching performance
      const cacheKey = `neighborhood_ratings_${city}_${district || 'all'}_${neighborhood}`;
      const cached = cache.get<Record<string, number>>(cacheKey);
      if (cached) {
        debugLog(`Cache hit for neighborhood ratings: ${neighborhood}`);
        return cached;
      }

      debugLog(`Calculating averages for neighborhood: ${neighborhood}`);

      // Build conditions for hierarchical filtering
      const conditions = [
        eq(neighborhoodRatings.neighborhood, neighborhood),
        eq(neighborhoodRatings.city, city)
      ];
      
      if (district) {
        conditions.push(eq(neighborhoodRatings.district, district));
      }

      // Query the database for actual ratings
      const ratings = await db
        .select()
        .from(neighborhoodRatings)
        .where(and(...conditions));

      if (!ratings || ratings.length === 0) {
        debugLog(`No ratings found for neighborhood: ${neighborhood}`);
        const result = { count: 0 };
        // Cache for 5 minutes to reduce database load even for empty results
        cache.set(cacheKey, result, 300);
        return result;
      }

      debugLog(`Found ${ratings.length} ratings for ${neighborhood}`);

      // Calculate averages
      const averages = {
        count: ratings.length,
        security: Number((ratings.reduce((sum, r) => sum + Number(r.security), 0) / ratings.length).toFixed(1)),
        parking: Number((ratings.reduce((sum, r) => sum + Number(r.parking), 0) / ratings.length).toFixed(1)),
        familyFriendly: Number((ratings.reduce((sum, r) => sum + Number(r.familyFriendly), 0) / ratings.length).toFixed(1)),
        publicTransport: Number((ratings.reduce((sum, r) => sum + Number(r.publicTransport), 0) / ratings.length).toFixed(1)),
        greenSpaces: Number((ratings.reduce((sum, r) => sum + Number(r.greenSpaces), 0) / ratings.length).toFixed(1)),
        services: Number((ratings.reduce((sum, r) => sum + Number(r.services), 0) / ratings.length).toFixed(1)),
      };

      debugLog(`Calculated averages for ${neighborhood}:`, averages);

      // Cache for 10 minutes to eliminate repeated API calls
      cache.set(cacheKey, averages, 600);
      
      return averages;
    } catch (error) {
      console.error(`Error calculating averages for neighborhood ${neighborhood}:`, error);
      // Return empty result on error
      return { count: 0 };
    }
  }

  // Get all Barcelona neighborhoods (for consistency with property search)
  async getAllNeighborhoodsWithRatings(): Promise<string[]> {
    // Import the shared neighborhood list to avoid duplication
    const { BARCELONA_NEIGHBORHOODS } = await import('./utils/neighborhoods');
    return [...BARCELONA_NEIGHBORHOODS].sort();
  }

  async createNeighborhoodRating(
    rating: InsertNeighborhoodRating,
  ): Promise<NeighborhoodRating> {
    // Convertir números a strings para los campos decimal
    const convertedRating = {
      neighborhood: rating.neighborhood,
      city: rating.city || 'Barcelona',
      district: rating.district,
      security: String(rating.security),
      parking: String(rating.parking),
      familyFriendly: String(rating.familyFriendly),
      publicTransport: String(rating.publicTransport),
      greenSpaces: String(rating.greenSpaces),
      services: String(rating.services),
      userId: rating.userId,
    };

    const [newRating] = await db
      .insert(neighborhoodRatings)
      .values(convertedRating)
      .returning();
    
    // Invalidate the cache for this neighborhood so new ratings appear immediately
    const city = rating.city || 'Barcelona';
    const cacheKey = `neighborhood_ratings_${city}_${rating.district || 'all'}_${rating.neighborhood}`;
    cache.delete(cacheKey);
    console.log(`Cache invalidated for neighborhood ratings: ${rating.neighborhood}`);
    
    return newRating;
  }

  // Appointments
  async getAppointmentsByClient(clientId: number): Promise<Appointment[]> {
    return await db
      .select()
      .from(appointments)
      .where(eq(appointments.clientId, clientId))
      .orderBy(sql`${appointments.date} DESC, ${appointments.time} DESC`);
  }

  async getAppointmentsByAgent(agentId: number): Promise<Appointment[]> {
    return await db
      .select()
      .from(appointments)
      .where(eq(appointments.agentId, agentId))
      .orderBy(sql`${appointments.date} DESC, ${appointments.time} DESC`);
  }

  async createAppointment(
    appointment: InsertAppointment,
  ): Promise<Appointment> {
    const [newAppointment] = await db
      .insert(appointments)
      .values(appointment)
      .returning();
    return newAppointment;
  }

  async updateAppointment(
    id: number,
    appointment: Partial<InsertAppointment>,
  ): Promise<Appointment> {
    const [updatedAppointment] = await db
      .update(appointments)
      .set(appointment)
      .where(eq(appointments.id, id))
      .returning();
    return updatedAppointment;
  }

  async deleteAppointment(id: number): Promise<void> {
    await db.delete(appointments).where(eq(appointments.id, id));
  }

  // Inquiries
  async getInquiriesByAgent(agentId: number): Promise<Inquiry[]> {
    const results = await db
      .select({
        id: inquiries.id,
        name: inquiries.name,
        email: inquiries.email,
        phone: inquiries.phone,
        message: inquiries.message,
        propertyUuid: inquiries.propertyUuid,
        agentId: inquiries.agentId,
        ownerClientId: inquiries.ownerClientId,
        status: inquiries.status,
        createdAt: inquiries.createdAt,
        property: {
          title: properties.title,
          address: properties.address,
          reference: properties.reference,
        },
      })
      .from(inquiries)
      .leftJoin(properties, eq(inquiries.propertyUuid, properties.uuid))
      .where(eq(inquiries.agentId, agentId))
      .orderBy(sql`${inquiries.createdAt} DESC`);
    
    return results as Inquiry[];
  }

  async getInquiriesByClient(clientEmail: string): Promise<Inquiry[]> {
    const results = await db
      .select({
        id: inquiries.id,
        name: inquiries.name,
        email: inquiries.email,
        phone: inquiries.phone,
        message: inquiries.message,
        propertyUuid: inquiries.propertyUuid,
        agentId: inquiries.agentId,
        ownerClientId: inquiries.ownerClientId,
        status: inquiries.status,
        createdAt: inquiries.createdAt,
        property: {
          title: properties.title,
          address: properties.address,
          reference: properties.reference,
        },
        agent: {
          id: agents.id,
          name: agents.name,
          surname: agents.surname,
          avatar: agents.avatar,
        },
      })
      .from(inquiries)
      .leftJoin(properties, eq(inquiries.propertyUuid, properties.uuid))
      .leftJoin(agents, eq(inquiries.agentId, agents.id))
      .where(eq(inquiries.email, clientEmail))
      .orderBy(sql`${inquiries.createdAt} DESC`);
    
    return results as Inquiry[];
  }

  async getInquiriesByOwnerClient(clientId: number): Promise<Inquiry[]> {
    const results = await db
      .select({
        id: inquiries.id,
        name: inquiries.name,
        email: inquiries.email,
        phone: inquiries.phone,
        message: inquiries.message,
        propertyUuid: inquiries.propertyUuid,
        agentId: inquiries.agentId,
        ownerClientId: inquiries.ownerClientId,
        status: inquiries.status,
        createdAt: inquiries.createdAt,
        property: {
          title: properties.title,
          address: properties.address,
          reference: properties.reference,
        },
      })
      .from(inquiries)
      .leftJoin(properties, eq(inquiries.propertyUuid, properties.uuid))
      .where(eq(inquiries.ownerClientId, clientId))
      .orderBy(sql`${inquiries.createdAt} DESC`);

    return results as Inquiry[];
  }

  async getInquiryById(id: number): Promise<Inquiry | undefined> {
    const [inquiry] = await db
      .select()
      .from(inquiries)
      .where(eq(inquiries.id, id));
    return inquiry;
  }

  async createInquiry(inquiry: InsertInquiry): Promise<Inquiry> {
    const [newInquiry] = await db.insert(inquiries).values(inquiry).returning();
    return newInquiry;
  }

  async updateInquiryStatus(id: number, status: string): Promise<Inquiry> {
    const [updatedInquiry] = await db
      .update(inquiries)
      .set({ status })
      .where(eq(inquiries.id, id))
      .returning();
    return updatedInquiry;
  }

  // Conversation Messages
  async createConversationMessage(message: InsertConversationMessage): Promise<ConversationMessage> {
    const [newMessage] = await db
      .insert(conversationMessages)
      .values(message)
      .returning();
    return newMessage;
  }

  async getConversationMessages(inquiryId: number): Promise<ConversationMessage[]> {
    return await db
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.inquiryId, inquiryId))
      .orderBy(conversationMessages.createdAt);
  }

  async markMessagesAsRead(inquiryId: number, readerType: 'client' | 'agent' | 'owner'): Promise<void> {
    // Mark messages from the other party as read.
    // Applicant reads agent replies. Agent or listing owner reads the applicant.
    const senderToMark = readerType === 'client' ? 'agent' : 'client';
    
    await db
      .update(conversationMessages)
      .set({ status: 'read' })
      .where(
        and(
          eq(conversationMessages.inquiryId, inquiryId),
          eq(conversationMessages.senderType, senderToMark),
          ne(conversationMessages.status, 'read')
        )
      );
  }

  // Pinned Conversations methods
  async pinConversation(userType: string, userId: number, userEmail: string | null, inquiryId: number): Promise<PinnedConversation> {
    // First check if user already has 3 pinned conversations
    const existingPinned = await db
      .select()
      .from(pinnedConversations)
      .where(
        and(
          eq(pinnedConversations.userType, userType),
          userType === "agent" 
            ? eq(pinnedConversations.userId, userId)
            : eq(pinnedConversations.userEmail, userEmail!)
        )
      );

    if (existingPinned.length >= 3) {
      throw new Error("Cannot pin more than 3 conversations");
    }

    // Check if already pinned
    const alreadyPinned = existingPinned.find(p => p.inquiryId === inquiryId);
    if (alreadyPinned) {
      return alreadyPinned;
    }

    const [pinnedConversation] = await db
      .insert(pinnedConversations)
      .values({
        userType,
        userId,
        userEmail,
        inquiryId
      })
      .returning();

    return pinnedConversation;
  }

  async unpinConversation(userType: string, userId: number, userEmail: string | null, inquiryId: number): Promise<void> {
    await db
      .delete(pinnedConversations)
      .where(
        and(
          eq(pinnedConversations.userType, userType),
          userType === "agent" 
            ? eq(pinnedConversations.userId, userId)
            : eq(pinnedConversations.userEmail, userEmail!),
          eq(pinnedConversations.inquiryId, inquiryId)
        )
      );
  }

  async getPinnedConversations(userType: string, userId: number, userEmail: string | null): Promise<number[]> {
    const pinnedList = await db
      .select({ inquiryId: pinnedConversations.inquiryId })
      .from(pinnedConversations)
      .where(
        and(
          eq(pinnedConversations.userType, userType),
          userType === "agent" 
            ? eq(pinnedConversations.userId, userId)
            : eq(pinnedConversations.userEmail, userEmail!)
        )
      )
      .orderBy(desc(pinnedConversations.createdAt));

    return pinnedList.map(p => p.inquiryId);
  }

  async isConversationPinned(userType: string, userId: number, userEmail: string | null, inquiryId: number): Promise<boolean> {
    const pinned = await db
      .select()
      .from(pinnedConversations)
      .where(
        and(
          eq(pinnedConversations.userType, userType),
          userType === "agent" 
            ? eq(pinnedConversations.userId, userId)
            : eq(pinnedConversations.userEmail, userEmail!),
          eq(pinnedConversations.inquiryId, inquiryId)
        )
      )
      .limit(1);

    return pinned.length > 0;
  }

  async getFavoriteAgentsByClient(clientId: number): Promise<User[]> {
    const favorites = await db
      .select({
        id: agents.id,
        email: agents.email,
        password: agents.password,
        name: agents.name,
        surname: agents.surname,
        avatar: agents.avatar,
        createdAt: agents.createdAt,
        yearsOfExperience: agents.yearsOfExperience,
        influenceNeighborhoods: agents.influenceNeighborhoods,
        description: agents.description,
        languagesSpoken: agents.languagesSpoken,
        isAdmin: agents.isAdmin,
      })
      .from(clientFavoriteAgents)
      .innerJoin(agents, eq(clientFavoriteAgents.agentId, agents.id))
      .where(and(eq(clientFavoriteAgents.clientId, clientId), publicAgentCondition()));

    return favorites;
  }

  async toggleFavoriteAgent(clientId: number, agentId: number): Promise<boolean> {
    // Check if already favorited
    const existing = await db
      .select()
      .from(clientFavoriteAgents)
      .where(
        and(
          eq(clientFavoriteAgents.clientId, clientId),
          eq(clientFavoriteAgents.agentId, agentId)
        )
      );

    if (existing.length > 0) {
      // Remove from favorites
      await db
        .delete(clientFavoriteAgents)
        .where(
          and(
            eq(clientFavoriteAgents.clientId, clientId),
            eq(clientFavoriteAgents.agentId, agentId)
          )
        );
      return false;
    } else {
      // Add to favorites
      await db
        .insert(clientFavoriteAgents)
        .values({ clientId, agentId });
      return true;
    }
  }

  async isFavoriteAgent(clientId: number, agentId: number): Promise<boolean> {
    const favorite = await db
      .select()
      .from(clientFavoriteAgents)
      .where(
        and(
          eq(clientFavoriteAgents.clientId, clientId),
          eq(clientFavoriteAgents.agentId, agentId)
        )
      );

    return favorite.length > 0;
  }

  async getBatchFavoriteAgentStatus(clientId: number, agentIds: number[]): Promise<{ [key: number]: boolean }> {
    if (agentIds.length === 0) return {};
    
    const favorites = await db
      .select({ agentId: clientFavoriteAgents.agentId })
      .from(clientFavoriteAgents)
      .where(
        and(
          eq(clientFavoriteAgents.clientId, clientId),
          inArray(clientFavoriteAgents.agentId, agentIds)
        )
      );

    const result: { [key: number]: boolean } = {};
    agentIds.forEach(id => {
      result[id] = favorites.some(fav => fav.agentId === id);
    });
    
    return result;
  }

  async getFavoriteAgenciesByClient(clientId: number): Promise<User[]> {
    const favorites = await db
      .select({
        id: agencies.id,
        uuid: agencies.uuid,
        slug: agencies.slug,
        agencyName: agencies.agencyName,
        agencyWebsite: agencies.agencyWebsite,
        agencySocialMedia: agencies.agencySocialMedia,
        agencyActiveSince: agencies.agencyActiveSince,
        agencyAddress: agencies.agencyAddress,
        agencyInfluenceNeighborhoods: agencies.agencyInfluenceNeighborhoods,
        agencyLogo: agencies.agencyLogo,
        createdAt: agencies.createdAt,
        isAdmin: sql<boolean>`false`.as('isAdmin'),
        isAgent: sql<boolean>`false`.as('isAgent'),
        isAgency: sql<boolean>`true`.as('isAgency'),
        reviewCount: sql<number>`COALESCE((SELECT COUNT(*) FROM reviews WHERE reviews.target_id = ${agencies.id} AND reviews.target_type = 'agency' AND confirmed = true AND property_uuid IS NOT NULL), 0)::integer`.as('reviewCount'),
        reviewAverage: sql<number>`COALESCE((SELECT ROUND(AVG(rating), 2) FROM reviews WHERE reviews.target_id = ${agencies.id} AND reviews.target_type = 'agency' AND confirmed = true AND property_uuid IS NOT NULL), 0)::float`.as('reviewAverage'),
      })
      .from(clientFavoriteAgencies)
      .innerJoin(agencies, eq(agencies.id, clientFavoriteAgencies.agencyId))
      .where(and(eq(clientFavoriteAgencies.clientId, clientId), isNull(agencies.deletedAt), publicAgencyCondition()));

    return favorites;
  }

  async toggleFavoriteAgency(clientId: number, agencyId: number): Promise<boolean> {
    // Check if already favorited
    const existing = await db
      .select()
      .from(clientFavoriteAgencies)
      .where(
        and(
          eq(clientFavoriteAgencies.clientId, clientId),
          eq(clientFavoriteAgencies.agencyId, agencyId)
        )
      );

    if (existing.length > 0) {
      // Remove from favorites
      await db
        .delete(clientFavoriteAgencies)
        .where(
          and(
            eq(clientFavoriteAgencies.clientId, clientId),
            eq(clientFavoriteAgencies.agencyId, agencyId)
          )
        );
      return false;
    } else {
      // Add to favorites
      await db
        .insert(clientFavoriteAgencies)
        .values({ clientId, agencyId });
      return true;
    }
  }

  async isFavoriteAgency(clientId: number, agencyId: number): Promise<boolean> {
    const favorite = await db
      .select()
      .from(clientFavoriteAgencies)
      .where(
        and(
          eq(clientFavoriteAgencies.clientId, clientId),
          eq(clientFavoriteAgencies.agencyId, agencyId)
        )
      );

    return favorite.length > 0;
  }

  async getBatchFavoriteAgencyStatus(clientId: number, agencyIds: number[]): Promise<{ [key: number]: boolean }> {
    if (agencyIds.length === 0) return {};
    
    const favorites = await db
      .select({ agencyId: clientFavoriteAgencies.agencyId })
      .from(clientFavoriteAgencies)
      .where(
        and(
          eq(clientFavoriteAgencies.clientId, clientId),
          inArray(clientFavoriteAgencies.agencyId, agencyIds)
        )
      );

    const result: { [key: number]: boolean } = {};
    agencyIds.forEach(id => {
      result[id] = favorites.some(fav => fav.agencyId === id);
    });
    
    return result;
  }

  async getFavoritePropertiesByClient(clientId: number): Promise<Property[]> {
    const favorites = await db
      .select({
        uuid: properties.uuid,
        title: properties.title,
        description: properties.description,
        price: properties.price,
        address: properties.address,
        neighborhood: properties.neighborhood,
        superficie: properties.superficie,
        bedrooms: properties.bedrooms,
        bathrooms: properties.bathrooms,
        imageUrls: properties.imageUrls,
        type: properties.type,
        housingType: properties.housingType,
        housingStatus: properties.housingStatus,
        floor: properties.floor,
        reference: properties.reference,
        operationType: properties.operationType,
        features: properties.features,
        availability: properties.availability,
        availabilityDate: properties.availabilityDate,
        mainImageIndex: properties.mainImageIndex,
        isActive: properties.isActive,
        agentId: properties.agentId,
        viewCount: properties.viewCount,
        createdAt: properties.createdAt,
      })
      .from(clientFavoriteProperties)
      .innerJoin(properties, eq(clientFavoriteProperties.propertyUuid, properties.uuid))
      .where(and(eq(clientFavoriteProperties.clientId, clientId), activePropertyAgency, or(isNull(properties.moderationRevision), eq(properties.isActive, true))));

    return favorites;
  }

  async toggleFavoriteProperty(clientId: number, propertyUuid: string): Promise<boolean> {
    // Check if already favorited
    const existing = await db
      .select()
      .from(clientFavoriteProperties)
      .where(
        and(
          eq(clientFavoriteProperties.clientId, clientId),
          eq(clientFavoriteProperties.propertyUuid, propertyUuid)
        )
      );

    if (existing.length > 0) {
      // Remove from favorites
      await db
        .delete(clientFavoriteProperties)
        .where(
          and(
            eq(clientFavoriteProperties.clientId, clientId),
            eq(clientFavoriteProperties.propertyUuid, propertyUuid)
          )
        );
      return false;
    } else {
      // Add to favorites
      await db
        .insert(clientFavoriteProperties)
        .values({ clientId, propertyUuid });
      return true;
    }
  }

  async isFavoriteProperty(clientId: number, propertyUuid: string): Promise<boolean> {
    const favorite = await db
      .select()
      .from(clientFavoriteProperties)
      .where(
        and(
          eq(clientFavoriteProperties.clientId, clientId),
          eq(clientFavoriteProperties.propertyUuid, propertyUuid)
        )
      );

    return favorite.length > 0;
  }

  async getBatchFavoritePropertyStatus(clientId: number, propertyUuids: string[]): Promise<{ [key: string]: boolean }> {
    if (propertyUuids.length === 0) return {};
    
    const favorites = await db
      .select({ propertyUuid: clientFavoriteProperties.propertyUuid })
      .from(clientFavoriteProperties)
      .where(
        and(
          eq(clientFavoriteProperties.clientId, clientId),
          inArray(clientFavoriteProperties.propertyUuid, propertyUuids)
        )
      );

    const result: { [key: string]: boolean } = {};
    propertyUuids.forEach(uuid => {
      result[uuid] = favorites.some(fav => fav.propertyUuid === uuid);
    });
    
    return result;
  }

  // Property visit requests
  async createPropertyVisitRequest(visitRequest: InsertPropertyVisitRequest): Promise<PropertyVisitRequest> {
    const [result] = await db
      .insert(propertyVisitRequests)
      .values(visitRequest)
      .returning();
    return result;
  }

  async getPropertyVisitRequestsByClient(clientId: number): Promise<PropertyVisitRequest[]> {
    return await db
      .select()
      .from(propertyVisitRequests)
      .where(eq(propertyVisitRequests.clientId, clientId))
      .orderBy(desc(propertyVisitRequests.createdAt));
  }

  async getPropertyVisitRequestsByAgent(agentId: number): Promise<PropertyVisitRequest[]> {
    return await db
      .select()
      .from(propertyVisitRequests)
      .where(eq(propertyVisitRequests.agentId, agentId))
      .orderBy(desc(propertyVisitRequests.createdAt));
  }

  async getPropertyVisitRequestsByProperty(propertyUuid: string): Promise<PropertyVisitRequest[]> {
    return await db
      .select()
      .from(propertyVisitRequests)
      .where(eq(propertyVisitRequests.propertyUuid, propertyUuid))
      .orderBy(desc(propertyVisitRequests.createdAt));
  }

  async updatePropertyVisitRequestStatus(id: number, status: string, agentNotes?: string): Promise<PropertyVisitRequest> {
    const [result] = await db
      .update(propertyVisitRequests)
      .set({ 
        status, 
        agentNotes,
        updatedAt: new Date()
      })
      .where(eq(propertyVisitRequests.id, id))
      .returning();
    return result;
  }

  // Agent Calendar Events
  async createAgentEvent(eventData: InsertAgentEvent): Promise<AgentEvent> {
    const [result] = await db
      .insert(agentEvents)
      .values(eventData)
      .returning();
    return computeEffectiveStatus(result);
  }

  async getAgentEvent(id: number): Promise<AgentEvent | undefined> {
    const [event] = await db.select().from(agentEvents).where(eq(agentEvents.id, id));
    return event ? computeEffectiveStatus(event) : undefined;
  }

  private agentEventConditions(agentId: number, startDate?: string, endDate?: string, eventTypes?: string[]) {
    const conditions = [eq(agentEvents.agentId, agentId)];
    if (startDate && endDate) {
      conditions.push(gte(agentEvents.eventDate, startDate), lte(agentEvents.eventDate, endDate));
    }
    if (eventTypes && eventTypes.length > 0) {
      conditions.push(inArray(agentEvents.eventType, eventTypes));
    }
    return and(...conditions);
  }

  async getAgentEvents(agentId: number, startDate?: string, endDate?: string, eventTypes?: string[]): Promise<AgentEvent[]> {
    const events = await db
      .select()
      .from(agentEvents)
      .where(this.agentEventConditions(agentId, startDate, endDate, eventTypes))
      .orderBy(agentEvents.eventDate, agentEvents.eventTime);
    return events.map((event) => computeEffectiveStatus(event));
  }

  async getAllAgentEventsPaginated(agentId: number, page: number, limit: number, eventTypes?: string[]): Promise<{ events: AgentEvent[], total: number }> {
    const offset = (page - 1) * limit;
    const where = this.agentEventConditions(agentId, undefined, undefined, eventTypes);

    const [totalResult] = await db
      .select({ count: count() })
      .from(agentEvents)
      .where(where);

    const events = await db
      .select()
      .from(agentEvents)
      .where(where)
      .orderBy(desc(agentEvents.eventDate), desc(agentEvents.eventTime))
      .limit(limit)
      .offset(offset);

    return {
      events: events.map((event) => computeEffectiveStatus(event)),
      total: totalResult.count
    };
  }

  async updateAgentEvent(id: number, eventData: Partial<InsertAgentEvent>): Promise<AgentEvent> {
    const [result] = await db
      .update(agentEvents)
      .set(eventData)
      .where(eq(agentEvents.id, id))
      .returning();
    
    if (!result) {
      throw new Error("Agent event not found");
    }
    
    return computeEffectiveStatus(result);
  }

  async deleteAgentEvent(id: number): Promise<void> {
    await db.delete(agentEvents).where(eq(agentEvents.id, id));
  }

  async createAgentTask(task: typeof agentTasks.$inferInsert): Promise<AgentTask> {
    const [created] = await db.insert(agentTasks).values(task).returning();
    return created;
  }

  async getAgentTask(id: number): Promise<AgentTask | undefined> {
    const [task] = await db.select().from(agentTasks).where(eq(agentTasks.id, id));
    return task;
  }

  async listAgentTasks(agentId: number, query: TaskListQuery) {
    const conditions = [eq(agentTasks.agentId, agentId)];
    if (query.status) conditions.push(eq(agentTasks.status, query.status));
    if (query.priority === "none") conditions.push(isNull(agentTasks.priority));
    else if (query.priority) conditions.push(eq(agentTasks.priority, query.priority));
    if (query.clientId) conditions.push(eq(agentTasks.clientId, query.clientId));
    if (query.propertyUuid) conditions.push(eq(agentTasks.propertyUuid, query.propertyUuid));
    if (query.dueFrom) conditions.push(gte(agentTasks.dueDate, query.dueFrom));
    if (query.dueTo) conditions.push(lte(agentTasks.dueDate, query.dueTo));
    const now = query.now ?? new Date();
    const nowKey = getMadridNowKey(now);
    const today = nowKey.slice(0, 10);
    const currentTime = nowKey.slice(11, 16);
    const quick = query.quick ?? "all";
    const baseWhere = and(...conditions);
    const open = ne(agentTasks.status, "completed");
    const predicates = {
      completed: eq(agentTasks.status, "completed"),
      today: and(open, eq(agentTasks.dueDate, today)),
      upcoming: and(open, gt(agentTasks.dueDate, today)),
      overdue: and(open, or(lt(agentTasks.dueDate, today),
        and(eq(agentTasks.dueDate, today), lt(agentTasks.dueTime, currentTime)))),
    };
    const tally = (condition: typeof baseWhere) => sql<number>`count(*) filter (where ${condition})`.mapWith(Number);
    if (quick !== "all") conditions.push(predicates[quick]!);

    const deadline = [asc(agentTasks.dueDate), asc(agentTasks.dueTime)];
    const sort = query.sort ?? "workload";
    const orderBy = sort === "deadline"
      ? [...deadline, asc(agentTasks.id)]
      : sort === "status"
        ? [
            sql`CASE ${agentTasks.status} WHEN 'todo' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END`,
            ...deadline,
            asc(agentTasks.id),
          ]
        : sort === "priority"
          ? [
              sql`CASE ${agentTasks.priority} WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END`,
              ...deadline,
              asc(agentTasks.id),
            ]
          : [
              sql`CASE
                WHEN ${agentTasks.status} = 'completed' THEN 2
                WHEN (${agentTasks.dueDate} || 'T' || ${agentTasks.dueTime}) < ${nowKey} THEN 0
                ELSE 1
              END`,
              ...deadline,
              asc(agentTasks.id),
            ];

    const where = and(...conditions);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(200, Math.max(1, query.limit ?? 20));
    const offset = (page - 1) * limit;
    const [tasks, countResult] = await Promise.all([
      db.select().from(agentTasks).where(where).orderBy(...orderBy).limit(limit).offset(offset),
      db.select({ all: count(), today: tally(predicates.today), upcoming: tally(predicates.upcoming),
        overdue: tally(predicates.overdue), completed: tally(predicates.completed) }).from(agentTasks).where(baseWhere),
    ]);
    return { tasks, total: countResult[0][quick], counts: countResult[0] };
  }

  async updateAgentTask(id: number, task: Partial<typeof agentTasks.$inferInsert>): Promise<AgentTask> {
    const updates = {
      ...task,
      ...(task.status !== undefined
        ? {
            completedAt: task.status === "completed"
              ? sql`CASE
                  WHEN ${agentTasks.status} = 'completed' AND ${agentTasks.completedAt} IS NOT NULL
                    THEN ${agentTasks.completedAt}
                  ELSE now()
                END`
              : null,
          }
        : {}),
    };
    const [updated] = await db.update(agentTasks).set(updates).where(eq(agentTasks.id, id)).returning();
    if (!updated) throw new Error("Agent task not found");
    return updated;
  }

  async deleteAgentTask(id: number): Promise<void> {
    await db.delete(agentTasks).where(eq(agentTasks.id, id));
  }

  async listCalendarItems(agentId: number, options: {
    startDate?: string;
    endDate?: string;
    eventTypes?: string[];
    includeTasks?: boolean;
    page?: number;
    limit?: number;
    descending?: boolean;
  }): Promise<{ items: Array<{ kind: "event"; event: AgentEvent } | { kind: "task"; task: AgentTask }>; total: number }> {
    const eventWhere = this.agentEventConditions(agentId, options.startDate, options.endDate, options.eventTypes);
    const taskConditions = [eq(agentTasks.agentId, agentId)];
    if (options.startDate && options.endDate) {
      taskConditions.push(gte(agentTasks.dueDate, options.startDate), lte(agentTasks.dueDate, options.endDate));
    }
    const taskWhere = and(...taskConditions);
    const offset = options.limit ? (Math.max(1, options.page ?? 1) - 1) * options.limit : 0;
    const candidateLimit = options.limit ? offset + options.limit : undefined;
    const descending = !!options.descending;
    const eventOrder = descending
      ? [desc(agentEvents.eventDate), desc(agentEvents.eventTime), desc(agentEvents.id)]
      : [asc(agentEvents.eventDate), asc(agentEvents.eventTime), asc(agentEvents.id)];
    const taskOrder = descending
      ? [desc(agentTasks.dueDate), desc(agentTasks.dueTime), desc(agentTasks.id)]
      : [asc(agentTasks.dueDate), asc(agentTasks.dueTime), asc(agentTasks.id)];

    const [eventCount, taskCount, events, tasks] = await Promise.all([
      db.select({ total: count() }).from(agentEvents).where(eventWhere),
      options.includeTasks === false
        ? Promise.resolve([{ total: 0 }])
        : db.select({ total: count() }).from(agentTasks).where(taskWhere),
      candidateLimit
        ? db.select().from(agentEvents).where(eventWhere).orderBy(...eventOrder).limit(candidateLimit)
        : db.select().from(agentEvents).where(eventWhere).orderBy(...eventOrder),
      options.includeTasks === false
        ? Promise.resolve([])
        : candidateLimit
          ? db.select().from(agentTasks).where(taskWhere).orderBy(...taskOrder).limit(candidateLimit)
          : db.select().from(agentTasks).where(taskWhere).orderBy(...taskOrder),
    ]);
    const items = [
      ...events.map((event) => ({ kind: "event" as const, event, key: `${event.eventDate}T${event.eventTime}` })),
      ...tasks.map((task) => ({ kind: "task" as const, task, key: `${task.dueDate}T${task.dueTime}` })),
    ].sort((left, right) => {
      const chronological = left.key.localeCompare(right.key);
      if (chronological) return descending ? -chronological : chronological;
      const kindOrder = left.kind.localeCompare(right.kind);
      const idOrder = left.kind === "event" && right.kind === "event"
        ? left.event.id - right.event.id
        : left.kind === "task" && right.kind === "task"
          ? left.task.id - right.task.id
          : 0;
      return (descending ? -1 : 1) * (kindOrder || idOrder);
    });
    const end = candidateLimit ?? items.length;
    return {
      total: Number(eventCount[0]?.total ?? 0) + Number(taskCount[0]?.total ?? 0),
      items: items.slice(offset, end).map((item) => item.kind === "event"
        ? { kind: "event" as const, event: computeEffectiveStatus(item.event) }
        : { kind: "task" as const, task: item.task }),
    };
  }

  // Fraud Reporting methods
  async createFraudReport(reportData: InsertFraudReport): Promise<FraudReport> {
    const [newReport] = await db
      .insert(fraudReports)
      .values(reportData)
      .returning();
    return newReport;
  }

  async checkRecentFraudReport(propertyUuid: string, reporterIp: string): Promise<boolean> {
    // Check for reports from the same IP within the last 24 hours
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    
    const [report] = await db
      .select()
      .from(fraudReports)
      .where(
        and(
          eq(fraudReports.propertyUuid, propertyUuid),
          eq(fraudReports.reporterIp, reporterIp),
          gte(fraudReports.createdAt, twentyFourHoursAgo)
        )
      )
      .limit(1);
    
    return !!report;
  }

  async incrementPropertyFraudCount(propertyUuid: string): Promise<Property | undefined> {
    const [updatedProperty] = await db
      .update(properties)
      .set({
        fraudCount: sql`COALESCE(${properties.fraudCount}, 0) + 1`
      })
      .where(eq(properties.uuid, propertyUuid))
      .returning();
    
    return updatedProperty;
  }

  async getPropertyById(propertyUuid: string): Promise<Property | undefined> {
    const [property] = await db
      .select()
      .from(properties)
      .where(eq(properties.uuid, propertyUuid));
    
    return property;
  }

  // Agency membership and administration
  async transferAgencyAdmin(agencyId: number, currentAdminId: number, newAdminId: number, triggeredBy: number): Promise<void> {
    // Update current admin to member
    await db.update(agencyAgents).set({ role: 'member' })
      .where(
        and(
          eq(agencyAgents.agencyId, agencyId),
          eq(agencyAgents.agentId, currentAdminId),
          isNull(agencyAgents.leftAt)
        )
      );

    // Update new agent to admin
    await db.update(agencyAgents).set({ role: 'admin' })
      .where(
        and(
          eq(agencyAgents.agencyId, agencyId),
          eq(agencyAgents.agentId, newAdminId),
          isNull(agencyAgents.leftAt)
        )
      );

    await this.createAdminAuditLog({
      actorId: triggeredBy,
      action: "agency_admin_transferred",
      targetType: "agency",
      targetId: String(agencyId),
      beforeState: { adminId: currentAdminId },
      afterState: { adminId: newAdminId },
      metadata: { from: currentAdminId, to: newAdminId },
    });
  }

  async getAgentFeatureTour(agentId: number): Promise<FeatureTourState> {
    const [row] = await db
      .select({ featureTourState: agents.featureTourState })
      .from(agents)
      .where(eq(agents.id, agentId));
    if (!row) throw new Error("Agent not found");
    return normalizeFeatureTourState(row.featureTourState);
  }

  /**
   * Read-modify-write inside a transaction. The row is locked with
   * FOR UPDATE so concurrent tour actions from the same agent cannot drop
   * each other's changes.
   */
  async updateAgentFeatureTour(
    agentId: number,
    update: (current: FeatureTourState) => FeatureTourState,
  ): Promise<FeatureTourState> {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ featureTourState: agents.featureTourState })
        .from(agents)
        .where(eq(agents.id, agentId))
        .for("update");
      if (!row) throw new Error("Agent not found");

      const next = normalizeFeatureTourState(update(normalizeFeatureTourState(row.featureTourState)));
      await tx.update(agents).set({ featureTourState: next }).where(eq(agents.id, agentId));
      return next;
    });
  }

  async getAgentRole(agentId: number): Promise<{ agencyId: number | null; role: string | null; agentType: string }> {
    const [agent] = await db.select({ agentType: agents.agentType }).from(agents).where(eq(agents.id, agentId));
    if (!agent) throw new Error('Agent not found');

    const [agencyAgent] = await db
      .select({ agencyId: agencyAgents.agencyId, role: agencyAgents.role })
      .from(agencyAgents)
      .innerJoin(agencies, and(eq(agencies.id, agencyAgents.agencyId), isNull(agencies.deletedAt)))
      .where(
        and(
          eq(agencyAgents.agentId, agentId),
          isNull(agencyAgents.leftAt)
        )
      );

    return {
      agencyId: agencyAgent?.agencyId || null,
      role: agencyAgent?.role || null,
      agentType: agent.agentType
    };
  }

  async getEffectiveSectionVisibility(agentId: number): Promise<EffectiveSectionVisibility> {
    const [agent] = await db
      .select({ sectionVisibility: agents.sectionVisibility })
      .from(agents)
      .where(eq(agents.id, agentId));
    if (!agent) throw new Error("Agent not found");

    const [membership] = await db
      .select({
        agencyId: agencies.id,
        role: agencyAgents.role,
        sectionVisibility: agencies.sectionVisibility,
      })
      .from(agencyAgents)
      .innerJoin(agencies, and(eq(agencyAgents.agencyId, agencies.id), isNull(agencies.deletedAt)))
      .where(and(eq(agencyAgents.agentId, agentId), isNull(agencyAgents.leftAt)));

    return {
      visibility: resolveSectionVisibility(membership?.sectionVisibility, agent.sectionVisibility),
      agencyId: membership?.agencyId ?? null,
      agencyRole: membership?.role ?? null,
    };
  }

  async updateAgencySectionVisibility(
    agencyId: number,
    patch: StoredSectionVisibility,
  ): Promise<StoredSectionVisibility | undefined> {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ sectionVisibility: agencies.sectionVisibility })
        .from(agencies)
        .where(eq(agencies.id, agencyId))
        .for("update");
      if (!row) return undefined;
      const next = normalizeStoredSectionVisibility({ ...normalizeStoredSectionVisibility(row.sectionVisibility), ...patch });
      await tx.update(agencies).set({ sectionVisibility: next }).where(eq(agencies.id, agencyId));
      return next;
    });
  }

  async updateAgentSectionVisibility(
    agentId: number,
    patch: StoredSectionVisibility,
  ): Promise<StoredSectionVisibility | undefined> {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ sectionVisibility: agents.sectionVisibility })
        .from(agents)
        .where(eq(agents.id, agentId))
        .for("update");
      if (!row) return undefined;
      const next = normalizeStoredSectionVisibility({ ...normalizeStoredSectionVisibility(row.sectionVisibility), ...patch });
      await tx.update(agents).set({ sectionVisibility: next }).where(eq(agents.id, agentId));
      return next;
    });
  }

  async getSectionVisibilityOverview(
    query?: string,
    type?: "agencies" | "independentAgents",
  ): Promise<SectionVisibilityOverview> {
    const needle = query?.trim().toLowerCase() || null;
    const agentSearch = needle
      ? sql`(POSITION(${needle} IN LOWER(COALESCE(${agents.name}, '') || ' ' || COALESCE(${agents.surname}, ''))) > 0 OR POSITION(${needle} IN LOWER(${agents.email})) > 0)`
      : undefined;

    const agencySearch = needle
      ? sql`(
          POSITION(${needle} IN LOWER(${agencies.agencyName})) > 0
          OR POSITION(${needle} IN LOWER(COALESCE(${agencies.city}, ''))) > 0
          OR EXISTS (
            SELECT 1 FROM agency_agents AS search_membership
            JOIN agents AS search_agent ON search_agent.id = search_membership.agent_id
            WHERE search_membership.agency_id = ${agencies.id}
              AND search_membership.left_at IS NULL
              AND search_agent.deleted_at IS NULL
              AND (
                POSITION(${needle} IN LOWER(COALESCE(search_agent.name, '') || ' ' || COALESCE(search_agent.surname, ''))) > 0
                OR POSITION(${needle} IN LOWER(search_agent.email)) > 0
              )
          )
        )`
      : undefined;

    const memberRows = type === "independentAgents" ? [] : await db
      .select({
        agencyId: agencies.id,
        agencyName: agencies.agencyName,
        city: agencies.city,
        agencyVisibility: agencies.sectionVisibility,
        agentId: agents.id,
        name: agents.name,
        surname: agents.surname,
        email: agents.email,
        role: agencyAgents.role,
        agentVisibility: agents.sectionVisibility,
      })
      .from(agencies)
      .leftJoin(
        agencyAgents,
        and(eq(agencyAgents.agencyId, agencies.id), isNull(agencyAgents.leftAt)),
      )
      .leftJoin(agents, and(eq(agencyAgents.agentId, agents.id), isNull(agents.deletedAt)))
      .where(and(isNull(agencies.deletedAt), agencySearch))
      .orderBy(agencies.agencyName, desc(agencyAgents.role), agents.name);

    const agencyMap = new Map<number, SectionVisibilityOverview["agencies"][number]>();
    for (const row of memberRows) {
      let agency = agencyMap.get(row.agencyId);
      if (!agency) {
        agency = {
          id: row.agencyId,
          agencyName: row.agencyName,
          city: row.city,
          sectionVisibility: normalizeStoredSectionVisibility(row.agencyVisibility),
          agents: [],
        };
        agencyMap.set(row.agencyId, agency);
      }
      if (row.agentId != null && row.email) {
        agency.agents.push({
          id: row.agentId,
          name: row.name,
          surname: row.surname,
          email: row.email,
          role: row.role,
          sectionVisibility: normalizeStoredSectionVisibility(row.agentVisibility),
        });
      }
    }

    const agencyList = Array.from(agencyMap.values());

    const independentConditions = [
      isNull(agents.deletedAt),
      inArray(agents.agentType, ["independent", "agency_member"]),
      sql`NOT EXISTS (SELECT 1 FROM ${agencyAgents} WHERE ${agencyAgents.agentId} = ${agents.id} AND ${agencyAgents.leftAt} IS NULL)`,
    ];
    if (agentSearch) independentConditions.push(agentSearch);

    const independentRows = type === "agencies" ? [] : await db
      .select({
        id: agents.id,
        name: agents.name,
        surname: agents.surname,
        email: agents.email,
        sectionVisibility: agents.sectionVisibility,
      })
      .from(agents)
      .where(and(...independentConditions))
      .orderBy(agents.name);

    return {
      agencies: agencyList,
      independentAgents: independentRows.map((row) => ({
        ...row,
        role: null,
        sectionVisibility: normalizeStoredSectionVisibility(row.sectionVisibility),
      })),
    };
  }

  async addAgentToAgencyAtomic(agencyId: number, agentId: number, role: 'admin' | 'member', triggeredBy: number): Promise<AgencyAgent> {
    // Use transaction with row locking to prevent race conditions
    const result = await db.transaction(async (tx) => {
      // Lock the agency row so concurrent membership writes stay consistent.
      const [agency] = await tx
        .select({
          id: agencies.id,
          uuid: agencies.uuid,
        })
        .from(agencies)
        .where(and(eq(agencies.id, agencyId), isNull(agencies.deletedAt)))
        .for('update');

      if (!agency) {
        throw new Error('Agency not found');
      }

      // Fetch agent data (including UUID) BEFORE the insert
      const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId));
      if (!agent) {
        throw new Error('Agent not found');
      }

      // Add agent to agency with both integer IDs and UUIDs
      const [agencyAgent] = await tx
        .insert(agencyAgents)
        .values({
          agencyId,
          agentId,
          agencyUuid: agency.uuid,
          agentUuid: agent.uuid,
          role,
        })
        .returning();

      await tx.insert(adminAuditLogs).values({
        actorId: triggeredBy,
        action: "agent_joined_agency",
        targetType: "agent",
        targetId: String(agentId),
        afterState: { agencyId, role },
        metadata: { agencyId },
      });

      return agencyAgent;
    });

    return result;
  }

  // Saved Searches methods
  async createSavedSearch(searchData: InsertSavedSearch): Promise<SavedSearch> {
    const [savedSearch] = await db.insert(savedSearches).values(searchData).returning();
    return savedSearch;
  }

  async getSavedSearchesByClient(clientId: number): Promise<SavedSearch[]> {
    const searches = await db
      .select()
      .from(savedSearches)
      .where(eq(savedSearches.clientId, clientId))
      .orderBy(desc(savedSearches.createdAt));
    return searches;
  }

  async updateSavedSearchName(id: number, name: string): Promise<SavedSearch> {
    const [updatedSearch] = await db
      .update(savedSearches)
      .set({ name })
      .where(eq(savedSearches.id, id))
      .returning();
    
    if (!updatedSearch) {
      throw new Error('Saved search not found');
    }
    
    return updatedSearch;
  }

  async deleteSavedSearch(id: number): Promise<void> {
    await db.delete(savedSearches).where(eq(savedSearches.id, id));
  }

  // Agent Invitations methods
  async createInvitation(invitationData: InsertAgentInvitation): Promise<AgentInvitation> {
    const [invitation] = await db.insert(agentInvitations).values(invitationData).returning();
    return invitation;
  }

  async getInvitationByToken(token: string): Promise<AgentInvitation | undefined> {
    const [invitation] = await db
      .select()
      .from(agentInvitations)
      .where(and(
        eq(agentInvitations.token, token),
        isNull(agentInvitations.consumedAt), // Only get unconsumed invitations
        gte(agentInvitations.expiresAt, new Date()) // Only get non-expired invitations
      ));
    return invitation;
  }

  async consumeInvitation(token: string): Promise<AgentInvitation | undefined> {
    const [consumed] = await db
      .update(agentInvitations)
      .set({ consumedAt: new Date() })
      .where(eq(agentInvitations.token, token))
      .returning();
    return consumed;
  }

  async cleanupExpiredInvitations(): Promise<void> {
    // Delete invitations that are expired and unconsumed after 30 days
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    await db
      .delete(agentInvitations)
      .where(and(
        isNull(agentInvitations.consumedAt),
        lte(agentInvitations.expiresAt, thirtyDaysAgo)
      ));
  }

  // Pending Invited Agents (new flow: agent record created immediately when invited)
  async createPendingInvitedAgent(agentData: { 
    email: string; 
    name: string; 
    surname: string; 
    invitationToken: string; 
    invitationExpiresAt: Date; 
    agencyId: number; 
    invitedBy: number 
  }): Promise<User> {
    // Fetch agency UUID first
    const [agency] = await db.select({ uuid: agencies.uuid }).from(agencies).where(eq(agencies.id, agentData.agencyId));
    if (!agency) throw new Error('Agency not found');
    
    // Generate slug for the agent
    const baseSlug = generateAgentSlug(agentData.name, agentData.surname);
    
    // Create the agent with pending status (no password)
    const [newAgent] = await db.insert(agents).values({
      email: agentData.email,
      name: agentData.name,
      surname: agentData.surname,
      password: null, // Will be set when they accept the invitation
      agentType: 'agency_member',
      invitationStatus: 'pending',
      invitationToken: agentData.invitationToken,
      invitationExpiresAt: agentData.invitationExpiresAt,
      slug: baseSlug
    }).returning();
    
    // Ensure unique slug with ID suffix if needed
    if (newAgent.name && newAgent.surname && newAgent.slug === baseSlug) {
      const finalSlug = generateAgentSlug(newAgent.name, newAgent.surname, newAgent.id);
      await db
        .update(agents)
        .set({ slug: finalSlug })
        .where(eq(agents.id, newAgent.id));
    }
    
    // Link agent to agency as member (include required UUIDs)
    await db.insert(agencyAgents).values({
      agencyId: agentData.agencyId,
      agencyUuid: agency.uuid,
      agentId: newAgent.id,
      agentUuid: newAgent.uuid,
      role: 'member',
      addedBy: agentData.invitedBy
    });
    
    return newAgent;
  }

  async getAgentByInvitationToken(token: string): Promise<User | undefined> {
    const [agent] = await db
      .select()
      .from(agents)
      .where(and(
        eq(agents.invitationToken, token),
        eq(agents.invitationStatus, 'pending'),
        gte(agents.invitationExpiresAt, new Date()) // Only get non-expired invitations
      ));
    return agent;
  }

  async activateInvitedAgent(agentId: number, hashedPassword: string): Promise<User> {
    const [activatedAgent] = await db
      .update(agents)
      .set({ 
        password: hashedPassword,
        invitationStatus: 'active',
        invitationToken: null, // Clear the token after activation
        invitationExpiresAt: null
      })
      .where(eq(agents.id, agentId))
      .returning();
    
    if (!activatedAgent) {
      throw new Error('Agent not found');
    }
    
    return activatedAgent;
  }

  // Network (Franchise) methods
  async getNetworkById(id: number): Promise<Network | undefined> {
    const [network] = await db.select().from(networks).where(eq(networks.id, id));
    return network;
  }

  async getNetworkByUuid(uuid: string): Promise<Network | undefined> {
    const [network] = await db.select().from(networks).where(eq(networks.uuid, uuid));
    return network;
  }

  async getNetworkBySlug(slug: string): Promise<Network | undefined> {
    const [network] = await db.select().from(networks).where(eq(networks.slug, slug));
    return network;
  }

  async createNetwork(networkData: InsertNetwork): Promise<Network> {
    // Generate slug from network name
    const baseSlug = networkData.name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    
    // Check for existing slugs and add suffix if needed
    let finalSlug = baseSlug;
    let suffix = 1;
    while (true) {
      const existingNetwork = await this.getNetworkBySlug(finalSlug);
      if (!existingNetwork) break;
      finalSlug = `${baseSlug}-${suffix}`;
      suffix++;
    }
    
    const [network] = await db
      .insert(networks)
      .values({ ...networkData, slug: finalSlug })
      .returning();
    return network;
  }

  async updateNetwork(id: number, networkData: Partial<InsertNetwork>): Promise<Network> {
    const [updated] = await db
      .update(networks)
      .set(networkData)
      .where(eq(networks.id, id))
      .returning();
    
    if (!updated) {
      throw new Error('Network not found');
    }
    
    return updated;
  }

  async deleteNetwork(id: number): Promise<void> {
    // Soft delete by setting deletedAt timestamp
    await db
      .update(networks)
      .set({ deletedAt: new Date() })
      .where(eq(networks.id, id));
  }

  async getAgenciesByNetwork(networkId: number): Promise<Agency[]> {
    const networkAgencies = await db
      .select()
      .from(agencies)
      .where(and(
        eq(agencies.networkId, networkId),
        isNull(agencies.deletedAt)
      ))
      .orderBy(desc(agencies.createdAt));
    return networkAgencies;
  }

  async getAgentsByNetwork(networkId: number): Promise<User[]> {
    // Get all agents that are either:
    // 1. Network admins directly associated with the network
    // 2. Agents in agencies that belong to this network
    const networkAgencies = await this.getAgenciesByNetwork(networkId);
    const agencyIds = networkAgencies.map(a => a.id);
    
    // Get network admins
    const networkAdmins = await db
      .select()
      .from(agents)
      .where(and(
        eq(agents.networkId, networkId),
        eq(agents.agentType, 'network_admin')
      ));
    
    // Get all agents in network agencies
    let agencyMembers: User[] = [];
    if (agencyIds.length > 0) {
      const agencyAgentRows = await db
        .select()
        .from(agencyAgents)
        .where(inArray(agencyAgents.agencyId, agencyIds));
      
      const memberIds = agencyAgentRows.map(aa => aa.agentId);
      if (memberIds.length > 0) {
        agencyMembers = await db
          .select()
          .from(agents)
          .where(inArray(agents.id, memberIds));
      }
    }
    
    // Combine and deduplicate
    const allAgents = [...networkAdmins, ...agencyMembers];
    const uniqueAgents = allAgents.filter((agent, index, self) =>
      index === self.findIndex(a => a.id === agent.id)
    );
    
    return uniqueAgents;
  }

  async attachAgencyToNetwork(agencyId: number, networkId: number): Promise<Agency> {
    const [updated] = await db
      .update(agencies)
      .set({ networkId })
      .where(eq(agencies.id, agencyId))
      .returning();
    
    if (!updated) {
      throw new Error('Agency not found');
    }
    
    return updated;
  }

  async detachAgencyFromNetwork(agencyId: number): Promise<Agency> {
    const [updated] = await db
      .update(agencies)
      .set({ networkId: null })
      .where(eq(agencies.id, agencyId))
      .returning();
    
    if (!updated) {
      throw new Error('Agency not found');
    }
    
    return updated;
  }

  async getNetworkStats(networkId: number): Promise<{ agencies: number; agents: number; properties: number; totalClients: number }> {
    // Count agencies in network
    const networkAgencies = await this.getAgenciesByNetwork(networkId);
    const agencyIds = networkAgencies.map(a => a.id);
    
    // Count agents in network
    const networkAgentsList = await this.getAgentsByNetwork(networkId);
    
    // Count properties across all network agencies
    let propertiesCount = 0;
    if (agencyIds.length > 0) {
      const [result] = await db
        .select({ count: count() })
        .from(properties)
        .where(and(
          inArray(properties.agencyId, agencyIds),
          eq(properties.isDraft, false),
          eq(properties.isActive, true)
        ));
      propertiesCount = result?.count || 0;
    }
    
    // Count clients across all network agents
    const agentIds = networkAgentsList.map(a => a.id);
    let clientsCount = 0;
    if (agentIds.length > 0) {
      const [result] = await db
        .select({ count: count() })
        .from(clients)
        .where(inArray(clients.agentId, agentIds));
      clientsCount = result?.count || 0;
    }
    
    return {
      agencies: networkAgencies.length,
      agents: networkAgentsList.length,
      properties: propertiesCount,
      totalClients: clientsCount
    };
  }

  async getAgencyAgentCount(agencyId: number): Promise<number> {
    const [result] = await db
      .select({ count: count() })
      .from(agencyAgents)
      .where(eq(agencyAgents.agencyId, agencyId));
    return result?.count || 0;
  }

  async getAgencyPropertyCount(agencyId: number): Promise<number> {
    const [result] = await db
      .select({ count: count() })
      .from(properties)
      .where(and(
        eq(properties.agencyId, agencyId),
        eq(properties.isDraft, false),
        eq(properties.isActive, true)
      ));
    return result?.count || 0;
  }

  async searchAgenciesWithoutNetwork(query: string): Promise<Agency[]> {
    const searchQuery = `%${query.toLowerCase()}%`;
    const result = await db
      .select()
      .from(agencies)
      .where(and(
        isNull(agencies.networkId),
        isNull(agencies.deletedAt),
        sql`LOWER(${agencies.agencyName}) LIKE ${searchQuery}`
      ))
      .orderBy(agencies.agencyName)
      .limit(10);
    return result;
  }

  // Property Management - Contracts
  async getPropertyContracts(propertyUuid: string): Promise<PropertyContract[]> {
    return db.select().from(propertyContracts).where(eq(propertyContracts.propertyUuid, propertyUuid)).orderBy(desc(propertyContracts.createdAt));
  }

  async getActivePropertyContract(propertyUuid: string): Promise<PropertyContract | undefined> {
    const [contract] = await db.select().from(propertyContracts).where(and(eq(propertyContracts.propertyUuid, propertyUuid), eq(propertyContracts.isActive, true)));
    return contract;
  }

  async createPropertyContract(contract: InsertPropertyContract): Promise<PropertyContract> {
    const [created] = await db.insert(propertyContracts).values(contract).returning();
    return created;
  }

  async updatePropertyContract(id: number, data: Partial<InsertPropertyContract>): Promise<PropertyContract | undefined> {
    const [updated] = await db.update(propertyContracts).set(data).where(eq(propertyContracts.id, id)).returning();
    return updated;
  }

  // Property Management - Payments
  async getPropertyPayments(propertyUuid: string): Promise<PropertyPayment[]> {
    return db.select().from(propertyPayments).where(eq(propertyPayments.propertyUuid, propertyUuid)).orderBy(desc(propertyPayments.createdAt));
  }

  async createPropertyPayment(payment: InsertPropertyPayment): Promise<PropertyPayment> {
    const [created] = await db.insert(propertyPayments).values(payment).returning();
    return created;
  }

  async updatePropertyPayment(id: number, data: Partial<InsertPropertyPayment>): Promise<PropertyPayment | undefined> {
    const [updated] = await db.update(propertyPayments).set(data).where(eq(propertyPayments.id, id)).returning();
    return updated;
  }

  async deletePropertyPayment(id: number): Promise<void> {
    await db.delete(propertyPayments).where(eq(propertyPayments.id, id));
  }

  // Property Management - Documents
  async getPropertyDocuments(propertyUuid: string): Promise<PropertyDocument[]> {
    return db.select().from(propertyDocuments).where(eq(propertyDocuments.propertyUuid, propertyUuid)).orderBy(desc(propertyDocuments.createdAt));
  }

  async createPropertyDocument(doc: InsertPropertyDocument): Promise<PropertyDocument> {
    const [created] = await db.insert(propertyDocuments).values(doc).returning();
    return created;
  }

  async deletePropertyDocument(id: number): Promise<PropertyDocument | undefined> {
    const [deleted] = await db.delete(propertyDocuments).where(eq(propertyDocuments.id, id)).returning();
    return deleted;
  }

  // Property Management - Incidents
  async getPropertyIncidents(propertyUuid: string): Promise<PropertyIncident[]> {
    return db.select().from(propertyIncidents).where(eq(propertyIncidents.propertyUuid, propertyUuid)).orderBy(desc(propertyIncidents.createdAt));
  }

  async createPropertyIncident(incident: InsertPropertyIncident): Promise<PropertyIncident> {
    const [created] = await db.insert(propertyIncidents).values(incident).returning();
    return created;
  }

  async updatePropertyIncident(id: number, data: Partial<InsertPropertyIncident>): Promise<PropertyIncident | undefined> {
    const [updated] = await db.update(propertyIncidents).set(data).where(eq(propertyIncidents.id, id)).returning();
    return updated;
  }

  async deletePropertyIncident(id: number): Promise<void> {
    await db.delete(propertyIncidents).where(eq(propertyIncidents.id, id));
  }

  async getIncidentUpdates(incidentId: number): Promise<IncidentUpdate[]> {
    return db.select().from(incidentUpdates).where(eq(incidentUpdates.incidentId, incidentId)).orderBy(desc(incidentUpdates.createdAt));
  }

  async createIncidentUpdate(update: InsertIncidentUpdate): Promise<IncidentUpdate> {
    const [created] = await db.insert(incidentUpdates).values(update).returning();
    return created;
  }

  // Property Management - Communications
  async getPropertyCommunications(propertyUuid: string): Promise<PropertyCommunication[]> {
    return db.select().from(propertyCommunications).where(eq(propertyCommunications.propertyUuid, propertyUuid)).orderBy(desc(propertyCommunications.createdAt));
  }

  async createPropertyCommunication(comm: InsertPropertyCommunication): Promise<PropertyCommunication> {
    const [created] = await db.insert(propertyCommunications).values(comm).returning();
    return created;
  }

  async updatePropertyCommunication(id: number, data: Partial<InsertPropertyCommunication>): Promise<PropertyCommunication | undefined> {
    const [updated] = await db.update(propertyCommunications).set(data).where(eq(propertyCommunications.id, id)).returning();
    return updated;
  }

  async deletePropertyCommunication(id: number): Promise<boolean> {
    const result = await db.delete(propertyCommunications).where(eq(propertyCommunications.id, id)).returning();
    return result.length > 0;
  }

  // Property Management - History
  async getPropertyHistory(propertyUuid: string): Promise<PropertyHistoryEntry[]> {
    return db.select().from(propertyHistory).where(eq(propertyHistory.propertyUuid, propertyUuid)).orderBy(desc(propertyHistory.createdAt));
  }

  async createPropertyHistory(entry: InsertPropertyHistory): Promise<PropertyHistoryEntry> {
    const [created] = await db.insert(propertyHistory).values(entry).returning();
    return created;
  }

  async deletePropertyHistory(id: number): Promise<boolean> {
    const result = await db.delete(propertyHistory).where(eq(propertyHistory.id, id)).returning();
    return result.length > 0;
  }

  // Property Management - Status Update
  async updatePropertyManagementStatus(uuid: string, status: string): Promise<Property | undefined> {
    const [updated] = await db.update(properties).set({ managementStatus: status }).where(eq(properties.uuid, uuid)).returning();
    return updated;
  }

  // Super admin back office
  async getSuperAdminDashboardStats(): Promise<{
    totalUsers: number;
    totalAgents: number;
    totalClients: number;
    totalAgencies: number;
    totalListings: number;
    pendingListings: number;
    flaggedListings: number;
  }> {
    const [[agentTotals], [clientTotals], [agencyTotals], [listingTotals], [pendingTotals], [flaggedTotals]] = await Promise.all([
      db
        .select({ count: count() })
        .from(agents)
        .where(isNull(agents.deletedAt)),
      db.select({ count: count() }).from(clients),
      db
        .select({ count: count() })
        .from(agencies)
        .where(isNull(agencies.deletedAt)),
      db
        .select({ count: count() })
        .from(properties)
        .where(eq(properties.isDraft, false)),
      db
        .select({ count: count() })
        .from(properties)
        .where(and(eq(properties.isDraft, false), isNotNull(properties.moderationRevision), inArray(properties.moderationStatus, ["flagged", "scan_error"]))),
      db
        .select({ count: count() })
        .from(properties)
        .where(and(eq(properties.isDraft, false), or(sql`${properties.fraudCount} > ${properties.fraudReviewedCount}`, and(isNotNull(properties.moderationRevision), eq(properties.moderationStatus, "flagged"))))),
    ]);

    const totalAgents = Number(agentTotals?.count || 0);
    const totalClients = Number(clientTotals?.count || 0);
    return {
      totalUsers: totalAgents + totalClients,
      totalAgents,
      totalClients,
      totalAgencies: Number(agencyTotals?.count || 0),
      totalListings: Number(listingTotals?.count || 0),
      pendingListings: Number(pendingTotals?.count || 0),
      flaggedListings: Number(flaggedTotals?.count || 0),
    };
  }

  async getSuperAdminUsers(filters: {
    role?: string;
    status?: string;
    query?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    items: Array<{
      id: number;
      name: string | null;
      email: string;
      role: string;
      agency: string | null;
      agencyId: number | null;
      agencyRole: string | null;
      agencyBusinessType: string | null;
      network: string | null;
      networkId: number | null;
      hasPassword: boolean;
      status: "active" | "inactive";
      lastLoginAt: Date | null;
      kind: "agent" | "client";
    }>;
    total: number;
  }> {
    const page = Math.max(1, Number(filters.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(filters.pageSize || 25)));
    const offset = (page - 1) * pageSize;
    const normalizedQuery = (filters.query || "").trim().toLowerCase();
    const roleFilter = (filters.role || "").trim().toLowerCase();
    const statusFilter = (filters.status || "").trim().toLowerCase();

    // Push filter/sort/pagination into SQL instead of loading all users into memory
    const result = await db.execute(sql`
      WITH agent_agency AS (
        SELECT DISTINCT ON (aa.agent_id)
          aa.agent_id,
          aa.agency_id,
          ag.agency_name,
          ag.business_type AS agency_business_type,
          aa.role AS agency_role
        FROM agency_agents aa
        INNER JOIN agencies ag ON aa.agency_id = ag.id
        WHERE aa.left_at IS NULL
          AND ag.deleted_at IS NULL
        ORDER BY aa.agent_id, aa.id
      ),
      unified AS (
        SELECT
          a.id,
          NULLIF(
            TRIM(CONCAT(COALESCE(a.name, ''), ' ', COALESCE(a.surname, ''))),
            ''
          ) AS name,
          a.email,
          CASE
            WHEN a.agent_type = 'super_admin' THEN 'super_admin'
            WHEN a.agent_type = 'network_admin' THEN 'network_admin'
            WHEN aa.agency_role = 'admin' THEN 'agency_admin'
            WHEN aa.agency_role = 'member' THEN 'agency_member'
            ELSE 'independent'
          END AS role,
          aa.agency_name AS agency,
          aa.agency_id,
          aa.agency_business_type,
          aa.agency_role,
          n.name AS network,
          a.network_id,
          COALESCE(a.password ~ '^[a-fA-F0-9]{32}:[a-fA-F0-9]{128}$', false) AS has_password,
          CASE WHEN a.is_active THEN 'active' ELSE 'inactive' END AS status,
          a.last_login_at AS last_login_at,
          'agent' AS kind
        FROM agents a
        LEFT JOIN agent_agency aa ON aa.agent_id = a.id
        LEFT JOIN networks n ON n.id = a.network_id
        WHERE a.deleted_at IS NULL

        UNION ALL

        SELECT
          c.id,
          NULLIF(
            TRIM(CONCAT(COALESCE(c.name, ''), ' ', COALESCE(c.surname, ''))),
            ''
          ) AS name,
          c.email,
          'client' AS role,
          aa.agency_name AS agency,
          aa.agency_id,
          aa.agency_business_type,
          NULL::text AS agency_role,
          NULL::text AS network,
          NULL::integer AS network_id,
          COALESCE(c.password ~ '^[a-fA-F0-9]{32}:[a-fA-F0-9]{128}$', false) AS has_password,
          CASE WHEN c.is_active THEN 'active' ELSE 'inactive' END AS status,
          c.last_login_at AS last_login_at,
          'client' AS kind
        FROM clients c
        LEFT JOIN agent_agency aa ON aa.agent_id = c.agent_id
      ),
      filtered AS (
        SELECT *
        FROM unified u
        WHERE (
          ${roleFilter ? sql`u.role = ${roleFilter}` : sql`TRUE`}
        )
          AND (
            ${statusFilter ? sql`u.status = ${statusFilter}` : sql`TRUE`}
          )
          AND (
            ${
              normalizedQuery
                ? sql`LOWER(
                    CONCAT(
                      COALESCE(u.name, ''),
                      ' ',
                      u.email,
                      ' ',
                      u.role,
                      ' ',
                      COALESCE(u.agency, '')
                    )
                  ) LIKE ${`%${normalizedQuery}%`}`
                : sql`TRUE`
            }
          )
      )
      SELECT
        f.*,
        COUNT(*) OVER()::integer AS total
      FROM filtered f
      ORDER BY f.last_login_at DESC NULLS LAST, f.email ASC
      LIMIT ${pageSize}
      OFFSET ${offset}
    `);

    const rows = (result.rows || result) as Array<{
      id: number;
      name: string | null;
      email: string;
      role: string;
      agency: string | null;
      agency_id: number | null;
      agency_role: string | null;
      agency_business_type: string | null;
      network: string | null;
      network_id: number | null;
      has_password: boolean;
      status: "active" | "inactive";
      last_login_at: Date | string | null;
      kind: "agent" | "client";
      total: number;
    }>;

    const total = rows.length > 0 ? Number(rows[0].total) : 0;

    return {
      items: rows.map((row) => ({
        id: Number(row.id),
        name: row.name,
        email: row.email,
        role: row.role,
        agency: row.agency,
        agencyId: row.agency_id,
        agencyRole: row.agency_role,
        agencyBusinessType: row.agency_business_type,
        network: row.network,
        networkId: row.network_id,
        hasPassword: row.has_password,
        status: row.status,
        lastLoginAt: row.last_login_at ? new Date(row.last_login_at) : null,
        kind: row.kind,
      })),
      total,
    };
  }

  async setUserActiveStatus(params: { kind: "agent" | "client"; id: number; isActive: boolean }): Promise<void> {
    if (params.kind === "agent") {
      await db
        .update(agents)
        .set({ isActive: params.isActive })
        .where(eq(agents.id, params.id));
      return;
    }

    await db
      .update(clients)
      .set({ isActive: params.isActive })
      .where(eq(clients.id, params.id));
  }

  async updateAgentRole(agentId: number, agentType: string): Promise<User | undefined> {
    const [updated] = await db
      .update(agents)
      .set({ agentType })
      .where(eq(agents.id, agentId))
      .returning();
    return updated;
  }

  async getSuperAdminListings(filters: {
    moderationStatus?: string;
    operationType?: string;
    location?: string;
    query?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    items: Array<Property & {
      agentName: string | null;
      agencyName: string | null;
    }>;
    total: number;
  }> {
    const page = Math.max(1, Number(filters.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(filters.pageSize || 25)));
    const offset = (page - 1) * pageSize;

    const conditions = [eq(properties.isDraft, false)];
    if (filters.moderationStatus) {
      conditions.push(eq(properties.moderationStatus, filters.moderationStatus));
    }
    if (filters.operationType) {
      conditions.push(eq(properties.operationType, filters.operationType));
    }
    if (filters.location) {
      const locationQuery = `%${filters.location.toLowerCase()}%`;
      conditions.push(
        or(
          sql`LOWER(COALESCE(${properties.city}, '')) LIKE ${locationQuery}`,
          sql`LOWER(COALESCE(${properties.district}, '')) LIKE ${locationQuery}`,
          sql`LOWER(COALESCE(${properties.neighborhood}, '')) LIKE ${locationQuery}`,
        )!,
      );
    }
    if (filters.query) {
      const textQuery = `%${filters.query.toLowerCase()}%`;
      conditions.push(
        or(
          sql`LOWER(COALESCE(${properties.title}, '')) LIKE ${textQuery}`,
          sql`LOWER(COALESCE(${properties.reference}, '')) LIKE ${textQuery}`,
          sql`LOWER(COALESCE(${properties.address}, '')) LIKE ${textQuery}`,
        )!,
      );
    }

    const whereClause = conditions.length > 1 ? and(...conditions) : conditions[0];

    const [rows, [totalRow]] = await Promise.all([
      db
        .select({
          property: properties,
          agentName: sql<string | null>`NULLIF(TRIM(COALESCE(${agents.name}, '') || ' ' || COALESCE(${agents.surname}, '')), '')`,
          agencyName: agencies.agencyName,
        })
        .from(properties)
        .leftJoin(agents, eq(properties.agentId, agents.id))
        .leftJoin(agencies, eq(properties.agencyId, agencies.id))
        .where(whereClause)
        .orderBy(desc(properties.createdAt))
        .limit(pageSize)
        .offset(offset),
      db
        .select({ count: count() })
        .from(properties)
        .where(whereClause),
    ]);

    return {
      items: rows.map((row) => ({
        ...row.property,
        agentName: row.agentName || null,
        agencyName: row.agencyName || null,
      })),
      total: Number(totalRow?.count || 0),
    };
  }

  async updatePropertyModeration(params: {
    propertyUuid: string;
    moderationStatus: "pending" | "approved" | "rejected";
    moderationReason?: string | null;
    moderatorId: number;
  }): Promise<Property | undefined> {
    const updates: Partial<Property> = {
      moderationStatus: params.moderationStatus,
      moderatedBy: params.moderatorId,
      moderatedAt: new Date(),
      moderationReason: params.moderationReason || null,
    };

    if (params.moderationStatus === "approved") {
      updates.isActive = true;
    }
    if (params.moderationStatus === "rejected") {
      updates.isActive = false;
    }

    const [updated] = await db
      .update(properties)
      .set(updates)
      .where(eq(properties.uuid, params.propertyUuid))
      .returning();

    return updated;
  }

  async getSuperAdminAgencies(filters: {
    query?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    items: Array<Agency & { adminEmail: string | null; agentCount: number; activeProperties: number }>;
    total: number;
  }> {
    const page = Math.max(1, Number(filters.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(filters.pageSize || 25)));
    const offset = (page - 1) * pageSize;

    const conditions = [isNull(agencies.deletedAt)];
    if (filters.query) {
      const searchQuery = `%${filters.query.toLowerCase()}%`;
      conditions.push(
        or(
          sql`LOWER(COALESCE(${agencies.agencyName}, '')) LIKE ${searchQuery}`,
          sql`LOWER(COALESCE(${agencies.city}, '')) LIKE ${searchQuery}`,
        )!,
      );
    }

    const whereClause = conditions.length > 1 ? and(...conditions) : conditions[0];

    const [agencyRows, [totalRow]] = await Promise.all([
      db
        .select()
        .from(agencies)
        .where(whereClause)
        .orderBy(desc(agencies.createdAt))
        .limit(pageSize)
        .offset(offset),
      db.select({ count: count() }).from(agencies).where(whereClause),
    ]);

    if (agencyRows.length === 0) {
      return { items: [], total: Number(totalRow?.count || 0) };
    }

    const agencyIds = agencyRows.map((agency) => agency.id);

    // Batch enrichment for the current page (avoids 3N per-agency queries)
    const [adminRows, agentCountRows, propertyCountRows] = await Promise.all([
      db
        .select({
          agencyId: agencyAgents.agencyId,
          email: agents.email,
        })
        .from(agencyAgents)
        .innerJoin(agents, eq(agencyAgents.agentId, agents.id))
        .where(
          and(
            inArray(agencyAgents.agencyId, agencyIds),
            eq(agencyAgents.role, "admin"),
            isNull(agencyAgents.leftAt),
          ),
        ),
      db
        .select({
          agencyId: agencyAgents.agencyId,
          count: count(),
        })
        .from(agencyAgents)
        .where(
          and(
            inArray(agencyAgents.agencyId, agencyIds),
            isNull(agencyAgents.leftAt),
          ),
        )
        .groupBy(agencyAgents.agencyId),
      db
        .select({
          agencyId: properties.agencyId,
          count: count(),
        })
        .from(properties)
        .where(
          and(
            inArray(properties.agencyId, agencyIds),
            eq(properties.isDraft, false),
            eq(properties.isActive, true),
          ),
        )
        .groupBy(properties.agencyId),
    ]);

    const adminEmailByAgencyId = new Map<number, string>();
    for (const row of adminRows) {
      if (row.agencyId != null && !adminEmailByAgencyId.has(row.agencyId)) {
        adminEmailByAgencyId.set(row.agencyId, row.email);
      }
    }

    const agentCountByAgencyId = new Map(
      agentCountRows.map((row) => [row.agencyId, Number(row.count || 0)]),
    );
    const propertyCountByAgencyId = new Map(
      propertyCountRows
        .filter((row) => row.agencyId != null)
        .map((row) => [row.agencyId as number, Number(row.count || 0)]),
    );

    const enriched = agencyRows.map((agency) => ({
      ...agency,
      adminEmail: adminEmailByAgencyId.get(agency.id) || null,
      agentCount: agentCountByAgencyId.get(agency.id) || 0,
      activeProperties: propertyCountByAgencyId.get(agency.id) || 0,
    }));

    return {
      items: enriched,
      total: Number(totalRow?.count || 0),
    };
  }

  async createAdminAuditLog(logData: InsertAdminAuditLog): Promise<AdminAuditLog> {
    const [log] = await db.insert(adminAuditLogs).values(logData).returning();
    return log;
  }

  // Work sessions (Control de jornada)
  async getWorkSessionForDate(agentId: number, workDate: string): Promise<WorkSession | undefined> {
    const [session] = await db
      .select()
      .from(workSessions)
      .where(and(eq(workSessions.agentId, agentId), eq(workSessions.workDate, workDate)));
    return session;
  }

  async clockInWorkSession(agentId: number, workDate: string, now: Date): Promise<WorkSession> {
    const existing = await this.getWorkSessionForDate(agentId, workDate);
    if (existing) {
      throw new Error("Ya has fichado la entrada de hoy");
    }
    try {
      const [session] = await db
        .insert(workSessions)
        .values({
          agentId,
          workDate,
          clockInAt: now,
          breaks: [],
        })
        .returning();
      return session;
    } catch (err: any) {
      // Handle race condition: a concurrent request inserted the row between
      // our existence check and the insert. Surface the same friendly error.
      if (err?.code === "23505") {
        throw new Error("Ya has fichado la entrada de hoy");
      }
      throw err;
    }
  }

  async startWorkSessionBreak(agentId: number, workDate: string, now: Date): Promise<WorkSession> {
    const existing = await this.getWorkSessionForDate(agentId, workDate);
    if (!existing) {
      throw new Error("Debes fichar la entrada antes de iniciar una pausa");
    }
    if (existing.clockOutAt) {
      throw new Error("La jornada ya ha finalizado");
    }
    const breaks = (existing.breaks ?? []) as WorkBreak[];
    if (breaks.some((b) => b.endAt === null)) {
      throw new Error("Ya hay una pausa en curso");
    }
    const updatedBreaks: WorkBreak[] = [...breaks, { startAt: now.toISOString(), endAt: null }];
    const [session] = await db
      .update(workSessions)
      .set({ breaks: updatedBreaks })
      .where(eq(workSessions.id, existing.id))
      .returning();
    return session;
  }

  async endWorkSessionBreak(agentId: number, workDate: string, now: Date): Promise<WorkSession> {
    const existing = await this.getWorkSessionForDate(agentId, workDate);
    if (!existing) {
      throw new Error("No hay jornada activa");
    }
    if (existing.clockOutAt) {
      throw new Error("La jornada ya ha finalizado");
    }
    const breaks = (existing.breaks ?? []) as WorkBreak[];
    const openIndex = breaks.findIndex((b) => b.endAt === null);
    if (openIndex === -1) {
      throw new Error("No hay ninguna pausa en curso");
    }
    const updatedBreaks = breaks.map((b, idx) =>
      idx === openIndex ? { startAt: b.startAt, endAt: now.toISOString() } : b,
    );
    const [session] = await db
      .update(workSessions)
      .set({ breaks: updatedBreaks })
      .where(eq(workSessions.id, existing.id))
      .returning();
    return session;
  }

  async clockOutWorkSession(agentId: number, workDate: string, now: Date): Promise<WorkSession> {
    const existing = await this.getWorkSessionForDate(agentId, workDate);
    if (!existing) {
      throw new Error("Debes fichar la entrada antes de fichar la salida");
    }
    if (existing.clockOutAt) {
      throw new Error("Ya has fichado la salida de hoy");
    }
    let breaks = (existing.breaks ?? []) as WorkBreak[];
    // Auto-close any open break when clocking out
    breaks = breaks.map((b) => (b.endAt === null ? { startAt: b.startAt, endAt: now.toISOString() } : b));
    const [session] = await db
      .update(workSessions)
      .set({ clockOutAt: now, breaks })
      .where(eq(workSessions.id, existing.id))
      .returning();
    return session;
  }

  async getTeamWorkSessionsForDate(agencyId: number, workDate: string): Promise<Array<{
    agent: { id: number; name: string | null; surname: string | null; email: string };
    session: WorkSession | null;
  }>> {
    const teamAgents = await db
      .select({
        id: agents.id,
        name: agents.name,
        surname: agents.surname,
        email: agents.email,
      })
      .from(agents)
      .innerJoin(
        agencyAgents,
        and(
          eq(agencyAgents.agentId, agents.id),
          eq(agencyAgents.agencyId, agencyId),
          isNull(agencyAgents.leftAt),
        ),
      )
      .orderBy(agents.name);

    if (teamAgents.length === 0) return [];

    const agentIds = teamAgents.map((a) => a.id);
    const sessions = await db
      .select()
      .from(workSessions)
      .where(and(inArray(workSessions.agentId, agentIds), eq(workSessions.workDate, workDate)));

    const byAgent = new Map<number, WorkSession>();
    for (const s of sessions) byAgent.set(s.agentId, s);

    return teamAgents.map((agent) => ({
      agent,
      session: byAgent.get(agent.id) ?? null,
    }));
  }

  // ============================================================
  // Absence requests (Control de ausencias)
  // ============================================================
  async createAbsenceRequest(data: {
    agentId: number;
    agencyId: number | null;
    startDate: string;
    endDate: string;
    reason: AbsenceReason;
  }): Promise<AbsenceRequest> {
    const [request] = await db
      .insert(absenceRequests)
      .values({
        agentId: data.agentId,
        agencyId: data.agencyId ?? null,
        startDate: data.startDate,
        endDate: data.endDate,
        reason: data.reason,
      })
      .returning();
    return request;
  }

  async getAbsenceRequestsByAgent(agentId: number): Promise<AbsenceRequest[]> {
    return await db
      .select()
      .from(absenceRequests)
      .where(eq(absenceRequests.agentId, agentId))
      .orderBy(desc(absenceRequests.createdAt));
  }

  async getAbsenceRequestById(id: number): Promise<AbsenceRequest | undefined> {
    const [request] = await db
      .select()
      .from(absenceRequests)
      .where(eq(absenceRequests.id, id));
    return request;
  }

  async updateAbsenceRequestStatus(
    id: number,
    status: AbsenceStatus,
    reviewerId: number,
  ): Promise<AbsenceRequest> {
    const [updated] = await db
      .update(absenceRequests)
      .set({ status, reviewedBy: reviewerId, reviewedAt: new Date() })
      .where(eq(absenceRequests.id, id))
      .returning();
    if (!updated) throw new Error("Solicitud no encontrada");
    return updated;
  }

  async deleteAbsenceRequest(id: number): Promise<void> {
    await db.delete(absenceRequests).where(eq(absenceRequests.id, id));
  }

  async getPendingTeamAbsenceRequests(agencyId: number): Promise<Array<{
    request: AbsenceRequest;
    agent: { id: number; name: string | null; surname: string | null; email: string };
  }>> {
    const rows = await db
      .select({
        request: absenceRequests,
        agent: {
          id: agents.id,
          name: agents.name,
          surname: agents.surname,
          email: agents.email,
        },
      })
      .from(absenceRequests)
      .innerJoin(agents, eq(agents.id, absenceRequests.agentId))
      .innerJoin(
        agencyAgents,
        and(
          eq(agencyAgents.agentId, agents.id),
          eq(agencyAgents.agencyId, agencyId),
          isNull(agencyAgents.leftAt),
        ),
      )
      .where(
        and(
          eq(absenceRequests.status, "pending"),
          eq(absenceRequests.agencyId, agencyId),
        ),
      )
      .orderBy(desc(absenceRequests.createdAt));
    return rows;
  }

  async getApprovedTeamAbsenceRequests(
    agencyId: number,
    fromDate: string,
    toDate: string,
  ): Promise<Array<{
    request: AbsenceRequest;
    agent: { id: number; name: string | null; surname: string | null; email: string };
  }>> {
    const rows = await db
      .select({
        request: absenceRequests,
        agent: {
          id: agents.id,
          name: agents.name,
          surname: agents.surname,
          email: agents.email,
        },
      })
      .from(absenceRequests)
      .innerJoin(agents, eq(agents.id, absenceRequests.agentId))
      .innerJoin(
        agencyAgents,
        and(
          eq(agencyAgents.agentId, agents.id),
          eq(agencyAgents.agencyId, agencyId),
          isNull(agencyAgents.leftAt),
        ),
      )
      .where(
        and(
          eq(absenceRequests.status, "approved"),
          eq(absenceRequests.agencyId, agencyId),
          // Overlap: request.start <= toDate AND request.end >= fromDate
          lte(absenceRequests.startDate, toDate),
          gte(absenceRequests.endDate, fromDate),
        ),
      )
      .orderBy(absenceRequests.startDate);
    return rows;
  }

  async getAgencyMembersBasic(agencyId: number): Promise<Array<{
    id: number; name: string | null; surname: string | null; email: string;
  }>> {
    const rows = await db
      .select({
        id: agents.id,
        name: agents.name,
        surname: agents.surname,
        email: agents.email,
      })
      .from(agents)
      .innerJoin(
        agencyAgents,
        and(
          eq(agencyAgents.agentId, agents.id),
          eq(agencyAgents.agencyId, agencyId),
          isNull(agencyAgents.leftAt),
        ),
      )
      .orderBy(agents.name);
    return rows;
  }

  async getAbsenceApprovalAssignments(agencyId: number): Promise<AbsenceApprovalAssignment[]> {
    return db
      .select()
      .from(absenceApprovalAssignments)
      .where(eq(absenceApprovalAssignments.agencyId, agencyId));
  }

  async setAbsenceApprovalAssignment(
    agencyId: number,
    agentId: number,
    approverId: number | null,
  ): Promise<AbsenceApprovalAssignment> {
    const now = new Date();
    const [row] = await db
      .insert(absenceApprovalAssignments)
      .values({ agencyId, agentId, approverId, updatedAt: now })
      .onConflictDoUpdate({
        target: [absenceApprovalAssignments.agencyId, absenceApprovalAssignments.agentId],
        set: { approverId, updatedAt: now },
      })
      .returning();
    return row;
  }

  async listWorkSessionsByAgent(agentId: number, page: number, pageSize: number): Promise<{
    rows: WorkSession[];
    total: number;
  }> {
    const offset = (page - 1) * pageSize;
    const [rows, [{ value: total }]] = await Promise.all([
      db
        .select()
        .from(workSessions)
        .where(eq(workSessions.agentId, agentId))
        .orderBy(desc(workSessions.workDate))
        .limit(pageSize)
        .offset(offset),
      db
        .select({ value: count() })
        .from(workSessions)
        .where(eq(workSessions.agentId, agentId)),
    ]);
    return { rows, total: Number(total) };
  }

  async superAdminGlobalSearch(params: {
    query: string;
    entity?: "users" | "listings" | "agencies";
    role?: string;
    status?: string;
    location?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    users: Array<{ id: number; name: string | null; email: string; role: string; status: string; kind: "agent" | "client" }>;
    listings: Array<{ uuid: string; title: string; moderationStatus: string; city: string | null; agencyName: string | null; agentName: string | null }>;
    agencies: Array<{ id: number; agencyName: string; city: string | null }>;
  }> {
    const scope = params.entity;
    const includeUsers = !scope || scope === "users";
    const includeListings = !scope || scope === "listings";
    const includeAgencies = !scope || scope === "agencies";
    const page = Math.max(1, Number(params.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(params.pageSize || 10)));

    const [usersResult, listingResult, agenciesResult] = await Promise.all([
      includeUsers
        ? this.getSuperAdminUsers({
            role: params.role,
            status: params.status,
            query: params.query,
            page,
            pageSize,
          })
        : Promise.resolve({ items: [], total: 0 }),
      includeListings
        ? this.getSuperAdminListings({
            query: params.query,
            location: params.location,
            page,
            pageSize,
          })
        : Promise.resolve({ items: [], total: 0 }),
      includeAgencies
        ? db
            .select({
              id: agencies.id,
              agencyName: agencies.agencyName,
              city: agencies.city,
            })
            .from(agencies)
            .where(
              and(
                isNull(agencies.deletedAt),
                or(
                  sql`LOWER(COALESCE(${agencies.agencyName}, '')) LIKE ${`%${params.query.toLowerCase()}%`}`,
                  sql`LOWER(COALESCE(${agencies.city}, '')) LIKE ${`%${params.query.toLowerCase()}%`}`,
                )!,
              ),
            )
            .orderBy(agencies.agencyName)
            .limit(pageSize)
        : Promise.resolve([]),
    ]);

    return {
      users: usersResult.items.map((user) => ({
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        kind: user.kind,
      })),
      listings: listingResult.items.map((listing) => ({
        uuid: listing.uuid,
        title: listing.title,
        moderationStatus: listing.moderationStatus,
        city: listing.city,
        agencyName: listing.agencyName || null,
        agentName: listing.agentName || null,
      })),
      agencies: agenciesResult,
    };
  }
}

class DatabaseStorageWithConnection extends DatabaseStorage {
  async testConnection(): Promise<void> {
    try {
      await db.execute(sql`SELECT 1`);
      console.log('Database connection successful');
    } catch (error) {
      console.error('Database connection failed:', error);
      throw new Error('Database connection failed');
    }
  }
}

export const storage: IStorage = new DatabaseStorageWithConnection();