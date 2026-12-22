import path from "path";
import { Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import cloudinary from "../config/cloudinary";
import { SocialLink } from "../models/SocialLink";
import { ResumeAsset, RESUME_ASSET_SINGLETON_KEY } from "../models/ResumeAsset";
import { SiteConfig } from "../models/SiteConfig";
import { ContactMessage } from "../models/ContactMessage";
import {
  hasUploadedResumeFile,
  cleanupUploadedResume,
} from "../middlewares/uploadMiddleware";
import {
  isValidEmail,
  isValidSocialUrl,
  parseBooleanField,
  sanitizeResumeFilename,
  sanitizeResumePublicId,
  sanitizeResumeUrl,
  extractParamString,
} from "../utils/stringUtils";

const MAX_SOCIAL_LABEL_LENGTH = 80;
const MAX_SOCIAL_URL_LENGTH = 500;
const MAX_SOCIAL_PLATFORM_LENGTH = 50;
const MAX_CONTACT_NAME_LENGTH = 120;
const MAX_CONTACT_EMAIL_LENGTH = 180;
const MAX_CONTACT_MESSAGE_LENGTH = 4000;

const parseIntegerOrder = (value: unknown): number | null => {
  if (typeof value === "number") {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Public endpoints
// ---------------------------------------------------------------------------

export const getConnectData = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const [socials, resumeAsset] = await Promise.all([
      SocialLink.find({ visible: true }).sort({ order: 1, createdAt: 1 }),
      ResumeAsset.findOne({ singletonKey: RESUME_ASSET_SINGLETON_KEY }),
    ]);

    let resume: {
      url: string | null;
      fileName: string;
      updatedAt: string | null;
    };

    if (resumeAsset) {
      resume = {
        url: resumeAsset.resumeUrl ?? null,
        fileName: resumeAsset.fileName || "resume.pdf",
        updatedAt:
          resumeAsset.resumeUrl && resumeAsset.updatedAt
            ? resumeAsset.updatedAt.toISOString()
            : null,
      };
    } else {
      const siteConfig = await SiteConfig.findOne();
      if (siteConfig && siteConfig.resumeUrl) {
        resume = {
          url: siteConfig.resumeUrl,
          fileName: "resume.pdf",
          updatedAt: siteConfig.updatedAt
            ? siteConfig.updatedAt.toISOString()
            : null,
        };
      } else {
        resume = {
          url: null,
          fileName: "resume.pdf",
          updatedAt: null,
        };
      }
    }

    res.status(200).json({
      success: true,
      socials,
      resume,
      data: {
        socials,
        resume,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const submitContactMessage = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

    // Optional empty honeypot check (supports "honeypot" or "website")
    for (const key of ["honeypot", "website"] as const) {
      const val = body[key];
      if (val !== undefined && val !== null) {
        if (typeof val !== "string") {
          res.status(400).json({
            success: false,
            message: "Invalid contact submission",
          });
          return;
        }
        if (val.trim() !== "") {
          res.status(201).json({
            success: true,
            ok: true,
            id: null,
          });
          return;
        }
      }
    }

    const rawName = body.name;
    if (typeof rawName !== "string" || !rawName.trim()) {
      res.status(400).json({
        success: false,
        message: "name is required and must be a non-empty string",
      });
      return;
    }
    const name = rawName.trim();
    if (name.length > MAX_CONTACT_NAME_LENGTH) {
      res.status(400).json({
        success: false,
        message: `name must be at most ${MAX_CONTACT_NAME_LENGTH} characters`,
      });
      return;
    }

    const rawEmail = body.email;
    if (typeof rawEmail !== "string" || !rawEmail.trim()) {
      res.status(400).json({
        success: false,
        message: "email is required and must be a valid email address",
      });
      return;
    }
    const email = rawEmail.trim().toLowerCase();
    if (email.length > MAX_CONTACT_EMAIL_LENGTH || !isValidEmail(email)) {
      res.status(400).json({
        success: false,
        message: "email must be a valid email address (max 180 characters)",
      });
      return;
    }

    const rawMessage = body.message;
    if (typeof rawMessage !== "string" || !rawMessage.trim()) {
      res.status(400).json({
        success: false,
        message: "message is required and must be a non-empty string",
      });
      return;
    }
    const message = rawMessage.trim();
    if (message.length > MAX_CONTACT_MESSAGE_LENGTH) {
      res.status(400).json({
        success: false,
        message: `message must be at most ${MAX_CONTACT_MESSAGE_LENGTH} characters`,
      });
      return;
    }

    const created = await ContactMessage.create({
      name,
      email,
      message,
      read: false,
    });

    const id = String(created._id);
    res.status(201).json({
      success: true,
      ok: true,
      id,
      data: { id },
    });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Admin Social Links CRUD
// ---------------------------------------------------------------------------

export const getAdminSocials = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const socials = await SocialLink.find().sort({ order: 1, createdAt: 1 });
    res.status(200).json({
      success: true,
      count: socials.length,
      data: socials,
    });
  } catch (error) {
    next(error);
  }
};

export const createSocial = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label || label.length > MAX_SOCIAL_LABEL_LENGTH) {
      res.status(400).json({
        success: false,
        message: `label is required and must be 1-${MAX_SOCIAL_LABEL_LENGTH} characters`,
      });
      return;
    }

    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url || url.length > MAX_SOCIAL_URL_LENGTH || !isValidSocialUrl(url)) {
      res.status(400).json({
        success: false,
        message: "url must be a valid http, https, or mailto URL",
      });
      return;
    }

    const rawPlatform =
      typeof body.platform === "string" ? body.platform.trim() : "";
    const rawIcon = typeof body.icon === "string" ? body.icon.trim() : "";
    const platform = rawPlatform || rawIcon;
    if (!platform || platform.length > MAX_SOCIAL_PLATFORM_LENGTH) {
      res.status(400).json({
        success: false,
        message: `platform (or icon) is required and must be 1-${MAX_SOCIAL_PLATFORM_LENGTH} characters`,
      });
      return;
    }
    const icon = rawIcon || platform;
    if (icon.length > MAX_SOCIAL_PLATFORM_LENGTH) {
      res.status(400).json({
        success: false,
        message: `icon must be at most ${MAX_SOCIAL_PLATFORM_LENGTH} characters`,
      });
      return;
    }

    let order = 0;
    if (body.order !== undefined) {
      const parsedOrder = parseIntegerOrder(body.order);
      if (parsedOrder === null) {
        res.status(400).json({
          success: false,
          message: "order must be an integer",
        });
        return;
      }
      order = parsedOrder;
    }

    let visible = true;
    if (body.visible !== undefined) {
      const parsedVisible = parseBooleanField(body.visible, "visible");
      if (parsedVisible.error !== undefined || parsedVisible.value === undefined) {
        res.status(400).json({
          success: false,
          message: parsedVisible.error || "visible must be a boolean",
        });
        return;
      }
      visible = parsedVisible.value;
    }

    const social = await SocialLink.create({
      label,
      url,
      platform,
      icon,
      order,
      visible,
    });

    res.status(201).json({
      success: true,
      data: social,
    });
  } catch (error) {
    next(error);
  }
};

