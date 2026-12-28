import path from "path";
import mongoose from "mongoose";
import { Request, Response, NextFunction } from "express";
import cloudinary from "../config/cloudinary";
import { SiteConfig, IPfpItem, ISiteConfig } from "../models/SiteConfig";
import { SocialLink } from "../models/SocialLink";
import {
  sanitizeResumePublicId,
  hasUploadedResumeFile,
  cleanupUploadedResume,
} from "../middlewares/uploadMiddleware";
import {
  isValidHttpUrl,
  sanitizeResumeFilename,
  sanitizeResumeUrl,
} from "../utils/stringUtils";

export { hasUploadedResumeFile, cleanupUploadedResume };

export interface ResumeMeta {
  url: string | null;
  fileName: string;
  updatedAt: string | null;
}

export const formatResumeMeta = (
  config: (Partial<ISiteConfig> & Record<string, unknown>) | null
): ResumeMeta => {
  if (!config) {
    return {
      url: null,
      fileName: "resume.pdf",
      updatedAt: null,
    };
  }

  const rawUrl =
    typeof config.resumeUrl === "string" && config.resumeUrl.trim()
      ? config.resumeUrl.trim()
      : typeof config.resumeDriveUrl === "string" && config.resumeDriveUrl.trim()
        ? config.resumeDriveUrl.trim()
        : null;

  const fileName =
    typeof config.resumeFileName === "string" && config.resumeFileName.trim()
      ? config.resumeFileName.trim()
      : "resume.pdf";

  const rawTimestamp = config.resumeUpdatedAt ?? config.updatedAt;
  const updatedAt =
    rawUrl && rawTimestamp ? new Date(rawTimestamp as Date | string).toISOString() : null;

  return {
    url: rawUrl,
    fileName,
    updatedAt,
  };
};

export const loadPublicConnectAndConfig = async (): Promise<{
  config: (Record<string, unknown> & { resumeUrl: string | null }) | null;
  socials: Array<Record<string, unknown>>;
  resume: ResumeMeta;
}> => {
  const [rawConfig, rawSocials] = await Promise.all([
    SiteConfig.findOne().lean(),
    SocialLink.find({ visible: true }).sort({ order: 1, createdAt: 1 }).lean(),
  ]);

  const socials = (Array.isArray(rawSocials) ? rawSocials : []).map((doc) => {
    const plain = doc as unknown as Record<string, unknown>;
    return {
      ...plain,
      id: plain._id !== undefined ? String(plain._id) : plain.id,
      ...(plain.subaddress !== undefined ? { subaddress: plain.subaddress } : { subaddress: "" }),
    };
  });

  if (!rawConfig) {
    return {
      config: null,
      socials,
      resume: formatResumeMeta(null),
    };
  }

  const normalized = { ...(rawConfig as unknown as Record<string, unknown>) };
  if (
    !normalized.resumeUrl &&
    typeof normalized.resumeDriveUrl === "string" &&
    normalized.resumeDriveUrl
  ) {
    normalized.resumeUrl = normalized.resumeDriveUrl;
  }
  const resumeUrl =
    typeof normalized.resumeUrl === "string" && normalized.resumeUrl.trim()
      ? normalized.resumeUrl.trim()
      : null;
  normalized.resumeUrl = resumeUrl;

  const resume = formatResumeMeta(normalized as Partial<ISiteConfig> & Record<string, unknown>);
  return {
    config: normalized as Record<string, unknown> & { resumeUrl: string | null },
    socials,
    resume,
  };
};

export type SaveUploadedResumeResult =
  | {
      ok: true;
      updatedConfig: ISiteConfig;
      resume: ResumeMeta;
      resumeUrl: string;
      resumePublicId: string | null;
      resumeFileName: string;
      resumeUpdatedAt: Date;
    }
  | {
      ok: false;
      status: 400 | 404;
      message: string;
    };

