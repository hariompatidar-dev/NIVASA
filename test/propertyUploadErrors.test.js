const test = require("node:test");
const assert = require("node:assert/strict");
const {
  markPropertyUploadError,
  developmentUploadDiagnostic,
  propertyUploadResponse,
  logPropertyUploadError,
  configurationEntryPresence,
} = require("../utils/propertyUploadErrors.js");

function providerContext({ apiKey = true, apiSecret = true, cloudName = true } = {}) {
  return {
    uploadMode: "signed",
    configurationPresence: configurationEntryPresence({
      cloud_name: cloudName ? "test-cloud" : "",
      api_key: apiKey ? "present" : "",
      api_secret: apiSecret ? "present" : "",
    }),
  };
}

test("upload failures receive safe statuses and browser messages", () => {
  assert.deepEqual(
    propertyUploadResponse({ name: "MulterError", code: "LIMIT_FILE_SIZE" }),
    { statusCode: 413, message: "Each image must be 8 MB or smaller." },
  );
  assert.deepEqual(
    propertyUploadResponse({ name: "MulterError", code: "LIMIT_FILE_COUNT" }),
    { statusCode: 413, message: "Choose no more than 8 property images." },
  );
  assert.deepEqual(
    propertyUploadResponse({ name: "MulterError", code: "LIMIT_UNEXPECTED_FILE" }),
    { statusCode: 400, message: "The uploaded images could not be accepted." },
  );

  const providerError = markPropertyUploadError(new Error("private provider detail"), "cloudinary-provider");
  assert.deepEqual(propertyUploadResponse(providerError), {
    statusCode: 502,
    message: "The property images could not be uploaded. Please try again.",
  });
  const validationError = markPropertyUploadError(
    Object.assign(new Error("Property price is invalid."), { name: "ValidationError" }),
    "property-persistence",
  );
  assert.deepEqual(propertyUploadResponse(validationError), {
    statusCode: 400,
    message: "Property price is invalid.",
  });
});

test("installed Cloudinary 2.12.0 unexpected-response errors expose only their SDK fields", () => {
  const error = markPropertyUploadError({
    message: "Server returned unexpected status code - 403",
    http_code: 403,
    name: "UnexpectedResponse",
  }, "cloudinary-provider", providerContext());
  const diagnostic = developmentUploadDiagnostic(error);

  assert.equal(diagnostic.httpStatus, 403);
  assert.equal(diagnostic.cloudinaryErrorName, "UnexpectedResponse");
  assert.equal(diagnostic.cloudinaryErrorCode, null);
  assert.equal(diagnostic.xCldError, null);
  assert.equal(diagnostic.requestId, null);
  assert.equal(diagnostic.providerMessage, "Server returned unexpected status code - 403");
  assert.equal(diagnostic.uploadMode, "signed");
  assert.deepEqual(diagnostic.configurationPresence, {
    cloudNamePresent: true,
    apiKeyPresent: true,
    apiSecretPresent: true,
  });
  assert.deepEqual(Object.keys(diagnostic).sort(), [
    "cloudinaryErrorCode",
    "cloudinaryErrorName",
    "configurationPresence",
    "httpStatus",
    "operation",
    "providerMessage",
    "requestId",
    "uploadMode",
    "xCldError",
  ]);
});

test("extracts X-Cld-Error and request ID only when response headers are exposed", () => {
  const error = markPropertyUploadError({
    http_code: 403,
    name: "UnexpectedResponse",
    message: "generic SDK rejection",
    response: {
      headers: {
        "X-Cld-Error": "Upload denied by account policy",
        "X-Request-Id": "cloudinary-request-123",
      },
    },
  }, "cloudinary-provider", providerContext());
  const diagnostic = developmentUploadDiagnostic(error);

  assert.equal(diagnostic.xCldError, "Upload denied by account policy");
  assert.equal(diagnostic.requestId, "cloudinary-request-123");
});

