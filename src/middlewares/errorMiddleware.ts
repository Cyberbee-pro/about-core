import { Request, Response, NextFunction } from "express";
import { cleanupUploadedVersionMedia, getMaxFileSizeLimit } from "./uploadMiddleware";

export interface CustomError extends Error {
  statusCode?: number;
  http_code?: number;
  errors?: Record<string, unknown>;
  code?: number | string;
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

  const { maxMb } = getMaxFileSizeLimit();
  const limitExceededMessage = `File size exceeds the maximum allowed limit of ${maxMb} MB`;

  if (err instanceof Error) {
    const customErr = err as CustomError;
    message = customErr.message || message;
    res.locals.errorStack = customErr.stack;

    if (typeof customErr.statusCode === "number") {
      statusCode = customErr.statusCode;
    } else if (customErr.name === "MulterError") {
      if (customErr.code === "LIMIT_FILE_SIZE") {
        statusCode = 413;
        message = limitExceededMessage;
      } else {
        statusCode = 400;
      }
    } else if (
      customErr.http_code === 413 ||
      /file size too large/i.test(message)
    ) {
      statusCode = 413;
      message = limitExceededMessage;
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
    if (errObj.http_code === 413 || /file size too large/i.test(message)) {
      statusCode = 413;
      message = limitExceededMessage;
    }
  } else if (typeof err === "string") {
    message = err;
  }

  res.locals.logMetadata = {
    error: message,
    ...(errors ? { validationErrors: errors } : {}),
  };

  res.status(statusCode).json({
    success: false,
    message,
    ...(errors ? { errors } : {}),
  });
};
