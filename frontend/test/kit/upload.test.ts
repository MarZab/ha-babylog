// Tests of the kit's upload() (do not edit, `mise run kit:update` replaces this folder).

import { describe, expect, it } from "vitest";

import { upload, UploadError } from "../../src/kit/index.js";
import { fakeHass } from "./fake-hass.js";

/** A hass whose server answers this (an Error: no answer), and the requests it got. */
function server(answer: Response | Error, language = "en") {
  const requests: { path: string; init: RequestInit }[] = [];
  const hass = fakeHass(
    {},
    {
      language,
      async fetchWithAuth(path, init = {}) {
        requests.push({ path, init });
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  );
  return { hass, requests };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const photo = new Blob(["abc"], { type: "image/jpeg" });

async function failure(answer: Response | Error, language?: string): Promise<UploadError> {
  const { hass } = server(answer, language);
  const err: unknown = await upload(hass, "/api/kit/photo", photo).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UploadError);
  return err as UploadError;
}

describe("upload", () => {
  it("sends the bare file with its type, and gives the answer", async () => {
    const { hass, requests } = server(json({ id: "7" }));
    expect(await upload<{ id: string }>(hass, "/api/kit/photo?box=1", photo)).toEqual({ id: "7" });
    expect(requests).toEqual([
      {
        path: "/api/kit/photo?box=1",
        init: { method: "POST", body: photo, headers: { "Content-Type": "image/jpeg" } },
      },
    ]);
  });

  it("sends a form, whose type the browser sets", async () => {
    const { hass, requests } = server(json({ id: "7" }));
    const form = new FormData();
    form.append("file", photo, "jam.jpg");
    await upload(hass, "/api/kit/photo", form);
    expect(requests[0].init).toEqual({ method: "POST", body: form, headers: {} });
  });

  it("takes an empty answer of a view that returns nothing", async () => {
    const { hass } = server(new Response("", { status: 200 }));
    expect(await upload(hass, "/api/kit/photo", photo)).toBeUndefined();
  });

  it("says the connection was lost", async () => {
    const err = await failure(new TypeError("Failed to fetch"));
    expect([err.why, err.status]).toEqual(["lost", undefined]);
    expect(err.message).toContain("connection was lost");
  });

  it("gives Home Assistant's own reason", async () => {
    const answer = { message: "No box 7", code: "box_missing", placeholders: { id: "7" } };
    const err = await failure(json(answer, 404));
    expect(err).toMatchObject({ why: "refused", status: 404, ...answer });
  });

  it.each([
    [new Response("<html>Request Entity Too Large</html>", { status: 413 }), 413, "too large"],
    [new Response("Bad gateway", { status: 502 }), 502, "502"],
    [json({ error: "quota" }, 429), 429, "429"], // JSON, but not Home Assistant's
    [new Response("<html>Sign in</html>", { status: 200 }), 200, "200"], // the file was not kept
  ])("gives the status of an answer that is not the integration's", async (answer, status, said) => {
    const err = await failure(answer);
    expect([err.why, err.status]).toEqual(["blocked", status]);
    expect(err.message).toContain(said);
  });

  it("says it in the user's language", async () => {
    expect((await failure(new Error("gone"), "sl")).message).toContain("Povezava");
  });
});
