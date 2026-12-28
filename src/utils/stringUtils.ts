/**
 * Escapes special regex characters in user-supplied strings before passing to new RegExp()
 */
export const escapeRegex = (str: string): string => {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

/**
 * Strips existing file extensions (e.g. .pdf, .pdf.pdf, or any trailing extension)
 * to prevent double-extension bugs when appending or saving.
 */
export const stripExtension = (filename: string): string => {
  if (!filename || typeof filename !== "string") return "";
  return filename
    .replace(/(\.pdf)+$/gi, "")
    .replace(/\.[a-zA-Z0-9]+$/i, "");
};

/**
 * Sanitizes a resume filename or public ID to ensure exactly one .pdf extension,
 * stripping pre-existing extensions first to avoid duplicate extensions like .pdf.pdf.
 */
export const sanitizeResumeFilename = (filename: string): string => {
  if (!filename || typeof filename !== "string") return "";
  const base = stripExtension(filename);
  return `${base}.pdf`;
};

/**
 * Sanitizes a resume delivery URL to ensure it does not end with duplicate .pdf extensions
 * (e.g. .pdf.pdf -> .pdf).
 */
export const sanitizeResumeUrl = (url: string): string => {
  if (!url || typeof url !== "string") return url;
  return url.replace(/(\.pdf)+$/i, ".pdf").replace(/\.pdf\.pdf/gi, ".pdf");
};

/**
 * Sanitizes a resume public ID to ensure it does not include file extensions
 * (e.g. 'resume_date_4.pdf' or 'resume_date_4.pdf.pdf' -> 'resume_date_4').
 */
export const sanitizeResumePublicId = (publicId: string): string => {
  if (!publicId || typeof publicId !== "string") return publicId;
  return stripExtension(publicId);
};

/**
 * Extracts a single string from an Express route parameter which may be string or string[].
 */
export const extractParamString = (param: string | string[] | undefined): string => {
  if (Array.isArray(param)) {
    return param[0] ?? "";
  }
  return param ?? "";
};

/**
 * Validates that an input is an absolute http: or https: URL.
 * Parses with WHATWG `new URL`.
 * Rejects javascript:, data:, vbscript:, file:, ftp:, protocol-relative "//host",
 * relative paths, strings with control characters or embedded whitespace.
 * Trims surrounding whitespace first.
 */
export const isValidHttpUrl = (urlString: unknown): boolean => {
  if (typeof urlString !== "string") return false;
  const trimmed = urlString.trim();
  if (!trimmed) return false;
  if (!/^https?:\/\//i.test(trimmed)) {
    return false;
  }
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

export const isHttpUrl = isValidHttpUrl;

export const normalizeHttpUrl = (urlString: unknown): string | null => {
  return isValidHttpUrl(urlString) ? (urlString as string).trim() : null;
};

const DOMAIN_LABEL_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const EMAIL_LOCAL_ATOM_REGEX = /^[a-zA-Z0-9!#$%&'*+\-/=?^_`{|}~]+$/;

/**
 * Validates an email address without nested-quantifier regexes (ReDoS-safe).
 * Enforces max length 180 chars, RFC 5322 dot-atom local-part characters (no quoted strings),
 * valid ASCII domain labels, and rejects whitespace/control characters.
 */
export const isValidEmail = (email: unknown): boolean => {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 180) return false;
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) return false;

  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf("@")) return false;

  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (!local || !domain || local.length > 64 || domain.length > 255) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return false;

  const localAtoms = local.split(".");
  if (localAtoms.some((atom) => !EMAIL_LOCAL_ATOM_REGEX.test(atom))) return false;

  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (labels.some((label) => !DOMAIN_LABEL_REGEX.test(label))) return false;
  if (labels[labels.length - 1].length < 2) return false;
  return true;
};

const SUBADDRESS_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;

/**
 * Validates an RFC 5233 email subaddress tag (without leading '+').
 * Allows ASCII alphanumeric characters, '.', '_', and '-', max 64 chars.
 */
export const isValidSubaddress = (tag: unknown): boolean => {
  if (typeof tag !== "string") return false;
  if (!tag || tag.length > 64) return false;
  return SUBADDRESS_REGEX.test(tag);
};

export interface NormalizedEmailSocialResult {
  url?: string;
  subaddress?: string;
  error?: string;
}

/**
 * Normalizes a bare email address or mailto: URI plus optional RFC 5233 subaddress
 * into a canonical `mailto:<local>[+<subaddress>]@<domain>` URI.
 * Preserves dots in the local part exactly as entered (never strips Gmail dots).
 */
