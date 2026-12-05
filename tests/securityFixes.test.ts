import { EventEmitter } from "events";
import { Request, Response } from "express";
import request from "supertest";
import { Writable } from "stream";

process.env.ADMIN_SECRET = "test-secret-token";
process.env.NODE_ENV = "test";

jest.mock("@/config/cloudinary", () => {
  const search = {
    expression: jest.fn().mockReturnThis(),
    max_results: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ resources: [], total_count: 0 }),
  };
  const uploader = {
    destroy: jest.fn().mockResolvedValue({ result: "ok" }),
    upload_stream: (options: Record<string, unknown>, callback: (err: unknown, res?: unknown) => void): Writable => {
      const writable = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      });
      process.nextTick(() =>
        callback(null, {
          secure_url: `https://res.cloudinary.com/demo/${String(options.resource_type || "image")}/${String(options.folder)}/test_file`,
          public_id: `${String(options.folder)}/test_file`,
        })
      );
      return writable;
    },
  };
  return {
    __esModule: true,
    default: { uploader, search, config: jest.fn() },
    uploader,
    search,
  };
});

jest.mock("@/models/LogEntry");
jest.mock("@/models/Project");
jest.mock("@/models/Achievement");
jest.mock("@/models/Certificate");
jest.mock("@/models/Skill");
jest.mock("@/models/Experience");
jest.mock("@/config/db", () => ({
  connectDB: jest.fn().mockResolvedValue({}),
  disconnectDB: jest.fn().mockResolvedValue(undefined),
}));

import { app } from "@/server";
import { authMiddleware } from "@/middlewares/authMiddleware";
import { errorMiddleware } from "@/middlewares/errorMiddleware";
import { dbLoggerMiddleware } from "@/middlewares/dbLoggerMiddleware";
import { LogEntry } from "@/models/LogEntry";