export const saveUploadedResumeToSiteConfig = async (
  req: Request
): Promise<SaveUploadedResumeResult> => {
  const hasUploadedResume = hasUploadedResumeFile(req);

  if (!hasUploadedResume || !req.body.resumeUrl) {
    await cleanupUploadedResume(req);
    return {
      ok: false,
      status: 400,
      message:
        "No resume PDF file uploaded. Accepted multipart fields: resume, resumeFile, resumePdf, pdf, file",
    };
  }

  const resumeUrl = sanitizeResumeUrl(
    typeof req.body.resumeUrl === "string"
      ? req.body.resumeUrl.trim()
      : String(req.body.resumeUrl)
  );
  const ownedPublicId =
    typeof req.uploadedResumePublicId === "string" && req.uploadedResumePublicId.trim()
      ? sanitizeResumePublicId(req.uploadedResumePublicId.trim())
      : typeof req.body.resumePublicId === "string" && req.body.resumePublicId.trim()
        ? sanitizeResumePublicId(req.body.resumePublicId.trim())
        : null;

  const rawFileName =
    typeof req.body.resumeFileName === "string" && req.body.resumeFileName.trim()
      ? path.basename(req.body.resumeFileName.trim())
      : "resume.pdf";
  const resumeFileName = sanitizeResumeFilename(rawFileName) || "resume.pdf";
  const resumeUpdatedAt = new Date();

  const existingBefore = await SiteConfig.findOne().lean();
  const oldPublicId =
    existingBefore &&
    typeof existingBefore.resumePublicId === "string" &&
    existingBefore.resumePublicId.trim()
      ? sanitizeResumePublicId(existingBefore.resumePublicId.trim())
      : null;

  const setFields: Record<string, unknown> = {
    resumeUrl,
    resumeFileName,
    resumeUpdatedAt,
  };
  if (ownedPublicId) {
    setFields.resumePublicId = ownedPublicId;
  }

  const updatedConfig = await SiteConfig.findOneAndUpdate(
    {},
    { $set: setFields },
    { new: true }
  );

  if (!updatedConfig) {
    await cleanupUploadedResume(req);
    return {
      ok: false,
      status: 404,
      message:
        "Site configuration not found. Create configuration before uploading a resume.",
    };
  }

  // Upload is now persisted; clear rollback handle so nothing destroys the active PDF
  req.uploadedResumePublicId = undefined;

  // Best-effort cleanup of replaced remote asset ONLY after DB update succeeded
  if (oldPublicId && oldPublicId !== ownedPublicId) {
    try {
      await cloudinary.uploader.destroy(oldPublicId);
    } catch {
      // Best-effort remote cleanup so the successful upload response is preserved
    }
  }

  const resume: ResumeMeta = {
    url: resumeUrl,
    fileName: resumeFileName,
    updatedAt: resumeUpdatedAt.toISOString(),
  };

  return {
    ok: true,
    updatedConfig,
    resume,
    resumeUrl,
    resumePublicId: ownedPublicId,
    resumeFileName,
    resumeUpdatedAt,
  };
};

export type DeleteResumeResult =
  | {
      ok: true;
      resume: ResumeMeta;
    }
  | {
      ok: false;
      status: 404;
      message: string;
    };

export const deleteResumeFromSiteConfig = async (): Promise<DeleteResumeResult> => {
  // Clear SiteConfig fields FIRST (including legacy resumeDriveUrl) so a failed
  // Cloudinary destroy or subsequent read never resurrects a deleted resume
  const previousConfig = await SiteConfig.findOneAndUpdate(
    {},
    {
      $set: {
        resumeUrl: null,
        resumePublicId: null,
        resumeFileName: "resume.pdf",
        resumeUpdatedAt: null,
      },
      $unset: {
        resumeDriveUrl: "",
      },
    },
    { new: false, strict: false }
  );

  if (!previousConfig) {
    return {
      ok: false,
      status: 404,
      message: "Site configuration not found.",
    };
  }

  if (
    typeof previousConfig.resumePublicId === "string" &&
    previousConfig.resumePublicId.trim()
  ) {
    try {
      await cloudinary.uploader.destroy(
        sanitizeResumePublicId(previousConfig.resumePublicId.trim())
      );
    } catch {
      // Best-effort remote deletion so clearing the DB record is never blocked
    }
  }

  return {
    ok: true,
    resume: {
      url: null,
      fileName: "resume.pdf",
      updatedAt: null,
    },
  };
};

