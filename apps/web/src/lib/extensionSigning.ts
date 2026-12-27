import { unzipSync } from "fflate";

const MAX_ZIP = 32 * 1024 * 1024;
const MAX_UNPACKED = 128 * 1024 * 1024;
const MAX_MANIFEST = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function u32(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
}
function varint(value: number): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 128;
    bytes.push(byte);
  } while (value);
  return Uint8Array.from(bytes);
}
function field(number: number, value: Uint8Array): Uint8Array<ArrayBuffer> {
  return concat(varint(number * 8 + 2), varint(value.length), value);
}
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  return value >>> 0;
});
function checksum(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  return (crc ^ 0xffffffff) >>> 0;
}

export function inspectExtensionZip(data: Uint8Array): {
  name: string;
  version: string;
  key?: string;
} {
  if (data.length < 22 || data.length > MAX_ZIP) throw new Error("zip_size");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const read16 = (offset: number) => {
    if (offset < 0 || offset + 2 > data.length) throw new Error("zip_invalid");
    return view.getUint16(offset, true);
  };
  const read32 = (offset: number) => {
    if (offset < 0 || offset + 4 > data.length) throw new Error("zip_invalid");
    return view.getUint32(offset, true);
  };
  let end = data.length - 22;
  while (
    end >= Math.max(0, data.length - 65557) &&
    (read32(end) !== 0x06054b50 || end + 22 + read16(end + 20) !== data.length)
  )
    end--;
  if (
    end < 0 ||
    read32(end) !== 0x06054b50 ||
    (end >= 20 && read32(end - 20) === 0x07064b50) ||
    read16(end + 4) ||
    read16(end + 6)
  )
    throw new Error("zip_invalid");
  const count = read16(end + 10),
    centralSize = read32(end + 12),
    centralOffset = read32(end + 16);
  if (!count || count > 4096 || count !== read16(end + 8) || centralOffset + centralSize !== end)
    throw new Error("zip_invalid");
  const entries = new Map<string, { crc: number; size: number }>();
  const normalizedNames = new Set<string>();
  const intervals: Array<[number, number]> = [];
  let offset = centralOffset,
    total = 0;
  for (let i = 0; i < count; i++) {
    if (read32(offset) !== 0x02014b50 || offset + 46 > end) throw new Error("zip_invalid");
    const flags = read16(offset + 8),
      method = read16(offset + 10),
      crc = read32(offset + 16),
      compressed = read32(offset + 20),
      size = read32(offset + 24);
    const nameLength = read16(offset + 28),
      extra = read16(offset + 30),
      comment = read16(offset + 32),
      disk = read16(offset + 34),
      local = read32(offset + 42);
    const next = offset + 46 + nameLength + extra + comment;
    if (
      !nameLength ||
      next > end ||
      disk ||
      // Info-ZIP also sets its compression-level bits on entries it decides to store.
      (flags & ~0x80e) !== 0 ||
      ![0, 8].includes(method) ||
      size === 0xffffffff ||
      compressed === 0xffffffff ||
      local === 0xffffffff
    )
      throw new Error("zip_invalid");
    const rawName = data.subarray(offset + 46, offset + 46 + nameLength);
    if (!(flags & 0x800) && rawName.some((byte) => byte > 127)) throw new Error("zip_invalid");
    const name = decoder.decode(rawName);
    const normalizedName = name.normalize("NFC").toLowerCase();
    if (
      !name ||
      name.startsWith("/") ||
      /^[A-Za-z]:/.test(name) ||
      name.includes("\\") ||
      name.includes("\0") ||
      name
        .split("/")
        .some(
          (part, index, all) => part === "." || part === ".." || (!part && index !== all.length - 1)
        ) ||
      normalizedNames.has(normalizedName)
    )
      throw new Error("zip_invalid");
    normalizedNames.add(normalizedName);
    const attributes = read32(offset + 38),
      madeBy = read16(offset + 4) >> 8;
    if (madeBy === 3 && ((attributes >>> 16) & 0xf000) === 0xa000) throw new Error("zip_invalid");
    if (
      read32(local) !== 0x04034b50 ||
      read16(local + 6) !== flags ||
      read16(local + 8) !== method ||
      read16(local + 26) !== nameLength
    )
      throw new Error("zip_invalid");
    const localName = data.subarray(local + 30, local + 30 + nameLength);
    if (
      localName.length !== rawName.length ||
      localName.some((byte, index) => byte !== rawName[index])
    )
      throw new Error("zip_invalid");
    const start = local + 30 + nameLength + read16(local + 28),
      finish = start + compressed;
    if (
      finish > centralOffset ||
      start > finish ||
      (!(flags & 8) &&
        (read32(local + 14) !== crc ||
          read32(local + 18) !== compressed ||
          read32(local + 22) !== size))
    )
      throw new Error("zip_invalid");
    if (method === 0 && compressed !== size) throw new Error("zip_invalid");
    total += size;
    if (total > MAX_UNPACKED || (name === "manifest.json" && size > MAX_MANIFEST))
      throw new Error("zip_size");
    intervals.push([local, finish]);
    entries.set(name, { crc, size });
    offset = next;
  }
  if (offset !== end || !entries.has("manifest.json")) throw new Error("zip_invalid");
  intervals.sort((a, b) => a[0] - b[0]);
  if (intervals.some((entry, index) => index > 0 && entry[0] < intervals[index - 1]![1]))
    throw new Error("zip_invalid");
  const files = unzipSync(data);
  for (const [name, entry] of entries) {
    const contents = files[name];
    if (!contents || contents.length !== entry.size || checksum(contents) !== entry.crc)
      throw new Error("zip_invalid");
  }
  const manifest: unknown = JSON.parse(decoder.decode(files["manifest.json"]));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest))
    throw new Error("manifest_invalid");
  const value = manifest as Record<string, unknown>;
  if (
    value.manifest_version !== 3 ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    typeof value.version !== "string" ||
    !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(value.version) ||
    value.version.split(".").some((part) => Number(part) > 65535) ||
    value.version.split(".").every((part) => Number(part) === 0)
  )
    throw new Error("manifest_invalid");
  return { name: value.name, version: value.version };
}

