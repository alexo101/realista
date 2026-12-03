import express, { type Request, Response, NextFunction } from "express";
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { setupVite, serveStatic, log } from "./vite";
import { initEmailService } from "./emailService";
import { applyPendingMigrations } from "./bootstrap/applyMigrations";
import { ensureSuperAdminUser } from "./bootstrap/superAdmin";
import { migrateLegacyPlaintextPasswords } from "./bootstrap/passwordMigration";
import { getRobotsTxt, getSitemapXml } from "./crawlability";
import { isHotPathDebugEnabled } from "./debugLog";

const app = express();

// Retire legacy payment URLs explicitly so old webhooks or clients never receive
// the SPA HTML document or accidentally recreate subscription state.
app.all(/^\/api\/stripe(?:\/.*)?$/, (_req, res) => {
  res.status(410).json({ code: "PAYMENTS_REMOVED", message: "Los pagos y las suscripciones ya no están disponibles." });
});
app.all(
  /^\/api\/(?:agencies\/\d+\/upgrade-plan|super-admin\/agencies\/\d+\/subscription|networks\/\d+\/agencies\/\d+\/plan)$/,
  (_req, res) => {
    res.status(410).json({ code: "PAYMENTS_REMOVED", message: "Los cambios de planes ya no están disponibles." });
  },
);

// Now apply JSON middleware for all other routes
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: false, limit: '50mb' }));

const allowedOrigins = new Set<string>();
if (process.env.PUBLIC_BASE_URL) {
  allowedOrigins.add(process.env.PUBLIC_BASE_URL.replace(/\/$/, ""));
}
if (process.env.ALLOWED_ORIGINS) {
  for (const origin of process.env.ALLOWED_ORIGINS.split(",")) {
    const trimmed = origin.trim().replace(/\/$/, "");
    if (trimmed) {
      allowedOrigins.add(trimmed);
    }
  }
}
if (process.env.REPLIT_DEV_DOMAIN) {
  allowedOrigins.add(`https://${process.env.REPLIT_DEV_DOMAIN}`);
}
if (process.env.REPLIT_DOMAINS) {
  const [firstDomain] = process.env.REPLIT_DOMAINS.split(",");
  if (firstDomain) {
    allowedOrigins.add(`https://${firstDomain}`);
  }
}

app.use((req, res, next) => {
  const origin = req.headers.origin?.replace(/\/$/, "");
  const isApiRequest = req.path.startsWith("/api");
  const hasOrigin = Boolean(origin);

  if (isApiRequest && hasOrigin && allowedOrigins.size > 0 && !allowedOrigins.has(origin!)) {
    return res.status(403).json({ message: "Origin no permitido" });
  }

  if (hasOrigin && allowedOrigins.has(origin!)) {
    res.setHeader("Access-Control-Allow-Origin", origin!);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-CSRF-Token, X-Requested-With",
    );
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  }

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  next();
});

// Session configuration with PostgreSQL store
const PgSession = connectPgSimple(session);

// Detect production environment
const isProduction = process.env.NODE_ENV === 'production' || 
                     (process.env.REPL_SLUG !== undefined && !process.env.REPLIT_DEV_DOMAIN);

// Trust the reverse proxy in production (required for secure cookies behind HTTPS termination)
if (isProduction) {
  app.set('trust proxy', 1);
}

// Session secret: required in production, has development-only fallback
const sessionSecret = process.env.SESSION_SECRET || (isProduction ? '' : 'realista-dev-session-secret');
if (!sessionSecret) {
  throw new Error('FATAL: SESSION_SECRET environment variable is required in production. Please set it in your production secrets.');
}

app.use(session({
  store: new PgSession({
    pool: pool as any,
    tableName: 'session',
    createTableIfMissing: true,
  }),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  proxy: isProduction, // Trust the reverse proxy in production
  cookie: {
    secure: isProduction, // Require HTTPS in production
    httpOnly: true,
    sameSite: isProduction ? 'strict' : 'lax', // Strict in production for CSRF protection
    maxAge: 24 * 60 * 60 * 1000 // 24 hours
  }
}));

// Prevent browsers from caching API responses (avoids stale 304 replies).
// Disabling ETags stops Express from ever sending a 304 for API routes;
// Cache-Control: no-store ensures the client never stores the response.
app.set("etag", false);
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let responseMeta: string | undefined;

  if (isHotPathDebugEnabled) {
    const originalResJson = res.json;
    res.json = function (bodyJson, ...args) {
      // Lightweight metadata only — never JSON.stringify full payloads
      if (bodyJson == null) {
        responseMeta = "empty";
      } else if (Array.isArray(bodyJson)) {
        responseMeta = `${bodyJson.length} items`;
      } else if (typeof bodyJson === "object") {
        responseMeta = `${Object.keys(bodyJson).length} keys`;
      } else if (typeof bodyJson === "string") {
        responseMeta = `${Buffer.byteLength(bodyJson)}b`;
      }
      return originalResJson.apply(res, [bodyJson, ...args]);
    };
  }

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (responseMeta) {
        logLine += ` :: ${responseMeta}`;
      }

      if (logLine.length > 80) {
        logLine = logLine.slice(0, 79) + "…";
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  try {
    // Schema must match the application before any request or bootstrap query.
    await applyPendingMigrations();

    // Inicializar el servicio de email
    await initEmailService();

    // One-time safety migration for legacy plaintext passwords
    await migrateLegacyPlaintextPasswords();

    // Ensure privileged account exists before serving traffic
    await ensureSuperAdminUser();

    const server = await registerRoutes(app);

    app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
      const status = err.status || err.statusCode || 500;
      const message = err.message || "Internal Server Error";

      console.error('Server error:', err);
      res.status(status).json({ message });
    });

    // These files must be served before the SPA fallback so crawlers receive
    // valid directives/XML instead of the application's HTML.
    app.get("/robots.txt", (req, res) => {
      res.type("text/plain").send(getRobotsTxt(req));
    });
    app.get("/sitemap.xml", (req, res) => {
      res.type("application/xml").send(getSitemapXml(req));
    });

    // importantly only setup vite in development and after
    // setting up all the other routes so the catch-all route
    // doesn't interfere with the other routes
    if (app.get("env") === "development") {
      await setupVite(app, server);
    } else {
      serveStatic(app);
    }

    const port = parseInt(process.env.PORT || "5000");
    server.listen(port, "0.0.0.0", () => {
      log(`serving on port ${port}`);
    });

    // Handle graceful shutdown  
    process.on('SIGINT', () => {
      console.log('Server shutting down gracefully');
      process.exit(0);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
})();