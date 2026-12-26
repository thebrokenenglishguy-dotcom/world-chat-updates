// Web Crypto API E2EE module wire-compatible with Android's E2eeCrypto.kt
// ECDH P-256 (secp256r1) + SHA-256(sharedSecret || "WorldChat-E2EE-v1") + AES-256-GCM (128-bit tag)

const DOMAIN_TAG = new TextEncoder().encode("WorldChat-E2EE-v1");

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function generateEcKeyPair() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return {
    publicKeyBase64: bytesToBase64(spki),
    privateKeyBase64: bytesToBase64(pkcs8),
  };
}

export async function hashPin(pin, salt) {
  const input = new TextEncoder().encode(`${salt}:${pin}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return bytesToBase64(digest);
}

async function deriveDirectAesKey(myPrivateKeyBase64, peerPublicKeyBase64) {
  const privKey = await crypto.subtle.importKey(
    "pkcs8",
    base64ToBytes(myPrivateKeyBase64),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"]
  );
  const pubKey = await crypto.subtle.importKey(
    "spki",
    base64ToBytes(peerPublicKeyBase64),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedBits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: pubKey }, privKey, 256)
  );
  const combined = new Uint8Array(sharedBits.length + DOMAIN_TAG.length);
  combined.set(sharedBits, 0);
  combined.set(DOMAIN_TAG, sharedBits.length);
  const aesBytes = await crypto.subtle.digest("SHA-256", combined);
  return crypto.subtle.importKey("raw", aesBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function deriveRoomAesKey(roomId) {
  const roomBytes = new TextEncoder().encode(roomId);
  const combined = new Uint8Array(roomBytes.length + DOMAIN_TAG.length);
  combined.set(roomBytes, 0);
  combined.set(DOMAIN_TAG, roomBytes.length);
  const aesBytes = await crypto.subtle.digest("SHA-256", combined);
  return crypto.subtle.importKey("raw", aesBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptWithAesKey(plaintext, aesKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, tagLength: 128 }, aesKey, encoded)
  );
  return {
    ciphertextBase64: bytesToBase64(encrypted),
    ivBase64: bytesToBase64(iv),
  };
}

async function decryptWithAesKey(ciphertextBase64, ivBase64, aesKey) {
  const iv = base64ToBytes(ivBase64);
  const ciphertext = base64ToBytes(ciphertextBase64);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    aesKey,
    ciphertext
  );
  return new TextDecoder().decode(plainBuf);
}

export async function encryptDirect(plaintext, myPrivateKeyBase64, peerPublicKeyBase64) {
  const key = await deriveDirectAesKey(myPrivateKeyBase64, peerPublicKeyBase64);
  return encryptWithAesKey(plaintext, key);
}

export async function decryptDirect(ciphertextBase64, ivBase64, myPrivateKeyBase64, peerPublicKeyBase64) {
  const key = await deriveDirectAesKey(myPrivateKeyBase64, peerPublicKeyBase64);
  return decryptWithAesKey(ciphertextBase64, ivBase64, key);
}

export async function encryptRoom(plaintext, roomId) {
  const key = await deriveRoomAesKey(roomId);
  return encryptWithAesKey(plaintext, key);
}

export async function decryptRoom(ciphertextBase64, ivBase64, roomId) {
  const key = await deriveRoomAesKey(roomId);
  return decryptWithAesKey(ciphertextBase64, ivBase64, key);
}

const IMG_V1_PREFIX = "__MK_IMG_V1__:";
const IMG_V2_PREFIX = "__MK_IMG_V2__:";
const FILE_V1_PREFIX = "__MK_FILE_V1__:";
const CHUNK_FILE_V1_PREFIX = "__MK_CHUNK_FILE_V1__:";

function encodeTextB64(value) {
  return bytesToBase64(new TextEncoder().encode(String(value || "")));
}

function decodeTextB64(encoded) {
  return new TextDecoder().decode(base64ToBytes(encoded));
}

export function encodeImageEnvelope(name, caption, base64Jpeg, isHd = false) {
  const hdFlag = isHd ? "1" : "0";
  return `${IMG_V2_PREFIX}${hdFlag}|${encodeTextB64(String(name || "photo.jpg").slice(0, 120))}|${encodeTextB64(String(caption || "").slice(0, 2000))}|${base64Jpeg}`;
}

export function encodeFileEnvelope(name, mimeType, base64Bytes) {
  return `${FILE_V1_PREFIX}${encodeTextB64(String(name || "attachment").slice(0, 120))}|${encodeTextB64(String(mimeType || "*/*").slice(0, 100))}|${base64Bytes}`;
}

export function encodeChunkedFileEnvelope(name, mimeType, chunkCount, totalBytes) {
  return `${CHUNK_FILE_V1_PREFIX}${encodeTextB64(String(name || "attachment").slice(0, 120))}|${encodeTextB64(String(mimeType || "*/*").slice(0, 100))}|${chunkCount}|${totalBytes}`;
}

export function decodeMediaEnvelope(payload) {
  if (!payload || typeof payload !== "string") return null;
  try {
    if (payload.startsWith(IMG_V2_PREFIX)) {
      const rest = payload.slice(IMG_V2_PREFIX.length);
      const i1 = rest.indexOf("|");
      const i2 = rest.indexOf("|", i1 + 1);
      const i3 = rest.indexOf("|", i2 + 1);
      if (i1 < 0 || i2 < 0 || i3 < 0) return null;
      const hdFlag = rest.slice(0, i1);
      const name = decodeTextB64(rest.slice(i1 + 1, i2)) || "photo.jpg";
      const caption = decodeTextB64(rest.slice(i2 + 1, i3));
      const base64Jpeg = rest.slice(i3 + 1);
      if (!base64Jpeg) return null;
      return { kind: "IMAGE", name, caption, base64Jpeg, isHd: hdFlag === "1" };
    }
    if (payload.startsWith(IMG_V1_PREFIX)) {
      const rest = payload.slice(IMG_V1_PREFIX.length);
      const i1 = rest.indexOf("|");
      const i2 = rest.indexOf("|", i1 + 1);
      if (i1 < 0 || i2 < 0) return null;
      const name = decodeTextB64(rest.slice(0, i1)) || "photo.jpg";
      const caption = decodeTextB64(rest.slice(i1 + 1, i2));
      const base64Jpeg = rest.slice(i2 + 1);
      if (!base64Jpeg) return null;
      return { kind: "IMAGE", name, caption, base64Jpeg, isHd: false };
    }
    if (payload.startsWith(FILE_V1_PREFIX)) {
      const rest = payload.slice(FILE_V1_PREFIX.length);
      const i1 = rest.indexOf("|");
      const i2 = rest.indexOf("|", i1 + 1);
      if (i1 < 0 || i2 < 0) return null;
      const name = decodeTextB64(rest.slice(0, i1)) || "attachment";
      const mimeType = decodeTextB64(rest.slice(i1 + 1, i2)) || "*/*";
      const base64Bytes = rest.slice(i2 + 1);
      if (!base64Bytes) return null;
      return { kind: "FILE", name, mimeType, base64Bytes };
    }
    if (payload.startsWith(CHUNK_FILE_V1_PREFIX)) {
      const rest = payload.slice(CHUNK_FILE_V1_PREFIX.length);
      const parts = rest.split("|");
      if (parts.length !== 4) return null;
      const name = decodeTextB64(parts[0]) || "attachment";
      const mimeType = decodeTextB64(parts[1]) || "*/*";
      const chunkCount = parseInt(parts[2], 10);
      const totalBytes = parseInt(parts[3], 10) || 0;
      if (!Number.isFinite(chunkCount) || chunkCount <= 0) return null;
      return { kind: "CHUNK_FILE", name, mimeType, chunkCount, totalBytes };
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizePhone(raw) {
  return raw.trim().replace(/[\s\-()]/g, "");
}

export function normalizeEmail(raw) {
  return raw.trim().toLowerCase();
}

export function normalizeUsername(raw, fallbackName) {
  let candidate = raw.trim().replace(/\s+/g, "_");
  if (!candidate) {
    candidate = fallbackName
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "_")
      .replace(/[^a-z0-9_]/g, "");
  }
  if (!candidate) candidate = "user";
  return candidate.startsWith("@") ? candidate : `@${candidate}`;
}

export function directPairId(userA, userB) {
  return [userA, userB].sort().join("_");
}

export function parseInviteCode(rawScan) {
  const trimmed = (rawScan || "").trim();
  if (!trimmed) return null;
  let code = trimmed;
  if (trimmed.toLowerCase().startsWith("worldchat://invite/")) {
    code = trimmed.slice("worldchat://invite/".length).trim();
  } else if (trimmed.toLowerCase().includes("invite=")) {
    code = trimmed.split(/invite=/i)[1].split("&")[0].trim();
  }
  code = code.toUpperCase();
  return /^WC-[A-Z0-9]{6,12}$/.test(code) ? code : null;
}