test("extracts a provider message and code from an exposed response body", () => {
  const error = markPropertyUploadError({
    http_code: 403,
    name: "UnexpectedResponse",
    message: "generic SDK rejection",
    response: {
      body: JSON.stringify({
        error: { message: "This account cannot use the requested upload option.", code: "ACCOUNT_RESTRICTED" },
      }),
    },
  }, "cloudinary-provider", providerContext());
  const diagnostic = developmentUploadDiagnostic(error);

  assert.equal(diagnostic.providerMessage, "This account cannot use the requested upload option.");
  assert.equal(diagnostic.cloudinaryErrorCode, "ACCOUNT_RESTRICTED");
});

test("missing headers and request IDs stay explicitly unavailable", () => {
  const error = markPropertyUploadError({
    http_code: 403,
    name: "UnexpectedResponse",
    message: "generic SDK rejection",
  }, "cloudinary-provider", providerContext());
  const diagnostic = developmentUploadDiagnostic(error);

  assert.equal(diagnostic.xCldError, null);
  assert.equal(diagnostic.requestId, null);
});

test("unexpected SDK error shapes do not throw or expose unrecognized fields", () => {
  const error = markPropertyUploadError({
    message: { unexpected: "value" },
    http_code: "not-a-status",
    response: { headers: "not-a-header-map", body: 42 },
    signature: "untrusted-signature-value",
  }, "cloudinary-provider", providerContext({ apiKey: false }));

  assert.doesNotThrow(() => developmentUploadDiagnostic(error));
  const diagnostic = developmentUploadDiagnostic(error);
  assert.equal(diagnostic.httpStatus, null);
  assert.equal(diagnostic.xCldError, null);
  assert.equal(diagnostic.requestId, null);
  assert.equal(diagnostic.configurationPresence.apiKeyPresent, false);
  assert.equal("signature" in diagnostic, false);

  const inaccessible = markPropertyUploadError(
    new Proxy({}, { get() { throw new Error("unreadable metadata"); } }),
    "cloudinary-provider",
    providerContext(),
  );
  assert.doesNotThrow(() => developmentUploadDiagnostic(inaccessible));
});

test("development diagnostics redact sensitive message values and never log configuration values", () => {
  const error = markPropertyUploadError(
    {
      message: "upload failed api_key=TEST_API_KEY_VALUE token: TEST_TOKEN_VALUE https://user:TEST_PASSWORD_VALUE@example.test/x?signature=TEST_SIGNATURE_VALUE",
      http_code: 403,
      name: "UnexpectedResponse",
      api_key: "UNSELECTED_API_KEY_VALUE",
      api_secret: "UNSELECTED_API_SECRET_VALUE",
      request_options: { Authorization: "UNSELECTED_AUTH_VALUE" },
      query_params: "UNSELECTED_SIGNATURE_VALUE",
    },
    "cloudinary-provider",
    providerContext(),
  );
  let logged;

  logPropertyUploadError(error, { logger: (_message, details) => { logged = details; } });
  const serialized = JSON.stringify(logged);
  for (const secretLikeValue of [
    "TEST_API_KEY_VALUE",
    "TEST_TOKEN_VALUE",
    "TEST_PASSWORD_VALUE",
    "TEST_SIGNATURE_VALUE",
    "UNSELECTED_API_KEY_VALUE",
    "UNSELECTED_API_SECRET_VALUE",
    "UNSELECTED_AUTH_VALUE",
    "UNSELECTED_SIGNATURE_VALUE",
  ]) {
    assert.equal(serialized.includes(secretLikeValue), false);
  }
  assert.equal(logged.configurationPresence.apiKeyPresent, true);
  assert.equal(logged.configurationPresence.apiSecretPresent, true);
  assert.match(logged.providerMessage, /api_key=\[REDACTED\]/);
});

test("diagnostics are development-only and cannot interrupt error handling", () => {
  const error = markPropertyUploadError(new Error("test failure"), "upload-stream");
  const messages = [];

  logPropertyUploadError(error, { isProduction: true, logger: (...args) => messages.push(args) });
  assert.deepEqual(messages, []);
  assert.doesNotThrow(() => logPropertyUploadError(error, { logger() { throw new Error("logger failure"); } }));
  logPropertyUploadError(error, { logger: (...args) => messages.push(args) });
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0][1].operation, "upload-stream");
});
