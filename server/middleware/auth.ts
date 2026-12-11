import { Request, Response, NextFunction } from "express";
import { DEFAULT_SECTION_VISIBILITY, type SectionKey } from "@shared/section-visibility";

export interface SessionUser {
  id: number;
  email: string;
  name: string | null;
  surname: string | null;
  isAdmin: boolean;
  isClient: boolean;
  phone: string | null;
  agencyId: number | null;
  agencyName: string | null;
  agentType: string | null;
  networkId: number | null;
  agentUuid?: string;
  clientUuid?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export type UserRole = 'agent' | 'admin' | 'client' | 'super_admin';

export interface AuthorizeOptions {
  allowSelf?: (user: SessionUser, req: Request) => boolean | Promise<boolean>;
  allowAdmin?: boolean;
  allowRoles?: UserRole[];
  custom?: (user: SessionUser, req: Request) => boolean | Promise<boolean>;
  /** Resolves the agency id of the request; grants access to its verified claim owner. */
  allowAgencyClaimOwner?: (req: Request) => number | null | undefined | Promise<number | null | undefined>;
}

export const requireAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const sessionUser = (req as any).session?.user as SessionUser | undefined;

  if (!sessionUser) {
    res.status(401).json({ message: "Autenticación requerida" });
    return;
  }

  try {
    if (!sessionUser.isClient) {
      const { storage } = await import("../storage");
      const agent = await storage.getAgentById(sessionUser.id);
      if (!agent || agent.isActive === false || agent.deletedAt) {
        res.status(401).json({ message: "Autenticación requerida" });
        return;
      }
      const role = await storage.getAgentRole(agent.id);
      const agency = role.agencyId ? await storage.getAgencyById(role.agencyId) : undefined;
      const network = agent.agentType === "network_admin" && agent.networkId
        ? await storage.getNetworkById(agent.networkId) : undefined;
      const networkId = network && !network.deletedAt ? network.id : null;
      const { hasUnapprovedAgencyClaim } = await import("../services/profileClaimApproval");
      const pendingAgency = agency && await hasUnapprovedAgencyClaim(agent.id, agency.id);
      const activeAgency = agency && !agency.deletedAt && !pendingAgency ? agency : undefined;
      req.user = {
        ...sessionUser,
        agentType: agent.agentType,
        networkId,
        agencyId: activeAgency?.id ?? null,
        agencyName: activeAgency?.agencyName ?? null,
        isAdmin: (!!activeAgency && role.role === "admin") || (agent.agentType === "network_admin" && !!networkId) || agent.agentType === "super_admin",
      };
      (req as any).session.user = req.user;
    } else {
      req.user = sessionUser;
    }
    next();
  } catch (error) {
    console.error("Error checking current account access:", error);
    res.status(503).json({ message: "No se pudo comprobar el acceso" });
  }
};

export const requireRole = (...roles: UserRole[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ message: "Autenticación requerida" });
      return;
    }

    const userRoles: UserRole[] = [];
    
    if (req.user.isClient) {
      userRoles.push('client');
    } else {
      userRoles.push('agent');
    }
    
    if (req.user.isAdmin) {
      userRoles.push('admin');
    }

    if (req.user.agentType === 'super_admin') {
      userRoles.push('super_admin');
    }

    const hasRequiredRole = roles.some(role => userRoles.includes(role));

    if (!hasRequiredRole) {
      res.status(403).json({ 
        message: "No tienes permisos para acceder a este recurso" 
      });
      return;
    }

    next();
  };
};

export const authorize = (options: AuthorizeOptions) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ message: "Autenticación requerida" });
      return;
    }

    let isAuthorized = false;

    if (options.allowAdmin && (req.user.isAdmin || req.user.agentType === 'super_admin')) {
      isAuthorized = true;
    }

    if (!isAuthorized && options.allowRoles) {
      const userRoles: UserRole[] = [];
      
      if (req.user.isClient) {
        userRoles.push('client');
      } else {
        userRoles.push('agent');
      }
      
      if (req.user.isAdmin) {
        userRoles.push('admin');
      }

      if (req.user.agentType === 'super_admin') {
        userRoles.push('super_admin');
      }

      isAuthorized = options.allowRoles.some(role => userRoles.includes(role));
    }

    if (!isAuthorized && options.allowSelf) {
      try {
        const result = options.allowSelf(req.user, req);
        isAuthorized = await Promise.resolve(result);
      } catch (error) {
        console.error('Error in allowSelf check:', error);
        isAuthorized = false;
      }
    }

    if (!isAuthorized && options.allowAgencyClaimOwner && !req.user.isClient) {
      try {
        const agencyId = await Promise.resolve(options.allowAgencyClaimOwner(req));
        isAuthorized = agencyId ? await isAgencyClaimOwner(req.user, agencyId) : false;
      } catch (error) {
        console.error('Error in agency claim owner check:', error);
        isAuthorized = false;
      }
    }

    if (!isAuthorized && options.custom) {
      try {
        const result = options.custom(req.user, req);
        isAuthorized = await Promise.resolve(result);
      } catch (error) {
        console.error('Error in custom authorization check:', error);
        isAuthorized = false;
      }
    }

    if (!isAuthorized) {
      res.status(403).json({ 
        message: "No tienes permisos para acceder a este recurso" 
      });
      return;
    }

    next();
  };
};

export const isAgencyAdmin = (user: SessionUser, agencyId: number): boolean => {
  return user.isAdmin && user.agencyId === agencyId;
};

/** True when the user holds the verified ownership claim for the agency. */
export const isAgencyClaimOwner = async (user: SessionUser, agencyId: number): Promise<boolean> => {
  if (user.isClient) return false;
  const { storage } = await import("../storage");
  if (!await storage.getAgencyById(agencyId)) return false;
  const { ownsAgencyClaim } = await import("../services/profileClaimStore");
  return ownsAgencyClaim("agent", user.id, agencyId);
};

export const isResourceOwner = (user: SessionUser, resourceUserId: number): boolean => {
  return user.id === resourceUserId;
};

/** Effective section visibility for an agent; non-agents get everything ON. */
export const getSectionVisibilityForUser = async (user: SessionUser) => {
  if (user.isClient || user.agentType === "super_admin") {
    return { visibility: DEFAULT_SECTION_VISIBILITY, agencyId: null, agencyRole: null };
  }
  const { storage } = await import("../storage");
  const result = await storage.getEffectiveSectionVisibility(user.id);
  if (result.agencyId) {
    const { hasUnapprovedAgencyClaim } = await import("../services/profileClaimApproval");
    if (await hasUnapprovedAgencyClaim(user.id, result.agencyId)) {
      return { ...result, agencyId: null, agencyRole: null, visibility: { ...result.visibility, clientSharing: false } };
    }
  }
  return result;
};

/** Blocks agents whose Super Admin settings hide the given section. */
export const requireSection = (key: SectionKey) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ message: "Autenticación requerida" });
      return;
    }
    try {
      const { visibility } = await getSectionVisibilityForUser(req.user);
      if (!visibility[key]) {
        res.status(403).json({ message: "Esta sección no está disponible para tu cuenta", section: key });
        return;
      }
      next();
    } catch (error) {
      console.error("Error checking section visibility:", error);
      res.status(500).json({ message: "Error al comprobar permisos" });
    }
  };
};

export const requireSuperAdmin = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (!req.user) {
    res.status(401).json({ message: "Autenticación requerida" });
    return;
  }

  if (req.user.agentType !== "super_admin") {
    res.status(403).json({ message: "Acceso restringido a SuperAdmin" });
    return;
  }

  next();
};
