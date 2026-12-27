process.env.MONGOMS_DISTRO = process.env.MONGOMS_DISTRO || "ubuntu-22.04";
process.env.ADMIN_SECRET = "test-secret-token";
process.env.NODE_ENV = "test";

import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { app } from "@/server";
import { Certificate } from "@/models/Certificate";
import { dropCertificateTitleUniqueIndex } from "../scripts/drop-certificate-title-unique-index";

const AUTH_HEADER = { Authorization: "Bearer test-secret-token" };

describe("Certificates Duplicate Titles, Featured Flag & Index Migration (Real DB)", () => {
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
    await Certificate.deleteMany({});
  });

  it("allows duplicate titles, filters ?featured=true|false, toggles featured safely by _id, handles legacy docs, and deletes only target _id", async () => {
    // 1. Create two certificates both titled "Certificate of participation"
    const cert1Res = await request(app)
      .post("/api/v1/certificates")
      .set(AUTH_HEADER)
      .send({
        title: "Certificate of participation",
        organization: "Hackathon Alpha",
        description: "Participated in Hackathon Alpha 2026",
        mediaUrl: "https://res.cloudinary.com/demo/image/upload/cert-alpha.png",
        weight: 2,
        featured: true,
      });

    const cert2Res = await request(app)
      .post("/api/v1/certificates")
      .set(AUTH_HEADER)
      .send({
        title: "Certificate of participation",
        organization: "Summit Beta",
        description: "Participated in Summit Beta 2026",
        mediaUrl: "https://res.cloudinary.com/demo/image/upload/cert-beta.png",
        weight: 1,
        featured: false,
      });

    expect(cert1Res.status).toBe(201);
    expect(cert2Res.status).toBe(201);
    const id1 = String(cert1Res.body.data._id);
    const id2 = String(cert2Res.body.data._id);
    expect(id1).not.toBe(id2);

    // Same title AND same organization also allowed unconditionally
    const cert3Res = await request(app)
      .post("/api/v1/certificates")
      .set(AUTH_HEADER)
      .send({
        title: "Certificate of participation",
        organization: "Hackathon Alpha",
        description: "Second entry same title and org",
        mediaUrl: "https://res.cloudinary.com/demo/image/upload/cert-alpha-2.png",
        weight: 3,
      });
    expect(cert3Res.status).toBe(201);
    expect(cert3Res.body.data.featured).toBe(false);
    const id3 = String(cert3Res.body.data._id);

    // Both appear in list sorted by { weight: 1, title: 1 }
    const listAll = await request(app).get("/api/v1/certificates");
    expect(listAll.status).toBe(200);
    expect(listAll.body.count).toBe(3);
    expect(listAll.body.data.map((c: { _id: string }) => c._id)).toEqual([id2, id1, id3]);

    // ?featured=true and ?featured=false return exact subsets
    const listFeatured = await request(app).get("/api/v1/certificates?featured=true");
    expect(listFeatured.status).toBe(200);
    expect(listFeatured.body.data.map((c: { _id: string }) => c._id)).toEqual([id1]);

    const listNotFeatured = await request(app).get("/api/v1/certificates?featured=false");
    expect(listNotFeatured.status).toBe(200);
    expect(listNotFeatured.body.data.map((c: { _id: string }) => c._id)).toEqual([id2, id3]);

    // 2. Toggle featured on cert1 by _id: true -> "false" -> omit featured (stays false)
    const readCert1Before = await request(app).get(`/api/v1/certificates/${id1}`);
    expect(readCert1Before.body.data.featured).toBe(true);

    const setFalseRes = await request(app)
      .put(`/api/v1/certificates/${id1}`)
      .set(AUTH_HEADER)
      .send({ featured: "false" });
    expect(setFalseRes.status).toBe(200);
    expect(setFalseRes.body.data.featured).toBe(false);

    const readCert1AfterFalse = await request(app).get(`/api/v1/certificates/${id1}`);
    expect(readCert1AfterFalse.body.data.featured).toBe(false);

    // Omitting featured leaves it untouched (false)
    const omitRes = await request(app)
      .put(`/api/v1/certificates/${id1}`)
      .set(AUTH_HEADER)
      .send({ description: "Updated description without featured field" });
    expect(omitRes.status).toBe(200);
    expect(omitRes.body.data.featured).toBe(false);

    // Duplicate-titled sibling cert2 is completely untouched
    const readCert2 = await request(app).get(`/api/v1/certificates/${id2}`);
    expect(readCert2.body.data.organization).toBe("Summit Beta");
    expect(readCert2.body.data.description).toBe("Participated in Summit Beta 2026");
    expect(readCert2.body.data.featured).toBe(false);

    // 3. Pre-existing document missing featured reads back cleanly as false
    const legacyInsert = await Certificate.collection.insertOne({
      title: "Certificate of participation",
      organization: "Legacy Org",
      description: "Pre-existing cert without featured",
      mediaUrl: "https://res.cloudinary.com/demo/image/upload/cert-legacy.png",
      weight: 4,
    });
    const legacyId = String(legacyInsert.insertedId);
    const readLegacy = await request(app).get(`/api/v1/certificates/${legacyId}`);
    expect(readLegacy.status).toBe(200);
    expect(readLegacy.body.data.featured).toBe(false);

    const listWithLegacy = await request(app).get("/api/v1/certificates");
    const legacyFromList = listWithLegacy.body.data.find(
      (c: { _id: string }) => c._id === legacyId
    );
    expect(legacyFromList.featured).toBe(false);

    // 4. Delete one by _id removes only that record
    const delRes = await request(app)
      .delete(`/api/v1/certificates/${id1}`)
      .set(AUTH_HEADER);
    expect(delRes.status).toBe(200);
    expect(await Certificate.countDocuments({})).toBe(3);
    expect((await request(app).get(`/api/v1/certificates/${id1}`)).status).toBe(404);
    expect((await request(app).get(`/api/v1/certificates/${id2}`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/certificates/${id3}`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/certificates/${legacyId}`)).status).toBe(200);
  });

  it("dropCertificateTitleUniqueIndex dry-run preserves indexes, --apply drops only unique title/normalizedTitle indexes, and is idempotent", async () => {
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await Certificate.collection.createIndex({ title: 1 }, { unique: true, name: "title_1_unique" });
      await Certificate.collection.createIndex({ normalizedTitle: 1 }, { unique: true, name: "normalizedTitle_1_unique" });
      await Certificate.collection.createIndex({ organization: 1 }, { unique: false, name: "organization_1_nonunique" });
      await Certificate.collection.createIndex({ weight: 1, title: 1 }, { unique: false, name: "weight_1_title_1" });

      // Dry-run matches both unique indexes but drops nothing
      const dryRun = await dropCertificateTitleUniqueIndex({ apply: false });
      expect(dryRun.applied).toBe(false);
      expect(dryRun.matchedIndexes.sort()).toEqual(["normalizedTitle_1_unique", "title_1_unique"]);
      expect(dryRun.droppedIndexes).toEqual([]);

      const afterDryRun = (await Certificate.collection.indexes()).map((i) => i.name);
      expect(afterDryRun).toContain("title_1_unique");
      expect(afterDryRun).toContain("normalizedTitle_1_unique");

      // Apply drops only the two unique title/normalizedTitle indexes
      const applied = await dropCertificateTitleUniqueIndex({ apply: true });
      expect(applied.applied).toBe(true);
      expect(applied.droppedIndexes.sort()).toEqual(["normalizedTitle_1_unique", "title_1_unique"]);

      const afterApply = (await Certificate.collection.indexes()).map((i) => i.name);
      expect(afterApply).not.toContain("title_1_unique");
      expect(afterApply).not.toContain("normalizedTitle_1_unique");
      expect(afterApply).toContain("_id_");
      expect(afterApply).toContain("organization_1_nonunique");
      expect(afterApply).toContain("weight_1_title_1");

      // Re-running apply is idempotent
      const secondRun = await dropCertificateTitleUniqueIndex({ apply: true });
      expect(secondRun.matchedIndexes).toEqual([]);
      expect(secondRun.droppedIndexes).toEqual([]);
    } finally {
      logSpy.mockRestore();
    }
  });
});
