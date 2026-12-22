process.env.MONGOMS_DISTRO = process.env.MONGOMS_DISTRO || "ubuntu-22.04";
process.env.ADMIN_SECRET = "test-secret-token";
process.env.NODE_ENV = "test";

const mockUploadCalls: Array<Record<string, unknown>> = [];
const mockDestroy = jest.fn().mockResolvedValue({ result: "ok" });
let nextUploadError: unknown = null;
let failRemainingUploads = 0;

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
      const shouldFail = failRemainingUploads > 0 || nextUploadError !== null;
      const errToSend = shouldFail
        ? (nextUploadError ?? new Error("Cloudinary upload failure"))
        : null;
      if (failRemainingUploads > 0) {
        failRemainingUploads -= 1;
      }
      if (failRemainingUploads === 0 && nextUploadError !== null && shouldFail) {
        nextUploadError = null;
      }
      const writable = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      });
      process.nextTick(() => {
        if (errToSend) {
          callback(errToSend);
          return;
        }
        callback(null, {
          secure_url: `https://res.cloudinary.com/demo/image/upload/${options.folder}/${options.public_id || "resume_date_1"}.pdf`,
          public_id: options.public_id
            ? `${options.folder}/${options.public_id}`
            : "portfolio/site_config/resume/resume_date_1",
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

import fs from "fs";
import path from "path";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { Writable } from "stream";
import { app } from "@/server";
import { SocialLink } from "@/models/SocialLink";
import { ContactMessage } from "@/models/ContactMessage";
import { SiteConfig } from "@/models/SiteConfig";
import { Project } from "@/models/Project";
import { Experience } from "@/models/Experience";
import { isValidEmail, isValidSocialUrl } from "@/utils/stringUtils";

const AUTH_HEADER = { Authorization: "Bearer test-secret-token" };
const MINIMAL_PDF_BUFFER = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF", "utf8");
const DIGIT_ONLY_OBJECT_ID = "123456789012345678901234";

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
    mockDestroy.mockResolvedValue({ result: "ok" });
    nextUploadError = null;
    failRemainingUploads = 0;
    await Promise.all([
      SocialLink.deleteMany({}),
      ContactMessage.deleteMany({}),
      SiteConfig.deleteMany({}),
      Project.deleteMany({}),
      Experience.deleteMany({}),
    ]);
  });

  describe("Validation Helpers", () => {
    it("isValidEmail validates normal emails, subdomains, and + tags while rejecting malformed domain labels", () => {
      expect(isValidEmail("user@example.com")).toBe(true);
      expect(isValidEmail("  user.name+tag@sub.example.co  ")).toBe(true);
      expect(isValidEmail("alice+tag@mail.sub.example.com")).toBe(true);
      expect(isValidEmail("alice@exa/mple.com")).toBe(false);
      expect(isValidEmail("alice@-bad.com")).toBe(false);
      expect(isValidEmail("alice@bad-.com")).toBe(false);
      expect(isValidEmail("not-an-email")).toBe(false);
      expect(isValidEmail("a@b")).toBe(false);
      expect(isValidEmail("a@b.")).toBe(false);
      expect(isValidEmail("a@b..com")).toBe(false);
      expect(isValidEmail("a b@example.com")).toBe(false);
      expect(isValidEmail("a@@example.com")).toBe(false);
      expect(isValidEmail(`${"a".repeat(170)}@example.com`)).toBe(false);
      expect(isValidEmail(123)).toBe(false);
    });

    it("isValidSocialUrl allows http, https, and valid mailto URLs and rejects unsafe schemes or bad mailto domains", () => {
      expect(isValidSocialUrl("https://github.com/example")).toBe(true);
      expect(isValidSocialUrl("http://example.com")).toBe(true);
      expect(isValidSocialUrl("mailto:hello@example.com")).toBe(true);
      expect(isValidSocialUrl("mailto:alice+tag@sub.example.com?subject=Hello")).toBe(true);
      expect(isValidSocialUrl("mailto:alice@exa/mple.com")).toBe(false);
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

  describe("Unified GET /api/v1/config & GET /api/v1/connect", () => {
    it("returns empty socials and null resume on /connect when DB is empty", async () => {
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

    it("returns identical unified socials (with lean id mapped) and SiteConfig resume on both /config and /connect", async () => {
      const resumeUpdatedAt = new Date("2026-12-20T10:00:00.000Z");
      await SiteConfig.create({
        name: "Dev",
        jobTitles: ["Engineer"],
        resumeUrl: "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/current.pdf",
        resumePublicId: "portfolio/site_config/resume/current",
        resumeFileName: "dev-resume.pdf",
        resumeUpdatedAt,
        statusMessage: "Online",
        bioSummary: "Bio",
      });
      await SocialLink.insertMany([
        { label: "LinkedIn", url: "https://linkedin.com/in/dev", platform: "linkedin", order: 2, visible: true },
        { label: "Hidden", url: "https://hidden.example.com", platform: "other", order: 0, visible: false },
        { label: "GitHub", url: "https://github.com/dev", platform: "github", order: 1, visible: true },
        { label: "Email", url: "mailto:dev@example.com", platform: "email", order: 3, visible: true },
      ]);

      const [configRes, connectRes] = await Promise.all([
        request(app).get("/api/v1/config"),
        request(app).get("/api/v1/connect"),
      ]);

      expect(configRes.status).toBe(200);
      expect(connectRes.status).toBe(200);

      for (const res of [configRes, connectRes]) {
        expect(res.body.socials.map((s: { label: string }) => s.label)).toEqual([
          "GitHub",
          "LinkedIn",
          "Email",
        ]);
        expect(typeof res.body.socials[0].id).toBe("string");
        expect(res.body.socials[0].id).toBe(String(res.body.socials[0]._id));
        expect(res.body.resume).toEqual({
          url: "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/current.pdf",
          fileName: "dev-resume.pdf",
          updatedAt: resumeUpdatedAt.toISOString(),
        });
      }

      // Existing top-level resumeUrl inside data remains intact on /config
      expect(configRes.body.data.resumeUrl).toBe(
        "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/current.pdf"
      );
      expect(configRes.body.data.socials).toEqual(connectRes.body.socials);
      expect(configRes.body.data.resume).toEqual(connectRes.body.resume);
    });
  });

  describe("POST /api/v1/contact", () => {
    it("stores valid contact message and returns 201 with ok: true and id", async () => {
      const res = await request(app).post("/api/v1/contact").send({
        name: "  Alice Smith  ",
        email: "  Alice+tag@Sub.Example.COM  ",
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
      expect(saved?.email).toBe("alice+tag@sub.example.com");
      expect(saved?.message).toBe("Hello from the portfolio footer!");
      expect(saved?.read).toBe(false);
    });

    it("rejects invalid payloads including alice@exa/mple.com with 400 and does not persist", async () => {
      const invalidPayloads = [
        { name: "", email: "a@example.com", message: "Hi" },
        { name: 123, email: "a@example.com", message: "Hi" },
        { name: "a".repeat(121), email: "a@example.com", message: "Hi" },
        { name: "Alice", email: "invalid-email", message: "Hi" },
        { name: "Alice", email: "alice@exa/mple.com", message: "Hi" },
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
          url: "mailto:dev+work@sub.example.com?subject=Hi",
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

    it("rejects invalid social URLs (including mailto:alice@exa/mple.com), invalid order, and invalid/missing IDs", async () => {
      const badUrl = await request(app)
        .post("/api/v1/admin/socials")
        .set(AUTH_HEADER)
        .send({ label: "Bad", url: "javascript:alert(1)", platform: "x" });
      expect(badUrl.status).toBe(400);

      const badMailto = await request(app)
        .post("/api/v1/admin/socials")
        .set(AUTH_HEADER)
        .send({ label: "Bad Mail", url: "mailto:alice@exa/mple.com", platform: "mail" });
      expect(badMailto.status).toBe(400);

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

  describe("Unified Resume Upload & Delete on SiteConfig", () => {
    it("returns 404 on POST and DELETE /api/v1/admin/resume when no SiteConfig exists", async () => {
      const postRes = await request(app)
        .post("/api/v1/admin/resume")
        .set(AUTH_HEADER)
        .attach("resume", MINIMAL_PDF_BUFFER, {
          filename: "my-cv.pdf",
          contentType: "application/pdf",
        });
      expect(postRes.status).toBe(404);
      expect(postRes.body.message).toBe(
        "Site configuration not found. Create configuration before uploading a resume."
      );
      expect(mockDestroy).toHaveBeenCalledTimes(1);

      const delRes = await request(app)
        .delete("/api/v1/admin/resume")
        .set(AUTH_HEADER);
      expect(delRes.status).toBe(404);
      expect(delRes.body.message).toBe("Site configuration not found.");
    });

    it("keeps legacy POST /api/v1/config/resume, POST /api/v1/admin/resume, and DELETE /api/v1/admin/resume unified on SiteConfig", async () => {
      await SiteConfig.create({
        name: "Dev",
        jobTitles: ["Engineer"],
        resumeUrl: "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/old.pdf",
        resumePublicId: "portfolio/site_config/resume/old",
        resumeFileName: "old.pdf",
        statusMessage: "Online",
        bioSummary: "Bio",
      });

      // 1. Legacy endpoint upload
      const legacyRes = await request(app)
        .post("/api/v1/config/resume")
        .set(AUTH_HEADER)
        .attach("resume", MINIMAL_PDF_BUFFER, {
          filename: "legacy-cv.pdf",
          contentType: "application/pdf",
        });
      expect(legacyRes.status).toBe(200);
      expect(legacyRes.body.resumeUrl).toMatch(/\.pdf$/);
      expect(legacyRes.body.resumeFileName).toBe("legacy-cv.pdf");
      expect(mockDestroy).toHaveBeenCalledWith("portfolio/site_config/resume/old");

      const [configAfterLegacy, connectAfterLegacy] = await Promise.all([
        request(app).get("/api/v1/config"),
        request(app).get("/api/v1/connect"),
      ]);
      expect(configAfterLegacy.body.resume.url).toBe(legacyRes.body.resumeUrl);
      expect(connectAfterLegacy.body.resume.url).toBe(legacyRes.body.resumeUrl);
      expect(connectAfterLegacy.body.resume.fileName).toBe("legacy-cv.pdf");

      mockDestroy.mockClear();

      // 2. Admin endpoint upload (12 MB PDF within 15 MB cap)
      const twelveMbPdf = Buffer.concat([
        MINIMAL_PDF_BUFFER,
        Buffer.alloc(12 * 1024 * 1024 - MINIMAL_PDF_BUFFER.length, 0x20),
      ]);
      const adminRes = await request(app)
        .post("/api/v1/admin/resume")
        .set(AUTH_HEADER)
        .attach("resume", twelveMbPdf, {
          filename: "my-cv.pdf",
          contentType: "application/pdf",
        });
      expect(adminRes.status).toBe(200);
      expect(adminRes.body.fileName).toBe("my-cv.pdf");
      expect(mockDestroy).toHaveBeenCalledWith(legacyRes.body.resumePublicId);

      const savedAfterAdmin = await SiteConfig.findOne().lean();
      expect(savedAfterAdmin?.resumeUrl).toBe(adminRes.body.url);
      expect(savedAfterAdmin?.resumeFileName).toBe("my-cv.pdf");

      const [configAfterAdmin, connectAfterAdmin] = await Promise.all([
        request(app).get("/api/v1/config"),
        request(app).get("/api/v1/connect"),
      ]);
      expect(configAfterAdmin.body.resume).toEqual(connectAfterAdmin.body.resume);
      expect(connectAfterAdmin.body.resume.url).toBe(adminRes.body.url);

      mockDestroy.mockClear();

      // 3. Delete clears SiteConfig FIRST, then best-effort destroys old remote asset
      const deleteRes = await request(app)
        .delete("/api/v1/admin/resume")
        .set(AUTH_HEADER);
      expect(deleteRes.status).toBe(200);
      expect(mockDestroy).toHaveBeenCalledWith(savedAfterAdmin?.resumePublicId);

      const [configAfterDelete, connectAfterDelete] = await Promise.all([
        request(app).get("/api/v1/config"),
        request(app).get("/api/v1/connect"),
      ]);
      expect(configAfterDelete.body.data.resumeUrl).toBeNull();
      expect(configAfterDelete.body.resume).toEqual({
        url: null,
        fileName: "resume.pdf",
        updatedAt: null,
      });
      expect(connectAfterDelete.body.resume).toEqual(configAfterDelete.body.resume);
    });

    it("ignores client-supplied resumePublicId and never destroys it on failed upload across all 5 aliases and processSiteConfigUploads", async () => {
      await SiteConfig.create({
        name: "Dev",
        jobTitles: ["Engineer"],
        resumeUrl: "https://res.cloudinary.com/demo/image/upload/portfolio/site_config/resume/keep.pdf",
        resumePublicId: "portfolio/site_config/resume/keep",
        statusMessage: "Online",
        bioSummary: "Bio",
      });

      const aliases = ["resume", "resumeFile", "resumePdf", "pdf", "file"];
      for (const alias of aliases) {
        mockDestroy.mockClear();
        nextUploadError = new Error("Simulated upload failure");
        failRemainingUploads = 1;

        const res = await request(app)
          .post("/api/v1/admin/resume")
          .set(AUTH_HEADER)
          .field("resumePublicId", "victim/do-not-delete")
          .attach(alias, MINIMAL_PDF_BUFFER, {
            filename: "attempt.pdf",
            contentType: "application/pdf",
          });

        expect(res.status).toBe(500);
        expect(mockDestroy).not.toHaveBeenCalledWith("victim/do-not-delete");
        expect(mockDestroy).not.toHaveBeenCalled();
      }

      // Also verify legacy processSiteConfigUploads path ignores client-supplied resumePublicId
      mockDestroy.mockClear();
      nextUploadError = new Error("Simulated upload failure");
      failRemainingUploads = 1;
      const legacyFail = await request(app)
        .post("/api/v1/config/resume")
        .set(AUTH_HEADER)
        .field("resumePublicId", "victim/do-not-delete-legacy")
        .attach("resume", MINIMAL_PDF_BUFFER, {
          filename: "attempt.pdf",
          contentType: "application/pdf",
        });
      expect(legacyFail.status).toBe(500);
      expect(mockDestroy).not.toHaveBeenCalledWith("victim/do-not-delete-legacy");
      expect(mockDestroy).not.toHaveBeenCalled();
    });

    it("allocates distinct unique public_ids for concurrent uploads without cross-request rollback", async () => {
      await SiteConfig.create({
        name: "Dev",
        jobTitles: ["Engineer"],
        resumeUrl: null,
        resumePublicId: null,
        statusMessage: "Online",
        bioSummary: "Bio",
      });

      const [resA, resB] = await Promise.all([
        request(app)
          .post("/api/v1/admin/resume")
          .set(AUTH_HEADER)
          .attach("resume", MINIMAL_PDF_BUFFER, {
            filename: "cv-a.pdf",
            contentType: "application/pdf",
          }),
        request(app)
          .post("/api/v1/config/resume")
          .set(AUTH_HEADER)
          .attach("resume", MINIMAL_PDF_BUFFER, {
            filename: "cv-b.pdf",
            contentType: "application/pdf",
          }),
      ]);

      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      expect(mockUploadCalls).toHaveLength(2);
      const idA = String(mockUploadCalls[0].public_id);
      const idB = String(mockUploadCalls[1].public_id);
      expect(idA).not.toBe(idB);
      expect(idA).toMatch(/^resume_date_\d+_[a-z0-9]+$/);
      expect(idB).toMatch(/^resume_date_\d+_[a-z0-9]+$/);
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

  describe("Admin Messages Inbox & Atomic Read Toggle", () => {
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

    it("atomically toggles read when two omit-read PATCH requests run concurrently", async () => {
      const msg = await ContactMessage.create({
        name: "Race Test",
        email: "race@example.com",
        message: "Concurrent toggle",
        read: false,
      });

      const [r1, r2] = await Promise.all([
        request(app)
          .patch(`/api/v1/admin/messages/${msg._id}`)
          .set(AUTH_HEADER)
          .send({}),
        request(app)
          .patch(`/api/v1/admin/messages/${msg._id}`)
          .set(AUTH_HEADER)
          .send({}),
      ]);

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      const after = await ContactMessage.findById(msg._id);
      expect(after?.read).toBe(false);
    });
  });

  describe("Digit-Only ObjectId Parsing for Project & Experience Skills", () => {
    it("accepts bare 24-digit ObjectId strings and rejects malformed JSON array/object strings", async () => {
      // Project create & update
      const createProj = await request(app)
        .post("/api/v1/projects")
        .set(AUTH_HEADER)
        .send({
          title: "Numeric Skill Project",
          slug: "numeric-skill-project",
          category: "systems",
          description: "Testing digit-only skill ID",
          startDate: "2026-01-01",
          image: "https://res.cloudinary.com/demo/image/upload/cover.png",
          skills: DIGIT_ONLY_OBJECT_ID,
        });
      expect(createProj.status).toBe(201);
      expect(createProj.body.data.skills.map(String)).toEqual([DIGIT_ONLY_OBJECT_ID]);

      const updateProj = await request(app)
        .put(`/api/v1/projects/${createProj.body.data._id}`)
        .set(AUTH_HEADER)
        .send({ skills: DIGIT_ONLY_OBJECT_ID });
      expect(updateProj.status).toBe(200);
      expect(updateProj.body.data.skills.map(String)).toEqual([DIGIT_ONLY_OBJECT_ID]);

      const badProjArray = await request(app)
        .post("/api/v1/projects")
        .set(AUTH_HEADER)
        .send({
          title: "Bad Array Project",
          slug: "bad-array-project",
          category: "systems",
          description: "Testing malformed JSON array",
          startDate: "2026-01-01",
          image: "https://res.cloudinary.com/demo/image/upload/cover.png",
          skills: "[bad",
        });
      expect(badProjArray.status).toBe(400);
      expect(badProjArray.body.message).toContain("skills");

      // Experience create & update
      const createExp = await request(app)
        .post("/api/v1/experiences")
        .set(AUTH_HEADER)
        .send({
          organization: "Acme Labs",
          tag: "focus",
          type: "internship",
          iconUrl: "https://res.cloudinary.com/demo/image/upload/icon.png",
          skills: DIGIT_ONLY_OBJECT_ID,
          positions: [
            {
              position: "Intern",
              location: "Remote",
              startDate: "2026-01-01",
              isCurrent: true,
              description: "Worked on core API",
            },
          ],
        });
      expect(createExp.status).toBe(201);
      expect(createExp.body.data.skills.map(String)).toEqual([DIGIT_ONLY_OBJECT_ID]);

      const updateExp = await request(app)
        .put(`/api/v1/experiences/${createExp.body.data._id}`)
        .set(AUTH_HEADER)
        .send({ skills: DIGIT_ONLY_OBJECT_ID });
      expect(updateExp.status).toBe(200);
      expect(updateExp.body.data.skills.map(String)).toEqual([DIGIT_ONLY_OBJECT_ID]);

      const badExpArray = await request(app)
        .put(`/api/v1/experiences/${createExp.body.data._id}`)
        .set(AUTH_HEADER)
        .send({ skills: "[bad" });
      expect(badExpArray.status).toBe(400);
      expect(badExpArray.body.message).toContain("skills");
    });
  });

  describe("Documentation & CORS Verification", () => {
    it("API_HANDOFF.md Section 4.10 GET /api/v1/connect JSON example parses cleanly with JSON.parse", () => {
      const handoffPath = path.join(process.cwd(), ".agents", "API_HANDOFF.md");
      const content = fs.readFileSync(handoffPath, "utf8");
      const sectionStart = content.indexOf("#### `GET /api/v1/connect`");
      expect(sectionStart).toBeGreaterThan(-1);
      const jsonFenceStart = content.indexOf("```json", sectionStart);
      expect(jsonFenceStart).toBeGreaterThan(-1);
      const jsonBodyStart = jsonFenceStart + "```json".length;
      const jsonFenceEnd = content.indexOf("```", jsonBodyStart);
      expect(jsonFenceEnd).toBeGreaterThan(jsonBodyStart);

      const rawJson = content.slice(jsonBodyStart, jsonFenceEnd).trim();
      const parsed = JSON.parse(rawJson) as {
        success: boolean;
        socials: unknown[];
        resume: { url: string | null; fileName: string; updatedAt: string | null };
        data: { socials: unknown[]; resume: { url: string | null } };
      };
      expect(parsed.success).toBe(true);
      expect(Array.isArray(parsed.socials)).toBe(true);
      expect(parsed.resume.fileName).toBe("resume.pdf");
      expect(parsed.data.socials).toEqual(parsed.socials);
    });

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
