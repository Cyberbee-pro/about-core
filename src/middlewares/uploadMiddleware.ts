import path from "path";
import { Request, Response, NextFunction } from "express";
import multer, { FileFilterCallback } from "multer";
import { Readable } from "stream";
import { UploadApiResponse } from "cloudinary";
import cloudinary from "../config/cloudinary";
import { Experience } from "../models/Experience";
import { Project } from "../models/Project";
import { Skill } from "../models/Skill";
import { Person } from "../models/Person";
import { Certificate } from "../models/Certificate";
import { Types } from "mongoose";
import {
  escapeRegex,
  stripExtension,
  sanitizeResumeFilename,
  sanitizeResumeUrl,
  sanitizeResumePublicId,
} from "../utils/stringUtils";
import { parseAndValidateThreeDModel } from "../utils/threeDModel";

export {
  stripExtension,
  sanitizeResumeFilename,
  sanitizeResumeUrl,
  sanitizeResumePublicId,
};

const storage = multer.memoryStorage();

const fileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback
): void => {
  const allowedImageMimes = [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
  ];
  const allowedVideoMimes = [
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "video/x-matroska",
  ];
  const isSvg =
    file.mimetype.toLowerCase() === "image/svg+xml" ||
    /\.svg$/i.test(file.originalname);
  const is3DModelExtension = /\.(glb|gltf)$/i.test(file.originalname);
  const isImage =
    !isSvg &&
    (file.mimetype.startsWith("image/") || allowedImageMimes.includes(file.mimetype));
  const isVideo = file.mimetype.startsWith("video/") || allowedVideoMimes.includes(file.mimetype);
  const is3DModel =
    is3DModelExtension ||
    file.mimetype === "model/gltf-binary" ||
    file.mimetype === "model/gltf+json" ||
    (file.fieldname === "threeDModel" &&
      file.mimetype === "application/octet-stream" &&
      is3DModelExtension);
  const isPdf =
    file.mimetype === "application/pdf" ||
    /\.pdf$/i.test(file.originalname);

  if (isImage || isVideo || is3DModel || isPdf) {
    cb(null, true);
  } else {
    const err = new Error(`Unsupported file type: ${file.mimetype} (${file.originalname})`) as Error & { statusCode?: number };
    err.statusCode = 400;
    cb(err);
  }
};

export const DEFAULT_MAX_FILE_SIZE_MB = 10;
export const DEFAULT_MAX_VIDEO_SIZE_MB = 100;
export const DEFAULT_MAX_RESUME_SIZE_MB = 15;

function parseEnvMaxSizeMb(
  envVarName: string,
  defaultMb: number
): { maxMb: number; maxBytes: number } {
  const raw = process.env[envVarName];
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return {
        maxMb: parsed,
        maxBytes: Math.floor(parsed * 1024 * 1024),
      };
    }
  }
  return {
    maxMb: defaultMb,
    maxBytes: defaultMb * 1024 * 1024,
  };
}

export const getMaxFileSizeLimit = (): { maxMb: number; maxBytes: number } =>
  parseEnvMaxSizeMb("CL_MAX_SIZE", DEFAULT_MAX_FILE_SIZE_MB);

export const getVideoMaxFileSizeLimit = (): { maxMb: number; maxBytes: number } =>
  parseEnvMaxSizeMb("CL_VIDEO_MAX_SIZE", DEFAULT_MAX_VIDEO_SIZE_MB);

export const getResumeMaxFileSizeLimit = (): { maxMb: number; maxBytes: number } =>
  parseEnvMaxSizeMb("CL_RESUME_MAX_SIZE", DEFAULT_MAX_RESUME_SIZE_MB);

export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: getMaxFileSizeLimit().maxBytes,
  },
});

const dynamicFields = (
  fields: readonly multer.Field[]
): ((req: Request, res: Response, next: NextFunction) => void) => {
  const includesVideoField = fields.some((field) => field.name === "videoDemo");

  return (req: Request, res: Response, next: NextFunction): void => {
    const nonVideoLimit = getMaxFileSizeLimit();
    const videoLimit = getVideoMaxFileSizeLimit();
    const transportLimit =
      includesVideoField && videoLimit.maxBytes > nonVideoLimit.maxBytes
        ? videoLimit
        : nonVideoLimit;

    req.uploadTransportMaxMb = transportLimit.maxMb;

    const instance = multer({
      storage,
      fileFilter,
      limits: { fileSize: transportLimit.maxBytes },
    });

    instance.fields(fields)(req, res, (err?: unknown) => {
      if (err) {
        next(err);
        return;
      }

      const files = req.files as MulterFilesMap | undefined;
      if (files) {
        for (const fileList of Object.values(files)) {
          if (!Array.isArray(fileList)) continue;
          for (const file of fileList) {
            const fieldLimit =
              file.fieldname === "videoDemo" ? videoLimit : nonVideoLimit;
            if (file.size > fieldLimit.maxBytes) {
              next(new multer.MulterError("LIMIT_FILE_SIZE", file.fieldname));
              return;
            }
          }
        }
      }

      next();
    });
  };
};

