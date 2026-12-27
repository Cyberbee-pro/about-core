import request from "supertest";
import { Certificate } from "@/models/Certificate";
import { Writable } from "stream";

// Set env for admin auth in tests
process.env.ADMIN_SECRET = "test-secret-token";
process.env.NODE_ENV = "test";

interface CloudinaryMockOptions {
  folder: string;
  resource_type: string;
  public_id?: string;
}

type CloudinaryMockCallback = (
  err: Error | null,
  result?: { secure_url: string; public_id: string }
) => void;

const mockUploadCalls: CloudinaryMockOptions[] = [];
const mockDestroy = jest.fn().mockResolvedValue({ result: "ok" });

jest.mock("@/config/cloudinary", () => {
  const search = {
    expression: jest.fn().mockReturnThis(),
    max_results: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ resources: [], total_count: 0 }),
  };
  const uploader = {
    destroy: mockDestroy,
    upload_stream: (
      options: CloudinaryMockOptions,
      callback: CloudinaryMockCallback
    ): Writable => {
      mockUploadCalls.push(options);
      const writable = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      });
      process.nextTick(() =>
        callback(null, {
          secure_url: `https://res.cloudinary.com/demo/${options.resource_type}/${options.folder}/${options.public_id || "file"}`,
          public_id: options.folder
            ? `${options.folder}/${options.public_id || "file"}`
            : options.public_id || "test_id",
        })
      );
      return writable;
    },
  };
  const cloudinary = { uploader, search, uploadCalls: mockUploadCalls };
  return { __esModule: true, default: cloudinary, cloudinary };
});

const mockCloudinary = jest.requireMock("@/config/cloudinary");
const mockSearch = mockCloudinary.default.search;

// Mock models and DB
jest.mock("@/models/Certificate");
jest.mock("@/models/LogEntry");
jest.mock("@/models/Project");
jest.mock("@/models/SiteConfig");
jest.mock("@/config/db", () => ({
  connectDB: jest.fn().mockResolvedValue({}),
  disconnectDB: jest.fn().mockResolvedValue(undefined),
}));

const { app } = require("@/server");

