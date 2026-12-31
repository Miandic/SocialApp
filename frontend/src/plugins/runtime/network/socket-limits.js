export const socketMessageLimit = 256 * 1024;
export const documentQueueBytes = 512 * 1024;
export const documentMessageLimit = 60;
const encoder = new TextEncoder();

export function socketMessageSize(body) {
  if (typeof body === "string") return encoder.encode(body).byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  throw new TypeError("Expected text or an ArrayBuffer");
}

export function validateClose(code, reason = "") {
  if (code !== undefined && code !== 1000 && !(Number.isInteger(code) && code >= 3000 && code <= 4999))
    throw new RangeError("Invalid close code");
  if (typeof reason !== "string") throw new TypeError("Invalid close reason");
  if (reason.length > 123 || socketMessageSize(reason) > 123) throw new RangeError("Close reason too long");
}