export const projectCreateUploadFields = dynamicFields([
  { name: "image", maxCount: 1 },
  { name: "videoDemo", maxCount: 1 },
  { name: "threeDModel", maxCount: 1 },
  { name: "galleryImages", maxCount: 10 },
]);

export const projectUpdateUploadFields = dynamicFields([
  { name: "image", maxCount: 1 },
  { name: "videoDemo", maxCount: 1 },
  { name: "threeDModel", maxCount: 1 },
]);

export const galleryAddUploadFields = dynamicFields([
  { name: "galleryImages", maxCount: 10 },
]);

export const galleryItemUpdateUploadFields = dynamicFields([
  { name: "galleryImage", maxCount: 1 },
]);

export const projectUploadFields = projectCreateUploadFields;

export const skillUploadFields = dynamicFields([
  { name: "logoUrl", maxCount: 1 },
]);

export const personUploadFields = dynamicFields([
  { name: "profilePicUrl", maxCount: 1 },
]);
export const contributorUploadFields = personUploadFields;

export const certificateUploadFields = dynamicFields([
  { name: "mediaUrl", maxCount: 1 },
]);

export const experienceUploadFields = dynamicFields([
  { name: "iconUrl", maxCount: 1 },
  { name: "mediaUrls", maxCount: 10 },
  { name: "certificateUrls", maxCount: 10 },
]);

export const siteConfigUploadFields = dynamicFields([
  { name: "pfp", maxCount: 1 },
  { name: "pfpUrl", maxCount: 1 },
  { name: "image", maxCount: 1 },
  { name: "resume", maxCount: 1 },
  { name: "resumeFile", maxCount: 1 },
  { name: "resumePdf", maxCount: 1 },
  { name: "pdf", maxCount: 1 },
]);

const pdfOnlyFileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback
): void => {
  const isPdf =
    file.mimetype === "application/pdf" || /\.pdf$/i.test(file.originalname);
  if (isPdf) {
    cb(null, true);
  } else {
    const err = new Error(
      `Unsupported file type: ${file.mimetype} (${file.originalname}). Only PDF files are allowed.`
    ) as Error & { statusCode?: number };
    err.statusCode = 400;
    cb(err);
  }
};

const RESUME_ONLY_FIELDS: readonly multer.Field[] = [
  { name: "resume", maxCount: 1 },
  { name: "resumeFile", maxCount: 1 },
  { name: "resumePdf", maxCount: 1 },
  { name: "pdf", maxCount: 1 },
  { name: "file", maxCount: 1 },
];

export const resumeUploadFields = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const resumeLimit = getResumeMaxFileSizeLimit();
  req.uploadTransportMaxMb = resumeLimit.maxMb;
  req.uploadFieldMaxMb = resumeLimit.maxMb;

  const instance = multer({
    storage,
    fileFilter: pdfOnlyFileFilter,
    limits: { fileSize: resumeLimit.maxBytes },
  });

  instance.fields(RESUME_ONLY_FIELDS)(req, res, (err?: unknown) => {
    if (err) {
      next(err);
      return;
    }
    next();
  });
};


// ---------------------------------------------------------------------------
// Cloudinary upload helpers
// ---------------------------------------------------------------------------

export interface CloudinaryUploadOptions {
  folder: string;
  resource_type: "image" | "video" | "raw" | "auto";
  public_id?: string;
  access_mode?: "public" | "authenticated";
  overwrite?: boolean;
}

/** Minimal shape of a resource returned by cloudinary.search.execute() */
interface CloudinarySearchResource {
  public_id: string;
  folder: string;
  resource_type: string;
}

/** Shape of the object returned by cloudinary.search...execute() */
interface CloudinarySearchResult {
  resources: CloudinarySearchResource[];
  total_count: number;
}

export const uploadBufferToCloudinary = (
  buffer: Buffer,
  options: CloudinaryUploadOptions
): Promise<UploadApiResponse> => {
  return new Promise<UploadApiResponse>((resolve, reject) => {
    const sanitizedPublicId = options.public_id
      ? sanitizeResumePublicId(options.public_id)
      : undefined;

    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: options.folder,
        resource_type: options.resource_type,
        overwrite: options.overwrite !== undefined ? options.overwrite : false,
        ...(sanitizedPublicId ? { public_id: sanitizedPublicId } : {}),
        ...(options.access_mode ? { access_mode: options.access_mode } : {}),
      },
      (error, result) => {
        if (error || !result) {
          return reject(error || new Error("Cloudinary upload failed with empty result"));
        }
        resolve(result);
      }
    );

    Readable.from(buffer).pipe(uploadStream);
  });
};

// ---------------------------------------------------------------------------
// Slug derivation
// ---------------------------------------------------------------------------

/**
 * Derive a URL‑safe slug from req.body.slug or req.body.title.
 * Returns null when neither field is available (profile fallback case).
 */
const deriveSlug = (body: Record<string, unknown>): string | null => {
  if (typeof body.slug === "string" && body.slug.trim()) {
    return body.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
  }
  if (typeof body.title === "string" && body.title.trim()) {
    return body.title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
  }
  return null;
};