async function decodePem(pem: string, password: string) {
  if (pem.length > 32768) throw new Error("key_invalid");
  const match =
    /^\s*-----BEGIN (ENCRYPTED )?PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END \1PRIVATE KEY-----\s*$/.exec(
      pem
    );
  if (!match) throw new Error("key_invalid");
  const binary = atob(match[2]!.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  if (!match[1]) return bytes;
  const { decryptPkcs8 } = await import("./encryptedPkcs8");
  return decryptPkcs8(bytes, password);
}
function encodePem(bytes: Uint8Array): string {
  const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  return `-----BEGIN PUBLIC KEY-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----\n`;
}

export async function signExtension(zip: Uint8Array<ArrayBuffer>, pem: string, password = "") {
  const manifest = inspectExtensionZip(zip);
  const der = await decodePem(pem, password);
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey(
      "pkcs8",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      true,
      ["sign"]
    );
  } finally {
    der.fill(0);
  }
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  if (
    !jwk.n ||
    !jwk.e ||
    privateKey.algorithm.name !== "RSASSA-PKCS1-v1_5" ||
    (privateKey.algorithm as RsaHashedKeyAlgorithm).modulusLength < 2048
  )
    throw new Error("key_invalid");
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    true,
    ["verify"]
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", publicKey));
  const idBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", spki)).subarray(0, 16);
  const id = Array.from(idBytes, (byte) =>
    String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))
  ).join("");
  const signedHeader = field(1, idBytes);
  const message = concat(
    encoder.encode("CRX3 SignedData\0"),
    u32(signedHeader.length),
    signedHeader,
    zip
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, message)
  );
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, message)))
    throw new Error("verify_failed");
  const proof = concat(field(1, spki), field(2, signature));
  const header = concat(field(2, proof), field(10000, signedHeader));
  return {
    crx: concat(encoder.encode("Cr24"), u32(3), u32(header.length), header, zip),
    publicKey: encodePem(spki),
    id,
    manifest,
  };
}