export const updateSocial = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = extractParamString(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid social link ID",
      });
      return;
    }

    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const updateData: Record<string, unknown> = {};

    if (body.label !== undefined) {
      if (
        typeof body.label !== "string" ||
        !body.label.trim() ||
        body.label.trim().length > MAX_SOCIAL_LABEL_LENGTH
      ) {
        res.status(400).json({
          success: false,
          message: `label must be a string of 1-${MAX_SOCIAL_LABEL_LENGTH} characters`,
        });
        return;
      }
      updateData.label = body.label.trim();
    }

    if (body.url !== undefined) {
      if (
        typeof body.url !== "string" ||
        !body.url.trim() ||
        body.url.trim().length > MAX_SOCIAL_URL_LENGTH ||
        !isValidSocialUrl(body.url.trim())
      ) {
        res.status(400).json({
          success: false,
          message: "url must be a valid http, https, or mailto URL",
        });
        return;
      }
      updateData.url = body.url.trim();
    }

    if (body.platform !== undefined) {
      if (
        typeof body.platform !== "string" ||
        !body.platform.trim() ||
        body.platform.trim().length > MAX_SOCIAL_PLATFORM_LENGTH
      ) {
        res.status(400).json({
          success: false,
          message: `platform must be a string of 1-${MAX_SOCIAL_PLATFORM_LENGTH} characters`,
        });
        return;
      }
      updateData.platform = body.platform.trim();
    }

    if (body.icon !== undefined) {
      if (
        typeof body.icon !== "string" ||
        !body.icon.trim() ||
        body.icon.trim().length > MAX_SOCIAL_PLATFORM_LENGTH
      ) {
        res.status(400).json({
          success: false,
          message: `icon must be a string of 1-${MAX_SOCIAL_PLATFORM_LENGTH} characters`,
        });
        return;
      }
      updateData.icon = body.icon.trim();
    }

    if (body.order !== undefined) {
      const parsedOrder = parseIntegerOrder(body.order);
      if (parsedOrder === null) {
        res.status(400).json({
          success: false,
          message: "order must be an integer",
        });
        return;
      }
      updateData.order = parsedOrder;
    }

    if (body.visible !== undefined) {
      const parsedVisible = parseBooleanField(body.visible, "visible");
      if (parsedVisible.error !== undefined || parsedVisible.value === undefined) {
        res.status(400).json({
          success: false,
          message: parsedVisible.error || "visible must be a boolean",
        });
        return;
      }
      updateData.visible = parsedVisible.value;
    }

    const social = await SocialLink.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true,
    });

    if (!social) {
      res.status(404).json({
        success: false,
        message: "Social link not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: social,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteSocial = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = extractParamString(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid social link ID",
      });
      return;
    }

    const deleted = await SocialLink.findByIdAndDelete(id);
    if (!deleted) {
      res.status(404).json({
        success: false,
        message: "Social link not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: deleted,
    });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Admin Resume Upload / Delete
// ---------------------------------------------------------------------------

export const uploadAdminResume = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!hasUploadedResumeFile(req) || !req.body.resumeUrl) {
      await cleanupUploadedResume(req);
      res.status(400).json({
        success: false,
        message:
          "No resume PDF file uploaded. Accepted multipart fields: resume, resumeFile, resumePdf, pdf, file",
      });
      return;
    }

    const resumeUrl = sanitizeResumeUrl(
      typeof req.body.resumeUrl === "string"
        ? req.body.resumeUrl.trim()
        : String(req.body.resumeUrl)
    );
    const resumePublicId =
      typeof req.body.resumePublicId === "string" && req.body.resumePublicId.trim()
        ? sanitizeResumePublicId(req.body.resumePublicId.trim())
        : null;

    const rawFileName =
      typeof req.body.resumeFileName === "string" && req.body.resumeFileName.trim()
        ? path.basename(req.body.resumeFileName.trim())
        : "resume.pdf";
    const fileName = sanitizeResumeFilename(rawFileName) || "resume.pdf";

    const updated = await ResumeAsset.findOneAndUpdate(
      { singletonKey: RESUME_ASSET_SINGLETON_KEY },
      {
        $set: {
          singletonKey: RESUME_ASSET_SINGLETON_KEY,
          resumeUrl,
          resumePublicId,
          fileName,
        },
      },
      { new: true, upsert: true, runValidators: true }
    );

    // Best-effort sync to SiteConfig if one already exists (never create an incomplete SiteConfig)
    await SiteConfig.findOneAndUpdate(
      {},
      {
        $set: {
          resumeUrl,
          ...(resumePublicId ? { resumePublicId } : {}),
        },
      }
    ).catch(() => {
      // Safe swallow so ResumeAsset upload succeeds independently of SiteConfig
    });

    const updatedAt = updated.updatedAt ? updated.updatedAt.toISOString() : new Date().toISOString();

    res.status(200).json({
      success: true,
      message: "Resume PDF uploaded successfully",
      url: updated.resumeUrl,
      fileName: updated.fileName,
      updatedAt,
      data: {
        url: updated.resumeUrl,
        fileName: updated.fileName,
        updatedAt,
      },
    });
  } catch (error) {
    await cleanupUploadedResume(req);
    next(error);
  }
};