// ---------------------------------------------------------------------------
// Unique naming
// ---------------------------------------------------------------------------

/**
 * Generate a unique public_id by appending a short unique suffix (timestamp + random) to the base.
 * Format: {base}_{timestamp}_{random}
 * Avoids eventual consistency races in Cloudinary Search API and prevents ID collisions.
 */
export const getUniquePublicId = (base: string): string => {
  const timestamp = Date.now();
  const random = Math.random().toString(36).substring(2, 8);
  return `${base}_${timestamp}_${random}`;
};

/** Per‑request cache: folder → array of existing public_id strings (or null on error). */
type FolderCache = Map<string, string[] | null>;

/**
 * Retained for backward compatibility. Uses unique suffix naming.
 */
export const getNextPublicId = async (
  _cache?: unknown,
  _folder?: string,
  base: string = "asset"
): Promise<string> => {
  return getUniquePublicId(base);
};

/**
 * Determine the next sequential public_id for a resume PDF in portfolio/site_config/resume.
 * Naming convention: resume_date_{num} where {num} increments based on existing files,
 * or falls back to resume_date_{timestamp} on search failure / error.
 * Extensions are excluded from public_id values, and pre-existing extensions
 * on base or discovered public IDs are stripped.
 */
export const getNextResumePublicId = async (
  cache: FolderCache,
  folder: string = "portfolio/site_config/resume",
  base: string = "resume_date"
): Promise<string> => {
  const cleanBase = stripExtension(base) || "resume_date";

  if (!cache.has(folder)) {
    try {
      const result: CloudinarySearchResult = (await cloudinary.search
        .expression(`folder:${folder}`)
        .max_results(500)
        .execute()) as CloudinarySearchResult;

      cache.set(
        folder,
        result.resources.map((r) => r.public_id)
      );
    } catch {
      cache.set(folder, null);
    }
  }

  const existing = cache.get(folder);

  if (Array.isArray(existing)) {
    const prefix = `${folder}/${cleanBase}_`;
    const numbers = existing
      .filter((id) => id.startsWith(prefix) || id.includes(`/${cleanBase}_`))
      .map((id) => {
        const lastPart = id.split("/").pop() || "";
        const cleanLastPart = stripExtension(lastPart);
        const match = cleanLastPart.match(new RegExp(`^${escapeRegex(cleanBase)}_(\\d+)$`, "i"));
        if (match) {
          const num = parseInt(match[1], 10);
          return Number.isNaN(num) ? 0 : num;
        }
        return 0;
      });

    const next = numbers.length > 0 ? Math.max(...numbers) + 1 : 1;
    const publicId = `${cleanBase}_${next}`;

    existing.push(`${folder}/${publicId}`);

    return publicId;
  }

  return `${cleanBase}_${Date.now()}`;
};

// ---------------------------------------------------------------------------
// Folder determination
// ---------------------------------------------------------------------------

/**
 * Sanitizes a version tag for safe use in Cloudinary folder paths.
 * 1. Trims and lowercases.
 * 2. Replaces any characters other than [a-z0-9._-] with hyphens.
 * 3. Collapses consecutive dots into a hyphen to prevent directory traversal (e.g. "..").
 * 4. Collapses multiple hyphens into a single hyphen.
 * 5. Strips leading and trailing dots and hyphens.
 * 6. Truncates to max 64 characters and strips any trailing dots/hyphens.
 * Dots are preserved for standard semver tags (e.g. "v1.0.0" -> "v1.0.0").
 */
export const sanitizeVersionTag = (tag: string): string => {
  if (!tag || typeof tag !== "string") {
    return "";
  }
  return tag
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64)
    .replace(/^[.-]+|[.-]+$/g, "");
};

interface FolderInfo {
  folder: string;
  base: string;
}

const getFolderInfo = (
  reqPath: string,
  slug: string | null,
  mediaType: "images" | "videos" | "models" | "gallery",
  versionTag?: string
): FolderInfo => {
  // Keep profile uploads tied to known profile endpoints. Substring matching
  // also classifies project slugs such as `/profile-site` as profile assets.
  const normalizedPath = reqPath.replace(/\/$/, "");
  const isProfile = normalizedPath === "/profile" || normalizedPath === "/profile/config";

  if (isProfile) {
    return {
      folder: `portfolio/profile/${mediaType}`,
      base: "profile",
    };
  }

  if (!slug) {
    return {
      folder: `portfolio/projects/misc/${mediaType}`,
      base: "misc",
    };
  }

  if (mediaType === "gallery") {
    if (reqPath.includes("/versions") && versionTag) {
      const safeVersionTag = sanitizeVersionTag(versionTag);
      if (safeVersionTag) {
        return {
          folder: `portfolio/projects/${slug}/${safeVersionTag}/gallery`,
          base: slug,
        };
      }
    }
    return {
      folder: `portfolio/projects/${slug}/gallery`,
      base: slug,
    };
  }

  if (reqPath.includes("/versions") && versionTag) {
    const safeVersionTag = sanitizeVersionTag(versionTag);
    if (safeVersionTag) {
      return {
        folder: `portfolio/projects/${slug}/${safeVersionTag}/${mediaType}`,
        base: slug,
      };
    }
  }

  return {
    folder: `portfolio/projects/${slug}/${mediaType}`,
    base: slug,
  };
};