export const normalizeEmailSocialUrl = (
  rawUrl: unknown,
  explicitSubaddress?: unknown
): NormalizedEmailSocialResult => {
  if (typeof rawUrl !== "string") {
    return { error: "url must be a valid email address or mailto URL" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return { error: "url must be a valid email address or mailto URL" };
  }

  let address = trimmed;
  if (/^mailto:/i.test(address)) {
    let rawAddress = address.slice(7);
    const qIndex = rawAddress.indexOf("?");
    if (qIndex !== -1) {
      rawAddress = rawAddress.slice(0, qIndex);
    }
    if (rawAddress.includes("#")) {
      return { error: "url must be a valid email address or mailto URL" };
    }
    try {
      address = decodeURIComponent(rawAddress);
    } catch {
      return { error: "url contains malformed percent-encoding" };
    }
  }

  if (!isValidEmail(address)) {
    return { error: "url must be a valid email address or mailto URL" };
  }

  const atIndex = address.indexOf("@");
  const rawLocal = address.slice(0, atIndex);
  const domain = address.slice(atIndex + 1);

  const plusIndex = rawLocal.indexOf("+");
  const baseLocal = plusIndex === -1 ? rawLocal : rawLocal.slice(0, plusIndex);
  const parsedTag = plusIndex === -1 ? "" : rawLocal.slice(plusIndex + 1);

  if (!baseLocal || !isValidEmail(`${baseLocal}@${domain}`)) {
    return { error: "url must be a valid email address or mailto URL" };
  }

  let finalSubaddress = parsedTag;

  if (explicitSubaddress !== undefined && explicitSubaddress !== null) {
    if (typeof explicitSubaddress !== "string") {
      return { error: "subaddress must be a string" };
    }
    let cleaned = explicitSubaddress.trim();
    if (cleaned.startsWith("+")) {
      cleaned = cleaned.slice(1);
    }
    if (cleaned !== "" && !isValidSubaddress(cleaned)) {
      return {
        error:
          "subaddress must be 1-64 characters containing only letters, digits, '.', '_', or '-'",
      };
    }
    finalSubaddress = cleaned;
  } else if (finalSubaddress !== "" && !isValidSubaddress(finalSubaddress)) {
    return {
      error:
        "subaddress must be 1-64 characters containing only letters, digits, '.', '_', or '-'",
    };
  }

  const canonicalLocal = finalSubaddress ? `${baseLocal}+${finalSubaddress}` : baseLocal;
  const canonicalEmail = `${canonicalLocal}@${domain}`;
  if (!isValidEmail(canonicalEmail)) {
    return { error: "Composed email address exceeds valid length or format" };
  }

  // RFC 6068 percent-encode reserved local-part chars (?, #, %, etc.) while keeping '+' separator literal
  const encodedBase = encodeURIComponent(baseLocal);
  const encodedLocal = finalSubaddress
    ? `${encodedBase}+${encodeURIComponent(finalSubaddress)}`
    : encodedBase;
  const canonicalUrl = `mailto:${encodedLocal}@${domain}`;
  if (canonicalUrl.length > 500) {
    return { error: "url must be at most 500 characters" };
  }

  return {
    url: canonicalUrl,
    subaddress: finalSubaddress,
  };
};

/**
 * Validates a social link URL: allows http:, https:, or mailto: with a valid email address.
 * Decodes mailto: address part once (rejecting malformed percent-encoding and unencoded '#').
 * Rejects javascript:, data:, vbscript:, file:, ftp:, relative paths, and control chars.
 */
export const isValidSocialUrl = (urlString: unknown): boolean => {
  if (typeof urlString !== "string") return false;
  const trimmed = urlString.trim();
  if (!trimmed) return false;
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) return false;

  if (/^mailto:/i.test(trimmed)) {
    const remainder = trimmed.slice(7);
    const qIndex = remainder.indexOf("?");
    const rawAddress = qIndex === -1 ? remainder : remainder.slice(0, qIndex);
    if (!rawAddress || rawAddress.includes("#")) return false;
    let decodedAddress: string;
    try {
      decodedAddress = decodeURIComponent(rawAddress);
    } catch {
      return false;
    }
    return isValidEmail(decodedAddress);
  }

  return isValidHttpUrl(trimmed);
};

export { parseBooleanField } from "./booleanUtils";