export const deleteAdminResume = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const existing = await ResumeAsset.findOne({
      singletonKey: RESUME_ASSET_SINGLETON_KEY,
    });

    if (existing?.resumePublicId) {
      try {
        await cloudinary.uploader.destroy(
          sanitizeResumePublicId(existing.resumePublicId)
        );
      } catch {
        // Best-effort remote deletion so clearing the DB record is never blocked
      }
    }

    await ResumeAsset.findOneAndUpdate(
      { singletonKey: RESUME_ASSET_SINGLETON_KEY },
      {
        $set: {
          singletonKey: RESUME_ASSET_SINGLETON_KEY,
          resumeUrl: null,
          resumePublicId: null,
          fileName: "resume.pdf",
        },
      },
      { new: true, upsert: true }
    );

    res.status(200).json({
      success: true,
      message: "Resume PDF removed successfully",
      url: null,
      fileName: "resume.pdf",
      updatedAt: null,
      data: {
        url: null,
        fileName: "resume.pdf",
        updatedAt: null,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Admin Contact Messages Inbox
// ---------------------------------------------------------------------------

export const getAdminMessages = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const [messages, unreadCount] = await Promise.all([
      ContactMessage.find().sort({ createdAt: -1 }),
      ContactMessage.countDocuments({ read: false }),
    ]);

    res.status(200).json({
      success: true,
      count: messages.length,
      unreadCount,
      data: messages,
    });
  } catch (error) {
    next(error);
  }
};

export const updateAdminMessage = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = extractParamString(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid message ID",
      });
      return;
    }

    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

    if (body.read !== undefined) {
      const parsedRead = parseBooleanField(body.read, "read");
      if (parsedRead.error !== undefined || parsedRead.value === undefined) {
        res.status(400).json({
          success: false,
          message: parsedRead.error || "read must be a boolean",
        });
        return;
      }

      const updated = await ContactMessage.findByIdAndUpdate(
        id,
        { $set: { read: parsedRead.value } },
        { new: true, runValidators: true }
      );
      if (!updated) {
        res.status(404).json({
          success: false,
          message: "Message not found",
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: updated,
      });
      return;
    }

    // If read is omitted, toggle the current value
    const existing = await ContactMessage.findById(id);
    if (!existing) {
      res.status(404).json({
        success: false,
        message: "Message not found",
      });
      return;
    }

    existing.read = !existing.read;
    await existing.save();

    res.status(200).json({
      success: true,
      data: existing,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteAdminMessage = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = extractParamString(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid message ID",
      });
      return;
    }

    const deleted = await ContactMessage.findByIdAndDelete(id);
    if (!deleted) {
      res.status(404).json({
        success: false,
        message: "Message not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: deleted,
    });
  } catch (error) {
    next(error);
  }
};