// ---------------------------------------------------------------------------
// Main media processing middleware
// ---------------------------------------------------------------------------

type MulterFilesMap = Record<string, Express.Multer.File[]>;

export const hasUploadedResumeFile = (req: Request): boolean => {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  return Boolean(
    files &&
      ((Array.isArray(files.resume) && files.resume.length > 0) ||
        (Array.isArray(files.resumeFile) && files.resumeFile.length > 0) ||
        (Array.isArray(files.resumePdf) && files.resumePdf.length > 0) ||
        (Array.isArray(files.pdf) && files.pdf.length > 0) ||
        (Array.isArray(files.file) && files.file.length > 0))
  );
};

export const cleanupUploadedResume = async (req: Request): Promise<void> => {
  try {
    if (
      typeof req.uploadedResumePublicId === "string" &&
      req.uploadedResumePublicId.trim()
    ) {
      const publicId = sanitizeResumePublicId(req.uploadedResumePublicId.trim());
      req.uploadedResumePublicId = undefined;
      if (req.body && typeof req.body === "object") {
        req.body.resumePublicId = "";
      }
      await cloudinary.uploader.destroy(publicId);
    }
  } catch {
    // Best-effort cleanup: safely swallow error so original API response or error is preserved
  }
};

export const cleanupUploadedVersionMedia = async (req: Request): Promise<void> => {
  if (req.uploadedMediaAssets && req.uploadedMediaAssets.length > 0) {
    const remainingAssets: Array<{ publicId: string; resourceType: "image" | "video" | "raw" | "auto" }> = [];
    const assets = [...req.uploadedMediaAssets];
    for (const asset of assets) {
      try {
        await cloudinary.uploader.destroy(asset.publicId, {
          resource_type: asset.resourceType,
        });
      } catch (err) {
        remainingAssets.push(asset);
        console.error(`Failed to destroy Cloudinary asset '${asset.publicId}':`, err);
      }
    }
    req.uploadedMediaAssets = remainingAssets;
  }
};

export const attachRollbackOnFailure = (req: Request, res: Response): void => {
  const customRes = res as unknown as { _rollbackHookAttached?: boolean };
  if (customRes._rollbackHookAttached) {
    return;
  }
  customRes._rollbackHookAttached = true;

  res.on("finish", async () => {
    if (res.statusCode >= 400) {
      await cleanupUploadedVersionMedia(req);
      await cleanupUploadedResume(req);
    }
  });
};

