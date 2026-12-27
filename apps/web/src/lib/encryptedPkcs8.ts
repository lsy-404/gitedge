import {
  EncryptedContentInfo,
  getCrypto,
  PBES2Params,
  PBKDF2Params,
  PKCS8ShroudedKeyBag,
} from "pkijs";

export async function decryptPkcs8(der: Uint8Array<ArrayBuffer>, password: string) {
  const bag = PKCS8ShroudedKeyBag.fromBER(der);
  const params = new PBES2Params({ schema: bag.encryptionAlgorithm.algorithmParams });
  if (params.keyDerivationFunc.algorithmId !== "1.2.840.113549.1.5.12")
    throw new Error("key_invalid");
  const kdf = new PBKDF2Params({ schema: params.keyDerivationFunc.algorithmParams });
  // Limit work requested by an imported file before starting Web Crypto.
  if (
    !Number.isSafeInteger(kdf.iterationCount) ||
    kdf.iterationCount < 1 ||
    kdf.iterationCount > 10_000_000
  )
    throw new Error("key_invalid");
  const secret = new TextEncoder().encode(password);
  try {
    const decoded = await getCrypto(true).decryptEncryptedContentInfo({
      password: secret.buffer,
      encryptedContentInfo: new EncryptedContentInfo({
        contentEncryptionAlgorithm: bag.encryptionAlgorithm,
        encryptedContent: bag.encryptedData,
      }),
    });
    return new Uint8Array(decoded);
  } finally {
    secret.fill(0);
  }
}