const parseJobTitles = (input: unknown): string[] | undefined => {
  if (typeof input === "string") {
    try {
      const parsed = JSON.parse(input);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
      if (typeof parsed === "string" && parsed.trim()) {
        return [parsed.trim()];
      }
    } catch {
      return input.split(",").map((s) => s.trim()).filter(Boolean);
    }
  } else if (Array.isArray(input)) {
    return input.map((item) => String(item).trim()).filter(Boolean);
  }
  return undefined;
};

const validateSiteConfigPayload = (
  body: Record<string, unknown>,
  parsedJobTitles: string[] | undefined,
  options: { allowNullResume?: boolean; allowOmittedResume?: boolean } = {}
): string[] => {
  const missing: string[] = [];
  const { name, resumeUrl, statusMessage, bioSummary } = body;

  if (typeof name !== "string" || !name.trim()) missing.push("name");
  if (!Array.isArray(parsedJobTitles) || parsedJobTitles.length === 0) missing.push("jobTitles");
  const isValidNullResume = options.allowNullResume && resumeUrl === null;
  const isValidOmittedResume = options.allowOmittedResume && resumeUrl === undefined;
  if (!isValidNullResume && !isValidOmittedResume && (typeof resumeUrl !== "string" || !resumeUrl.trim())) {
    missing.push("resumeUrl");
  }
  if (typeof statusMessage !== "string" || !statusMessage.trim()) missing.push("statusMessage");
  if (typeof bioSummary !== "string" || !bioSummary.trim()) missing.push("bioSummary");

  return missing;
};