export const processMediaUploads = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.files) {
      return next();
    }

    const files = req.files as MulterFilesMap;
    const body = req.body as Record<string, unknown>;
    const isVersionUpload = req.path.includes("/versions");
    const routeSlug = typeof req.params.slug === "string" ? req.params.slug : null;
    const slug = routeSlug
      ? routeSlug.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || null
      : deriveSlug(body);

    let versionTag: string | undefined =
      typeof body.versionTag === "string" && body.versionTag.trim()
        ? body.versionTag.trim()
        : undefined;

    if (isVersionUpload) {
      if (!slug) {
        res.status(400).json({
          success: false,
          message: "Project slug is required for version media uploads",
        });
        return;
      }

      const isGalleryUpload = req.path.includes("/gallery");
      const rawVersionId =
        typeof req.params.versionId === "string" ? req.params.versionId.trim() : undefined;

      if (rawVersionId) {
        if (!Types.ObjectId.isValid(rawVersionId)) {
          res.status(400).json({
            success: false,
            message: "Invalid identifier format",
          });
          return;
        }

        const projectDoc = await Project.findOne({ slug });
        if (!projectDoc) {
          res.status(404).json({
            success: false,
            message: `Project not found with slug: ${slug}`,
          });
          return;
        }

        const storedVersion = projectDoc.versions.find(
          (v) => String(v._id) === rawVersionId
        );
        if (!storedVersion) {
          res.status(404).json({
            success: false,
            message: `Version not found with id: ${rawVersionId}`,
          });
          return;
        }

        if (isGalleryUpload || !versionTag) {
          versionTag = storedVersion.versionTag;
        }
      }

      if (!versionTag) {
        res.status(400).json({
          success: false,
          message: "Version tag is required for version media uploads",
        });
        return;
      }

      const safeVersionTag = sanitizeVersionTag(versionTag);
      if (!safeVersionTag) {
        res.status(400).json({
          success: false,
          message: "Invalid version tag for version media uploads",
        });
        return;
      }
      versionTag = safeVersionTag;
    }

    const allowedImageMimes = [
      "image/jpeg",
      "image/jpg",
      "image/png",
      "image/webp",
      "image/gif",
    ];
    const isAllowedImage = (file: Express.Multer.File) =>
      file.mimetype.toLowerCase() !== "image/svg+xml" &&
      !/\.svg$/i.test(file.originalname) &&
      (file.mimetype.startsWith("image/") || allowedImageMimes.includes(file.mimetype));

    if (
      (files.galleryImages && files.galleryImages.length > 0) ||
      (files.galleryImage && files.galleryImage.length > 0)
    ) {
      if (!slug) {
        await cleanupUploadedVersionMedia(req);
        res.status(400).json({
          success: false,
          message: "Project slug is required for gallery media uploads",
        });
        return;
      }
    }

    const resolveFolder = (mediaType: "images" | "videos" | "models" | "gallery") =>
      getFolderInfo(req.path, slug, mediaType, isVersionUpload ? versionTag : undefined);

    if (!req.uploadedMediaAssets) {
      req.uploadedMediaAssets = [];
    }

    // 1. Process Image upload
    if (files.image && files.image.length > 0) {
      const imageFile = files.image[0];
      const { folder, base } = resolveFolder("images");
      const publicId = getUniquePublicId(base);

      const result = await uploadBufferToCloudinary(imageFile.buffer, {
        folder,
        resource_type: "image",
        public_id: publicId,
      });
      req.body.image = result.secure_url;
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "image",
      });
    }

    // 2. Process Video Demo upload
    if (files.videoDemo && files.videoDemo.length > 0) {
      const videoFile = files.videoDemo[0];
      const { folder, base } = resolveFolder("videos");
      const publicId = getUniquePublicId(base);

      const result = await uploadBufferToCloudinary(videoFile.buffer, {
        folder,
        resource_type: "video",
        public_id: publicId,
      });
      req.body.videoDemo = result.secure_url;
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "video",
      });
    }

    // 3. Process Raw 3D Model upload (.glb / .gltf)
    if (files.threeDModel && files.threeDModel.length > 0) {
      const threeDResult = parseAndValidateThreeDModel(req.body.threeDModel);
      if (threeDResult.error) {
        await cleanupUploadedVersionMedia(req);
        res.status(400).json({ success: false, message: threeDResult.error });
        return;
      }

      const modelFile = files.threeDModel[0];
      const { folder, base } = resolveFolder("models");
      const publicId = getUniquePublicId(base);

      const result = await uploadBufferToCloudinary(modelFile.buffer, {
        folder,
        resource_type: "raw",
        public_id: publicId,
      });

      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "raw",
      });

      const parsedThreeDModel = threeDResult.value ?? {};
      req.body.threeDModel = {
        ...parsedThreeDModel,
        fileUrl: result.secure_url,
        initialRotation: parsedThreeDModel.initialRotation ?? [0, 0, 0],
        enableExplodedView: parsedThreeDModel.enableExplodedView ?? false,
      };
    }

    // 4. Process Gallery Images upload
    if (files.galleryImages && files.galleryImages.length > 0) {
      const { folder, base } = resolveFolder("gallery");
      const uploadedGalleryFiles: Array<{ url: string }> = [];
      for (const galleryFile of files.galleryImages) {
        if (!isAllowedImage(galleryFile)) {
          await cleanupUploadedVersionMedia(req);
          res.status(400).json({
            success: false,
            message: `Only image files are allowed for gallery: ${galleryFile.mimetype} (${galleryFile.originalname})`,
          });
          return;
        }

        const publicId = getUniquePublicId(base);
        const result = await uploadBufferToCloudinary(galleryFile.buffer, {
          folder,
          resource_type: "image",
          public_id: publicId,
        });
        uploadedGalleryFiles.push({ url: result.secure_url });
        req.uploadedMediaAssets.push({
          publicId: result.public_id,
          resourceType: "image",
        });
      }
      req.galleryUploadedFiles = uploadedGalleryFiles;
    }

    // 5. Process Single Gallery Image upload (for PUT update)
    if (files.galleryImage && files.galleryImage.length > 0) {
      const galleryFile = files.galleryImage[0];
      if (!isAllowedImage(galleryFile)) {
        await cleanupUploadedVersionMedia(req);
        res.status(400).json({
          success: false,
          message: `Only image files are allowed for gallery: ${galleryFile.mimetype} (${galleryFile.originalname})`,
        });
        return;
      }

      const { folder, base } = resolveFolder("gallery");
      const publicId = getUniquePublicId(base);
      const result = await uploadBufferToCloudinary(galleryFile.buffer, {
        folder,
        resource_type: "image",
        public_id: publicId,
      });
      req.body.galleryImage = result.secure_url;
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "image",
      });
    }

    if (req.uploadedMediaAssets && req.uploadedMediaAssets.length > 0) {
      attachRollbackOnFailure(req, res);
    }

    next();
  } catch (error) {
    await cleanupUploadedVersionMedia(req);
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Skills, Certificates & Experiences Upload Helpers & Processors
// ---------------------------------------------------------------------------

export const deriveSkillName = (name: unknown): string => {
  if (typeof name === "string" && name.trim()) {
    return name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "");
  }
  return "skill";
};

export const derivePersonName = (name: unknown): string => {
  if (typeof name === "string" && name.trim()) {
    return name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "");
  }
  return "person";
};
export const deriveContributorName = derivePersonName;

