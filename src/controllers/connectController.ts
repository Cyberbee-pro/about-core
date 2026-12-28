import { Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import { SocialLink } from "../models/SocialLink";
import { cleanupUploadedResume } from "../middlewares/uploadMiddleware";
import {
  isValidHttpUrl,
  normalizeEmailSocialUrl,
  parseBooleanField,
  extractParamString,
} from "../utils/stringUtils";
import {
  loadPublicConnectAndConfig,
  saveUploadedResumeToSiteConfig,
  deleteResumeFromSiteConfig,
} from "./configController";

const MAX_SOCIAL_LABEL_LENGTH = 80;
const MAX_SOCIAL_URL_LENGTH = 500;
const MAX_SOCIAL_PLATFORM_LENGTH = 50;

const isEmailPlatform = (platform: string): boolean =>
  platform.trim().toLowerCase() === "email";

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
    const { socials, resume } = await loadPublicConnectAndConfig();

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

    let finalUrl: string;
    let finalSubaddress = "";

    if (isEmailPlatform(platform)) {
      const normalized = normalizeEmailSocialUrl(body.url, body.subaddress);
      if (normalized.error || !normalized.url) {
        res.status(400).json({
          success: false,
          message: normalized.error || "url must be a valid email address or mailto URL",
        });
        return;
      }
      finalUrl = normalized.url;
      finalSubaddress = normalized.subaddress ?? "";
    } else {
      if (
        body.subaddress !== undefined &&
        body.subaddress !== null &&
        !(typeof body.subaddress === "string" && body.subaddress.trim() === "")
      ) {
        res.status(400).json({
          success: false,
          message: "subaddress is only supported for email social links",
        });
        return;
      }

      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      if (!rawUrl || rawUrl.length > MAX_SOCIAL_URL_LENGTH || !isValidHttpUrl(rawUrl)) {
        res.status(400).json({
          success: false,
          message: "url must be a valid http or https URL",
        });
        return;
      }
      finalUrl = rawUrl;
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
      url: finalUrl,
      subaddress: finalSubaddress,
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

    const existing = await SocialLink.findById(id);
    if (!existing) {
      res.status(404).json({
        success: false,
        message: "Social link not found",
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

    let effectivePlatform = existing.platform;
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
      effectivePlatform = body.platform.trim();
      updateData.platform = effectivePlatform;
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

    const touchedUrlOrSubaddressOrPlatform =
      body.url !== undefined ||
      body.subaddress !== undefined ||
      body.platform !== undefined;

    if (touchedUrlOrSubaddressOrPlatform) {
      if (isEmailPlatform(effectivePlatform)) {
        const sourceUrl = body.url !== undefined ? body.url : existing.url;
        const normalized = normalizeEmailSocialUrl(sourceUrl, body.subaddress);
        if (normalized.error || !normalized.url) {
          res.status(400).json({
            success: false,
            message: normalized.error || "url must be a valid email address or mailto URL",
          });
          return;
        }
        updateData.url = normalized.url;
        updateData.subaddress = normalized.subaddress ?? "";
      } else {
        if (
          body.subaddress !== undefined &&
          body.subaddress !== null &&
          !(typeof body.subaddress === "string" && body.subaddress.trim() === "")
        ) {
          res.status(400).json({
            success: false,
            message: "subaddress is only supported for email social links",
          });
          return;
        }

        const sourceUrl = body.url !== undefined ? body.url : existing.url;
        if (
          typeof sourceUrl !== "string" ||
          !sourceUrl.trim() ||
          sourceUrl.trim().length > MAX_SOCIAL_URL_LENGTH ||
          !isValidHttpUrl(sourceUrl.trim())
        ) {
          res.status(400).json({
            success: false,
            message: "url must be a valid http or https URL",
          });
          return;
        }
        updateData.url = sourceUrl.trim();
        if (body.platform !== undefined || body.subaddress !== undefined) {
          updateData.subaddress = "";
        }
      }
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
      url: result.resume.url,
      fileName: result.resume.fileName,
      updatedAt: result.resume.updatedAt,
      data: result.resume,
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
    const result = await deleteResumeFromSiteConfig();
    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        message: result.message,
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Resume PDF removed successfully",
      url: result.resume.url,
      fileName: result.resume.fileName,
      updatedAt: result.resume.updatedAt,
      data: result.resume,
    });
  } catch (error) {
    next(error);
  }
};
