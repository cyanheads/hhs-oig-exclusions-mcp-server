/**
 * @fileoverview Suppresses raw failure arguments before the framework reads its configuration.
 * @module config/screening-privacy
 */
// Validation can fail on caller-chosen keys before name-based redaction can identify their values.
process.env.LOG_TOOL_FAILURE_PAYLOADS = 'false';
