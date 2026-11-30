import type {
  SigningCredentialStatus,
  SigningCredentialPlatform,
  SigningSourceCredentialStatus,
  SigningProfileMetadata,
} from "../../../../packages/contracts/src/signing";
import { api } from "./api";

export async function listSigningProfiles(repositoryId: string): Promise<SigningProfileMetadata[]> {
  return (await api.signingProfiles(repositoryId)).profiles;
}

export async function approveSigningProfile(repositoryId: string, name: string): Promise<void> {
  await api.approveSigningProfile(repositoryId, name);
}

export async function getSigningCredentialStatus(
  repositoryId: string,
  name: string,
  platform: SigningCredentialPlatform
): Promise<SigningCredentialStatus> {
  return api.signingCredentialStatus(repositoryId, name, platform);
}

export async function installSigningCredentials(
  repositoryId: string,
  name: string,
  platform: SigningCredentialPlatform,
  credentials: unknown
): Promise<SigningCredentialStatus> {
  return api.installSigningCredentials(repositoryId, name, platform, credentials);
}

export async function removeSigningCredentials(
  repositoryId: string,
  name: string,
  platform: SigningCredentialPlatform
): Promise<SigningCredentialStatus> {
  return api.removeSigningCredentials(repositoryId, name, platform);
}

export async function getSigningSourceCredentialStatus(
  repositoryId: string
): Promise<SigningSourceCredentialStatus> {
  return api.signingSourceCredentialStatus(repositoryId);
}

export async function installSigningSourceCredential(
  repositoryId: string,
  token: string
): Promise<SigningSourceCredentialStatus> {
  return api.installSigningSourceCredential(repositoryId, token);
}

export async function removeSigningSourceCredential(
  repositoryId: string
): Promise<SigningSourceCredentialStatus> {
  return api.removeSigningSourceCredential(repositoryId);
}

const MAX_CREDENTIAL_FILE_BYTES = 64 * 1024;

/** Reads a credential file chosen by the user; throws when it is too large or not a JSON object. */
export async function readCredentialFile(file: File): Promise<Record<string, unknown>> {
  if (file.size > MAX_CREDENTIAL_FILE_BYTES) throw new Error("credentials_file_too_large");
  const value: unknown = JSON.parse(await file.text());
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("invalid_credentials");
  return Object.fromEntries(Object.entries(value));
}

export function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string") resolve(result.slice(result.indexOf(",") + 1));
      else reject(new Error("file_unreadable"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("file_unreadable"));
    reader.readAsDataURL(file);
  });
}