export const deriveCertPublicId = (
  organization: unknown,
  title: unknown,
  dateOrYear?: unknown
): string => {
  const orgSlug =
    typeof organization === "string" && organization.trim()
      ? organization.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/(^_+|_+$)+/g, "")
      : "org";
  const titleSlug =
    typeof title === "string" && title.trim()
      ? title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/(^_+|_+$)+/g, "")
      : "cert";
  const textToScan = `${typeof title === "string" ? title : ""} ${typeof dateOrYear === "string" ? dateOrYear : ""}`;
  const yearMatch = textToScan.match(/\b(19\d\d|20\d\d)\b/);
  const year = yearMatch ? yearMatch[1] : new Date().getFullYear().toString();
  return `${orgSlug}_${titleSlug}_${year}`.replace(/_+/g, "_");
};

export const deriveExperienceOrg = (org: unknown): string => {
  if (typeof org === "string" && org.trim()) {
    return org
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "");
  }
  return "organization";
};

export const processSkillUploads = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.files) {
      return next();
    }

    const files = req.files as MulterFilesMap;
    if (files.logoUrl && files.logoUrl.length > 0) {
      const file = files.logoUrl[0];

      let rawName = req.body.name;
      const paramId = typeof req.params.id === "string" ? req.params.id : undefined;
      if (
        (!rawName || !String(rawName).trim()) &&
        paramId &&
        Types.ObjectId.isValid(paramId)
      ) {
        try {
          const storedSkill = await Skill.findById(paramId);
          if (storedSkill && (storedSkill as { name?: string }).name) {
            rawName = (storedSkill as { name?: string }).name;
          }
        } catch {
          // Ignore and fall back
        }
      }

      const skillName = deriveSkillName(rawName);
      const folder = `portfolio/skills/${skillName}`;
      const publicId = getUniquePublicId(skillName);

      if (!req.uploadedMediaAssets) {
        req.uploadedMediaAssets = [];
      }

      const result = await uploadBufferToCloudinary(file.buffer, {
        folder,
        resource_type: "image",
        public_id: publicId,
      });

      req.body.logoUrl = result.secure_url;
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "image",
      });
      attachRollbackOnFailure(req, res);
    }

    next();
  } catch (error) {
    await cleanupUploadedVersionMedia(req);
    next(error);
  }
};

export const processPersonUploads = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.files) {
      return next();
    }

    const files = req.files as MulterFilesMap;
    if (files.profilePicUrl && files.profilePicUrl.length > 0) {
      const file = files.profilePicUrl[0];

      const allowedImageMimes = [
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
        "image/gif",
      ];
      const isAllowedImage =
        file.mimetype.toLowerCase() !== "image/svg+xml" &&
        !/\.svg$/i.test(file.originalname) &&
        (file.mimetype.startsWith("image/") || allowedImageMimes.includes(file.mimetype));

      if (!isAllowedImage) {
        await cleanupUploadedVersionMedia(req);
        res.status(400).json({
          success: false,
          message: `Unsupported file type for person picture: ${file.mimetype}. Allowed types: images only.`,
        });
        return;
      }

      let rawName = req.body.name;
      const paramId = typeof req.params.id === "string" ? req.params.id : undefined;
      if (
        (!rawName || !String(rawName).trim()) &&
        paramId &&
        Types.ObjectId.isValid(paramId)
      ) {
        try {
          const storedPerson = await Person.findById(paramId);
          if (storedPerson && (storedPerson as { name?: string }).name) {
            rawName = (storedPerson as { name?: string }).name;
          }
        } catch {
          // Ignore and fall back
        }
      }

      const personName = derivePersonName(rawName);
      const folder = `portfolio/people/${personName}`;
      const publicId = getUniquePublicId(personName);

      if (!req.uploadedMediaAssets) {
        req.uploadedMediaAssets = [];
      }

      const result = await uploadBufferToCloudinary(file.buffer, {
        folder,
        resource_type: "image",
        public_id: publicId,
      });

      req.body.profilePicUrl = result.secure_url;
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "image",
      });
      attachRollbackOnFailure(req, res);
    }

    next();
  } catch (error) {
    await cleanupUploadedVersionMedia(req);
    next(error);
  }
};
export const processContributorUploads = processPersonUploads;

export const processCertificateUploads = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.files) {
      return next();
    }

    const files = req.files as MulterFilesMap;
    if (files.mediaUrl && files.mediaUrl.length > 0) {
      const file = files.mediaUrl[0];

      let rawOrg = req.body.organization;
      let rawTitle = req.body.title;
      let rawDate = req.body.date;
      const paramId = typeof req.params.id === "string" ? req.params.id : undefined;

      if ((!rawTitle || !rawOrg) && paramId) {
        try {
          const storedCert = await Certificate.findById(paramId);
          if (storedCert) {
            const certObj = storedCert as { organization?: string; title?: string; date?: string };
            if (!rawOrg && certObj.organization) rawOrg = certObj.organization;
            if (!rawTitle && certObj.title) rawTitle = certObj.title;
            if (!rawDate && certObj.date) rawDate = certObj.date;
          }
        } catch {
          // Ignore and fall back
        }
      }

      const certBase = deriveCertPublicId(
        rawOrg,
        rawTitle,
        rawDate
      );
      const folder = "portfolio/certificate";
      const publicId = getUniquePublicId(certBase);

      const result = await uploadBufferToCloudinary(file.buffer, {
        folder,
        resource_type: "image",
        public_id: publicId,
      });
      req.body.mediaUrl = result.secure_url;
      if (!req.uploadedMediaAssets) {
        req.uploadedMediaAssets = [];
      }
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "image",
      });
      attachRollbackOnFailure(req, res);
    }

    next();
  } catch (error) {
    await cleanupUploadedVersionMedia(req);
    next(error);
  }
};

