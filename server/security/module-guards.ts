import type { Express, Request, Response, NextFunction } from "express";
import { and, eq, sql } from "drizzle-orm";
import {
  agentEvents, agentTasks, appointments, propertyContracts, propertyPayments,
  propertyDocuments, propertyIncidents, propertyCommunications, reviews,
} from "@shared/schema";
import type { SectionKey } from "@shared/section-visibility";
import { db } from "../db";
import { storage } from "../storage";
import { getSectionVisibilityForUser, requireAuth } from "../middleware/auth";

type User = NonNullable<Request["user"]>;

/**
 * Private dashboard endpoints. Public discovery, public reviews and initial
 * property inquiries intentionally do not enter this policy.
 *
 * Super Admins may inspect records for support. Other agents can manage their
 * own clients, or colleagues' clients when clientSharing is enabled for both
 * their agency and their own account. Clients may access only their own data.
 */
export function installModuleGuards(app: Express): void {
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    // Express routes are case-insensitive and accept trailing slashes by
    // default. Apply exactly those semantics before classifying a request,
    // while retaining parameter casing for identifiers and document paths.
    const path = req.path.replace(/\/+$/, "") || "/";
    const routePath = path.toLowerCase();
    const method = req.method;
    const clientDetail = method === "POST" && ["/api/clients/register", "/api/clients/send-properties"].includes(routePath) ? null
      : path.match(/^\/api\/clients\/([^/]+)(?:\/(profile|visit-requests|property-statuses|linked-properties)(?:\/.*)?)?$/i);
    const agentClients = path.match(/^\/api\/agents\/([^/]+)\/clients$/i);
    const agentEventsPath = path.match(/^\/api\/agents\/([^/]+)\/events(?:\/all)?$/i);
    const agentTasksPath = path.match(/^\/api\/agents\/([^/]+)\/tasks$/i);
    const calendarItemsPath = path.match(/^\/api\/agents\/([^/]+)\/calendar-items$/i);
    const agentVisits = path.match(/^\/api\/agents\/([^/]+)\/visit-requests$/i);
    const eventPath = path.match(/^\/api\/agent-events(?:\/([^/]+))?$/i);
    const taskPath = path.match(/^\/api\/agent-tasks(?:\/([^/]+))?$/i);
    const appointmentPath = path.match(/^\/api\/appointments(?:\/(agent|client)\/([^/]+)|\/([^/]+))?$/i);
    const visitStatus = path.match(/^\/api\/property-visit-requests\/([^/]+)\/status$/i);
    const visitCreate = routePath === "/api/property-visit-requests" && method === "POST";
    const conversation = path.match(/^\/api\/conversations(?:\/(.*))?$/i);
    const inquiry = path.match(/^\/api\/inquiries\/(agent\/[^/]+|[^/]+(?:\/status)?)$/i);
    const reviewRequest = path.match(/^\/api\/agents\/([^/]+)\/review-request$/i);
    const reviewAction = path.match(/^\/api\/reviews\/([^/]+)\/(?:respond|pin)$/i);
    const managedProperty = path.match(/^\/api\/properties\/([^/]+)\/(management-status|contracts|payments|documents|incidents|communications|history)(?:\/([^/]+))?$/i);
    const propertyClients = path.match(/^\/api\/properties\/([^/]+)\/client-statuses$/i);
    const incidentUpdates = path.match(/^\/api\/incidents\/([^/]+)\/updates$/i);
    const fileDocument = routePath.startsWith("/property-documents/");
    const documentUpload = routePath === "/api/property-documents/upload-direct" || routePath === "/api/property-documents/abandon";
    const clientRoot = routePath === "/api/clients" || routePath === "/api/clients/send-properties";
    const reviewManage = routePath === "/api/reviews/manage" || routePath === "/api/review-requests";
    const workday = routePath.startsWith("/api/work-sessions");
    const absence = routePath.startsWith("/api/absence-requests") || routePath.startsWith("/api/absence-approvers");
    if (!(clientDetail || agentClients || agentEventsPath || agentTasksPath || calendarItemsPath || agentVisits || eventPath || taskPath ||
      appointmentPath || visitStatus || visitCreate || conversation || inquiry || reviewRequest || reviewAction ||
      managedProperty || propertyClients || incidentUpdates || fileDocument || documentUpload ||
      clientRoot || reviewManage || workday || absence)) return next();

    await requireAuth(req, res, async () => {
      try {
        res.setHeader("Cache-Control", "private, no-store");
        const user = req.user!;
        const superAdmin = user.agentType === "super_admin" && !user.isClient;
        const section: SectionKey = managedProperty || incidentUpdates || fileDocument || documentUpload
          ? "propertyManager"
          : workday ? "workdayControl" : absence ? "absenceControl"
          : conversation || inquiry ? "messages"
          : reviewRequest || reviewAction || reviewManage ? "reviews"
          : taskPath || agentTasksPath ? "tasks"
          : eventPath || agentEventsPath || calendarItemsPath || agentVisits || appointmentPath || visitStatus || visitCreate || clientDetail?.[2]?.toLowerCase() === "visit-requests"
            ? "calendar" : "clients";

        // Client-facing access is limited below to the client's own records.
        if (!user.isClient && !superAdmin) {
          const { visibility } = await getSectionVisibilityForUser(user);
          if (!visibility[section]) {
            return res.status(403).json({ message: "Esta sección no está disponible para tu cuenta", section });
          }
        }
        const deny = () => res.status(403).json({ message: "No tienes permisos para acceder a este recurso" });
        const validId = (value: unknown) =>
          typeof value === "string" && /^\d+$/.test(value) &&
          Number.isSafeInteger(Number(value)) && Number(value) > 0;
        // Match arbitrary path segments like Express does, then reject malformed
        // numeric IDs instead of letting parseInt turn "123x" into 123.
        const idSegments = [
          clientDetail?.[1], eventPath?.[1], taskPath?.[1], appointmentPath?.[2], appointmentPath?.[3],
          visitStatus?.[1], reviewAction?.[1], incidentUpdates?.[1],
          inquiry?.[1]?.split("/")[inquiry[1].toLowerCase().startsWith("agent/") ? 1 : 0],
        ].filter((value): value is string => value !== undefined);
        if (idSegments.some(value => !validId(value))) {
          return res.status(400).json({ message: "Identificador inválido" });
        }
        for (const match of [agentClients, agentEventsPath, agentTasksPath, calendarItemsPath, agentVisits, reviewRequest]) {
          if (match && /^\d/.test(match[1]) && !validId(match[1])) {
            return res.status(400).json({ message: "Identificador inválido" });
          }
        }
        const roleFor = async (agentId: number) => storage.getAgentRole(agentId);
        const canClient = async (clientId: number) => {
          if (user.isClient) return user.id === clientId;
          const client = await storage.getClient(clientId);
          if (!client) return false;
          if (superAdmin || client.agentId === user.id) return true;
          if (!client.agentId) return false;
          const scope = await getSectionVisibilityForUser(user);
          const owner = await roleFor(client.agentId);
          return !!scope.agencyId && scope.visibility.clientSharing && owner.agencyId === scope.agencyId;
        };
        const canProperty = async (uuid: string) => {
          const property = await storage.getPropertyByUuid(uuid);
          if (!property || user.isClient) return false;
          return superAdmin || property.agentId === user.id || (!!user.agencyId && property.agencyId === user.agencyId);
        };
        const canReferenceProperty = async (uuid: string) => {
          if (await canProperty(uuid)) return true;
          const property = await storage.getPropertyByUuid(uuid);
          return !!property && !property.isDraft && property.isActive &&
            (!property.moderationRevision || property.moderationStatus === "approved");
        };
        const resolveAgent = async (identifier: string) => {
          if (/^\d+$/.test(identifier)) return Number(identifier);
          const agent = await storage.getAgentByUuid(identifier) || await storage.getAgentBySlug(identifier);
          return agent?.id;
        };
        const ownAgent = async (identifier: string) => {
          const id = await resolveAgent(identifier);
          return !user.isClient && (superAdmin || id === user.id);
        };
        const inquiryRole = async (id: number) => {
          const item = await storage.getInquiryById(id);
          if (!item) return null;
          if (superAdmin) return "agent";
          if (!user.isClient) return item.agentId === user.id ? "agent" : null;
          if (item.ownerClientId === user.id) return "owner";
          return item.email.toLowerCase() === user.email.toLowerCase() ? "client" : null;
        };

        if (clientRoot && user.isClient) return deny();
        if (clientDetail && !(await canClient(Number(clientDetail[1])))) return deny();
        if (agentClients) {
          const id = await resolveAgent(agentClients[1]);
          if (user.isClient || !id) return deny();
          if (!superAdmin && id !== user.id) {
            const scope = await getSectionVisibilityForUser(user);
            if (!scope.agencyId || !scope.visibility.clientSharing || (await roleFor(id)).agencyId !== scope.agencyId) return deny();
          }
        }
        if ((agentEventsPath && !(await ownAgent(agentEventsPath[1]))) ||
            (agentVisits && !(await ownAgent(agentVisits[1])))) return deny();

        if (agentTasksPath || calendarItemsPath) {
          const identifier = (agentTasksPath ?? calendarItemsPath)![1];
          const id = await resolveAgent(identifier);
          if (user.isClient || id !== user.id) return deny();
        }
        if (taskPath) {
          if (user.isClient) return deny();
          if (taskPath[1]) {
            const [task] = await db.select().from(agentTasks).where(eq(agentTasks.id, Number(taskPath[1])));
            if (!task || task.agentId !== user.id) return res.status(404).json({ message: "Task not found" });
          }
          if (method !== "GET" && req.body) {
            delete req.body.agentId;
            delete req.body.agencyId;
            delete req.body.completedAt;
            delete req.body.createdAt;
            delete req.body.updatedAt;
            if (req.body.clientId && !(await canClient(Number(req.body.clientId)))) return deny();
            if (req.body.propertyUuid && !(await canReferenceProperty(String(req.body.propertyUuid)))) return deny();
          }
        }

        if (eventPath) {
          if (user.isClient) return deny();
          if (eventPath[1]) {
            const [event] = await db.select().from(agentEvents).where(eq(agentEvents.id, Number(eventPath[1])));
            if (!event || (!superAdmin && event.agentId !== user.id)) return deny();
            // Never allow reassignment of an existing event.
            delete req.body?.agentId;
            if (req.body?.clientId && !(await canClient(Number(req.body.clientId)))) return deny();
            if (req.body?.propertyUuid && !(await canReferenceProperty(String(req.body.propertyUuid)))) return deny();
          } else if (method === "POST") {
            if (!superAdmin && Number(req.body?.agentId) !== user.id) return deny();
            if (req.body?.clientId && !(await canClient(Number(req.body.clientId)))) return deny();
            if (req.body?.propertyUuid && !(await canReferenceProperty(String(req.body.propertyUuid)))) return deny();
          }
        }

        if (appointmentPath) {
          if (appointmentPath[1]?.toLowerCase() === "client" && !(await canClient(Number(appointmentPath[2])))) return deny();
          if (appointmentPath[1]?.toLowerCase() === "agent" && !(await ownAgent(appointmentPath[2]))) return deny();
          if (appointmentPath[3]) {
            const [row] = await db.select().from(appointments).where(eq(appointments.id, Number(appointmentPath[3])));
            if (!row || user.isClient || (!superAdmin && row.agentId !== user.id)) return deny();
            delete req.body?.agentId;
            delete req.body?.clientId;
          } else if (method === "POST") {
            if (user.isClient || (!superAdmin && Number(req.body?.agentId) !== user.id) ||
                !(await canClient(Number(req.body?.clientId)))) return deny();
            if (req.body?.propertyUuid && !(await canReferenceProperty(String(req.body.propertyUuid)))) return deny();
          }
        }
        if (visitStatus) {
          const id = Number(visitStatus[1]);
          const row = (await db.execute(sql`SELECT agent_id FROM property_visit_requests WHERE id = ${id}`)).rows[0] as { agent_id?: number } | undefined;
          if (!row || user.isClient || (!superAdmin && row.agent_id !== user.id)) return deny();
        }
        if (visitCreate) {
          if (!user.isClient || Number(req.body?.clientId) !== user.id) return deny();
          const uuid = String(req.body?.propertyUuid || req.body?.propertyId || "");
          const property = await storage.getPropertyByUuid(uuid);
          if (!property || !property.agentId || property.isDraft || !property.isActive ||
              (property.moderationRevision && property.moderationStatus !== "approved") ||
              Number(req.body?.agentId) !== property.agentId) return deny();
          req.body.propertyUuid = property.uuid;
        }
        if (propertyClients && (user.isClient || !(await canProperty(propertyClients[1])))) return deny();
        if (managedProperty) {
          if (!(await canProperty(managedProperty[1]))) return deny();
          const [, uuid, rawKind, childId] = managedProperty;
          const kind = rawKind.toLowerCase();
          if (childId?.toLowerCase() === "active" && (kind !== "contracts" || method !== "GET")) {
            return res.status(400).json({ message: "Identificador inválido" });
          }
          if (childId && childId.toLowerCase() !== "active" && !validId(childId)) {
            return res.status(400).json({ message: "Identificador inválido" });
          }
          const tables = { contracts: propertyContracts, payments: propertyPayments, documents: propertyDocuments, incidents: propertyIncidents, communications: propertyCommunications } as const;
          const table = tables[kind as keyof typeof tables];
          if (table && childId && childId.toLowerCase() !== "active") {
            const [row] = await db.select({ id: table.id }).from(table).where(and(eq(table.id, Number(childId)), eq(table.propertyUuid, uuid)));
            if (!row) return deny();
          }
          if (req.body && method !== "GET") {
            delete req.body.propertyUuid;
            if (kind === "payments" && req.body.contractId) {
              const [contract] = await db.select({ id: propertyContracts.id }).from(propertyContracts)
                .where(and(eq(propertyContracts.id, Number(req.body.contractId)), eq(propertyContracts.propertyUuid, uuid)));
              if (!contract) return deny();
            }
            if (kind === "communications" && req.body.addToCalendar) {
              const { visibility } = await getSectionVisibilityForUser(user);
              if (!visibility.calendar) return deny();
              const property = await storage.getPropertyByUuid(uuid);
              if (!superAdmin && property?.agentId !== user.id) return deny();
            }
            if (kind === "documents" && method === "POST") {
              const pending = (req as any).session?.pendingDocumentUploads;
              if (!Array.isArray(pending) || !pending.includes(req.body.fileUrl)) return deny();
            }
          }
        }
        if (incidentUpdates) {
          const [incident] = await db.select().from(propertyIncidents).where(eq(propertyIncidents.id, Number(incidentUpdates[1])));
          if (!incident || !(await canProperty(incident.propertyUuid))) return deny();
        }
        if (documentUpload && user.isClient) return deny();
        if (routePath === "/api/property-documents/abandon") {
          const pending = (req as any).session?.pendingDocumentUploads;
          if (!Array.isArray(pending) || !pending.includes(req.body?.fileUrl)) return deny();
        }
        if (fileDocument) {
          const documentUrl = `/property-documents/${path.slice("/property-documents/".length)}`;
          const [doc] = await db.select().from(propertyDocuments).where(eq(propertyDocuments.fileUrl, documentUrl));
          if (!doc || !(await canProperty(doc.propertyUuid))) return deny();
        }

        if (reviewManage) {
          if (user.isClient) return deny();
          if (routePath === "/api/reviews/manage" && !superAdmin && Number(req.query.userId) !== user.id) return deny();
          if (routePath === "/api/review-requests" && ((!superAdmin && Number(req.body?.agentId) !== user.id) || !(await canClient(Number(req.body?.clientId))))) return deny();
        }
        if (reviewRequest) {
          if (!(await ownAgent(reviewRequest[1]))) return deny();
          if (req.body?.clientId && !(await canClient(Number(req.body.clientId)))) return deny();
        }
        if (reviewAction) {
          if (user.isClient) return deny();
          const [review] = await db.select().from(reviews).where(eq(reviews.id, Number(reviewAction[1])));
          if (!review || (!superAdmin && !(
            (review.targetType === "agent" && review.targetId === user.id) ||
            (review.targetType === "agency" && user.isAdmin && review.targetId === user.agencyId)
          ))) return deny();
        }

        if (conversation || inquiry) {
          if (inquiry) {
            const id = inquiry[1];
            if (id.toLowerCase().startsWith("agent/")) {
              if (!(await ownAgent(id.slice(6)))) return deny();
            } else if (!(await inquiryRole(Number(id.split("/")[0])))) return deny();
          } else {
            const rest = conversation![1] || "";
            const agentList = rest.match(/^agent\/([^/]+)$/i);
            const clientList = rest.match(/^client\/(.+)$/i);
            const target = rest.match(/^([^/]+)\/(messages|read|pin|pin-status)$/i);
            if ((agentList && !validId(agentList[1])) || (target && !validId(target[1]))) {
              return res.status(400).json({ message: "Identificador inválido" });
            }
            if (agentList && !(await ownAgent(agentList[1]))) return deny();
            if (clientList && (!user.isClient || decodeURIComponent(clientList[1]).toLowerCase() !== user.email.toLowerCase())) return deny();
            if (target) {
              const role = await inquiryRole(Number(target[1]));
              if (!role) return deny();
              if (target[2].toLowerCase() === "messages" && req.body?.senderType !== role) return deny();
              if (target[2].toLowerCase() === "read" && req.body?.readerType !== role) return deny();
            }
            if (rest.toLowerCase() === "pinned" || target?.[2].toLowerCase() === "pin" || target?.[2].toLowerCase() === "pin-status") {
              const input = method === "GET" ? req.query : req.body;
              const expectedType = user.isClient ? "client" : "agent";
              if (input?.userType !== expectedType ||
                  (user.isClient ? String(input?.userEmail).toLowerCase() !== user.email.toLowerCase() : Number(input?.userId) !== user.id)) return deny();
            }
          }
        }
        if ((workday || absence) && user.isClient) return deny();
        if (routePath.startsWith("/api/absence-approvers/") && method === "PUT" && !superAdmin) {
          if (!validId(path.split("/").pop())) return res.status(400).json({ message: "Identificador inválido" });
          const agentId = Number(path.split("/").pop());
          const approverId = req.body?.approverId == null ? null : Number(req.body.approverId);
          if (approverId != null && (!Number.isSafeInteger(approverId) || approverId <= 0)) return res.status(400).json({ message: "Identificador inválido" });
          if (!user.isAdmin || !user.agencyId || (await roleFor(agentId)).agencyId !== user.agencyId ||
              (approverId != null && (await roleFor(approverId)).agencyId !== user.agencyId)) return deny();
        }
        if (routePath === "/api/work-sessions/history" && !superAdmin) {
          if (!validId(req.query.agentId)) return res.status(400).json({ message: "Identificador inválido" });
          const role = await roleFor(Number(req.query.agentId));
          if (!user.isAdmin || !user.agencyId || role.agencyId !== user.agencyId) return deny();
        }
        return next();
      } catch (error) {
        console.error("Module permission check failed:", error);
        return res.status(503).json({ message: "No se pudo comprobar el acceso" });
      }
    });
  });
}
