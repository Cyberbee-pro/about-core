process.env.MONGOMS_DISTRO = process.env.MONGOMS_DISTRO || "ubuntu-22.04";
process.env.ADMIN_SECRET = "test-secret-token";
process.env.NODE_ENV = "test";

const mockUploadCalls: Array<Record<string, unknown>> = [];
const mockDestroy = jest.fn().mockResolvedValue({ result: "ok" });

jest.mock("@/config/cloudinary", () => {
  const search = {
    expression: jest.fn().mockReturnThis(),
    max_results: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ resources: [], total_count: 0 }),
  };
  const uploader = {
    destroy: mockDestroy,
    upload_stream: (options: Record<string, unknown>, callback: (err: unknown, res?: unknown) => void): Writable => {
      mockUploadCalls.push(options);
      const writable = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      });
      process.nextTick(() => {
        callback(null, {
          secure_url: `https://res.cloudinary.com/demo/image/upload/${options.folder}/${options.public_id || "resume_date_1"}.pdf`,
          public_id: options.public_id ? `${options.folder}/${options.public_id}` : "portfolio/site_config/resume/resume_date_1",
        });
      });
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

import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { Writable } from "stream";
import { app } from "@/server";
import { SocialLink } from "@/models/SocialLink";
import { ResumeAsset } from "@/models/ResumeAsset";
import { ContactMessage } from "@/models/ContactMessage";
import { SiteConfig } from "@/models/SiteConfig";
import { isValidEmail, isValidSocialUrl } from "@/utils/stringUtils";

const AUTH_HEADER = { Authorization: "Bearer test-secret-token" };
const MINIMAL_PDF_BUFFER = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF", "utf8");