export const processExperienceUploads = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.files) {
      return next();
    }

    const files = req.files as MulterFilesMap;
    const rawParamOrg = typeof req.params.organization === "string"
      ? decodeURIComponent(req.params.organization).trim()
      : undefined;
    let rawTag = typeof req.body.tag === "string" ? req.body.tag.trim() : "";
    let rawOrg = typeof req.body.organization === "string"
      ? req.body.organization.trim()
      : (rawParamOrg || "");

    if ((!rawOrg || !rawTag) && (rawParamOrg || req.params.id)) {
      try {
        const query = rawParamOrg
          ? { organization: { $regex: new RegExp(`^${escapeRegex(rawParamOrg)}$`, "i") } }
          : { _id: req.params.id };
        const expDoc = await Experience.findOne(query);
        if (expDoc) {
          if (!rawOrg) rawOrg = expDoc.organization;
          if (!rawTag) rawTag = expDoc.tag;
        }
      } catch {
        // Fall back to defaults
      }
    }

    const tag = rawTag === "extracurricular" ? "extracurricular" : "focus";
    const orgSlug = deriveExperienceOrg(rawOrg);

    // 1. Process Icon upload
    if (files.iconUrl && files.iconUrl.length > 0) {
      const iconFile = files.iconUrl[0];
      const folder = `portfolio/experiences/${tag}/${orgSlug}/icons`;
      const result = await uploadBufferToCloudinary(iconFile.buffer, {
        folder,
        resource_type: "image",
        public_id: "experience_icon",
      });
      req.body.iconUrl = result.secure_url;
      if (!req.uploadedMediaAssets) {
        req.uploadedMediaAssets = [];
      }
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "image",
      });
    }

    // 2. Process Media uploads
    if (files.mediaUrls && files.mediaUrls.length > 0) {
      const folder = `portfolio/experiences/${tag}/${orgSlug}/media`;
      const uploadedMediaUrls: string[] = [];
      for (const mediaFile of files.mediaUrls) {
        const publicId = getUniquePublicId("experience_media");
        const result = await uploadBufferToCloudinary(mediaFile.buffer, {
          folder,
          resource_type: "image",
          public_id: publicId,
        });
        uploadedMediaUrls.push(result.secure_url);
        if (!req.uploadedMediaAssets) {
          req.uploadedMediaAssets = [];
        }
        req.uploadedMediaAssets.push({
          publicId: result.public_id,
          resourceType: "image",
        });
      }
      req.body.uploadedMediaUrls = uploadedMediaUrls;
    }

    // 3. Process Certificate uploads
    if (files.certificateUrls && files.certificateUrls.length > 0) {
      const folder = `portfolio/experiences/${tag}/${orgSlug}/certificates`;
      const uploadedCertificateUrls: string[] = [];
      for (const certFile of files.certificateUrls) {
        const publicId = getUniquePublicId("experience_certificate");
        const result = await uploadBufferToCloudinary(certFile.buffer, {
          folder,
          resource_type: "image",
          public_id: publicId,
        });
        uploadedCertificateUrls.push(result.secure_url);
        if (!req.uploadedMediaAssets) {
          req.uploadedMediaAssets = [];
        }
        req.uploadedMediaAssets.push({
          publicId: result.public_id,
          resourceType: "image",
        });
      }
      req.body.uploadedCertificateUrls = uploadedCertificateUrls;
    }

    if (req.uploadedMediaAssets && req.uploadedMediaAssets.length > 0) {
      attachRollbackOnFailure(req, res);
    }

    next();
  } catch (error) {
    await cleanupUploadedVersionMedia(req);
    next(error);
  }
};

/**
 * Validate that a buffer contains genuine PDF content by checking for the
 * %PDF- magic bytes signature within the header (per ISO 32000-1 specification).
 */
export const isPdfBuffer = (buffer: Buffer): boolean => {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 5) {
    return false;
  }
  const headerSlice = buffer.subarray(0, Math.min(buffer.length, 1024));
  return headerSlice.indexOf("%PDF-") !== -1;
};

const MAX_RESUME_ID_RETRIES = 3;

const isCloudinaryDuplicateError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false;
  const e = err as { http_code?: number; statusCode?: number; message?: string };
  if (e.http_code === 409 || e.statusCode === 409) return true;
  return typeof e.message === "string" && /already exists|duplicate/i.test(e.message);
};