export const getSiteConfig = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { config, socials, resume } = await loadPublicConnectAndConfig();

    if (!config) {
      res.status(404).json({
        success: false,
        message: "Site configuration not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      socials,
      resume,
      data: {
        ...config,
        socials,
        resume,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const createSiteConfig = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const existing = await SiteConfig.findOne();
    if (existing) {
      await cleanupUploadedResume(req);
      res.status(409).json({
        success: false,
        message: "Site configuration already exists. Use PUT to update.",
      });
      return;
    }

    const {
      name,
      pfpUrl,
      pfpPublicId,
      jobTitles,
      resumeUrl,
      resumePublicId,
      statusMessage,
      bioSummary,
    } = req.body;

    const parsedJobTitles = parseJobTitles(jobTitles);
    const missingFields = validateSiteConfigPayload(req.body, parsedJobTitles);

    if (missingFields.length > 0) {
      await cleanupUploadedResume(req);
      res.status(400).json({
        success: false,
        message: `Missing required fields: ${missingFields.join(", ")}`,
      });
      return;
    }

    const cleanResumeUrl = typeof resumeUrl === "string" ? resumeUrl.trim() : "";
    if (!isValidHttpUrl(cleanResumeUrl)) {
      await cleanupUploadedResume(req);
      res.status(400).json({
        success: false,
        message: "resumeUrl must be a valid http or https URL",
      });
      return;
    }

    if (pfpUrl && typeof pfpUrl === "string" && pfpUrl.trim() !== "") {
      if (!isValidHttpUrl(pfpUrl.trim())) {
        await cleanupUploadedResume(req);
        res.status(400).json({
          success: false,
          message: "pfpUrl must be a valid http or https URL",
        });
        return;
      }
    }

    if ((pfpUrl && !pfpPublicId) || (!pfpUrl && pfpPublicId)) {
      await cleanupUploadedResume(req);
      res.status(400).json({
        success: false,
        message: "Both pfpUrl and pfpPublicId must be provided together",
      });
      return;
    }

    const initialHistory: IPfpItem[] = [];
    if (
      typeof pfpUrl === "string" &&
      pfpUrl.trim() &&
      typeof pfpPublicId === "string" &&
      pfpPublicId.trim()
    ) {
      initialHistory.push({
        url: pfpUrl.trim(),
        publicId: pfpPublicId.trim(),
        uploadedAt: new Date(),
      });
    }

    const uploadedResume = hasUploadedResumeFile(req);
    const resumeFileName =
      typeof req.body.resumeFileName === "string" && req.body.resumeFileName.trim()
        ? sanitizeResumeFilename(path.basename(req.body.resumeFileName.trim())) || "resume.pdf"
        : "resume.pdf";

    const config = await SiteConfig.create({
      name: (name as string).trim(),
      ...(typeof pfpUrl === "string" ? { pfpUrl: pfpUrl.trim() } : {}),
      ...(typeof pfpPublicId === "string" ? { pfpPublicId: pfpPublicId.trim() } : {}),
      resumeUrl: (resumeUrl as string).trim(),
      ...(typeof resumePublicId === "string" ? { resumePublicId: sanitizeResumePublicId(resumePublicId.trim()) } : {}),
      ...(uploadedResume ? { resumeFileName, resumeUpdatedAt: new Date() } : {}),
      pfpHistory: initialHistory,
      jobTitles: parsedJobTitles!,
      statusMessage: (statusMessage as string).trim(),
      bioSummary: (bioSummary as string).trim(),
    });

    res.status(201).json({
      success: true,
      message: "Site configuration created successfully",
      data: config,
    });
  } catch (error) {
    await cleanupUploadedResume(req);
    next(error);
  }
};

export const updateSiteConfig = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const {
      name,
      pfpUrl,
      pfpPublicId,
      jobTitles,
      resumeUrl,
      resumePublicId,
      statusMessage,
      bioSummary,
    } = req.body;

    const existingConfig = await SiteConfig.findOne();
    const parsedJobTitles = parseJobTitles(jobTitles);
    const missingFields = validateSiteConfigPayload(req.body, parsedJobTitles, {
      allowNullResume: true,
      allowOmittedResume: Boolean(existingConfig),
    });

    if (missingFields.length > 0) {
      await cleanupUploadedResume(req);
      res.status(400).json({
        success: false,
        message: `Missing required fields: ${missingFields.join(", ")}`,
      });
      return;
    }

    const setFields: Record<string, unknown> = {
      name: (name as string).trim(),
      jobTitles: parsedJobTitles!,
      statusMessage: (statusMessage as string).trim(),
      bioSummary: (bioSummary as string).trim(),
    };
    const unsetFields: Record<string, unknown> = {};

    const uploadedResume = hasUploadedResumeFile(req);

    if (resumeUrl === null) {
      setFields.resumeUrl = null;
      setFields.resumePublicId = null;
      setFields.resumeFileName = "resume.pdf";
      setFields.resumeUpdatedAt = null;
      unsetFields.resumeDriveUrl = "";
    } else if (resumeUrl !== undefined) {
      const cleanResumeUrl = typeof resumeUrl === "string" ? resumeUrl.trim() : "";
      if (!isValidHttpUrl(cleanResumeUrl)) {
        await cleanupUploadedResume(req);
        res.status(400).json({
          success: false,
          message: "resumeUrl must be a valid http or https URL",
        });
        return;
      }
      setFields.resumeUrl = cleanResumeUrl;
      if (uploadedResume) {
        setFields.resumeFileName =
          typeof req.body.resumeFileName === "string" && req.body.resumeFileName.trim()
            ? sanitizeResumeFilename(path.basename(req.body.resumeFileName.trim())) || "resume.pdf"
            : "resume.pdf";
        setFields.resumeUpdatedAt = new Date();
      }
    }

    if (resumeUrl !== null && typeof resumePublicId === "string" && resumePublicId.trim()) {
      setFields.resumePublicId = sanitizeResumePublicId(resumePublicId.trim());
    }

    const hasUploadedFile = Boolean(
      req.files &&
        ((Array.isArray((req.files as Record<string, unknown[]>).pfp) &&
          (req.files as Record<string, unknown[]>).pfp.length > 0) ||
          (Array.isArray((req.files as Record<string, unknown[]>).pfpUrl) &&
            (req.files as Record<string, unknown[]>).pfpUrl.length > 0) ||
          (Array.isArray((req.files as Record<string, unknown[]>).image) &&
            (req.files as Record<string, unknown[]>).image.length > 0))
    );

    const incomingPublicId = typeof pfpPublicId === "string" ? pfpPublicId.trim() : undefined;
    const incomingUrl = typeof pfpUrl === "string" ? pfpUrl.trim() : undefined;

    const existingHistory: IPfpItem[] = existingConfig?.pfpHistory
      ? [...existingConfig.pfpHistory]
      : [];

    if (
      existingConfig?.pfpUrl &&
      existingConfig?.pfpPublicId &&
      !existingHistory.some((item) => item.publicId === existingConfig.pfpPublicId)
    ) {
      existingHistory.push({
        url: existingConfig.pfpUrl,
        publicId: existingConfig.pfpPublicId,
        uploadedAt: existingConfig.updatedAt || new Date(),
      });
    }

    let newHistoryItem: IPfpItem | undefined;

    if (hasUploadedFile) {
      if (incomingUrl && incomingPublicId) {
        newHistoryItem = {
          url: incomingUrl,
          publicId: incomingPublicId,
          uploadedAt: new Date(),
        };
        setFields.pfpUrl = incomingUrl;
        setFields.pfpPublicId = incomingPublicId;
      }
    } else if (incomingPublicId || incomingUrl) {
      if (incomingPublicId && incomingUrl) {
        // Strict matching: both fields must match the exact same item in history
        const matchedItem = existingHistory.find(
          (item) => item.publicId === incomingPublicId && item.url === incomingUrl
        );
        if (!matchedItem) {
          await cleanupUploadedResume(req);
          res.status(400).json({
            success: false,
            message: "Selected profile picture does not match history or is mismatched",
          });
          return;
        }
        setFields.pfpUrl = matchedItem.url;
        setFields.pfpPublicId = matchedItem.publicId;
      } else if (incomingPublicId && !incomingUrl) {
        const matchedItem = existingHistory.find(
          (item) => item.publicId === incomingPublicId
        );
        if (!matchedItem) {
          await cleanupUploadedResume(req);
          res.status(400).json({
            success: false,
            message: "Profile picture publicId not found in history",
          });
          return;
        }
        setFields.pfpUrl = matchedItem.url;
        setFields.pfpPublicId = matchedItem.publicId;
      } else if (!incomingPublicId && incomingUrl) {
        const matchedItem = existingHistory.find((item) => item.url === incomingUrl);
        if (!matchedItem) {
          await cleanupUploadedResume(req);
          res.status(400).json({
            success: false,
            message: "Raw profile picture URL without valid publicId is not allowed",
          });
          return;
        }
        setFields.pfpUrl = matchedItem.url;
        setFields.pfpPublicId = matchedItem.publicId;
      }
    }

    const updateOps: Record<string, unknown> = {
      $set: setFields,
    };

    if (Object.keys(unsetFields).length > 0) {
      updateOps.$unset = unsetFields;
    }

    if (newHistoryItem) {
      updateOps.$push = {
        pfpHistory: {
          $each: [newHistoryItem],
          $position: 0,
        },
      };
    }

    const updatedConfig = await SiteConfig.findOneAndUpdate({}, updateOps, {
      new: true,
      upsert: true,
      runValidators: true,
      ...(Object.keys(unsetFields).length > 0 ? { strict: false } : {}),
    });


    res.status(200).json({
      success: true,
      message: "Site configuration updated successfully",
      data: updatedConfig,
    });
  } catch (error) {
    await cleanupUploadedResume(req);
    next(error);
  }
};




export const getHealth = async (_req: Request, res: Response): Promise<void> => {
  res.status(200).json({
    status: "healthy",
    service: "about-core",
    version: "1.0.0",
    timestamp: new Date().toISOString(),
    dbStatus: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    memoryUsageMB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
  });
};

export const uploadResume = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await saveUploadedResumeToSiteConfig(req);
    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        message: result.message,
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Resume PDF uploaded successfully",
      data: result.updatedConfig,
      resumeUrl: result.resumeUrl,
      resumePublicId: result.resumePublicId,
      resumeFileName: result.resumeFileName,
      resumeUpdatedAt: result.resume.updatedAt,
    });
  } catch (error) {
    await cleanupUploadedResume(req);
    next(error);
  }
};