describe("Connect, Socials, Resume & Contact Messages Integration Tests", () => {
  let mongoServer: MongoMemoryServer;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    mockUploadCalls.length = 0;
    mockDestroy.mockClear();
    await Promise.all([
      SocialLink.deleteMany({}),
      ResumeAsset.deleteMany({}),
      ContactMessage.deleteMany({}),
      SiteConfig.deleteMany({}),
    ]);
  });

  describe("Validation Helpers", () => {
    it("isValidEmail validates normal emails and rejects malformed or oversized inputs", () => {
      expect(isValidEmail("user@example.com")).toBe(true);
      expect(isValidEmail("  user.name+tag@sub.example.co  ")).toBe(true);
      expect(isValidEmail("not-an-email")).toBe(false);
      expect(isValidEmail("a@b")).toBe(false);
      expect(isValidEmail("a@b.")).toBe(false);
      expect(isValidEmail("a@b..com")).toBe(false);
      expect(isValidEmail("a b@example.com")).toBe(false);
      expect(isValidEmail("a@@example.com")).toBe(false);
      expect(isValidEmail(`${"a".repeat(170)}@example.com`)).toBe(false);
      expect(isValidEmail(123)).toBe(false);
    });

    it("isValidSocialUrl allows http, https, and mailto URLs and rejects unsafe schemes", () => {
      expect(isValidSocialUrl("https://github.com/example")).toBe(true);
      expect(isValidSocialUrl("http://example.com")).toBe(true);
      expect(isValidSocialUrl("mailto:hello@example.com")).toBe(true);
      expect(isValidSocialUrl("mailto:hello@example.com?subject=Hello")).toBe(true);
      expect(isValidSocialUrl("mailto:bad-email")).toBe(false);
      expect(isValidSocialUrl("javascript:alert(1)")).toBe(false);
      expect(isValidSocialUrl("data:text/html,<h1>x</h1>")).toBe(false);
      expect(isValidSocialUrl("ftp://example.com/file")).toBe(false);
      expect(isValidSocialUrl("/relative/path")).toBe(false);
      expect(isValidSocialUrl(null)).toBe(false);
    });
  });

  describe("Admin Auth Protection", () => {
    it("rejects unauthenticated requests to all new admin endpoints with 401", async () => {
      const dummyId = new Types.ObjectId().toString();
      const responses = await Promise.all([
        request(app).get("/api/v1/admin/socials"),
        request(app).post("/api/v1/admin/socials").send({ label: "GitHub", url: "https://github.com", platform: "github" }),
        request(app).patch(`/api/v1/admin/socials/${dummyId}`).send({ visible: false }),
        request(app).delete(`/api/v1/admin/socials/${dummyId}`),
        request(app).post("/api/v1/admin/resume"),
        request(app).delete("/api/v1/admin/resume"),
        request(app).get("/api/v1/admin/messages"),
        request(app).patch(`/api/v1/admin/messages/${dummyId}`).send({ read: true }),
        request(app).delete(`/api/v1/admin/messages/${dummyId}`),
      ]);

      for (const res of responses) {
        expect(res.status).toBe(401);
        expect(res.body.success).toBe(false);
      }
    });
  });

  describe("GET /api/v1/connect", () => {
    it("returns empty socials and null resume when DB is empty", async () => {
      const res = await request(app).get("/api/v1/connect");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.socials).toEqual([]);
      expect(res.body.resume).toEqual({
        url: null,
        fileName: "resume.pdf",
        updatedAt: null,
      });
      expect(res.body.data).toEqual({
        socials: [],
        resume: res.body.resume,
      });
    });

    it("returns only visible socials sorted by order ascending and falls back to SiteConfig resumeUrl", async () => {
      await SiteConfig.create({
        name: "Dev",
        jobTitles: ["Engineer"],
        resumeUrl: "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/legacy.pdf",
        statusMessage: "Online",
        bioSummary: "Bio",
      });
      await SocialLink.insertMany([
        { label: "LinkedIn", url: "https://linkedin.com/in/dev", platform: "linkedin", order: 2, visible: true },
        { label: "Hidden", url: "https://hidden.example.com", platform: "other", order: 0, visible: false },
        { label: "GitHub", url: "https://github.com/dev", platform: "github", order: 1, visible: true },
        { label: "Email", url: "mailto:dev@example.com", platform: "email", order: 3, visible: true },
      ]);

      const res = await request(app).get("/api/v1/connect");
      expect(res.status).toBe(200);
      expect(res.body.socials.map((s: { label: string }) => s.label)).toEqual([
        "GitHub",
        "LinkedIn",
        "Email",
      ]);
      expect(res.body.socials[0].id).toBeDefined();
      expect(res.body.resume.url).toBe(
        "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/legacy.pdf"
      );
      expect(res.body.resume.fileName).toBe("resume.pdf");
      expect(typeof res.body.resume.updatedAt).toBe("string");
    });
  });

  describe("POST /api/v1/contact", () => {
    it("stores valid contact message and returns 201 with ok: true and id", async () => {
      const res = await request(app).post("/api/v1/contact").send({
        name: "  Alice Smith  ",
        email: "  Alice@Example.COM  ",
        message: "  Hello from the portfolio footer!  ",
        honeypot: "",
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.ok).toBe(true);
      expect(typeof res.body.id).toBe("string");

      const saved = await ContactMessage.findById(res.body.id);
      expect(saved).not.toBeNull();
      expect(saved?.name).toBe("Alice Smith");
      expect(saved?.email).toBe("alice@example.com");
      expect(saved?.message).toBe("Hello from the portfolio footer!");
      expect(saved?.read).toBe(false);
    });

    it("rejects invalid payloads with 400 and does not persist", async () => {
      const invalidPayloads = [
        { name: "", email: "a@example.com", message: "Hi" },
        { name: 123, email: "a@example.com", message: "Hi" },
        { name: "a".repeat(121), email: "a@example.com", message: "Hi" },
        { name: "Alice", email: "invalid-email", message: "Hi" },
        { name: "Alice", email: `${"a".repeat(175)}@example.com`, message: "Hi" },
        { name: "Alice", email: "a@example.com", message: "   " },
        { name: "Alice", email: "a@example.com", message: "x".repeat(4001) },
        { name: "Alice", email: "a@example.com", message: "Hi", honeypot: 123 },
      ];

      for (const payload of invalidPayloads) {
        const res = await request(app).post("/api/v1/contact").send(payload);
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      }

      expect(await ContactMessage.countDocuments({})).toBe(0);
    });

    it("silently drops non-empty honeypot submissions without storing in DB", async () => {
      const res = await request(app).post("/api/v1/contact").send({
        name: "Bot",
        email: "bot@spam.example",
        message: "Buy things",
        website: "https://spam.example",
      });

      expect(res.status).toBe(201);
      expect(res.body.ok).toBe(true);
      expect(res.body.id).toBeNull();
      expect(await ContactMessage.countDocuments({})).toBe(0);
    });

    it("rate-limits repeated submissions per IP when enabled in test mode", async () => {
      const prev = process.env.ENABLE_RATE_LIMIT_IN_TEST;
      process.env.ENABLE_RATE_LIMIT_IN_TEST = "true";
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 6; i++) {
          const res = await request(app).post("/api/v1/contact").send({
            name: `Sender ${i}`,
            email: `sender${i}@example.com`,
            message: "Testing rate limit",
          });
          statuses.push(res.status);
        }
        expect(statuses.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
        expect(statuses[5]).toBe(429);
      } finally {
        if (prev === undefined) {
          delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
        } else {
          process.env.ENABLE_RATE_LIMIT_IN_TEST = prev;
        }
      }
    });
  });

  describe("Admin Socials CRUD & Reordering", () => {
    it("supports full create, list, patch/reorder, and delete lifecycle", async () => {
      const create1 = await request(app)
        .post("/api/v1/admin/socials")
        .set(AUTH_HEADER)
        .send({
          label: "GitHub",
          url: "https://github.com/dev",
          platform: "github",
          order: 2,
          visible: true,
        });
      expect(create1.status).toBe(201);
      expect(create1.body.data.id).toBeDefined();
      expect(create1.body.data.icon).toBe("github");

      const create2 = await request(app)
        .post("/api/v1/admin/socials")
        .set(AUTH_HEADER)
        .send({
          label: "Email",
          url: "mailto:dev@example.com?subject=Hi",
          icon: "mail",
          order: 1,
          visible: false,
        });
      expect(create2.status).toBe(201);
      expect(create2.body.data.platform).toBe("mail");
      expect(create2.body.data.visible).toBe(false);

      const listAll = await request(app)
        .get("/api/v1/admin/socials")
        .set(AUTH_HEADER);
      expect(listAll.status).toBe(200);
      expect(listAll.body.count).toBe(2);
      expect(listAll.body.data.map((s: { label: string }) => s.label)).toEqual([
        "Email",
        "GitHub",
      ]);

      // Reorder and unhide Email
      const patched = await request(app)
        .patch(`/api/v1/admin/socials/${create2.body.data.id}`)
        .set(AUTH_HEADER)
        .send({ order: 5, visible: true, label: "Direct Email" });
      expect(patched.status).toBe(200);
      expect(patched.body.data.order).toBe(5);
      expect(patched.body.data.visible).toBe(true);
      expect(patched.body.data.label).toBe("Direct Email");

      const publicConnect = await request(app).get("/api/v1/connect");
      expect(publicConnect.body.socials.map((s: { label: string }) => s.label)).toEqual([
        "GitHub",
        "Direct Email",
      ]);

      const deleted = await request(app)
        .delete(`/api/v1/admin/socials/${create1.body.data.id}`)
        .set(AUTH_HEADER);
      expect(deleted.status).toBe(200);
      expect(await SocialLink.countDocuments({})).toBe(1);
    });

    it("validates social link payloads and handles invalid/missing IDs", async () => {
      const badUrl = await request(app)
        .post("/api/v1/admin/socials")
        .set(AUTH_HEADER)
        .send({ label: "Bad", url: "javascript:alert(1)", platform: "x" });
      expect(badUrl.status).toBe(400);

      const badOrder = await request(app)
        .post("/api/v1/admin/socials")
        .set(AUTH_HEADER)
        .send({ label: "GitHub", url: "https://github.com", platform: "github", order: 1.5 });
      expect(badOrder.status).toBe(400);

      const badIdPatch = await request(app)
        .patch("/api/v1/admin/socials/not-an-id")
        .set(AUTH_HEADER)
        .send({ order: 1 });
      expect(badIdPatch.status).toBe(400);

      const missingId = new Types.ObjectId().toString();
      const notFoundDelete = await request(app)
        .delete(`/api/v1/admin/socials/${missingId}`)
        .set(AUTH_HEADER);
      expect(notFoundDelete.status).toBe(404);
    });
  });

  describe("Admin Resume Upload & Delete", () => {
    it("uploads a valid PDF up to 15 MB, syncs SiteConfig, exposes via /connect, and deletes cleanly", async () => {
      await SiteConfig.create({
        name: "Dev",
        jobTitles: ["Engineer"],
        resumeUrl: "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/old.pdf",
        statusMessage: "Online",
        bioSummary: "Bio",
      });

      const twelveMbPdf = Buffer.concat([
        MINIMAL_PDF_BUFFER,
        Buffer.alloc(12 * 1024 * 1024 - MINIMAL_PDF_BUFFER.length, 0x20),
      ]);

      const uploadRes = await request(app)
        .post("/api/v1/admin/resume")
        .set(AUTH_HEADER)
        .attach("resume", twelveMbPdf, {
          filename: "my-cv.pdf",
          contentType: "application/pdf",
        });

      expect(uploadRes.status).toBe(200);
      expect(uploadRes.body.success).toBe(true);
      expect(uploadRes.body.url).toMatch(/\.pdf$/);
      expect(uploadRes.body.fileName).toBe("my-cv.pdf");
      expect(typeof uploadRes.body.updatedAt).toBe("string");
      expect(mockUploadCalls).toHaveLength(1);
      expect(mockUploadCalls[0].folder).toBe("portfolio/site_config/resume");

      const connectAfterUpload = await request(app).get("/api/v1/connect");
      expect(connectAfterUpload.body.resume.url).toBe(uploadRes.body.url);
      expect(connectAfterUpload.body.resume.fileName).toBe("my-cv.pdf");

      const syncedConfig = await SiteConfig.findOne();
      expect(syncedConfig?.resumeUrl).toBe(uploadRes.body.url);

      const savedAssetBeforeDelete = await ResumeAsset.findOne({ singletonKey: "default" });
      expect(savedAssetBeforeDelete?.resumePublicId).toMatch(
        /^portfolio\/site_config\/resume\/resume_date_\d+$/
      );

      const deleteRes = await request(app)
        .delete("/api/v1/admin/resume")
        .set(AUTH_HEADER);
      expect(deleteRes.status).toBe(200);
      expect(mockDestroy).toHaveBeenCalledWith(
        savedAssetBeforeDelete?.resumePublicId
      );

      // Must return null (not fall back to stale SiteConfig.resumeUrl)
      const connectAfterDelete = await request(app).get("/api/v1/connect");
      expect(connectAfterDelete.body.resume.url).toBeNull();
      expect(connectAfterDelete.body.resume.updatedAt).toBeNull();
    });

    it("rejects PDFs over 15 MB with 413, non-PDFs with 400, spoofed PDFs with 400, and empty requests with 400", async () => {
      const sixteenMbPdf = Buffer.concat([
        MINIMAL_PDF_BUFFER,
        Buffer.alloc(16 * 1024 * 1024, 0x20),
      ]);

      const tooLarge = await request(app)
        .post("/api/v1/admin/resume")
        .set(AUTH_HEADER)
        .attach("resume", sixteenMbPdf, {
          filename: "huge.pdf",
          contentType: "application/pdf",
        });
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.body.message).toContain("15 MB");
      expect(mockUploadCalls).toHaveLength(0);

      const wrongType = await request(app)
        .post("/api/v1/admin/resume")
        .set(AUTH_HEADER)
        .attach("resume", Buffer.from("not a pdf"), {
          filename: "image.png",
          contentType: "image/png",
        });
      expect(wrongType.status).toBe(400);
      expect(mockUploadCalls).toHaveLength(0);

      const spoofedPdf = await request(app)
        .post("/api/v1/admin/resume")
        .set(AUTH_HEADER)
        .attach("file", Buffer.from("definitely not a real pdf"), {
          filename: "fake.pdf",
          contentType: "application/pdf",
        });
      expect(spoofedPdf.status).toBe(400);
      expect(mockUploadCalls).toHaveLength(0);

      const noFile = await request(app)
        .post("/api/v1/admin/resume")
        .set(AUTH_HEADER);
      expect(noFile.status).toBe(400);
    });
  });

  describe("Admin Messages Inbox", () => {
    it("lists messages newest-first with unreadCount, toggles/sets read, and deletes", async () => {
      const older = await ContactMessage.create({
        name: "First",
        email: "first@example.com",
        message: "Older message",
        read: false,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      });
      const newer = await ContactMessage.create({
        name: "Second",
        email: "second@example.com",
        message: "Newer message",
        read: false,
        createdAt: new Date("2026-01-02T00:00:00.000Z"),
      });

      const listRes = await request(app)
        .get("/api/v1/admin/messages")
        .set(AUTH_HEADER);
      expect(listRes.status).toBe(200);
      expect(listRes.body.count).toBe(2);
      expect(listRes.body.unreadCount).toBe(2);
      expect(listRes.body.data.map((m: { name: string }) => m.name)).toEqual([
        "Second",
        "First",
      ]);

      // Toggle read by omitting body.read
      const toggled = await request(app)
        .patch(`/api/v1/admin/messages/${newer._id}`)
        .set(AUTH_HEADER)
        .send({});
      expect(toggled.status).toBe(200);
      expect(toggled.body.data.read).toBe(true);

      const listAfterToggle = await request(app)
        .get("/api/v1/admin/messages")
        .set(AUTH_HEADER);
      expect(listAfterToggle.body.unreadCount).toBe(1);

      // Explicit read: false
      const setUnread = await request(app)
        .patch(`/api/v1/admin/messages/${newer._id}`)
        .set(AUTH_HEADER)
        .send({ read: false });
      expect(setUnread.status).toBe(200);
      expect(setUnread.body.data.read).toBe(false);

      // Invalid read value
      const badRead = await request(app)
        .patch(`/api/v1/admin/messages/${newer._id}`)
        .set(AUTH_HEADER)
        .send({ read: "maybe" });
      expect(badRead.status).toBe(400);

      // Delete
      const delRes = await request(app)
        .delete(`/api/v1/admin/messages/${older._id}`)
        .set(AUTH_HEADER);
      expect(delRes.status).toBe(200);
      expect(await ContactMessage.countDocuments({})).toBe(1);

      // Invalid / missing IDs
      expect(
        (await request(app).patch("/api/v1/admin/messages/bad-id").set(AUTH_HEADER).send({ read: true })).status
      ).toBe(400);
      expect(
        (await request(app).delete(`/api/v1/admin/messages/${older._id}`).set(AUTH_HEADER)).status
      ).toBe(404);
    });
  });

  describe("CORS Preflight for PATCH", () => {
    it("allows PATCH method on admin preflight OPTIONS requests", async () => {
      const prevOrigin = process.env.CLIENT_ORIGIN;
      process.env.CLIENT_ORIGIN = "https://admin.example.com";
      try {
        const res = await request(app)
          .options("/api/v1/admin/socials/507f1f77bcf86cd799439011")
          .set("Origin", "https://admin.example.com")
          .set("Access-Control-Request-Method", "PATCH")
          .set("Access-Control-Request-Headers", "Content-Type, Authorization");

        expect(res.status).toBe(204);
        expect(res.headers["access-control-allow-methods"]).toContain("PATCH");
      } finally {
        if (prevOrigin === undefined) {
          delete process.env.CLIENT_ORIGIN;
        } else {
          process.env.CLIENT_ORIGIN = prevOrigin;
        }
      }
    });
  });
});
