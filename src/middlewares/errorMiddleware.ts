import { Request, Response, NextFunction } from "express";
import {
  cleanupUploadedVersionMedia,
  getMaxFileSizeLimit,
  getVideoMaxFileSizeLimit,
} from "./uploadMiddleware";

export interface CustomError extends Error {
  statusCode?: number;
  http_code?: number;
  errors?: Record<string, unknown>;
  code?: number | string;
  field?: string;
}

function formatCloudinarySizeMessage(rawMessage: string): string {
  const match = rawMessage.match(/maximum\s+is\s+(\d+)/i);
  if (match) {
    const maxBytes = Number(match[1]);
    if (Number.isFinite(maxBytes) && maxBytes > 0) {
      const mb = maxBytes / (1024 * 1024);
      const mbText = Number.isInteger(mb) ? String(mb) : String(Number(mb.toFixed(2)));
      return `Cloudinary rejected upload: File size too large. Maximum is ${mbText} MB.`;
    }
  }
  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return "Cloudinary rejected upload: File size too large.";
  }
  return /^cloudinary\b/i.test(trimmed)
    ? trimmed
    : `Cloudinary rejected upload: ${trimmed}`;
}

function isCloudinarySizeError(httpCode: unknown, rawMessage: string): boolean {
  return httpCode === 413 || /file size too large/i.test(rawMessage);
}

export const notFoundMiddleware = (
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  res.status(404).json({
    success: false,
    message: `Resource not found: ${req.method} ${req.originalUrl}`,
  });
};

export const errorMiddleware = async (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  try {
    await cleanupUploadedVersionMedia(req);
  } catch {
    // Safe swallow
  }

  let statusCode = 500;
  let message = "Internal Server Error";
  let errors: Record<string, unknown> | undefined;

  if (err instanceof Error) {
    const customErr = err as CustomError;
    message = customErr.message || message;
    res.locals.errorStack = customErr.stack;

    if (customErr.name === "MulterError") {
      if (customErr.code === "LIMIT_FILE_SIZE") {
        const limitMb =
          req.uploadFieldMaxMb ??
          (customErr.field === "videoDemo"
            ? getVideoMaxFileSizeLimit().maxMb
            : typeof customErr.field === "string" && customErr.field.length > 0
              ? getMaxFileSizeLimit().maxMb
              : (req.uploadTransportMaxMb ?? getMaxFileSizeLimit().maxMb));
        statusCode = 413;
        message = `File size exceeds the maximum allowed limit of ${limitMb} MB`;
      } else {
        statusCode = 400;
      }
    } else if (isCloudinarySizeError(customErr.http_code ?? customErr.statusCode, message)) {
      statusCode = 413;
      message = formatCloudinarySizeMessage(message);
    } else if (typeof customErr.statusCode === "number") {
      statusCode = customErr.statusCode;
    } else if (typeof customErr.message === "string" && customErr.message.startsWith("Unsupported file type")) {
      statusCode = 400;
    } else if (customErr.message === "Not allowed by CORS") {
      statusCode = 403;
    }

    // Handle Mongoose duplicate key error (code 11000)
    if (customErr.code === 11000) {
      statusCode = 409;
      message = "Duplicate key violation";
    }

    // Handle Mongoose validation errors
    if (customErr.name === "ValidationError" && customErr.errors) {
      statusCode = 400;
      message = "Validation Error";
      errors = customErr.errors;
    }

    // Handle Mongoose CastError (e.g., invalid ObjectId)
    if (customErr.name === "CastError") {
      statusCode = 400;
      message = "Invalid identifier format";
    }
  } else if (err && typeof err === "object") {
    const errObj = err as Record<string, unknown>;
    if (typeof errObj.message === "string") {
      message = errObj.message;
    }
    if (typeof errObj.stack === "string") {
      res.locals.errorStack = errObj.stack;
    }
    if (isCloudinarySizeError(errObj.http_code ?? errObj.statusCode, message)) {
      statusCode = 413;
      message = formatCloudinarySizeMessage(message);
    }
  } else if (typeof err === "string") {
    message = err;
  }

  res.locals.logMetadata = {
    error: message,
    ...(errors ? { validationErrors: errors } : {}),
  };

  const clientMessage =
    statusCode >= 500 && process.env.NODE_ENV === "production"
      ? "Internal Server Error"
      : message;

  res.status(statusCode).json({
    success: false,
    message: clientMessage,
    ...(errors ? { errors } : {}),
  });
};
