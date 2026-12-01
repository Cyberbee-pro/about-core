import { isValidHttpUrl, parseBooleanField } from "./stringUtils";

export interface ParsedThreeDModelValue {
  fileUrl?: string | null;
  initialRotation?: [number, number, number];
  enableExplodedView?: boolean;
}

export interface ParseThreeDModelResult {
  value?: ParsedThreeDModelValue;
  error?: string;
}

/**
 * Parses and validates optional `threeDModel` payloads from JSON or multipart requests.
 * Blank strings and `undefined` resolve to `{ value: undefined }` (not provided).
 */
export function parseAndValidateThreeDModel(raw: unknown): ParseThreeDModelResult {
  if (raw === undefined) {
    return { value: undefined };
  }

  if (raw === null || raw === "null") {
    return { error: "threeDModel must be an object (cannot be null)" };
  }

  let parsedRaw: unknown;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") {
      return { value: undefined };
    }
    try {
      parsedRaw = JSON.parse(trimmed);
    } catch {
      return { error: "Invalid JSON format for threeDModel" };
    }
  } else if (typeof raw === "object") {
    parsedRaw = raw;
  } else {
    return { error: "threeDModel must be an object" };
  }

  if (parsedRaw === null) {
    return { error: "threeDModel must be an object (cannot be null)" };
  }

  if (typeof parsedRaw !== "object" || Array.isArray(parsedRaw)) {
    return { error: "threeDModel must be an object" };
  }

  const parsedObj = parsedRaw as Record<string, unknown>;
  const value: ParsedThreeDModelValue = {};

  if (parsedObj.fileUrl !== undefined) {
    if (
      parsedObj.fileUrl === null ||
      (typeof parsedObj.fileUrl === "string" && parsedObj.fileUrl.trim() === "")
    ) {
      value.fileUrl = null;
    } else if (typeof parsedObj.fileUrl !== "string" || !isValidHttpUrl(parsedObj.fileUrl)) {
      return { error: "threeDModel.fileUrl must be a valid http or https URL" };
    } else {
      value.fileUrl = parsedObj.fileUrl.trim();
    }
  }

  if (parsedObj.initialRotation !== undefined) {
    const rot = parsedObj.initialRotation;
    if (
      !Array.isArray(rot) ||
      rot.length !== 3 ||
      !rot.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
      return { error: "threeDModel.initialRotation must be an array of 3 finite numbers" };
    }
    value.initialRotation = [rot[0], rot[1], rot[2]];
  }

  if (parsedObj.enableExplodedView !== undefined) {
    const parsedExploded = parseBooleanField(
      parsedObj.enableExplodedView,
      "threeDModel.enableExplodedView"
    );
    if (parsedExploded.error) {
      return { error: parsedExploded.error };
    }
    value.enableExplodedView = parsedExploded.value;
  }

  return { value };
}