describe("Security Hardening Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ADMIN_SECRET = "test-secret-token";
    process.env.NODE_ENV = "test";
    delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
  });

  describe("1. Constant-time authMiddleware", () => {
    function runAuth(headers: Record<string, string>): {
      statusCode?: number;
      body?: unknown;
      nextCalled: boolean;
      adminAuthenticated?: boolean;
    } {
      const req = { headers } as unknown as Request;
      const result: {
        statusCode?: number;
        body?: unknown;
        nextCalled: boolean;
        adminAuthenticated?: boolean;
      } = { nextCalled: false };

      const res = {
        status(code: number) {
          result.statusCode = code;
          return this;
        },
        json(payload: unknown) {
          result.body = payload;
          return this;
        },
      } as unknown as Response;

      authMiddleware(req, res, () => {
        result.nextCalled = true;
        result.adminAuthenticated = req.adminAuthenticated;
      });
      return result;
    }

    it("authorizes matching Bearer and x-admin-token secrets", () => {
      const bearerRes = runAuth({ authorization: "Bearer test-secret-token" });
      expect(bearerRes.nextCalled).toBe(true);
      expect(bearerRes.adminAuthenticated).toBe(true);

      const headerRes = runAuth({ "x-admin-token": "test-secret-token" });
      expect(headerRes.nextCalled).toBe(true);
      expect(headerRes.adminAuthenticated).toBe(true);
    });

    it("rejects mismatched secrets of same length and different lengths with 401", () => {
      const sameLen = runAuth({ authorization: "Bearer test-secret-tokex" });
      expect(sameLen.nextCalled).toBe(false);
      expect(sameLen.statusCode).toBe(401);

      const shortToken = runAuth({ authorization: "Bearer short" });
      expect(shortToken.nextCalled).toBe(false);
      expect(shortToken.statusCode).toBe(401);

      const longToken = runAuth({ "x-admin-token": "test-secret-token-extra-suffix" });
      expect(longToken.nextCalled).toBe(false);
      expect(longToken.statusCode).toBe(401);

      const missing = runAuth({});
      expect(missing.nextCalled).toBe(false);
      expect(missing.statusCode).toBe(401);
    });
  });

  describe("2. Upload MIME filtering (SVG & application/octet-stream)", () => {
    it("rejects image/svg+xml uploads on project image, galleryImages, and person profilePicUrl", async () => {
      const svgPayload = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");

      const projectRes = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", "Bearer test-secret-token")
        .field("title", "SVG Test")
        .field("category", "web")
        .field("description", "Should reject SVG")
        .attach("image", svgPayload, {
          filename: "evil.svg",
          contentType: "image/svg+xml",
        });

      expect(projectRes.status).toBe(400);
      expect(projectRes.body.message).toMatch(/Unsupported file type/i);

      const personRes = await request(app)
        .post("/api/v1/people")
        .set("Authorization", "Bearer test-secret-token")
        .field("name", "SVG Person")
        .attach("profilePicUrl", svgPayload, {
          filename: "avatar.svg",
          contentType: "image/svg+xml",
        });

      expect(personRes.status).toBe(400);
      expect(personRes.body.message).toMatch(/Unsupported file type/i);
    });

    it("rejects application/octet-stream on non-threeDModel fields and non-glb/gltf threeDModel files", async () => {
      const binPayload = Buffer.from("<html><body>bad</body></html>");

      const skillRes = await request(app)
        .post("/api/v1/skills")
        .set("Authorization", "Bearer test-secret-token")
        .field("name", "Octet Skill")
        .attach("logoUrl", binPayload, {
          filename: "payload.bin",
          contentType: "application/octet-stream",
        });

      expect(skillRes.status).toBe(400);
      expect(skillRes.body.message).toMatch(/Unsupported file type/i);

      const badExtModelRes = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", "Bearer test-secret-token")
        .field("title", "Bad 3D Ext")
        .field("category", "web")
        .field("description", "Should reject html octet-stream on threeDModel")
        .field("image", "https://example.com/img.png")
        .attach("threeDModel", binPayload, {
          filename: "payload.html",
          contentType: "application/octet-stream",
        });

      expect(badExtModelRes.status).toBe(400);
      expect(badExtModelRes.body.message).toMatch(/Unsupported file type/i);
    });

    it("allows application/octet-stream on threeDModel when filename ends with .glb", async () => {
      const { Project } = require("@/models/Project");
      (Project.create as jest.Mock).mockResolvedValue({
        _id: "60c72b2f9b1d8b2bad000001",
        title: "Valid Octet GLB",
        slug: "valid-octet-glb",
        category: "3d",
        description: "Valid glb",
        image: "https://example.com/img.png",
        threeDModel: {
          fileUrl: "https://res.cloudinary.com/demo/raw/portfolio/projects/valid-octet-glb/models/test_file",
          initialRotation: [0, 0, 0],
          enableExplodedView: false,
        },
        versions: [],
        gallery: [],
      });

      const res = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", "Bearer test-secret-token")
        .field("title", "Valid Octet GLB")
        .field("category", "3d")
        .field("description", "Valid glb")
        .field("image", "https://example.com/img.png")
        .attach("threeDModel", Buffer.from("glTF"), {
          filename: "robot.glb",
          contentType: "application/octet-stream",
        });

      expect(res.status).toBe(201);
    });
  });

  describe("3. Non-string .trim() guards and ObjectId validation", () => {
    it("returns 400 instead of 500 on non-string title/name/organization in PUT routes", async () => {
      const achRes = await request(app)
        .put("/api/v1/achievements/60c72b2f9b1d8b2bad000001")
        .set("Authorization", "Bearer test-secret-token")
        .send({ title: 12345 });
      expect(achRes.status).toBe(400);

      const certRes = await request(app)
        .put("/api/v1/certificates/60c72b2f9b1d8b2bad000001")
        .set("Authorization", "Bearer test-secret-token")
        .send({ title: { $ne: "" } });
      expect(certRes.status).toBe(400);

      const certOrgRes = await request(app)
        .put("/api/v1/certificates/60c72b2f9b1d8b2bad000001")
        .set("Authorization", "Bearer test-secret-token")
        .send({ organization: 999 });
      expect(certOrgRes.status).toBe(400);

      const skillRes = await request(app)
        .put("/api/v1/skills/60c72b2f9b1d8b2bad000001")
        .set("Authorization", "Bearer test-secret-token")
        .send({ name: null });
      expect(skillRes.status).toBe(400);

      const expRes = await request(app)
        .put("/api/v1/experiences/60c72b2f9b1d8b2bad000001")
        .set("Authorization", "Bearer test-secret-token")
        .send({ organization: ["org"] });
      expect(expRes.status).toBe(400);
    });

    it("returns 400 on invalid ObjectId strings in project and experience skills", async () => {
      const projCreateRes = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", "Bearer test-secret-token")
        .send({
          title: "Bad Skill ID Project",
          category: "web",
          description: "Invalid skill ObjectId",
          image: "https://example.com/img.png",
          skills: ["not-a-valid-object-id"],
        });
      expect(projCreateRes.status).toBe(400);
      expect(projCreateRes.body.message).toMatch(/Invalid skill ID format/i);

      const projUpdateRes = await request(app)
        .put("/api/v1/projects/60c72b2f9b1d8b2bad000001")
        .set("Authorization", "Bearer test-secret-token")
        .send({ skills: "bad-id-1,bad-id-2" });
      expect(projUpdateRes.status).toBe(400);
      expect(projUpdateRes.body.message).toMatch(/Invalid skill ID format/i);

      const expCreateRes = await request(app)
        .post("/api/v1/experiences")
        .set("Authorization", "Bearer test-secret-token")
        .send({
          organization: "Acme Corp",
          iconUrl: "https://example.com/icon.png",
          skills: ["not-an-object-id"],
        });
      expect(expCreateRes.status).toBe(400);
      expect(expCreateRes.body.message).toMatch(/Invalid skill ID format/i);

      const expUpdateRes = await request(app)
        .put("/api/v1/experiences/60c72b2f9b1d8b2bad000001")
        .set("Authorization", "Bearer test-secret-token")
        .send({ skills: ["invalid"] });
      expect(expUpdateRes.status).toBe(400);
      expect(expUpdateRes.body.message).toMatch(/Invalid skill ID format/i);
    });
  });

  describe("4. Production 500 redaction, health endpoint, proxy IP & rate limiting", () => {
    it("redacts 500 error details in production while retaining res.locals metadata", async () => {
      process.env.NODE_ENV = "production";

      const req = { uploadedMediaAssets: [] } as unknown as Request;
      let statusCode: number | undefined;
      let jsonBody: unknown;
      const res = {
        locals: {},
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          jsonBody = payload;
          return this;
        },
      } as unknown as Response;

      await errorMiddleware(
        new Error("MongoServerError: secret-cluster-shard-00.mongodb.net failure"),
        req,
        res,
        jest.fn()
      );

      expect(statusCode).toBe(500);
      expect(jsonBody).toEqual({
        success: false,
        message: "Internal Server Error",
      });
      expect((res.locals as { logMetadata?: { error?: string } }).logMetadata?.error).toContain(
        "secret-cluster-shard-00"
      );
      expect((res.locals as { errorStack?: string }).errorStack).toBeDefined();
    });

    it("omits nodeVersion and env from GET /api/v1/health and disables x-powered-by", async () => {
      const res = await request(app).get("/api/v1/health");
      expect(res.status).toBe(200);
      expect(res.headers["x-powered-by"]).toBeUndefined();
      expect(res.body.status).toBe("healthy");
      expect(res.body.service).toBe("about-core");
      expect(res.body.version).toBe("1.0.0");
      expect(res.body).toHaveProperty("dbStatus");
      expect(res.body).toHaveProperty("memoryUsageMB");
      expect(res.body.nodeVersion).toBeUndefined();
      expect(res.body.env).toBeUndefined();
    });

    it("ignores spoofed X-Forwarded-For headers directly in dbLoggerMiddleware", async () => {
      (LogEntry.findOneAndUpdate as jest.Mock).mockResolvedValue({
        _id: "log-ip-1",
        visits: 1,
      });
      (LogEntry.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });

      const req = {
        method: "GET",
        originalUrl: "/api/v1/projects",
        url: "/api/v1/projects",
        headers: {
          "x-forwarded-for": "198.51.100.99",
          "user-agent": "test-ua",
        },
        socket: { remoteAddress: "10.0.0.5" },
        ip: "10.0.0.5",
        query: {},
      } as unknown as Request;

      const res = new EventEmitter() as unknown as Response & EventEmitter;
      res.statusCode = 200;
      res.locals = {};

      dbLoggerMiddleware(req, res, () => {
        res.emit("finish");
      });

      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(LogEntry.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          ip: "10.0.0.5",
        }),
        expect.any(Object),
        expect.any(Object)
      );
    });

    it("enforces 60 req/min strict rate limit on /api/v1/admin when enabled", async () => {
      process.env.ENABLE_RATE_LIMIT_IN_TEST = "true";
      (LogEntry.countDocuments as jest.Mock).mockResolvedValue(0);
      (LogEntry.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnValue({
          skip: jest.fn().mockReturnValue({
            limit: jest.fn().mockReturnValue({
              lean: jest.fn().mockResolvedValue([]),
            }),
          }),
        }),
      });

      for (let i = 0; i < 60; i++) {
        const res = await request(app)
          .get("/api/v1/admin/logs")
          .set("Authorization", "Bearer test-secret-token");
        expect(res.status).toBe(200);
      }

      const blockedRes = await request(app)
        .get("/api/v1/admin/logs")
        .set("Authorization", "Bearer test-secret-token");
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.success).toBe(false);
    });
  });
});
