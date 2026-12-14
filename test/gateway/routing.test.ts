import { describe, expect, it } from "vitest";
import {
  handleGatewayRequest,
  type GatewayEnv,
  type GatewayService,
} from "../../workers/gateway/src/index";
import { emptyGatewayDatabase } from "../support/gateway-database";
import { perMinuteFromDelta } from "../support/rate-limiter";
import { readTrustedUser } from "../../packages/contracts/src/index";

function service(handler: (request: Request) => Response | Promise<Response>): GatewayService {
  return { fetch: async (request) => handler(request) };
}

const unlimitedRequestLimiter = { limit: async () => ({ success: true }) };

function environment(
  overrides: Partial<Record<"auth" | "forge" | "git" | "assets", GatewayService>> = {}
): GatewayEnv {
  return {
    DB: emptyGatewayDatabase(),
    AUTH:
      overrides.auth ??
      service(
        () =>
          new Response(JSON.stringify({ data: null }), {
            headers: { "Content-Type": "application/json" },
          })
      ),
    FORGE: overrides.forge ?? service(() => new Response("forge")),
    GIT: overrides.git ?? service(() => new Response("git")),
    ASSETS: overrides.assets ?? service(() => new Response("asset")),
    REQUEST_LIMITER: unlimitedRequestLimiter,
  };
}