describe("Certificates API Integration Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUploadCalls.length = 0;
    mockDestroy.mockClear();
    mockSearch.expression.mockReturnValue(mockSearch);
    mockSearch.max_results.mockReturnValue(mockSearch);
    mockSearch.execute.mockResolvedValue({ resources: [], total_count: 0 });
    (Certificate.find as jest.Mock).mockReturnValue({
      sort: jest.fn().mockResolvedValue([
        {
          _id: "cert-1",
          title: "Test Cert",
          description: "Cert Description",
          link: "https://example.com",
          mediaUrl: "portfolio/certificate/cert.jpg",
          organization: "Cert Org",
          weight: 0,
        },
      ]),
    });
    (Certificate.findById as jest.Mock).mockResolvedValue({
      _id: "cert-1",
      title: "Test Cert",
      description: "Cert Description",
      link: "https://example.com",
      mediaUrl: "portfolio/certificate/cert.jpg",
      organization: "Cert Org",
      weight: 0,
    });
    (Certificate.findOne as jest.Mock).mockResolvedValue(null);
    (Certificate.create as jest.Mock).mockResolvedValue({
      _id: "cert-1",
      title: "Test Cert",
      description: "Cert Description",
      link: "https://example.com",
      mediaUrl: "portfolio/certificate/cert.jpg",
      organization: "Cert Org",
      weight: 0,
    });
    (Certificate.findByIdAndUpdate as jest.Mock).mockResolvedValue({
      _id: "cert-1",
      title: "Updated Cert",
      description: "Cert Description",
      link: "https://example.com",
      mediaUrl: "portfolio/certificate/cert.jpg",
      organization: "Cert Org",
      weight: 0,
    });
    (Certificate.findByIdAndDelete as jest.Mock).mockResolvedValue({
      _id: "cert-1",
      title: "Test Cert",
      description: "Cert Description",
      link: "https://example.com",
      mediaUrl: "portfolio/certificate/cert.jpg",
      organization: "Cert Org",
      weight: 0,
    });
  });

  it("GET /api/v1/certificates returns all certificates", async () => {
    const res = await request(app).get("/api/v1/certificates");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it("GET /api/v1/certificates/:id returns a single certificate", async () => {
    const res = await request(app).get("/api/v1/certificates/cert-1");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.title).toBe("Test Cert");
  });

  it("POST /api/v1/certificates creates a certificate (admin protected)", async () => {
    (Certificate.findOne as jest.Mock).mockResolvedValue(null);
    const res = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .send({
        title: "Test Cert",
        description: "Cert Description",
        link: "https://example.com",
        mediaUrl: "https://example.com/certificate/cert.jpg",
        organization: "Cert Org",
        weight: 0,
      });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.title).toBe("Test Cert");
  });

  it("POST /api/v1/certificates handles multipart mediaUrl image upload to Cloudinary", async () => {
    (Certificate.findOne as jest.Mock).mockResolvedValue(null);
    (Certificate.create as jest.Mock).mockImplementation((data) =>
      Promise.resolve({ _id: "cert-2", ...data })
    );

    const fakeImageBuffer = Buffer.from("fake-cert-image-content");
    const res = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .field("title", "AWS Cloud Practitioner 2024")
      .field("organization", "Amazon Web Services")
      .field("description", "Foundational Cloud Certification")
      .field("weight", "1")
      .attach("mediaUrl", fakeImageBuffer, {
        filename: "aws-cert.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);

    const uploadCall = mockUploadCalls.find(
      (c) => c.folder === "portfolio/certificate"
    );
    expect(uploadCall).toBeDefined();
    expect(uploadCall?.public_id).toMatch(/^amazon_web_services_aws_cloud_practitioner_2024_2024_\d+_[a-z0-9]+$/);
    expect(uploadCall?.resource_type).toBe("image");
    expect(mockDestroy).not.toHaveBeenCalled();
  });

  it("POST /api/v1/certificates rolls back uploaded mediaUrl when validation fails (400)", async () => {
    const fakeImageBuffer = Buffer.from("fake-cert-image-content");
    const res = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .field("title", "AWS Cloud Practitioner 2024")
      .field("organization", "Amazon Web Services")
      .field("description", "Foundational Cloud Certification")
      .field("link", "javascript:alert(1)")
      .attach("mediaUrl", fakeImageBuffer, {
        filename: "aws-cert.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(400);
    expect(mockDestroy).toHaveBeenCalledWith(
      expect.stringContaining("portfolio/certificate/"),
      { resource_type: "image" }
    );
  });

  it("POST /api/v1/certificates allows duplicate titles with multipart uploads and assigns distinct Cloudinary assets", async () => {
    let counter = 0;
    (Certificate.create as jest.Mock).mockImplementation((data) =>
      Promise.resolve({ _id: `cert-dup-${++counter}`, ...data })
    );

    const res1 = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .field("title", "Certificate of participation")
      .field("organization", "Amazon Web Services")
      .field("description", "First participation cert")
      .attach("mediaUrl", Buffer.from("cert-file-1"), {
        filename: "cert-1.png",
        contentType: "image/png",
      });

    const res2 = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .field("title", "certificate of participation")
      .field("organization", "Amazon Web Services")
      .field("description", "Second participation cert")
      .attach("mediaUrl", Buffer.from("cert-file-2"), {
        filename: "cert-2.png",
        contentType: "image/png",
      });

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);
    expect(res1.body.data._id).not.toBe(res2.body.data._id);
    expect(mockUploadCalls).toHaveLength(2);
    expect(mockUploadCalls[0].public_id).not.toBe(mockUploadCalls[1].public_id);
    expect(mockDestroy).not.toHaveBeenCalled();
  });

  it("three duplicate certificate POSTs sent back-to-back all succeed without destroying any asset", async () => {
    let counter = 0;
    (Certificate.create as jest.Mock).mockImplementation((data) =>
      Promise.resolve({ _id: `cert-batch-${++counter}`, ...data })
    );

    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post("/api/v1/certificates")
        .set("Authorization", "Bearer test-secret-token")
        .field("title", "AWS Cloud Practitioner 2024")
        .field("organization", "Amazon Web Services")
        .field("description", `Participation ${i}`)
        .attach("mediaUrl", Buffer.from(`cert-file-${i}`), {
          filename: `aws-cert-${i}.png`,
          contentType: "image/png",
        });

      expect(res.status).toBe(201);
      ids.push(res.body.data._id);
    }

    expect(new Set(ids).size).toBe(3);
    expect(mockDestroy).not.toHaveBeenCalled();
  });

  it("POST /api/v1/certificates allows creating a certificate with a duplicate title (JSON)", async () => {
    (Certificate.create as jest.Mock).mockImplementation((data) =>
      Promise.resolve({ _id: "cert-dup-json", ...data })
    );
    const res = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .send({
        title: "Test Cert",
        description: "Cert Description",
        link: "https://example.com",
        mediaUrl: "https://example.com/certificate/cert.jpg",
        organization: "Cert Org",
        weight: 0,
      });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.title).toBe("Test Cert");
    expect(Certificate.findOne).not.toHaveBeenCalled();
  });

  it("GET /api/v1/certificates supports ?featured=true|false filter and keeps { weight: 1, title: 1 } sort", async () => {
    const sortMock = jest.fn().mockResolvedValue([]);
    (Certificate.find as jest.Mock).mockReturnValue({ sort: sortMock });

    const resTrue = await request(app).get("/api/v1/certificates?featured=true");
    expect(resTrue.status).toBe(200);
    expect(Certificate.find).toHaveBeenCalledWith({ featured: true });
    expect(sortMock).toHaveBeenCalledWith({ weight: 1, title: 1 });

    const resFalse = await request(app).get("/api/v1/certificates?featured=FALSE");
    expect(resFalse.status).toBe(200);
    expect(Certificate.find).toHaveBeenCalledWith({ featured: false });

    const resAll = await request(app).get("/api/v1/certificates");
    expect(resAll.status).toBe(200);
    expect(Certificate.find).toHaveBeenCalledWith({});
  });

  it("POST and PUT /api/v1/certificates parse featured boolean and multipart strings safely", async () => {
    (Certificate.create as jest.Mock).mockImplementation((data) =>
      Promise.resolve({ _id: "cert-feat", ...data })
    );

    const createTrue = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .field("title", "Featured Cert")
      .field("organization", "Org")
      .field("description", "Desc")
      .field("mediaUrl", "https://example.com/a.png")
      .field("featured", "true");
    expect(createTrue.status).toBe(201);
    expect(createTrue.body.data.featured).toBe(true);

    const createFalseStr = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .field("title", "Non-Featured Cert")
      .field("organization", "Org")
      .field("description", "Desc")
      .field("mediaUrl", "https://example.com/b.png")
      .field("featured", "false");
    expect(createFalseStr.status).toBe(201);
    expect(createFalseStr.body.data.featured).toBe(false);

    const createOmitted = await request(app)
      .post("/api/v1/certificates")
      .set("Authorization", "Bearer test-secret-token")
      .send({
        title: "Default Featured Cert",
        organization: "Org",
        description: "Desc",
        mediaUrl: "https://example.com/c.png",
      });
    expect(createOmitted.status).toBe(201);
    expect(createOmitted.body.data.featured).toBe(false);

    await request(app)
      .put("/api/v1/certificates/cert-feat")
      .set("Authorization", "Bearer test-secret-token")
      .send({ featured: "false" });
    expect(Certificate.findByIdAndUpdate).toHaveBeenLastCalledWith(
      "cert-feat",
      { $set: { featured: false } },
      { new: true, runValidators: true }
    );

    await request(app)
      .put("/api/v1/certificates/cert-feat")
      .set("Authorization", "Bearer test-secret-token")
      .send({ weight: 3 });
    expect(Certificate.findByIdAndUpdate).toHaveBeenLastCalledWith(
      "cert-feat",
      { $set: { weight: 3 } },
      { new: true, runValidators: true }
    );
  });

  it("PUT /api/v1/certificates/:id updates a certificate (admin protected)", async () => {
    (Certificate.findOne as jest.Mock).mockResolvedValue(null);
    (Certificate.findByIdAndUpdate as jest.Mock).mockResolvedValue({
      _id: "cert-1",
      title: "Updated Cert",
      description: "Cert Description",
      link: "https://example.com",
      mediaUrl: "portfolio/certificate/cert.jpg",
      organization: "Cert Org",
      weight: 0,
    });
    const res = await request(app)
      .put("/api/v1/certificates/cert-1")
      .set("Authorization", "Bearer test-secret-token")
      .send({ title: "Updated Cert" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.title).toBe("Updated Cert");
  });

  it("PUT /api/v1/certificates/:id handles multipart mediaUrl image upload and destroys nothing on success", async () => {
    (Certificate.findOne as jest.Mock).mockResolvedValue(null);
    (Certificate.findByIdAndUpdate as jest.Mock).mockResolvedValue({
      _id: "cert-1",
      title: "Updated Cert",
      mediaUrl: "portfolio/certificate/updated.png",
    });

    const fakeImageBuffer = Buffer.from("fake-cert-image-content");
    const res = await request(app)
      .put("/api/v1/certificates/cert-1")
      .set("Authorization", "Bearer test-secret-token")
      .attach("mediaUrl", fakeImageBuffer, {
        filename: "updated.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(200);
    expect(mockDestroy).not.toHaveBeenCalled();
  });

  it("PUT /api/v1/certificates/:id rolls back uploaded mediaUrl when validation fails (400)", async () => {
    const fakeImageBuffer = Buffer.from("fake-cert-image-content");
    const res = await request(app)
      .put("/api/v1/certificates/cert-1")
      .set("Authorization", "Bearer test-secret-token")
      .field("link", "javascript:alert(1)")
      .attach("mediaUrl", fakeImageBuffer, {
        filename: "updated.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(400);
    expect(mockDestroy).toHaveBeenCalledWith(
      expect.stringContaining("portfolio/certificate/"),
      { resource_type: "image" }
    );
  });

  it("DELETE /api/v1/certificates/:id deletes a certificate (admin protected)", async () => {
    const res = await request(app)
      .delete("/api/v1/certificates/cert-1")
      .set("Authorization", "Bearer test-secret-token");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.title).toBe("Test Cert");
  });
});
