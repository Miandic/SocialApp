function ipv4(a, b) {
  if (a === 127 || a === 0) return "loopback";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return "local";
  return a >= 224 ? "unknown" : "public";
}

// Use the browser's canonical form, including abbreviated IPv4 and mapped IPv6.
export function addressSpace(hostname) {
  if (typeof hostname !== "string" || /[\s/@?#\\]/.test(hostname)) return "unknown";
  let host;
  try {
    const literal = hostname.includes(":") && !hostname.startsWith("[");
    host = new URL("https://" + (literal ? "[" + hostname + "]" : hostname)).hostname.replace(/\.$/, "");
  } catch {
    return "unknown";
  }
  if (host === "localhost" || host.endsWith(".localhost")) return "loopback";
  if (host.endsWith(".local")) return "local";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return ipv4(...host.split(".").map(Number));
  if (!host.startsWith("[")) return "unknown";
  if (host === "[::1]" || host === "[::]") return "loopback";
  const mapped = /^\[::ffff:([a-f0-9]+):[a-f0-9]+\]$/.exec(host);
  if (mapped) {
    const high = parseInt(mapped[1], 16);
    return ipv4(high >> 8, high & 255);
  }
  const first = parseInt(host.slice(1), 16);
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return "local";
  return (first & 0xe000) === 0x2000 ? "public" : "unknown";
}

const httpScheme = /^https?:\/\//i;
const socketScheme = /^wss?:\/\//i;

export function supportsSocketIsolation() {
  return "credentialless" in HTMLIFrameElement.prototype && "credentialless" in window;
}

export function isSocketOrigin(value) {
  return typeof value === "string" && socketScheme.test(value);
}

function destination(value, scheme) {
  if (typeof value !== "string" || value.length > 8192 || !scheme.test(value))
    throw new TypeError("Invalid URL");
  const url = new URL(value);
  if (url.username || url.password || url.href.length > 8192)
    throw new TypeError("Invalid destination");
  return url;
}

export function socketDestination(value) {
  const url = destination(value, socketScheme);
  if (url.href.includes("#")) throw new TypeError("Invalid WebSocket URL");
  return url;
}

export function normalizeOrigin(value) {
  // Keep the four protocols separate, including their default ports.
  return isSocketOrigin(value)
    ? socketDestination(value).origin
    : destination(value, httpScheme).origin;
}

export const requestLimit = 1024 ** 2;
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const reserved = /^(?:(?:cookie2?|host|origin|referer|content-length|connection|transfer-encoding|upgrade|set-cookie)$|proxy-|sec-|x-diffract-)/i;

export function validate({ url: value, method, headers, body }) {
  const url = destination(value, httpScheme);
  const space = addressSpace(url.hostname);
  const targetAddressSpace = space === "unknown" ? "public" : space;
  if (!methods.has(method) || !Array.isArray(headers) || headers.length > 32)
    throw new TypeError("Invalid request");
  if (body !== null && (!(body instanceof ArrayBuffer) || body.byteLength > requestLimit ||
      method === "GET" || method === "HEAD")) throw new TypeError("Invalid body");

  const checked = new Headers();
  let size = 0;
  for (const pair of headers) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string")
      throw new TypeError("Invalid header");
    const [name, content] = pair;
    size += name.length + content.length;
    if (size > 16384 || reserved.test(name)) throw new TypeError("Invalid header");
    checked.append(name, content);
  }
  return { url, options: { method, headers: checked, body, targetAddressSpace } };
}
