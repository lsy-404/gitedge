import type {
  SigningMachineContext,
  SigningPlatform,
  SigningProfile,
  SigningReconcileDispatch,
  SigningRequest,
  SigningStage,
  SigningSubmission,
} from "../../../../packages/contracts/src/signing";
import type { TrustedUser } from "../../../../packages/contracts/src/index";

export interface SigningEnv {
  readonly LOG_LEVEL?: string;
  readonly DB: D1Database;
  readonly FORGE: Pick<Fetcher, "fetch">;
  readonly GIT: Pick<Fetcher, "fetch">;
  readonly SIGNING_COORDINATORS: DurableObjectNamespace<import("./coordinator").SigningCoordinator>;
  readonly TESTFLIGHT_PORTALS?: string;
  readonly TESTFLIGHT_ELIGIBILITY_KEY?: string;
  readonly TESTFLIGHT_REGISTRY: DurableObjectNamespace<
    import("./testflight-registry").TestFlightRegistry
  >;
  readonly APPLE_REMOTE_SIGNERS: DurableObjectNamespace<
    import("./apple-remote-signer").AppleRemoteSigner
  >;
  readonly SIGNING_ARTIFACTS: R2Bucket;
  readonly SIGNING_ENCRYPTION_KEY: string;
}

export type ApprovedSigningProfile = SigningProfile;

export interface SigningQueueInput {
  readonly runId?: string;
  readonly requestId: string;
  readonly ownerId: string;
  readonly repositoryId: string;
  readonly workflowOid: string;
  readonly workflowPath: string;
  readonly workflowSource: string;
  readonly stage: SigningStage;
  readonly inputDigest: string;
  readonly platform: SigningPlatform;
  readonly generation: number;
  readonly nonce: string;
  readonly timeoutMinutes: number;
  readonly sourceDigest: string;
  readonly profileRevision: string;
}

export interface SigningRetryDetails {
  readonly request: SigningRequest;
  readonly dispatch: SigningReconcileDispatch;
}

export type SigningRetryResult =
  | {
      status: "ready";
      snapshot: SigningRetrySnapshot;
      upload: { key: string; uploadId: string } | null;
    }
  | { status: "not_found" | "expired" | "conflict" };

export interface SigningRetrySnapshot {
  readonly request: SigningRequest;
  readonly dispatchJson: string;
}

export type SourceVerification =
  { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly detail?: string };

export interface SigningExecutionHooks {
  loadApprovedProfile(
    user: TrustedUser,
    repositoryId: string,
    name: string
  ): Promise<ApprovedSigningProfile | null>;
  verifySourceCurrent(
    ownerId: string,
    repositoryId: string,
    profile: ApprovedSigningProfile,
    input: SigningSubmission
  ): Promise<boolean>;
  verifySource(
    user: TrustedUser,
    repositoryId: string,
    profile: ApprovedSigningProfile,
    input: SigningSubmission,
    runIdentity?: string | null,
    audience?: string
  ): Promise<SourceVerification>;
  enqueue(input: SigningQueueInput): Promise<{ runId: string }>;
  verifyNotarization(
    ownerId: string,
    repositoryId: string,
    profile: ApprovedSigningProfile,
    report: unknown
  ): Promise<"Accepted" | "In Progress" | "Invalid" | "Rejected">;
  authorizeCredentials(
    context: SigningMachineContext,
    profile: ApprovedSigningProfile,
    ios: IosGrantBundles | undefined
  ): Promise<{ credentials: Record<string, unknown>; expiresAt: number } | null>;
  verifyOutput(input: {
    context: SigningMachineContext;
    profile: ApprovedSigningProfile;
    platform: SigningPlatform;
    sourceDigest: string;
    sourceCommitOid: string;
    version: string;
    outputDigest: string;
    outputSize: number;
    report: unknown;
  }): Promise<boolean>;
}

export interface SigningStoredRequest extends SigningRequest {
  readonly input: SigningSubmission;
  readonly workflowPath: string;
  readonly workflowSource: string;
  readonly workflowOid: string;
  readonly generation: number;
  readonly nonce: string;
}

/** The app and extension bundle identifiers an `ios_sign` grant carries profiles for. */
export interface IosGrantBundles {
  appBundle: string;
  bundles: string[];
}