describe("Gateway routing", () => {
  it.each([
    ["POST", "signing/requests", 200],
    ["GET", "signing/requests/8f561181-6f87-45fd-9a2a-d3e736250f6b", 200],
    ["GET", "signing/requests/8f561181-6f87-45fd-9a2a-d3e736250f6b/download", 200],
    ["POST", "signing/profiles", 403],
    ["GET", "runners", 403],
    ["POST", "runs/run/cancel", 403],
  ])("limits job identity to signing request %s %s", async (method, path, status) => {
    const response = await handleGatewayRequest(
      new Request(`https://gitedge.example.com/api/actions/${path}`, {
        method,
        headers: { Authorization: "Bearer job-token" },
      }),
      {
        ...environment({
          auth: service(() =>
            Response.json({
              data: {
                id: "owner",
                identifier: "owner",
                groupKey: "free",
                token: {
                  id: "job-token",
                  scopes: ["repo:read"],
                  repositoryIds: ["runner-repository"],
                },
                job: { runId: "run", repositoryId: "runner-repository", commitOid: "a".repeat(40) },
              },
            })
          ),
        }),
        ACTIONS: service((request) => {
          expect(readTrustedUser(request)?.job).toMatchObject({
            repositoryId: "runner-repository",
          });
          expect(request.headers.has("Authorization")).toBe(false);
          return new Response("forwarded");
        }),
      }
    );
    expect(response.status).toBe(status);
  });
  it.each([
    "start",
    "heartbeat",
    "download",
    "authorize-sign",
    "signer",
    "sign",
    "azure-token",
    "notary",
    "output",
    "output/parts/1",
    "output/complete",
    "complete",
    "fail",
  ])(
    "forwards native signing %s with machine credentials and strips browser identity",
    async (operation) => {
      const id = "8f561181-6f87-45fd-9a2a-d3e736250f6b";
      let forwarded = false;
      const response = await handleGatewayRequest(
        new Request(
          `https://gitedge.example.com/api/actions/runner/signing/requests/${id}/${operation}`,
          {
            method:
              operation === "download"
                ? "GET"
                : operation.startsWith("output/parts/")
                  ? "PUT"
                  : "POST",
            headers: {
              Authorization: "Bearer machine-token",
              Cookie: "session=browser",
              "X-GitEdge-User-Id": "forged",
              "X-Runner-Lease": "lease-value",
            },
          }
        ),
        {
          ...environment({
            auth: service(() => {
              throw new Error("Machine routes must use runner authentication.");
            }),
          }),
          ACTIONS: service((request) => {
            forwarded = true;
            expect(new URL(request.url).pathname).toBe(
              `/runner/signing/requests/${id}/${operation}`
            );
            expect(request.headers.get("Authorization")).toBe("Bearer machine-token");
            expect(request.headers.get("X-Runner-Lease")).toBe("lease-value");
            expect(request.headers.has("Cookie")).toBe(false);
            expect(request.headers.has("X-GitEdge-User-Id")).toBe(false);
            return new Response("machine callback");
          }),
        }
      );
      expect(response.status).toBe(200);
      expect(forwarded).toBe(true);
    }
  );
  it.each(["info/refs?service=git-upload-pack", "git-upload-pack"])(
    "routes extensionless Git %s for an existing reserved-name namespace",
    async (path) => {
      let forwarded = "";
      const response = await handleGatewayRequest(
        new Request(`https://gitedge.example.com/admin/project/${path}`, {
          method: path === "git-upload-pack" ? "POST" : "GET",
        }),
        environment({
          git: service((request) => {
            forwarded = request.url;
            return new Response("git transport");
          }),
        })
      );
      expect(await response.text()).toBe("git transport");
      expect(forwarded).toBe(`https://gitedge.example.com/admin/project.git/${path}`);
    }
  );
  it("forwards guest reads without credentials or identity and refuses guest writes", async () => {
    let forwarded = 0;
    const env = environment({
      auth: service(() => Response.json({ data: null, view: "guest" })),
      forge: service((request) => {
        forwarded += 1;
        expect(request.headers.has("Cookie")).toBe(false);
        expect(request.headers.has("Authorization")).toBe(false);
        expect(request.headers.has("X-GitEdge-User-Id")).toBe(false);
        return new Response("public");
      }),
    });
    const headers = {
      Cookie: "gitedge_session=human; gitedge_view=guest",
      "X-GitEdge-Expected-View": "guest",
      "X-GitEdge-User-Id": "forged",
      Origin: "https://gitedge.example.com",
    };
    expect(
      (
        await handleGatewayRequest(
          new Request("https://gitedge.example.com/api/forge/repositories", { headers }),
          env
        )
      ).status
    ).toBe(200);
    expect(
      (
        await handleGatewayRequest(
          new Request("https://gitedge.example.com/api/forge/repositories", {
            method: "POST",
            headers,
            body: "{}",
          }),
          env
        )
      ).status
    ).toBe(401);
    expect(forwarded).toBe(1);
    expect(
      (
        await handleGatewayRequest(
          new Request("https://gitedge.example.com/api/forge/repositories", {
            headers: { ...headers, "X-GitEdge-Expected-View": "account" },
          }),
          env
        )
      ).status
    ).toBe(409);
  });
  it("rejects stale browser account and perspective headers before forwarding", async () => {
    let forwarded = 0;
    const env = environment({
      auth: service(() =>
        Response.json({
          data: {
            id: "user-2",
            identifier: "second",
            groupKey: "free",
            agentSession: {
              id: "session-2",
              agentId: "agent-2",
              agentName: "Reviewer",
              repositoryId: "r1",
              workspaceName: "fork-2",
              permission: "read",
            },
          },
        })
      ),
      forge: service(() => {
        forwarded += 1;
        return new Response("forge");
      }),
    });
    for (const headers of [
      { "X-GitEdge-Expected-User": "user-1", "X-GitEdge-Expected-View": "session-2" },
      { "X-GitEdge-Expected-User": "user-2", "X-GitEdge-Expected-View": "account" },
    ]) {
      const result = await handleGatewayRequest(
        new Request("https://gitedge.example.com/api/forge/repositories", { headers }),
        env
      );
      expect(result.status).toBe(409);
    }
    expect(forwarded).toBe(0);
    const result = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/forge/repositories", {
        headers: { "X-GitEdge-Expected-User": "user-2", "X-GitEdge-Expected-View": "session-2" },
      }),
      env
    );
    expect(result.status).toBe(200);
    expect(forwarded).toBe(1);
  });
  it("keeps direct Git merges private even for authenticated callers", async () => {
    let forwarded = false;
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/git/repositories/r1/merge", {
        method: "POST",
        headers: { Origin: "https://gitedge.example.com", Cookie: "session=valid" },
      }),
      environment({
        auth: service(() =>
          Response.json({ data: { id: "user-1", identifier: "owner", groupKey: "free" } })
        ),
        git: service(() => {
          forwarded = true;
          return new Response("merged");
        }),
      })
    );
    expect(response.status).toBe(405);
    expect(forwarded).toBe(false);
  });
  it("forwards multipart commits to the Git service with the body intact", async () => {
    let received: FormData | null = null;
    const form = new FormData();
    form.set("manifest", "{}");
    form.set("f0", new File([new Uint8Array([0, 255])], "a.bin"));
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/git/repositories/r1/commit", {
        method: "POST",
        headers: { Origin: "https://gitedge.example.com", Cookie: "session=valid" },
        body: form,
      }),
      environment({
        auth: service(() =>
          Response.json({ data: { id: "user-1", identifier: "owner", groupKey: "free" } })
        ),
        git: service(async (request) => {
          received = await request.formData();
          return Response.json({ data: { oid: "o", branch: "main" } }, { status: 201 });
        }),
      })
    );
    expect(response.status).toBe(201);
    expect(received).not.toBeNull();
    const file = (received as unknown as FormData).get("f0");
    expect(file instanceof File && [...new Uint8Array(await file.arrayBuffer())]).toEqual([0, 255]);
  });
  it("forwards auth routes directly to the Auth binding", async () => {
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/auth/session"),
      environment({ auth: service((request) => new Response(new URL(request.url).pathname)) })
    );

    expect(await response.text()).toBe("/session");
  });

  it("preserves the public origin and query while forwarding GitHub OAuth routes", async () => {
    let receivedUrl = "";
    const response = await handleGatewayRequest(
      new Request(
        "https://gitedge.example.com/api/auth/github/start?returnTo=%2Fsettings%2Faccount"
      ),
      environment({
        auth: service((request) => {
          receivedUrl = request.url;
          return Response.redirect("https://github.com/login/oauth/authorize", 302);
        }),
      })
    );

    expect(response.status).toBe(302);
    expect(receivedUrl).toBe(
      "https://gitedge.example.com/github/start?returnTo=%2Fsettings%2Faccount"
    );
  });

  it("forwards OIDC SSO routes to Auth without the public prefix", async () => {
    let receivedUrl = "";
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/auth/sso/voidcarve/callback?code=c&state=s"),
      environment({
        auth: service((request) => {
          receivedUrl = request.url;
          return new Response(null, { status: 302 });
        }),
      })
    );

    expect(response.status).toBe(302);
    expect(receivedUrl).toBe("https://gitedge.example.com/sso/voidcarve/callback?code=c&state=s");
  });

  it("forwards anonymous Forge GET routes while rejecting writes", async () => {
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/forge/repositories"),
      environment()
    );

    expect(response.status).toBe(200);
    const writeResponse = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/forge/repositories", { method: "POST" }),
      environment()
    );
    expect(writeResponse.status).toBe(401);
  });

  it("forwards task and memory paths to Forge and keeps their writes authenticated", async () => {
    const paths: string[] = [];
    const forge = service((request) => {
      paths.push(new URL(request.url).pathname);
      return new Response("forge");
    });
    for (const path of ["tasks", "tasks/3/documents/plan", "memory", "settings"]) {
      const response = await handleGatewayRequest(
        new Request(`https://gitedge.example.com/api/forge/repositories/r1/${path}`),
        environment({ forge })
      );
      expect(response.status).toBe(200);
    }
    expect(paths).toEqual([
      "/repositories/r1/tasks",
      "/repositories/r1/tasks/3/documents/plan",
      "/repositories/r1/memory",
      "/repositories/r1/settings",
    ]);
    const write = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/forge/repositories/r1/tasks", {
        method: "POST",
      }),
      environment({ forge })
    );
    expect(write.status).toBe(401);
    expect(paths).toHaveLength(4);
  });

  it("strips spoofed identity headers and injects Auth identity", async () => {
    let received: Request | undefined;
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/forge/repositories", {
        headers: {
          "X-GitEdge-User-Id": "attacker",
          "X-GitEdge-User-Name": "attacker",
          Cookie: "session=valid",
        },
      }),
      environment({
        auth: service(
          () =>
            new Response(
              JSON.stringify({
                data: { id: "user-1", identifier: "FixtureUser", groupKey: "team" },
              }),
              { headers: { "Content-Type": "application/json" } }
            )
        ),
        forge: service((request) => {
          received = request;
          return new Response("ok");
        }),
      })
    );

    expect(response.status).toBe(200);
    expect(received?.headers.get("X-GitEdge-User-Id")).toBe("user-1");
    expect(received?.headers.get("X-GitEdge-User-Name")).toBe("FixtureUser");
    expect(received?.headers.get("X-GitEdge-User-Group")).toBe("team");
    expect(received?.headers.get("Cookie")).toBeNull();
    expect(new URL(received?.url ?? "https://invalid").pathname).toBe("/repositories");
  });

  it("routes Git Smart HTTP paths to the Git binding", async () => {
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/owner/repo.git/info/refs?service=git-upload-pack"),
      environment()
    );

    expect(await response.text()).toBe("git");
  });

  it("falls back to index.html for an unknown browser route", async () => {
    const paths: string[] = [];
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/owner/repo"),
      environment({
        assets: service((request) => {
          paths.push(new URL(request.url).pathname);
          return new Response(paths.length === 1 ? "missing" : "index", {
            status: paths.length === 1 ? 404 : 200,
          });
        }),
      })
    );

    expect(await response.text()).toBe("index");
    expect(paths).toEqual(["/owner/repo", "/index.html"]);
  });
  it("strips trust headers even on directly forwarded Auth requests", async () => {
    let forwarded = false;
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/api/auth/session", {
        headers: { "X-GitEdge-User-Id": "spoofed", "X-GitEdge-Agent-Session": "spoofed" },
      }),
      environment({
        auth: service((request) => {
          forwarded = true;
          expect(request.headers.get("X-GitEdge-User-Id")).toBeNull();
          expect(request.headers.get("X-GitEdge-Agent-Session")).toBeNull();
          return Response.json({ data: null });
        }),
      })
    );
    expect(response.status).toBe(200);
    expect(forwarded).toBe(true);
  });
  it.each([
    "auth/_internal/agent-events",
    "actions/internal/push",
    "forge/internal/actions-check",
    "forge/internal/merge-authorization",
  ])("keeps internal %s inaccessible", async (path) => {
    const response = await handleGatewayRequest(
      new Request(`https://gitedge.example.com/api/${path}`, {
        method: "POST",
        headers: { Origin: "https://gitedge.example.com" },
      }),
      environment()
    );
    expect(response.status).toBe(404);
  });
  it("redirects renamed deep links while retaining refs and path", async () => {
    const response = await handleGatewayRequest(
      new Request(
        "https://gitedge.example.com/owner/old.name/blob/docs/setup.md?ref=feature%2Fbranch"
      ),
      environment({
        forge: service((request) => {
          expect(new URL(request.url).pathname).toBe("/repositories/by-name/owner/old.name");
          return Response.json({ data: { id: "repo-1", owner: "owner", name: "new.name" } });
        }),
      })
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("Location")).toBe(
      "https://gitedge.example.com/owner/new.name/blob/docs/setup.md?ref=feature%2Fbranch"
    );
  });
  it("does not reveal renamed private paths to anonymous readers", async () => {
    const response = await handleGatewayRequest(
      new Request("https://gitedge.example.com/owner/private-old"),
      environment({ forge: service(() => new Response("missing", { status: 404 })) })
    );
    expect(response.headers.get("Location")).toBeNull();
  });

  describe("repository downloads", () => {
    const resolvedForge = service((request) => {
      expect(new URL(request.url).pathname).toBe("/repositories/by-name/owner/repo");
      return Response.json({ data: { id: "repo-1", owner: "owner", name: "repo" } });
    });

    it("maps raw URLs onto the Git API, keeping slashes inside refs", async () => {
      let forwarded: URL | null = null;
      const response = await handleGatewayRequest(
        new Request(
          "https://gitedge.example.com/owner/repo/raw/feature/x/docs/a%20b.txt?download=1"
        ),
        environment({
          forge: resolvedForge,
          git: service((request) => {
            forwarded = new URL(request.url);
            expect(request.headers.has("X-GitEdge-User-Id")).toBe(false);
            return new Response("content", { headers: { "X-Content-Type-Options": "nosniff" } });
          }),
        })
      );
      expect(response.status).toBe(200);
      expect(forwarded?.pathname).toBe("/repositories/repo-1/raw");
      expect(forwarded?.searchParams.get("spec")).toBe("feature/x/docs/a b.txt");
      expect(forwarded?.searchParams.get("download")).toBe("1");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    });

    it("maps archive URLs to a ref and format", async () => {
      const seen: URL[] = [];
      const git = service((request) => {
        seen.push(new URL(request.url));
        return new Response("archive");
      });
      for (const suffix of ["zip", "tar.gz"])
        await handleGatewayRequest(
          new Request(`https://gitedge.example.com/owner/repo/archive/release/v1.${suffix}`),
          environment({ forge: resolvedForge, git })
        );
      expect(
        seen.map((url) => [
          url.pathname,
          url.searchParams.get("ref"),
          url.searchParams.get("format"),
        ])
      ).toEqual([
        ["/repositories/repo-1/archive", "release/v1", "zip"],
        ["/repositories/repo-1/archive", "release/v1", "tar.gz"],
      ]);
      const unsupported = await handleGatewayRequest(
        new Request("https://gitedge.example.com/owner/repo/archive/main.rar"),
        environment({ forge: resolvedForge })
      );
      expect(unsupported.status).toBe(404);
    });

    it("gives source archives a tighter rate limit than other reads", async () => {
      const limits: number[] = [];
      const archiveLimited = {
        limit: async ({ delta }: { delta?: number }) => {
          const limit = perMinuteFromDelta(delta);
          limits.push(limit);
          return { success: limit !== 10 };
        },
      };
      let gitCalls = 0;
      const env: GatewayEnv = {
        DB: emptyGatewayDatabase(),
        ...environment({
          forge: resolvedForge,
          git: service(() => {
            gitCalls += 1;
            return new Response("ok");
          }),
        }),
        REQUEST_LIMITER: archiveLimited,
      };
      for (const path of ["/owner/repo/archive/main.zip", "/api/git/repositories/repo-1/archive"])
        expect(
          (await handleGatewayRequest(new Request(`https://gitedge.example.com${path}`), env))
            .status
        ).toBe(429);
      expect(
        (
          await handleGatewayRequest(
            new Request("https://gitedge.example.com/owner/repo/raw/main/README.md"),
            env
          )
        ).status
      ).toBe(200);
      expect(gitCalls).toBe(1);
      expect(limits).toContain(10);
    });

    it("answers 404 JSON instead of the app shell for private repositories", async () => {
      const response = await handleGatewayRequest(
        new Request("https://gitedge.example.com/owner/repo/raw/main/README.md"),
        environment({
          forge: service(() => new Response("missing", { status: 404 })),
          assets: service(() => new Response("<html>app</html>")),
        })
      );
      expect(response.status).toBe(404);
      expect(response.headers.get("Content-Type")).toContain("application/json");
    });

    it("rejects invalid access tokens", async () => {
      const response = await handleGatewayRequest(
        new Request("https://gitedge.example.com/owner/repo/raw/main/README.md", {
          headers: { Authorization: "Bearer gep_invalid" },
        }),
        environment({ auth: service(() => new Response("no", { status: 401 })) })
      );
      expect(response.status).toBe(401);
    });
  });
});
