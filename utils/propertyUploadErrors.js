const PROPERTY_UPLOAD_CATEGORY = "propertyUploadCategory";
const PROPERTY_UPLOAD_CONTEXT = Symbol("propertyUploadContext");

const SENSITIVE_ASSIGNMENT = /\b(api[_ -]?key|api[_ -]?secret|password|passwd|token|authorization|cookie|session(?:[_ -]?token)?|secret|(?:database|connection)[_ -]?uri)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const SENSITIVE_QUERY = /([?&](?:api[_-]?key|api[_-]?secret|password|token|signature|authorization)=)[^&#\s]+/gi;

function configurationEntryPresence(config = {}) {
  try {
    return {
      cloudNamePresent: Boolean(config?.cloud_name),
      apiKeyPresent: Boolean(config?.api_key),
      apiSecretPresent: Boolean(config?.api_secret),
    };
  } catch {
    return { cloudNamePresent: false, apiKeyPresent: false, apiSecretPresent: false };
  }
}

function cloudinaryConfigurationPresence(cloudinary) {
  try {
    const config = typeof cloudinary?.config === "function" ? cloudinary.config() : {};
    return configurationEntryPresence(config);
  } catch {
    return { cloudNamePresent: false, apiKeyPresent: false, apiSecretPresent: false };
  }
}

function normalizedUploadContext(context) {
  if (!context || typeof context !== "object") return undefined;
  const uploadMode = ["signed", "unsigned", "not-started"].includes(context.uploadMode)
    ? context.uploadMode
    : "unknown";
  const presence = context.configurationPresence;
  return {
    uploadMode,
    configurationPresence: presence && typeof presence === "object"
      ? {
          cloudNamePresent: presence.cloudNamePresent === true,
          apiKeyPresent: presence.apiKeyPresent === true,
          apiSecretPresent: presence.apiSecretPresent === true,
        }
      : undefined,
  };
}

function markPropertyUploadError(error, category, context) {
  const target = error && (typeof error === "object" || typeof error === "function")
    ? error
    : new Error(String(error || "Property image upload failed."));
  const safeContext = normalizedUploadContext(context);
  try {
    Object.defineProperty(target, PROPERTY_UPLOAD_CATEGORY, {
      configurable: true,
      value: category,
    });
    if (safeContext) {
      Object.defineProperty(target, PROPERTY_UPLOAD_CONTEXT, {
        configurable: true,
        value: safeContext,
      });
    }
    return target;
  } catch {
    const wrapped = new Error("Property image upload failed.", { cause: target });
    Object.defineProperty(wrapped, PROPERTY_UPLOAD_CATEGORY, { value: category });
    if (safeContext) Object.defineProperty(wrapped, PROPERTY_UPLOAD_CONTEXT, { value: safeContext });
    return wrapped;
  }
}

function propertyUploadCategory(error) {
  return error?.[PROPERTY_UPLOAD_CATEGORY];
}

function sanitizeText(value, limit = 300) {
  let text;
  try {
    text = String(value || "");
  } catch {
    text = "Provider error metadata unavailable.";
  }
  return text
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "[URL]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED]")
    .replace(/\b[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@")
    .replace(SENSITIVE_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(SENSITIVE_QUERY, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function safeProviderCode(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  let normalized;
  try {
    normalized = String(value);
  } catch {
    return null;
  }
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(normalized) || /^[1-5][0-9]{2}$/.test(normalized)
    ? normalized
    : null;
}

function safeProviderName(value) {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value)
    ? value
    : null;
}

function safeProviderRequestId(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  let normalized;
  try {
    normalized = String(value);
  } catch {
    return null;
  }
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(normalized) ? normalized : null;
}

function safeHttpStatus(value) {
  try {
    const status = Number(value);
    return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
  } catch {
    return null;
  }
}

function asObject(value) {
  if (Buffer.isBuffer(value)) return asObject(value.toString("utf8"));
  if (value && typeof value === "object") return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function errorCandidates(error) {
  try {
    const response = asObject(error?.response);
    const responseData = asObject(response?.data);
    const responseBody = asObject(response?.body);
    const body = asObject(error?.body);
    const data = asObject(error?.data);
    return [
      error,
      asObject(error?.error),
      responseData,
      responseBody,
      body,
      data,
      asObject(responseData?.error),
      asObject(responseBody?.error),
      asObject(body?.error),
      asObject(data?.error),
    ].filter(Boolean);
  } catch {
    return error && typeof error === "object" ? [error] : [];
  }
}

function readHeader(headers, requestedName) {
  if (!headers || (typeof headers !== "object" && typeof headers.get !== "function")) return null;
  try {
    const headerName = typeof headers.get === "function"
      ? requestedName
      : Object.keys(headers).find((name) => name.toLowerCase() === requestedName);
    const value = typeof headers.get === "function"
      ? headers.get(headerName)
      : headerName ? headers[headerName] : undefined;
    const selected = Array.isArray(value) ? value[0] : value;
    if (typeof selected === "string" || typeof selected === "number") return String(selected);
  } catch {
    return null;
  }
  return null;
}

function responseHeaderCandidates(error) {
  try {
    const response = asObject(error?.response);
    return [
      error?.headers,
      error?.responseHeaders,
      response?.headers,
      error?.res?.headers,
    ].filter((headers) => headers && typeof headers === "object");
  } catch {
    return [];
  }
}

function firstResponseHeader(error, name) {
  for (const headers of responseHeaderCandidates(error)) {
    const value = readHeader(headers, name);
    if (value !== null) return value;
  }
  return null;
}

function firstDefined(candidates, selector) {
  for (const candidate of candidates) {
    try {
      const value = selector(candidate);
      if (value !== undefined && value !== null && value !== "") return value;
    } catch {
      // Ignore malformed or inaccessible SDK metadata fields.
    }
  }
  return undefined;
}

function developmentUploadDiagnostic(error) {
  const candidates = errorCandidates(error);
  let response;
  try {
    response = asObject(error?.response);
  } catch {
    response = undefined;
  }
  const httpStatus = safeHttpStatus(firstDefined(candidates, (item) =>
    item.http_code ?? item.statusCode ?? item.status,
  ) ?? response?.statusCode ?? response?.status);
  const nestedCandidates = candidates.slice(1);
  const cloudinaryErrorName = safeProviderName(
    firstDefined(nestedCandidates, (item) => item.name) ?? firstDefined(candidates, (item) => item.name),
  );
  const cloudinaryErrorCode = safeProviderCode(
    firstDefined(nestedCandidates, (item) => item.code) ?? firstDefined(candidates, (item) => item.code),
  );
  const xCldErrorValue = firstResponseHeader(error, "x-cld-error");
  let requestId = null;
  const requestIdCandidates = [];
  for (const item of [...nestedCandidates, ...candidates]) {
    try {
      requestIdCandidates.push(item.request_id, item.requestId);
    } catch {
      // Ignore inaccessible metadata on unexpected SDK objects.
    }
  }
  requestIdCandidates.push(firstResponseHeader(error, "x-request-id"), firstResponseHeader(error, "x-cld-request-id"));
  for (const candidate of requestIdCandidates) {
    requestId = safeProviderRequestId(candidate);
    if (requestId) break;
  }
  const providerMessage = firstDefined(nestedCandidates, (item) => item.message)
    ?? firstDefined(candidates, (item) => item.message)
    ?? "Provider did not expose an error message.";
  let context;
  let operation;
  try {
    context = error?.[PROPERTY_UPLOAD_CONTEXT];
    operation = propertyUploadCategory(error);
  } catch {
    context = undefined;
    operation = undefined;
  }
  const diagnostic = {
    operation: operation || "property-image-upload",
    httpStatus,
    cloudinaryErrorName,
    cloudinaryErrorCode,
    xCldError: xCldErrorValue === null ? null : sanitizeText(xCldErrorValue),
    providerMessage: sanitizeText(providerMessage),
    requestId,
    uploadMode: context?.uploadMode || "unknown",
    configurationPresence: context?.configurationPresence || null,
  };
  return diagnostic;
}

function propertyUploadResponse(error) {
  if (error?.name === "MulterError") {
    if (error.code === "LIMIT_FILE_SIZE") {
      return { statusCode: 413, message: "Each image must be 8 MB or smaller." };
    }
    if (error.code === "LIMIT_FILE_COUNT") {
      return { statusCode: 413, message: "Choose no more than 8 property images." };
    }
    return { statusCode: 400, message: "The uploaded images could not be accepted." };
  }

  const category = propertyUploadCategory(error);
  if (category === "cloudinary-provider") {
    return { statusCode: 502, message: "The property images could not be uploaded. Please try again." };
  }
  if (category === "upload-configuration") {
    return { statusCode: 500, message: "The property images could not be uploaded. Please try again." };
  }

  if (error?.name === "CastError") {
    return { statusCode: 404, message: "The requested record was not found." };
  }
  if (error?.name === "ValidationError" || error?.name === "JoiError") {
    return { statusCode: 400, message: error.message || "The property details could not be saved." };
  }

  const statusCode = Number(error?.statusCode || error?.status) || 500;
  return {
    statusCode,
    message: statusCode >= 500 ? "Something went wrong. Please try again." : error?.message || "Something went wrong.",
  };
}

function logPropertyUploadError(error, { isProduction = false, logger = console.error } = {}) {
  if (isProduction || !propertyUploadCategory(error)) return;
  try {
    logger("NIVASA property image workflow error", developmentUploadDiagnostic(error));
  } catch {
    // Diagnostics must not interfere with Express error handling.
  }
}

module.exports = {
  PROPERTY_UPLOAD_CATEGORY,
  configurationEntryPresence,
  cloudinaryConfigurationPresence,
  markPropertyUploadError,
  propertyUploadCategory,
  developmentUploadDiagnostic,
  propertyUploadResponse,
  logPropertyUploadError,
};
