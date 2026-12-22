import { Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import { Experience, IExperiencePosition } from "../models/Experience";
import { escapeRegex, isValidHttpUrl } from "../utils/stringUtils";

function parsePositions(val: unknown): { positions?: IExperiencePosition[]; error?: string } {
  if (val === undefined) {
    return { positions: [] };
  }
  let list: unknown;
  if (typeof val === "string") {
    try {
      list = JSON.parse(val);
    } catch {
      return { error: "Invalid JSON format for positions" };
    }
  } else {
    list = val;
  }

  if (!Array.isArray(list)) {
    return { error: "positions must be an array of objects" };
  }

  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { error: "Each position in positions must be a non-null object" };
    }
  }

  return { positions: list as IExperiencePosition[] };
}

function parseSkills(val: unknown): { skills?: Types.ObjectId[]; error?: string } {
  let rawIds: string[] = [];
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) {
          return { error: "skills must be an array of valid ObjectIds" };
        }
        rawIds = parsed.map((s) => String(s).trim()).filter(Boolean);
      } catch {
        return { error: "skills must be a valid JSON array of ObjectIds" };
      }
    } else if (trimmed.startsWith("{")) {
      return { error: "skills must be an array of valid ObjectIds" };
    } else {
      rawIds = trimmed
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } else if (Array.isArray(val)) {
    for (const item of val) {
      if (typeof item !== "string" && !(item instanceof Types.ObjectId)) {
        return { error: "skills must contain valid ObjectId strings" };
      }
      const trimmed = String(item).trim();
      if (trimmed) rawIds.push(trimmed);
    }
  } else if (val !== undefined) {
    return { error: "skills must be an array of valid ObjectIds" };
  }

  const skills: Types.ObjectId[] = [];
  for (const id of rawIds) {
    if (!Types.ObjectId.isValid(id)) {
      return { error: `Invalid skill ID format: '${id}'` };
    }
    skills.push(new Types.ObjectId(id));
  }
  return { skills };
}

export const getExperiences = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const experiences = await Experience.find().sort({ weight: 1, organization: 1 });
    res.status(200).json({
      success: true,
      count: experiences.length,
      data: experiences,
    });
  } catch (error) {
    next(error);
  }
};

export const getExperienceById = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const experience = await Experience.findById(req.params.id);
    if (!experience) {
      res.status(404).json({
        success: false,
        message: "Experience not found",
      });
      return;
    }
    res.status(200).json({
      success: true,
      data: experience,
    });
  } catch (error) {
    next(error);
  }
};

export const createExperience = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const trimmedOrg =
      typeof req.body.organization === "string" ? req.body.organization.trim() : "";
    if (!trimmedOrg) {
      res.status(400).json({
        success: false,
        message: "Experience organization is required",
      });
      return;
    }

    const existingExperience = await Experience.findOne({
      organization: { $regex: new RegExp(`^${escapeRegex(trimmedOrg)}$`, "i") },
    });

    if (existingExperience) {
      res.status(409).json({
        success: false,
        message: "Experience organization must be unique (duplicate)",
      });
      return;
    }

    const posResult = parsePositions(req.body.positions);
    if (posResult.error) {
      res.status(400).json({ success: false, message: posResult.error });
      return;
    }
    const positions = posResult.positions || [];
    const uploadedMediaUrls = req.body.uploadedMediaUrls as string[] | undefined;
    const uploadedCertUrls = req.body.uploadedCertificateUrls as string[] | undefined;

    if (uploadedMediaUrls && uploadedMediaUrls.length > 0) {
      if (positions.length === 0) {
        positions.push({
          position: "Member",
          description: "",
          startDate: new Date(),
          isCurrent: true,
          mediaUrls: uploadedMediaUrls,
          certificateUrls: [],
        });
      } else {
        positions[0].mediaUrls = [
          ...(positions[0].mediaUrls || []),
          ...uploadedMediaUrls,
        ];
      }
    }

    if (uploadedCertUrls && uploadedCertUrls.length > 0) {
      if (positions.length === 0) {
        positions.push({
          position: "Member",
          description: "",
          startDate: new Date(),
          isCurrent: true,
          mediaUrls: [],
          certificateUrls: uploadedCertUrls,
        });
      } else {
        positions[0].certificateUrls = [
          ...(positions[0].certificateUrls || []),
          ...uploadedCertUrls,
        ];
      }

    }

    const iconUrl = typeof req.body.iconUrl === "string" ? req.body.iconUrl.trim() : "";
    if (iconUrl !== "") {
      if (!isValidHttpUrl(iconUrl)) {
        res.status(400).json({ success: false, message: "iconUrl must be a valid http or https URL" });
        return;
      }
    }

    for (const pos of positions) {
      for (const url of pos.mediaUrls || []) {
        if (!isValidHttpUrl(url)) {
          res.status(400).json({ success: false, message: "mediaUrls must contain valid http or https URLs" });
          return;
        }
      }
      for (const url of pos.certificateUrls || []) {
        if (!isValidHttpUrl(url)) {
          res.status(400).json({ success: false, message: "certificateUrls must contain valid http or https URLs" });
          return;
        }
      }
    }

    const skillsResult = parseSkills(req.body.skills);
    if (skillsResult.error) {
      res.status(400).json({ success: false, message: skillsResult.error });
      return;
    }
    const skills = skillsResult.skills ?? [];
    const weight =
      req.body.weight !== undefined ? Number(req.body.weight) || 0 : 0;

    const experience = await Experience.create({
      organization: trimmedOrg,
      tag: req.body.tag || "focus",
      type: req.body.type || "full_time",
      iconUrl,
      skills,
      weight,
      positions,
    });

    res.status(201).json({
      success: true,
      data: experience,
    });
  } catch (error) {
    next(error);
  }
};

