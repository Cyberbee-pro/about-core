process.env.MONGOMS_DISTRO = process.env.MONGOMS_DISTRO || "ubuntu-22.04";
process.env.ADMIN_SECRET = "test-secret-token";
process.env.NODE_ENV = "test";

const mockUploadCalls: any[] = [];
const mockDestroy = jest.fn().mockResolvedValue({ result: "ok" });
let nextUploadStreamError: unknown = null;

jest.mock("@/config/cloudinary", () => {
  const search = {
    expression: jest.fn().mockReturnThis(),
    max_results: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ resources: [], total_count: 0 }),
  };
  const uploader = {
    destroy: mockDestroy,
    upload_stream: (options: any, callback: any): Writable => {
      mockUploadCalls.push(options);
      const errToReturn = nextUploadStreamError;
      if (errToReturn !== null) {
        nextUploadStreamError = null;
      }
      const writable = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      });
      process.nextTick(() => {
        if (errToReturn !== null) {
          callback(errToReturn);
          return;
        }
        callback(null, {
          secure_url: `https://res.cloudinary.com/demo/${options.resource_type || "image"}/${options.folder}/${options.public_id || "file"}`,
          public_id: options.public_id ? `${options.folder}/${options.public_id}` : "test_id",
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
import { Project } from "@/models/Project";
import { Person } from "@/models/Person";
import { Certificate } from "@/models/Certificate";
import { isValidHttpUrl } from "@/utils/stringUtils";

describe("In-Memory MongoDB Integration & Clearing Tests", () => {
  let mongoServer: MongoMemoryServer;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    await mongoose.connect(uri);
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    mockUploadCalls.length = 0;
    mockDestroy.mockClear();
    nextUploadStreamError = null;
    const collections = mongoose.connection.collections;
    for (const key in collections) {
      await collections[key].deleteMany({});
    }
  });

  describe("1. URL & Boolean Helper Unit Checks", () => {
    it("isValidHttpUrl rejects 'http:example.com' without '//'", () => {
      expect(isValidHttpUrl("http:example.com")).toBe(false);
      expect(isValidHttpUrl("https:example.com")).toBe(false);
      expect(isValidHttpUrl("http://example.com")).toBe(true);
      expect(isValidHttpUrl("https://example.com")).toBe(true);
    });
  });

  describe("2. Version Gallery Upload Uses Stored Tag (A3)", () => {
    it("version gallery upload uses stored versionTag even when body supplies versionTag", async () => {
      const proj = await Project.create({
        title: "Stored Tag Proj",
        slug: "stored-tag-proj",
        category: "web",
        description: "Test description",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          {
            versionTag: "v1.0-stored",
            releaseDate: new Date(),
            changelog: ["Initial"],
            gallery: [],
          },
        ],
      });

      const verId = proj.versions[0]._id!.toString();

      const res = await request(app)
        .post(`/api/v1/projects/${proj.slug}/versions/${verId}/gallery`)
        .set("Authorization", "Bearer test-secret-token")
        .field("versionTag", "malicious-tag-override")
        .attach("galleryImages", Buffer.from("fake-image"), "shot.png");

      expect(res.status).toBe(201);
      expect(mockUploadCalls.length).toBe(1);
      expect(mockUploadCalls[0].folder).toBe("portfolio/projects/stored-tag-proj/v1.0-stored/gallery");
      expect(mockUploadCalls[0].folder).not.toContain("malicious-tag-override");
    });
  });

  describe("3. Split Upload Fields per Route (A4)", () => {
    it("accepts galleryImages on POST /projects", async () => {
      const res = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", "Bearer test-secret-token")
        .field("title", "Creation Gallery Proj")
        .field("category", "web")
        .field("description", "Testing creation gallery")
        .field("image", "https://example.com/banner.png")
        .field("startDate", "2023-01-01")
        .field("status", "active")
        .field("galleryMeta", JSON.stringify([{ tags: ["preview"], caption: "Initial" }]))
        .attach("galleryImages", Buffer.from("creation-image"), "gal.png");

      expect(res.status).toBe(201);
      const readBack = await Project.findOne({ slug: "creation-gallery-proj" });
      expect(readBack?.gallery).toHaveLength(1);
      expect(readBack?.gallery[0].caption).toBe("Initial");
    });

    it("rejects gallery files on PUT /projects/:id with 400 (MulterError)", async () => {
      const proj = await Project.create({
        title: "No Gallery On Update",
        slug: "no-gallery-on-update",
        category: "web",
        description: "desc",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .field("title", "Updated Title")
        .attach("galleryImages", Buffer.from("should-fail"), "fail.png");

      expect(res.status).toBe(400);

      const readBack = await Project.findById(proj._id);
      expect(readBack?.title).toBe("No Gallery On Update");
      expect(readBack?.gallery).toHaveLength(0);
    });
  });

  describe("4. Gallery Atomic Reordering with 409 On Concurrent Conflict (E15)", () => {
    it("returns 409 when project gallery items change concurrently before reorder executes", async () => {
      const item1Id = new Types.ObjectId();
      const item2Id = new Types.ObjectId();
      const proj = await Project.create({
        title: "Reorder Proj",
        slug: "reorder-proj",
        category: "web",
        description: "Reordering test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        gallery: [
          { _id: item1Id, url: "https://example.com/1.png", tags: [], caption: "1" },
          { _id: item2Id, url: "https://example.com/2.png", tags: [], caption: "2" },
        ],
      });

      const item3Id = new Types.ObjectId();
      const origFindOne = Project.findOne.bind(Project);
      (jest.spyOn(Project, "findOne") as any).mockImplementationOnce(async (...args: any[]) => {
        const doc = await (origFindOne as any)(...args);
        // Concurrent modification right between the read and the atomic write
        await Project.updateOne(
          { _id: proj._id },
          { $push: { gallery: { _id: item3Id, url: "https://example.com/3.png", tags: [], caption: "3" } } }
        );
        return doc;
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj.slug}/gallery/order`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ order: [item2Id.toString(), item1Id.toString()] });

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/concurrent modification/i);

      // Verify gallery was not overwritten
      const readBack = await Project.findById(proj._id);
      expect(readBack?.gallery).toHaveLength(3);
    });

    it("returns 409 when version gallery items change concurrently before reorder executes", async () => {
      const item1Id = new Types.ObjectId();
      const item2Id = new Types.ObjectId();
      const verId = new Types.ObjectId();
      const proj = await Project.create({
        title: "Version Reorder Proj",
        slug: "ver-reorder-proj",
        category: "web",
        description: "Reordering ver test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          {
            _id: verId,
            versionTag: "v1.0",
            releaseDate: new Date(),
            changelog: [],
            gallery: [
              { _id: item1Id, url: "https://example.com/1.png", tags: [], caption: "1" },
              { _id: item2Id, url: "https://example.com/2.png", tags: [], caption: "2" },
            ],
          },
        ],
      });

      const item3Id = new Types.ObjectId();
      const origFindOne = Project.findOne.bind(Project);
      (jest.spyOn(Project, "findOne") as any).mockImplementationOnce(async (...args: any[]) => {
        const doc = await (origFindOne as any)(...args);
        // Concurrent modification right between the read and the atomic write
        await Project.updateOne(
          { _id: proj._id, "versions._id": verId },
          { $push: { "versions.$.gallery": { _id: item3Id, url: "https://example.com/3.png", tags: [], caption: "3" } } }
        );
        return doc;
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}/gallery/order`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ order: [item2Id.toString(), item1Id.toString()] });

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/concurrent modification/i);
    });
  });

  describe("5. 30-Item Cap Enforced Atomically in addVersionGallery (E16)", () => {
    it("rejects atomically when adding items to version gallery exceeds 30 items", async () => {
      const existingItems = Array.from({ length: 29 }, (_, i) => ({
        _id: new Types.ObjectId(),
        url: `https://example.com/img${i}.png`,
        tags: [],
        caption: `Img ${i}`,
      }));

      const verId = new Types.ObjectId();
      const proj = await Project.create({
        title: "Cap Test Proj",
        slug: "cap-test-proj",
        category: "web",
        description: "testing cap",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          {
            _id: verId,
            versionTag: "v1.0",
            releaseDate: new Date(),
            changelog: [],
            gallery: existingItems,
          },
        ],
      });

      const res = await request(app)
        .post(`/api/v1/projects/${proj.slug}/versions/${verId}/gallery`)
        .set("Authorization", "Bearer test-secret-token")
        .send({
          items: [
            { url: "https://example.com/new1.png" },
            { url: "https://example.com/new2.png" },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/exceed.*30/i);

      const readBack = await Project.findById(proj._id);
      expect(readBack?.versions[0].gallery).toHaveLength(29);
    });
  });

  describe("6. Cross-Version Gallery Isolation (B7)", () => {
    it("returns 404 when updating or deleting an image using another version's ID", async () => {
      const img1Id = new Types.ObjectId();
      const img2Id = new Types.ObjectId();
      const ver1Id = new Types.ObjectId();
      const ver2Id = new Types.ObjectId();

      const proj = await Project.create({
        title: "Cross Ver Proj",
        slug: "cross-ver-proj",
        category: "web",
        description: "Isolation test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          {
            _id: ver1Id,
            versionTag: "v1.0",
            releaseDate: new Date(),
            changelog: [],
            gallery: [{ _id: img1Id, url: "https://example.com/1.png", tags: [], caption: "1" }],
          },
          {
            _id: ver2Id,
            versionTag: "v2.0",
            releaseDate: new Date(),
            changelog: [],
            gallery: [{ _id: img2Id, url: "https://example.com/2.png", tags: [], caption: "2" }],
          },
        ],
      });

      const putRes = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${ver1Id}/gallery/${img2Id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ caption: "Hacked caption" });

      expect(putRes.status).toBe(404);

      const delRes = await request(app)
        .delete(`/api/v1/projects/${proj.slug}/versions/${ver1Id}/gallery/${img2Id}`)
        .set("Authorization", "Bearer test-secret-token");

      expect(delRes.status).toBe(404);

      const readBack = await Project.findById(proj._id);
      expect(readBack?.versions[1].gallery[0].caption).toBe("2");
    });
  });

  describe("7. isLatest Validation Before Flag Modification", () => {
    it("returns 400 for invalid isLatest on PUT and leaves other versions' flags untouched", async () => {
      const ver1Id = new Types.ObjectId();
      const ver2Id = new Types.ObjectId();

      const proj = await Project.create({
        title: "Latest Proj",
        slug: "latest-proj",
        category: "web",
        description: "Latest test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          { _id: ver1Id, versionTag: "v1.0", releaseDate: new Date(), changelog: [], isLatest: true },
          { _id: ver2Id, versionTag: "v2.0", releaseDate: new Date(), changelog: [], isLatest: false },
        ],
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${ver2Id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ isLatest: "invalid-boolean" });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/isLatest must be a boolean/i);

      const readBack = await Project.findById(proj._id);
      expect(readBack?.versions[0].isLatest).toBe(true);
      expect(readBack?.versions[1].isLatest).toBe(false);
    });

    it("returns 400 for invalid isLatest on POST version and leaves existing flags untouched", async () => {
      const ver1Id = new Types.ObjectId();

      const proj = await Project.create({
        title: "Latest Post Proj",
        slug: "latest-post-proj",
        category: "web",
        description: "Latest post test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          { _id: ver1Id, versionTag: "v1.0", releaseDate: new Date(), changelog: [], isLatest: true },
        ],
      });

      const res = await request(app)
        .post(`/api/v1/projects/${proj.slug}/versions`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ versionTag: "v2.0", isLatest: 12345 });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/isLatest must be a boolean/i);

      const readBack = await Project.findById(proj._id);
      expect(readBack?.versions).toHaveLength(1);
      expect(readBack?.versions[0].isLatest).toBe(true);
    });
  });

  describe("8. Field Clearing Verified by Reading Back Real DB Documents", () => {
    it("clears Certificate link via $unset", async () => {
      const cert = await Certificate.create({
        title: "AWS Solutions Architect",
        description: "Cloud architecture certificate",
        organization: "Amazon",
        mediaUrl: "https://example.com/cert.png",
        link: "https://example.com/verify-cert",
      });

      const res = await request(app)
        .put(`/api/v1/certificates/${cert._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ link: "" });

      expect(res.status).toBe(200);

      const rawCert = await Certificate.collection.findOne({ _id: cert._id });
      expect(rawCert?.link).toBeUndefined();
    });

    it("clears Project links and forkedFrom to null", async () => {
      const proj = await Project.create({
        title: "Links Proj",
        slug: "links-proj",
        category: "web",
        description: "Links test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        videoDemo: "https://example.com/demo.mp4",
        deployedLink: "https://example.com/live",
        githubLink: "https://github.com/test/repo",
        forkedFrom: "https://github.com/parent/repo",
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({
          videoDemo: "",
          deployedLink: "",
          githubLink: "",
          forkedFrom: "",
        });

      expect(res.status).toBe(200);

      const rawProj = await Project.findById(proj._id).lean();
      expect(rawProj?.videoDemo).toBeNull();
      expect(rawProj?.deployedLink).toBeNull();
      expect(rawProj?.githubLink).toBeNull();
      expect(rawProj?.forkedFrom).toBeNull();
    });

    it("clears Person profileLink to null", async () => {
      const person = await Person.create({
        name: "Clearing Alice",
        profilePicUrl: "https://example.com/alice.png",
        profileLink: "https://example.com/alice-blog",
      });

      const res = await request(app)
        .put(`/api/v1/people/${person._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ profileLink: "" });

      expect(res.status).toBe(200);

      const rawPerson = await Person.findById(person._id).lean();
      expect(rawPerson?.profileLink).toBeNull();
    });

    it("clears Version optional media and link fields to undefined", async () => {
      const verId = new Types.ObjectId();
      const proj = await Project.create({
        title: "Version Clearing Proj",
        slug: "ver-clearing-proj",
        category: "web",
        description: "Version clearing test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          {
            _id: verId,
            versionTag: "v1.0",
            releaseDate: new Date(),
            changelog: [],
            demoUrl: "https://example.com/demo",
            image: "https://example.com/v.png",
            videoDemo: "https://example.com/v.mp4",
            threeDFileUrl: "https://example.com/v.glb",
            deployedLink: "https://example.com/v-live",
            githubLink: "https://github.com/v/repo",
          },
        ],
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({
          demoUrl: "",
          image: "",
          videoDemo: "",
          threeDFileUrl: "",
          deployedLink: "",
          githubLink: "",
        });

      expect(res.status).toBe(200);

      const rawProj = await Project.findById(proj._id).lean();
      const rawVer = rawProj?.versions[0];
      expect(rawVer?.demoUrl).toBeUndefined();
      expect(rawVer?.image).toBeUndefined();
      expect(rawVer?.videoDemo).toBeUndefined();
      expect(rawVer?.threeDFileUrl).toBeUndefined();
      expect(rawVer?.deployedLink).toBeUndefined();
      expect(rawVer?.githubLink).toBeUndefined();
    });
  });

  describe("9. Validation Checks (B5/B6, D10/D11, D13, Media URLs)", () => {
    it("POST /projects rejects non-string threeDModel.fileUrl with 400 (B5)", async () => {
      const res = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", "Bearer test-secret-token")
        .send({
          title: "Bad 3D Proj",
          category: "web",
          description: "Testing bad 3d fileUrl",
          image: "https://example.com/banner.png",
          startDate: "2023-01-01",
          status: "active",
          threeDModel: { fileUrl: 12345 },
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/threeDModel.*fileUrl.*valid http/i);
    });

    it("PUT /projects/:id rejects threeDModel string 'null' with 400 (B6)", async () => {
      const proj = await Project.create({
        title: "3D Null Proj",
        slug: "3d-null-proj",
        category: "web",
        description: "Testing 3d null string",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ threeDModel: "null" });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/threeDModel.*null/i);
    });

    it("POST /people rejects null or non-string name with 400 (D10)", async () => {
      const res1 = await request(app)
        .post("/api/v1/people")
        .set("Authorization", "Bearer test-secret-token")
        .send({ name: null, profilePicUrl: "https://example.com/p.png" });

      expect(res1.status).toBe(400);

      const res2 = await request(app)
        .post("/api/v1/people")
        .set("Authorization", "Bearer test-secret-token")
        .send({ name: 12345, profilePicUrl: "https://example.com/p.png" });

      expect(res2.status).toBe(400);
    });

    it("PUT /people/:id rejects null or non-string name with 400 (D11)", async () => {
      const person = await Person.create({
        name: "Valid Person",
        profilePicUrl: "https://example.com/p.png",
      });

      const res1 = await request(app)
        .put(`/api/v1/people/${person._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ name: null });

      expect(res1.status).toBe(400);

      const res2 = await request(app)
        .put(`/api/v1/people/${person._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ name: 12345 });

      expect(res2.status).toBe(400);
    });

    it("POST /experiences rejects positions containing null or non-array (D13)", async () => {
      const res1 = await request(app)
        .post("/api/v1/experiences")
        .set("Authorization", "Bearer test-secret-token")
        .send({
          organization: "Test Org",
          type: "full_time",
          tag: "focus",
          iconUrl: "https://example.com/icon.png",
          positions: "Lead Developer",
        });

      expect(res1.status).toBe(400);
      expect(res1.body.message).toMatch(/positions/i);

      const res2 = await request(app)
        .post("/api/v1/experiences")
        .set("Authorization", "Bearer test-secret-token")
        .send({
          organization: "Test Org 2",
          type: "full_time",
          tag: "focus",
          iconUrl: "https://example.com/icon.png",
          positions: [null],
        });

      expect(res2.status).toBe(400);
      expect(res2.body.message).toMatch(/positions/i);
    });

    it("PUT /projects/:slug/versions/:id rejects non-string media URLs without casting to string", async () => {
      const verId = new Types.ObjectId();
      const proj = await Project.create({
        title: "Version Bad Media Proj",
        slug: "ver-bad-media-proj",
        category: "web",
        description: "Bad media test",
        image: "https://example.com/banner.png",
        startDate: new Date("2023-01-01"),
        status: "active",
        versions: [
          { _id: verId, versionTag: "v1.0", releaseDate: new Date(), changelog: [] },
        ],
      });

      const res = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ image: 12345 });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/image must be a valid http or https URL/i);

      const res2 = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ videoDemo: true });

      expect(res2.status).toBe(400);
      expect(res2.body.message).toMatch(/videoDemo must be a valid http or https URL/i);
    });
  });

  describe("5. Real-DB Project & Version Update Fixes + Configurable Upload Cap", () => {
    it("PUT /api/v1/projects/:id unsets endDate when sent '' and still rejects endDate < startDate", async () => {
      const proj = await Project.create({
        title: "EndDate Clear Project",
        slug: "enddate-clear-project",
        category: "web",
        description: "EndDate unset test",
        image: "https://example.com/banner.png",
        startDate: new Date("2025-01-01T00:00:00.000Z"),
        endDate: new Date("2025-06-01T00:00:00.000Z"),
        status: "active",
      });

      const invalidRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ endDate: "2024-01-01T00:00:00.000Z" });

      expect(invalidRes.status).toBe(400);
      expect(invalidRes.body.message).toMatch(/endDate cannot be earlier than startDate/i);

      const dbBeforeClear = await Project.findById(proj._id).lean();
      expect(dbBeforeClear?.endDate).toEqual(new Date("2025-06-01T00:00:00.000Z"));

      const clearRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ endDate: "" });

      expect(clearRes.status).toBe(200);
      expect(clearRes.body.data.endDate).toBeUndefined();

      const adminRes = await request(app)
        .get("/api/v1/admin/projects")
        .set("Authorization", "Bearer test-secret-token");

      expect(adminRes.status).toBe(200);
      const adminProj = (adminRes.body.data as Array<Record<string, unknown>>).find(
        (p) => String(p._id) === String(proj._id)
      );
      expect(adminProj).toBeDefined();
      expect(adminProj?.endDate).toBeUndefined();

      const dbAfterClear = await Project.findById(proj._id).lean();
      expect(dbAfterClear).toBeDefined();
      expect(dbAfterClear?.endDate).toBeUndefined();
      expect("endDate" in (dbAfterClear as Record<string, unknown>)).toBe(false);
    });

    it("PUT /api/v1/projects/:id merges threeDModel settings for JSON and multipart without wiping fileUrl", async () => {
      const existingUrl = "https://res.cloudinary.com/demo/raw/upload/v1/model";
      const proj = await Project.create({
        title: "3D Merge Project",
        slug: "3d-merge-project",
        category: "graphics",
        description: "3D partial merge test",
        image: "https://example.com/banner.png",
        startDate: new Date("2025-01-01T00:00:00.000Z"),
        status: "active",
        threeDModel: {
          fileUrl: existingUrl,
          initialRotation: [0, 0, 0],
          enableExplodedView: false,
        },
      });

      // 1. JSON partial update without fileUrl
      const jsonRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({
          threeDModel: {
            initialRotation: [0.25, 1.57, 0],
            enableExplodedView: true,
          },
        });

      expect(jsonRes.status).toBe(200);
      const afterJson = await Project.findById(proj._id).lean();
      expect(afterJson?.threeDModel?.fileUrl).toBe(existingUrl);
      expect(afterJson?.threeDModel?.initialRotation).toEqual([0.25, 1.57, 0]);
      expect(afterJson?.threeDModel?.enableExplodedView).toBe(true);

      // 2. Multipart FormData partial update without fileUrl
      const formRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .field(
          "threeDModel",
          JSON.stringify({
            initialRotation: [1, 2, 3],
            enableExplodedView: false,
          })
        );

      expect(formRes.status).toBe(200);
      const afterForm = await Project.findById(proj._id).lean();
      expect(afterForm?.threeDModel?.fileUrl).toBe(existingUrl);
      expect(afterForm?.threeDModel?.initialRotation).toEqual([1, 2, 3]);
      expect(afterForm?.threeDModel?.enableExplodedView).toBe(false);

      // 3. Invalid initialRotation / enableExplodedView returns 400 and preserves stored data
      const badRotRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ threeDModel: { initialRotation: [1, 2] } });
      expect(badRotRes.status).toBe(400);

      const badBoolRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ threeDModel: { enableExplodedView: "maybe" } });
      expect(badBoolRes.status).toBe(400);

      // 4. Multipart upload WITH new .glb file and string "false" enableExplodedView
      const uploadRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .field(
          "threeDModel",
          JSON.stringify({
            initialRotation: [0.5, 0.5, 0.5],
            enableExplodedView: "false",
          })
        )
        .attach("threeDModel", Buffer.from("fake-glb-data"), {
          filename: "updated.glb",
          contentType: "model/gltf-binary",
        });

      expect(uploadRes.status).toBe(200);
      const afterUpload = await Project.findById(proj._id).lean();
      expect(afterUpload?.threeDModel?.fileUrl).toContain("https://res.cloudinary.com/demo/raw/");
      expect(afterUpload?.threeDModel?.initialRotation).toEqual([0.5, 0.5, 0.5]);
      expect(afterUpload?.threeDModel?.enableExplodedView).toBe(false);
    });

    it("enforces CL_MAX_SIZE 10 MB default (413) and respects env override on POST /api/v1/projects", async () => {
      const prevMaxSize = process.env.CL_MAX_SIZE;
      const oversizedBuffer = Buffer.alloc(Math.floor(10.5 * 1024 * 1024), 1);

      try {
        delete process.env.CL_MAX_SIZE;

        const rejectedRes = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", "Bearer test-secret-token")
          .field("title", "Oversized Upload Project")
          .field("category", "web")
          .field("description", "Should reject > 10 MB")
          .attach("image", oversizedBuffer, {
            filename: "large.png",
            contentType: "image/png",
          });

        expect(rejectedRes.status).toBe(413);
        expect(rejectedRes.body).toEqual({
          success: false,
          message: "File size exceeds the maximum allowed limit of 10 MB",
        });
        expect(await Project.countDocuments({})).toBe(0);

        process.env.CL_MAX_SIZE = "15";

        const allowedRes = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", "Bearer test-secret-token")
          .field("title", "Allowed Override Project")
          .field("category", "web")
          .field("description", "Passes with 15 MB override")
          .attach("image", oversizedBuffer, {
            filename: "large.png",
            contentType: "image/png",
          });

        expect(allowedRes.status).toBe(201);
        expect(await Project.countDocuments({})).toBe(1);
      } finally {
        if (prevMaxSize === undefined) {
          delete process.env.CL_MAX_SIZE;
        } else {
          process.env.CL_MAX_SIZE = prevMaxSize;
        }
      }
    });

    it("PUT /api/v1/projects/:slug/versions/:versionId unsets version status on '' / null and rejects invalid enums", async () => {
      const verId = new Types.ObjectId();
      const proj = await Project.create({
        title: "Version Status Clear Proj",
        slug: "ver-status-clear-proj",
        category: "web",
        description: "Version status clearing test",
        image: "https://example.com/banner.png",
        startDate: new Date("2025-01-01T00:00:00.000Z"),
        status: "active",
        versions: [
          {
            _id: verId,
            versionTag: "v1.0.0",
            releaseDate: new Date("2025-02-01T00:00:00.000Z"),
            changelog: [],
            status: "active",
          },
        ],
      });

      const clearEmptyRes = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ status: "" });

      expect(clearEmptyRes.status).toBe(200);
      expect(clearEmptyRes.body.data.versions[0].status).toBeNull();

      const dbAfterEmpty = await Project.findById(proj._id).lean();
      expect(dbAfterEmpty?.versions[0].status).toBeUndefined();
      expect("status" in (dbAfterEmpty?.versions[0] as unknown as Record<string, unknown>)).toBe(false);

      // Re-set to planning, then clear with null
      const setRes = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ status: "planning" });
      expect(setRes.status).toBe(200);

      const clearNullRes = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ status: null });

      expect(clearNullRes.status).toBe(200);
      expect(clearNullRes.body.data.versions[0].status).toBeNull();

      const dbAfterNull = await Project.findById(proj._id).lean();
      expect(dbAfterNull?.versions[0].status).toBeUndefined();

      // Invalid non-empty status still rejected with 400
      const invalidRes = await request(app)
        .put(`/api/v1/projects/${proj.slug}/versions/${verId}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ status: "invalid_status" });

      expect(invalidRes.status).toBe(400);
      expect(invalidRes.body.message).toMatch(/Invalid version status/i);
    });

    it("surfaces Cloudinary 413 provider size limit separately from CL_MAX_SIZE Multer 413", async () => {
      const prevMaxSize = process.env.CL_MAX_SIZE;
      const twelveMbBuffer = Buffer.alloc(12 * 1024 * 1024, 1);

      try {
        process.env.CL_MAX_SIZE = "20";
        nextUploadStreamError = {
          message: "File size too large. Got 12582912. Maximum is 10485760.",
          http_code: 413,
        };

        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", "Bearer test-secret-token")
          .field("title", "Cloudinary Cap Project")
          .field("category", "web")
          .field("description", "Passes Multer 20 MB cap, rejected by Cloudinary 10 MB cap")
          .attach("image", twelveMbBuffer, {
            filename: "12mb.png",
            contentType: "image/png",
          });

        expect(res.status).toBe(413);
        expect(res.body.success).toBe(false);
        expect(res.body.message).not.toContain("20 MB");
        expect(res.body.message).toBe(
          "Cloudinary rejected upload: File size too large. Maximum is 10 MB."
        );
        expect(await Project.countDocuments({})).toBe(0);
      } finally {
        if (prevMaxSize === undefined) {
          delete process.env.CL_MAX_SIZE;
        } else {
          process.env.CL_MAX_SIZE = prevMaxSize;
        }
      }
    });

    it("handles threeDModel '' and 'null' consistently with and without a .glb upload", async () => {
      const existingUrl = "https://res.cloudinary.com/demo/raw/upload/v1/existing-model";
      const proj = await Project.create({
        title: "3D Consistency Project",
        slug: "3d-consistency-project",
        category: "graphics",
        description: "3D consistency test",
        image: "https://example.com/banner.png",
        startDate: new Date("2025-01-01T00:00:00.000Z"),
        status: "active",
        threeDModel: {
          fileUrl: existingUrl,
          initialRotation: [0.1, 0.2, 0.3],
          enableExplodedView: true,
        },
      });

      // Blank threeDModel without .glb file leaves existing threeDModel untouched
      const blankNoFileRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .field("threeDModel", "");

      expect(blankNoFileRes.status).toBe(200);
      const afterBlankNoFile = await Project.findById(proj._id).lean();
      expect(afterBlankNoFile?.threeDModel).toEqual({
        fileUrl: existingUrl,
        initialRotation: [0.1, 0.2, 0.3],
        enableExplodedView: true,
      });

      // "null" without .glb file returns unified 400
      const nullNoFileRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .field("threeDModel", "null");

      expect(nullNoFileRes.status).toBe(400);
      expect(nullNoFileRes.body.message).toBe("threeDModel must be an object (cannot be null)");

      // "null" WITH .glb file fails with unified 400 BEFORE uploading to Cloudinary
      mockUploadCalls.length = 0;
      const nullWithFileRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .field("threeDModel", "null")
        .attach("threeDModel", Buffer.from("fake-glb"), {
          filename: "model.glb",
          contentType: "model/gltf-binary",
        });

      expect(nullWithFileRes.status).toBe(400);
      expect(nullWithFileRes.body.message).toBe("threeDModel must be an object (cannot be null)");
      expect(mockUploadCalls.some((c) => c.resource_type === "raw")).toBe(false);

      // Blank threeDModel WITH .glb file succeeds and applies default metadata
      const blankWithFileRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .field("threeDModel", "")
        .attach("threeDModel", Buffer.from("fake-glb"), {
          filename: "model.glb",
          contentType: "model/gltf-binary",
        });

      expect(blankWithFileRes.status).toBe(200);
      const afterBlankWithFile = await Project.findById(proj._id).lean();
      expect(afterBlankWithFile?.threeDModel?.fileUrl).toContain(
        "https://res.cloudinary.com/demo/raw/"
      );
      expect(afterBlankWithFile?.threeDModel?.initialRotation).toEqual([0, 0, 0]);
      expect(afterBlankWithFile?.threeDModel?.enableExplodedView).toBe(false);
    });

    it("rejects startDate-only PUT when startDate > stored endDate and allows valid or endDate-clearing updates", async () => {
      const proj = await Project.create({
        title: "StartDate Ordering Project",
        slug: "startdate-ordering-project",
        category: "web",
        description: "StartDate vs endDate ordering test",
        image: "https://example.com/banner.png",
        startDate: new Date("2025-01-01T00:00:00.000Z"),
        endDate: new Date("2025-06-01T00:00:00.000Z"),
        status: "active",
      });

      const rejectedRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({ startDate: "2026-01-01T00:00:00.000Z" });

      expect(rejectedRes.status).toBe(400);
      expect(rejectedRes.body.message).toMatch(/endDate cannot be earlier than startDate/i);

      const dbAfterReject = await Project.findById(proj._id).lean();
      expect(dbAfterReject?.startDate).toEqual(new Date("2025-01-01T00:00:00.000Z"));
      expect(dbAfterReject?.endDate).toEqual(new Date("2025-06-01T00:00:00.000Z"));

      const validBothRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({
          startDate: "2026-01-01T00:00:00.000Z",
          endDate: "2026-06-01T00:00:00.000Z",
        });

      expect(validBothRes.status).toBe(200);
      const dbAfterBoth = await Project.findById(proj._id).lean();
      expect(dbAfterBoth?.startDate).toEqual(new Date("2026-01-01T00:00:00.000Z"));
      expect(dbAfterBoth?.endDate).toEqual(new Date("2026-06-01T00:00:00.000Z"));

      const clearEndWithNewStartRes = await request(app)
        .put(`/api/v1/projects/${proj._id}`)
        .set("Authorization", "Bearer test-secret-token")
        .send({
          startDate: "2027-01-01T00:00:00.000Z",
          endDate: "",
        });

      expect(clearEndWithNewStartRes.status).toBe(200);
      const dbAfterClear = await Project.findById(proj._id).lean();
      expect(dbAfterClear?.startDate).toEqual(new Date("2027-01-01T00:00:00.000Z"));
      expect(dbAfterClear?.endDate).toBeUndefined();
      expect("endDate" in (dbAfterClear as Record<string, unknown>)).toBe(false);
    });

    it("allows a 29.1 MB videoDemo alongside <10 MB image, threeDModel, and galleryImages under default caps", async () => {
      const prevMaxSize = process.env.CL_MAX_SIZE;
      const prevVideoMaxSize = process.env.CL_VIDEO_MAX_SIZE;

      try {
        delete process.env.CL_MAX_SIZE;
        delete process.env.CL_VIDEO_MAX_SIZE;

        const videoBuffer = Buffer.alloc(Math.floor(29.1 * 1024 * 1024), 1);
        const imageBuffer = Buffer.alloc(600 * 1024, 2);
        const modelBuffer = Buffer.alloc(865 * 1024, 3);
        const galleryBuffer = Buffer.alloc(500 * 1024, 4);

        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", "Bearer test-secret-token")
          .field("title", "Large Video Project")
          .field("category", "video")
          .field("description", "Supports 29.1 MB video with <10 MB image/3D/gallery")
          .attach("videoDemo", videoBuffer, {
            filename: "demo.mp4",
            contentType: "video/mp4",
          })
          .attach("image", imageBuffer, {
            filename: "cover.png",
            contentType: "image/png",
          })
          .attach("threeDModel", modelBuffer, {
            filename: "model.glb",
            contentType: "model/gltf-binary",
          })
          .attach("galleryImages", galleryBuffer, {
            filename: "shot.png",
            contentType: "image/png",
          });

        expect(res.status).toBe(201);
        expect(res.body.data.videoDemo).toContain("https://res.cloudinary.com/demo/video/");

        const persisted = await Project.findById(res.body.data._id).lean();
        expect(persisted).toBeDefined();
        expect(persisted?.videoDemo).toBe(res.body.data.videoDemo);
        expect(persisted?.threeDModel?.fileUrl).toContain("https://res.cloudinary.com/demo/raw/");
        expect(persisted?.gallery).toHaveLength(1);
      } finally {
        if (prevMaxSize === undefined) {
          delete process.env.CL_MAX_SIZE;
        } else {
          process.env.CL_MAX_SIZE = prevMaxSize;
        }
        if (prevVideoMaxSize === undefined) {
          delete process.env.CL_VIDEO_MAX_SIZE;
        } else {
          process.env.CL_VIDEO_MAX_SIZE = prevVideoMaxSize;
        }
      }
    }, 30000);

    it("rejects mixed 25 MB video + 10.5 MB image atomically with 413 and zero Cloudinary uploads", async () => {
      const prevMaxSize = process.env.CL_MAX_SIZE;
      const prevVideoMaxSize = process.env.CL_VIDEO_MAX_SIZE;

      try {
        delete process.env.CL_MAX_SIZE;
        delete process.env.CL_VIDEO_MAX_SIZE;

        const validVideoBuffer = Buffer.alloc(25 * 1024 * 1024, 1);
        const oversizedImageBuffer = Buffer.alloc(Math.floor(10.5 * 1024 * 1024), 2);

        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", "Bearer test-secret-token")
          .field("title", "Mixed Oversized Image Project")
          .field("category", "video")
          .field("description", "Should fail atomically before uploading videoDemo")
          .attach("videoDemo", validVideoBuffer, {
            filename: "demo.mp4",
            contentType: "video/mp4",
          })
          .attach("image", oversizedImageBuffer, {
            filename: "oversized.png",
            contentType: "image/png",
          });

        expect(res.status).toBe(413);
        expect(res.body).toEqual({
          success: false,
          message: "File size exceeds the maximum allowed limit of 10 MB",
        });
        expect(mockUploadCalls).toHaveLength(0);
        expect(await Project.countDocuments({})).toBe(0);
      } finally {
        if (prevMaxSize === undefined) {
          delete process.env.CL_MAX_SIZE;
        } else {
          process.env.CL_MAX_SIZE = prevMaxSize;
        }
        if (prevVideoMaxSize === undefined) {
          delete process.env.CL_VIDEO_MAX_SIZE;
        } else {
          process.env.CL_VIDEO_MAX_SIZE = prevVideoMaxSize;
        }
      }
    }, 30000);

    it("rejects videoDemo exceeding CL_VIDEO_MAX_SIZE with 413 and video limit message", async () => {
      const prevMaxSize = process.env.CL_MAX_SIZE;
      const prevVideoMaxSize = process.env.CL_VIDEO_MAX_SIZE;

      try {
        delete process.env.CL_MAX_SIZE;
        process.env.CL_VIDEO_MAX_SIZE = "15";

        const oversizedVideoBuffer = Buffer.alloc(16 * 1024 * 1024, 1);
        const smallImageBuffer = Buffer.alloc(100 * 1024, 2);

        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", "Bearer test-secret-token")
          .field("title", "Oversized Video Project")
          .field("category", "video")
          .field("description", "Exceeds 15 MB video cap")
          .attach("image", smallImageBuffer, {
            filename: "cover.png",
            contentType: "image/png",
          })
          .attach("videoDemo", oversizedVideoBuffer, {
            filename: "too-big.mp4",
            contentType: "video/mp4",
          });

        expect(res.status).toBe(413);
        expect(res.body).toEqual({
          success: false,
          message: "File size exceeds the maximum allowed limit of 15 MB",
        });
        expect(mockUploadCalls).toHaveLength(0);
        expect(await Project.countDocuments({})).toBe(0);
      } finally {
        if (prevMaxSize === undefined) {
          delete process.env.CL_MAX_SIZE;
        } else {
          process.env.CL_MAX_SIZE = prevMaxSize;
        }
        if (prevVideoMaxSize === undefined) {
          delete process.env.CL_VIDEO_MAX_SIZE;
        } else {
          process.env.CL_VIDEO_MAX_SIZE = prevVideoMaxSize;
        }
      }
    }, 30000);
  });
});
