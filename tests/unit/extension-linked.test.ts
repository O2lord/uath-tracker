import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

/** Runs page-hook.js and content.js together against the requests the portal makes. */
const A = "0938a914-1000-458b-9613-878a7e76f04f";
const B = "60a8298e-cf5f-458d-94fb-283e846b0b1d";
const ORIGIN = "https://portal.example";
const API = `${ORIGIN}/api/v1/staff`;

function load() {
  const location = { origin: ORIGIN, href: `${ORIGIN}/lab-tests/${A}`, pathname: `/lab-tests/${A}` };
  const listeners: ((e: unknown) => void)[] = [];
  const window: Record<string, unknown> = {
    addEventListener: (type: string, fn: (e: unknown) => void) => type === "message" && listeners.push(fn),
    postMessage: (data: unknown) => listeners.forEach((fn) => fn({ source: window, origin: ORIGIN, data })),
  };

  class Xhr {
    status = 200;
    responseType = "";
    responseText = "";
    onLoad?: () => void;
    open() {}
    send() {}
    addEventListener(_type: string, fn: () => void) {
      this.onLoad = fn;
    }
  }

  let ask: (msg: unknown, sender: unknown, reply: (r: unknown) => void) => void = () => {};
  const chrome = {
    runtime: { sendMessage: () => Promise.resolve(), onMessage: { addListener: (fn: typeof ask) => (ask = fn) } },
  };

  const shared = { window, location, URL, TextDecoder, performance, chrome, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0 };
  for (const file of ["page-hook.js", "content.js"]) {
    vm.runInNewContext(readFileSync(join(process.cwd(), "extension", file), "utf8"), { ...shared, XMLHttpRequest: Xhr });
  }

  return {
    request(url: string, data: unknown) {
      const xhr = new Xhr();
      (xhr.open as (...a: unknown[]) => void)("GET", url);
      xhr.responseText = JSON.stringify({ data });
      xhr.send();
      xhr.onLoad?.();
    },
    read() {
      let out: { key: string; data: { investigationRef: string; testName: string } } | undefined;
      ask({ type: "read" }, null, (r) => (out = r as typeof out));
      return out!;
    },
  };
}

describe("extension: a test opened from Linked Investigations", () => {
  it("follows the diagnosis request, although the address does not change", () => {
    const portal = load();
    const full = (id: string, investigation_number: string, lab_test_name: string) => ({ id, investigation_number, lab_test_name, patient_mrn: "UATH/PT/1", status: "pending" });
    portal.request(`${API}/lab-tests?page=1`, { items: [full(A, "IXS1047", "HBA1c"), full(B, "IXS1048", "RFT")] });
    portal.request(`${API}/investigations/lab/${A}/diagnosis`, { diagnosis: null });
    portal.request(`${API}/investigations/lab/${A}/links`, { items: [{ id: B, investigation_number: "IXS1048", name: "RFT", status: "pending" }] });
    expect(portal.read().data.investigationRef).toBe("IXS1047");

    portal.request(`${API}/investigations/lab/${B}/diagnosis`, { diagnosis: null });
    expect(portal.read().key).toBe(B);
    expect(portal.read().data).toMatchObject({ investigationRef: "IXS1048", testName: "RFT" });

    // Back asks for nothing; Refresh on the first test's Linked Investigations tab asks for its links.
    portal.request(`${API}/investigations/lab/${A}/links`, { items: [] });
    expect(portal.read().data.investigationRef).toBe("IXS1047");
  });
});