export const updateExperience = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const updateData: Record<string, unknown> = {};
    if (req.body.organization !== undefined) {
      if (typeof req.body.organization !== "string" || !req.body.organization.trim()) {
        res.status(400).json({
          success: false,
          message: "Experience organization must be a non-empty string",
        });
        return;
      }
      const trimmedOrg = req.body.organization.trim();
      const existingExperience = await Experience.findOne({
        organization: { $regex: new RegExp(`^${escapeRegex(trimmedOrg)}$`, "i") },
        _id: { $ne: req.params.id },
      });

      if (existingExperience) {
        res.status(409).json({
          success: false,
          message: "Experience organization must be unique (duplicate)",
        });
        return;
      }
      updateData.organization = trimmedOrg;
    }

    if (req.body.tag !== undefined) updateData.tag = req.body.tag;
    if (req.body.type !== undefined) updateData.type = req.body.type;
    if (req.body.iconUrl !== undefined) {
      const iconUrl = typeof req.body.iconUrl === "string" ? req.body.iconUrl.trim() : "";
      if (iconUrl !== "") {
        if (!isValidHttpUrl(iconUrl)) {
          res.status(400).json({ success: false, message: "iconUrl must be a valid http or https URL" });
          return;
        }
        updateData.iconUrl = iconUrl;
      } else {
        updateData.iconUrl = "";
      }
    }
    if (req.body.skills !== undefined) {
      const skillsResult = parseSkills(req.body.skills);
      if (skillsResult.error) {
        res.status(400).json({ success: false, message: skillsResult.error });
        return;
      }
      updateData.skills = skillsResult.skills ?? [];
    }
    if (req.body.weight !== undefined) updateData.weight = Number(req.body.weight) || 0;

    if (req.body.positions !== undefined) {
      const posResult = parsePositions(req.body.positions);
    if (posResult.error) {
      res.status(400).json({ success: false, message: posResult.error });
      return;
    }
    const positions = posResult.positions || [];
      const uploadedMediaUrls = req.body.uploadedMediaUrls as string[] | undefined;
      const uploadedCertUrls = req.body.uploadedCertificateUrls as string[] | undefined;

      if (uploadedMediaUrls && uploadedMediaUrls.length > 0) {
        if (positions.length > 0) {
          positions[0].mediaUrls = [
            ...(positions[0].mediaUrls || []),
            ...uploadedMediaUrls,
          ];
        }
      }

      if (uploadedCertUrls && uploadedCertUrls.length > 0) {
        if (positions.length > 0) {
          positions[0].certificateUrls = [
            ...(positions[0].certificateUrls || []),
            ...uploadedCertUrls,
          ];
        }
      }

      for (const pos of positions) {
        for (const url of pos.mediaUrls || []) {
          if (!isValidHttpUrl(url)) {
            res.status(400).json({ success: false, message: "mediaUrls must contain valid http or https URLs" });
            return;
          }
        }
        for (const url of pos.certificateUrls || []) {
          if (!isValidHttpUrl(url)) {
            res.status(400).json({ success: false, message: "certificateUrls must contain valid http or https URLs" });
            return;
          }
        }
      }
      updateData.positions = positions;
    }

    const experience = await Experience.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true, runValidators: true }
    );

    if (!experience) {
      res.status(404).json({
        success: false,
        message: "Experience not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: experience,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteExperience = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const experience = await Experience.findByIdAndDelete(req.params.id);

    if (!experience) {
      res.status(404).json({
        success: false,
        message: "Experience not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: experience,
    });
  } catch (error) {
    next(error);
  }
};

export const addExperiencePosition = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const rawParamOrg = req.params.organization || req.params.id;
    const organization =
      typeof rawParamOrg === "string"
        ? decodeURIComponent(rawParamOrg).trim()
        : "";

    const existingExperience = await Experience.findOne({
      organization: { $regex: new RegExp(`^${escapeRegex(organization)}$`, "i") },
    });

    if (!existingExperience) {
      res.status(404).json({
        success: false,
        message: `Experience not found for organization: ${organization}`,
      });
      return;
    }

    // Parse position: supports req.body.position (JSON string or object) or direct req.body fields
    let positionRaw: any = req.body.position;
    if (typeof positionRaw === "string") {
      try {
        positionRaw = JSON.parse(positionRaw);
      } catch {
        positionRaw = req.body;
      }
    } else if (!positionRaw || typeof positionRaw !== "object") {
      positionRaw = req.body;
    }

    const uploadedMediaUrls = req.body.uploadedMediaUrls as string[] | undefined;
    const uploadedCertUrls = req.body.uploadedCertificateUrls as string[] | undefined;

    let mediaUrls: string[] = [];
    if (Array.isArray(positionRaw.mediaUrls)) {
      mediaUrls = [...positionRaw.mediaUrls];
    } else if (typeof positionRaw.mediaUrls === "string") {
      try {
        const parsed = JSON.parse(positionRaw.mediaUrls);
        if (Array.isArray(parsed)) mediaUrls = parsed;
        else mediaUrls = [positionRaw.mediaUrls];
      } catch {
        mediaUrls = [positionRaw.mediaUrls];
      }
    }
    if (uploadedMediaUrls && uploadedMediaUrls.length > 0) {
      mediaUrls.push(...uploadedMediaUrls);
    }

    let certificateUrls: string[] = [];
    if (Array.isArray(positionRaw.certificateUrls)) {
      certificateUrls = [...positionRaw.certificateUrls];
    } else if (typeof positionRaw.certificateUrls === "string") {
      try {
        const parsed = JSON.parse(positionRaw.certificateUrls);
        if (Array.isArray(parsed)) certificateUrls = parsed;
        else certificateUrls = [positionRaw.certificateUrls];
      } catch {
        certificateUrls = [positionRaw.certificateUrls];
      }
    }
    if (uploadedCertUrls && uploadedCertUrls.length > 0) {
      certificateUrls.push(...uploadedCertUrls);
    }

    for (const url of mediaUrls) {
      if (!isValidHttpUrl(url)) {
        res.status(400).json({ success: false, message: "mediaUrls must contain valid http or https URLs" });
        return;
      }
    }
    for (const url of certificateUrls) {
      if (!isValidHttpUrl(url)) {
        res.status(400).json({ success: false, message: "certificateUrls must contain valid http or https URLs" });
        return;
      }
    }

    const isCurrent =
      positionRaw.isCurrent === true ||
      positionRaw.isCurrent === "true";

    const newPosition: IExperiencePosition = {
      position: positionRaw.position || positionRaw.title || positionRaw.positionTag || "Role",
      description: positionRaw.description || "",
      startDate: positionRaw.startDate ? new Date(positionRaw.startDate) : new Date(),
      endDate: positionRaw.endDate ? new Date(positionRaw.endDate) : undefined,
      isCurrent,
      mediaUrls,
      certificateUrls,
    };


    if (isCurrent) {
      await Experience.updateMany(
        { _id: existingExperience._id },
        { $set: { "positions.$[].isCurrent": false } }
      );
    }

    const updatedExperience = await Experience.findByIdAndUpdate(
      existingExperience._id,
      { $push: { positions: newPosition } },
      { new: true, runValidators: true }
    );

    res.status(200).json({
      success: true,
      message: "Position added successfully",
      data: updatedExperience,
    });
  } catch (error) {
    next(error);
  }
};