const uploadResumeBufferWithUniqueId = async (
  buffer: Buffer,
  folder: string
): Promise<UploadApiResponse> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_RESUME_ID_RETRIES; attempt++) {
    const publicId = getUniquePublicId("resume_date");
    try {
      return await uploadBufferToCloudinary(buffer, {
        folder,
        resource_type: "auto",
        overwrite: false,
        public_id: publicId,
      });
    } catch (error) {
      lastError = error;
      if (!isCloudinaryDuplicateError(error) || attempt === MAX_RESUME_ID_RETRIES - 1) {
        throw error;
      }
    }
  }
  throw lastError;
};

export const processSiteConfigUploads = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.files) {
      return next();
    }

    const files = req.files as MulterFilesMap;

    // 1. Process Profile Picture upload
    const pfpFile =
      (files.pfp && files.pfp[0]) ||
      (files.pfpUrl && files.pfpUrl[0]) ||
      (files.image && files.image[0]);

    if (pfpFile) {
      const publicId = `pfp_${Date.now()}`;
      const folder = "portfolio/site_config";
      const result = await uploadBufferToCloudinary(pfpFile.buffer, {
        folder,
        resource_type: "image",
        public_id: publicId,
      });
      req.body.pfpUrl = result.secure_url;
      req.body.pfpPublicId = result.public_id;
      if (!req.uploadedMediaAssets) {
        req.uploadedMediaAssets = [];
      }
      req.uploadedMediaAssets.push({
        publicId: result.public_id,
        resourceType: "image",
      });
      attachRollbackOnFailure(req, res);
    }

    // 2. Process Resume PDF upload
    const resumeFile =
      (files.resume && files.resume[0]) ||
      (files.resumeFile && files.resumeFile[0]) ||
      (files.resumePdf && files.resumePdf[0]) ||
      (files.pdf && files.pdf[0]);

    if (resumeFile) {
      // Never allow client-supplied resumePublicId to reach cleanupUploadedResume
      if (req.body && typeof req.body === "object") {
        delete req.body.resumePublicId;
      }
      req.uploadedResumePublicId = undefined;

      if (!isPdfBuffer(resumeFile.buffer)) {
        await cleanupUploadedVersionMedia(req);
        const err = new Error(
          "Invalid file content: only PDF files are allowed for resume upload"
        ) as Error & { statusCode?: number };
        err.statusCode = 400;
        return next(err);
      }

      const folder = "portfolio/site_config/resume";
      const result = await uploadResumeBufferWithUniqueId(resumeFile.buffer, folder);
      const rawBaseName = path
        .basename(resumeFile.originalname || "resume.pdf")
        .replace(/[^\w.\- ]+/g, "_")
        .trim();
      const sanitizedName = sanitizeResumeFilename(rawBaseName) || "resume.pdf";
      const cleanPublicId = sanitizeResumePublicId(result.public_id);

      req.uploadedResumePublicId = cleanPublicId;
      req.body.resumeUrl = sanitizeResumeUrl(result.secure_url);
      req.body.resumePublicId = cleanPublicId;
      req.body.resumeFileName = sanitizedName;
    }

    if (pfpFile || resumeFile) {
      attachRollbackOnFailure(req, res);
    }

    next();
  } catch (error) {
    await cleanupUploadedVersionMedia(req);
    await cleanupUploadedResume(req);
    next(error);
  }
};

export const processResumeUpload = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.files) {
      return next();
    }

    const files = req.files as MulterFilesMap;
    const resumeFile =
      (files.resume && files.resume[0]) ||
      (files.resumeFile && files.resumeFile[0]) ||
      (files.resumePdf && files.resumePdf[0]) ||
      (files.pdf && files.pdf[0]) ||
      (files.file && files.file[0]);

    if (!resumeFile) {
      return next();
    }

    // Never allow client-supplied resumePublicId (or spoofed URL/filename) to survive or trigger cleanup
    if (req.body && typeof req.body === "object") {
      delete req.body.resumePublicId;
      delete req.body.resumeUrl;
      delete req.body.resumeFileName;
    }
    req.uploadedResumePublicId = undefined;

    if (!isPdfBuffer(resumeFile.buffer)) {
      const err = new Error(
        "Invalid file content: only PDF files are allowed for resume upload"
      ) as Error & { statusCode?: number };
      err.statusCode = 400;
      return next(err);
    }

    const folder = "portfolio/site_config/resume";
    const result = await uploadResumeBufferWithUniqueId(resumeFile.buffer, folder);

    const rawBaseName = path.basename(resumeFile.originalname || "resume.pdf")
      .replace(/[^\w.\- ]+/g, "_")
      .trim();
    const sanitizedName = sanitizeResumeFilename(rawBaseName) || "resume.pdf";
    const cleanPublicId = sanitizeResumePublicId(result.public_id);

    req.uploadedResumePublicId = cleanPublicId;
    req.body.resumeUrl = sanitizeResumeUrl(result.secure_url);
    req.body.resumePublicId = cleanPublicId;
    req.body.resumeFileName = sanitizedName;

    attachRollbackOnFailure(req, res);
    next();
  } catch (error) {
    await cleanupUploadedResume(req);
    next(error);
  }
};


